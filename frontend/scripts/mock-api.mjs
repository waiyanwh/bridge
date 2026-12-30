#!/usr/bin/env node
/**
 * Bridge mock API
 * ===============
 * A dependency-free stand-in for the Go backend, so the frontend can be developed and
 * visually verified with realistic and worst-case data without any Kubernetes cluster.
 * It serves every route registered in backend/internal/api/router.go (plus GET /health) with the
 * JSON shapes, status codes and error envelopes of the real handlers.
 *
 * Errors
 *   Always {"error": "CODE", "message": "readable text"}: the code is in "error", which is where
 *   frontend/src/api/client.ts reads it. The statuses follow handlers/errors.go: a missing object is
 *   404 NOT_FOUND, no connection to the cluster 503 CLIENT_NOT_READY, credentials the cluster rejects
 *   401 CLUSTER_UNAUTHORIZED, a request the API server finds malformed 400 BAD_REQUEST, a body over the
 *   route's limit 413 PAYLOAD_TOO_LARGE, and a path that is no route 404 NOT_FOUND "No such API endpoint.".
 *
 * Run
 *   node frontend/scripts/mock-api.mjs                 # http://127.0.0.1:8080, where `npm run dev` proxies /api
 *   PORT=18080 node frontend/scripts/mock-api.mjs      # another port
 *   MOCK_SCENARIO=slow,empty node frontend/scripts/mock-api.mjs
 *
 * Environment
 *   PORT           listen port (default 8080)
 *   HOST           listen address (default 127.0.0.1, loopback only on purpose)
 *   MOCK_SCENARIO  comma-separated scenarios that are active from the start (default "normal")
 *   MOCK_QUIET=1   do not log requests
 *
 * Scenarios (combine them with commas)
 *   normal        fixtures as they are
 *   slow          every response is delayed by 1800 ms
 *   error         every /api/v1 GET answers 500 {"error":"KUBERNETES_ERROR","message":"..."}
 *   unauthorized  every /api/v1 GET answers 401 {"error":"CLUSTER_UNAUTHORIZED","message":"... Unauthorized"},
 *                 which is what Bridge passes on when the cluster rejects the credentials
 *   expired       not in the original brief: Bridge itself has no usable connection any more (the AWS SSO
 *                 session ran out). Every route that needs the cluster answers 503 CLIENT_NOT_READY, for
 *                 any method. Contexts, tunnels, /system and AWS SSO keep working, as they do in the real
 *                 backend, so the sign-in-again flow can be exercised: the session that renews itself
 *                 is reported as ended until it is signed in to again
 *   empty         every list endpoint returns zero items
 *   flaky         every third /api/v1 request answers 503 with an empty body
 *   desktop       not in the original brief: Bridge pretends to run inside its desktop shell.
 *                 GET /system/info reports desktop: true, and POST /system/open-external and
 *                 /system/save-file succeed instead of answering 404 NOT_AVAILABLE. Nothing is
 *                 opened and no file is written
 *   restricted    the user may not list everything the Topology, Nodes, Services and Overview pages use, and those
 *                 answers say so. Topology: services and ReplicaSets in "default", pods in every other
 *                 namespace. Nodes: no pod counts. Overview: no namespace count and no access grants.
 *                 Services: no endpoint counts. Config map and secret details: cron jobs and ingresses
 *                 could not be checked for references.
 *                 The other routes answer as usual
 *   no-metrics    the cluster has no metrics API: nodes and the overview come without usage
 *                 (without it only the NotReady node has none)
 *   protection-damaged  Bridge cannot make sense of its list of protected contexts: every context is
 *                 protected, GET /contexts says why in protectionError, and PUT /contexts/protection
 *                 answers 500 PROTECTION_NOT_SAVED
 *   With unauthorized or expired a WebSocket still opens; the error then arrives in-band and the
 *   stream is closed, as in the backend.
 *
 * Switching scenarios
 *   one request   curl -H 'x-mock-scenario: error' http://127.0.0.1:8080/api/v1/pods
 *   at runtime    curl -X POST http://127.0.0.1:8080/__mock/scenario -d '{"scenario":"slow,flaky"}'
 *   back to normal  curl -X POST http://127.0.0.1:8080/__mock/scenario -d '{"scenario":"normal"}'
 *   inspect       curl http://127.0.0.1:8080/__mock/scenario
 *   The header replaces the runtime setting for that request. A browser cannot set headers on a
 *   WebSocket, so use the runtime setting to test streams.
 *
 * Context guard (middleware.ContextGuard)
 *   A request may say which Kubernetes context it was made for: the X-Bridge-Context header
 *   (percent-encoded, as encodeURIComponent writes it) or, on a WebSocket URL, ?context=<name>.
 *   When that is not the mock's current context the answer is
 *     409 {"error":"CONTEXT_MISMATCH","message":"...","currentContext":"<current>"}
 *   Requests that name no context pass. Never checked: /health, /system/*, GET /contexts,
 *   GET /contexts/current, POST /contexts/switch, GET /tunnels, GET and DELETE /tunnels/:id.
 *   Switch with POST /api/v1/contexts/switch {"contextName":"staging-eks"}; open WebSockets are
 *   then closed with code 4001 "context switched". All four contexts serve the same fixtures.
 *
 * Protected contexts (middleware.ProtectionGuard, internal/protection)
 *   A context with "prod" in its name, or "prd" as a whole word, is protected; the context the mock starts
 *   with is one. Until it is unlocked, every request that can change the cluster, and GET /exec, is
 *   refused with 403 {"error":"CONTEXT_PROTECTED","message":"...","contextName":"<context>"}.
 *     POST /api/v1/contexts/unlock      {"contextName":"...","minutes":15}      1 to 60 minutes
 *     POST /api/v1/contexts/lock        {"contextName":"..."}
 *     PUT  /api/v1/contexts/protection  {"contextName":"...","protected":true}  or false, or null for the rule
 *
 * WebSockets (hand-written RFC 6455, sections 10 and 11)
 *   /api/v1/pods/:namespace/:name/logs   ~30 old lines, then one line every 400 ms (200 lines/s when the
 *                                        pod name contains "chatty")
 *   /api/v1/logs/stream                  aggregated workload logs, the JSON protocol of handlers/logs.go
 *   /api/v1/exec                         a tiny fake shell: ls, pwd, cd, whoami, id, hostname, env, echo,
 *                                        date, uname, stty size, seq, clear, help, exit
 *   A stream that ends is closed with a close frame, as the backend does: 1000 when it is over,
 *   4001 after a context switch, 1001 when the mock shuts down.
 *
 * Fixtures
 *   Everything is invented and generated once at start-up from seeded generators, so lists are
 *   identical on every request. Ages are frozen strings in the Go formatAge format ("5s", "3m",
 *   "7h", "12d", and "1y" for the 420-day-old pod). Mutations (context switch, scale, suspend,
 *   tunnels, access grants, SSO sessions, YAML edits) only change memory and are lost on restart.
 *   Namespaces worth knowing: "default" has one pod per status, "empty-namespace" has nothing,
 *   "load-test" has 1,500 pods in 120 deployments, and one namespace has a 55-character name.
 *
 * YAML edits
 *   A manifest carries a metadata.resourceVersion that changes on every apply. To see the conflict
 *   (409 CONFLICT), open the same object in two editors and apply both. Without the line the answer
 *   is 400 RESOURCE_VERSION_REQUIRED. Secrets are refused with 403 SECRETS_NOT_EDITABLE.
 */

import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { URL } from 'node:url'

// ════════════════════════════════════════════════════════════════════════════
// 1. Configuration and small helpers
// ════════════════════════════════════════════════════════════════════════════

const PORT = Number(process.env.PORT) || 8080
const HOST = process.env.HOST || '127.0.0.1'
const QUIET = process.env.MOCK_QUIET === '1'
const API = '/api/v1'
const SLOW_MS = 1800
const SCENARIOS = ['normal', 'slow', 'error', 'unauthorized', 'expired', 'empty', 'flaky', 'desktop', 'restricted', 'no-metrics', 'protection-damaged']

const MIN = 60
const HOUR = 3600
const DAY = 86400
const GIB = 1024 ** 3

/** Fixture clock: fixed when the process starts, so timestamps do not drift between requests. */
const BOOT = Date.now() - (Date.now() % 1000)
const at = (secondsAgo) => new Date(BOOT - secondsAgo * 1000)

const pad = (value, width = 2) => String(value).padStart(width, '0')
const rfc3339 = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')
/**
 * Go's time.RFC3339 for a time in the local zone, which is what the backend sends for a
 * creationTimestamp or time.Now(): "2026-12-25T14:51:09+07:00", or "...Z" on a machine that runs in UTC.
 */
function rfc3339Local(date, withFraction = false) {
    const offset = -date.getTimezoneOffset()
    const zone = offset === 0 ? 'Z' : `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
    const fraction = withFraction && date.getMilliseconds() > 0 ? `.${pad(date.getMilliseconds(), 3).replace(/0+$/, '')}` : ''
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${fraction}${zone}`
}
/** encoding/json for a time.Time: RFC 3339 in the local zone, with the fraction of a second when there is one. */
const jsonTime = (date) => rfc3339Local(date, true)
/** Go layout "2006-01-02 15:04:05" in local time (events and Helm releases). */
const localStamp = (d) =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`

/** formatAge from backend/internal/k8s/service.go: years, days, hours, minutes or seconds, floored. */
function goAge(seconds) {
    const hours = seconds / HOUR
    if (hours >= 24 * 365) return `${Math.floor(hours / (24 * 365))}y`
    if (hours >= 24) return `${Math.floor(hours / 24)}d`
    if (hours >= 1) return `${Math.floor(hours)}h`
    if (seconds >= MIN) return `${Math.floor(seconds / MIN)}m`
    return `${Math.floor(seconds)}s`
}

/** getAge from handlers/topology.go: strict comparisons and no years. */
function topologyAge(seconds) {
    const hours = seconds / HOUR
    if (hours > 24) return `${Math.floor(hours / 24)}d`
    if (hours > 1) return `${Math.floor(hours)}h`
    if (seconds > MIN) return `${Math.floor(seconds / MIN)}m`
    return `${Math.floor(seconds)}s`
}

const md5 = (text) => createHash('md5').update(text).digest('hex')

/** Random-looking but stable suffix in the alphabet Kubernetes uses for generated names. */
function k8sSuffix(seed, length) {
    const alphabet = 'bcdfghjklmnpqrstvwxz2456789'
    const digest = createHash('sha256').update(seed).digest()
    let out = ''
    for (let i = 0; i < length; i += 1) out += alphabet[digest[i] % alphabet.length]
    return out
}

/** mulberry32: a seeded generator, so "random" fixtures are the same on every start. */
function prng(seed) {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) | 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const byNamespaceThenName = (a, b) =>
    a.namespace === b.namespace ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.namespace < b.namespace ? -1 : 1
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

/** Go's `omitempty`: the key disappears for "", 0, false, nil and empty slices or maps. */
function opt(key, value) {
    if (value === undefined || value === null || value === '' || value === 0 || value === false) return {}
    if (Array.isArray(value) && value.length === 0) return {}
    if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return {}
    return { [key]: value }
}

/**
 * Go writes the keys of a map in sorted order (labels, annotations, selectors, ConfigMap data,
 * Helm values, custom resources). Fixtures are written in reading order, so maps are sorted on the way out.
 */
function sortedKeys(value) {
    if (Array.isArray(value)) return value.map(sortedKeys)
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys(value[key])]))
}

/** True when every key of the selector is present with the same value (label selector matching). */
const matchesLabels = (selector, labels) =>
    Boolean(selector) && Object.keys(selector).length > 0 && Object.entries(selector).every(([k, v]) => labels?.[k] === v)

const image = (path) => `registry.example.com/${path}`

// ════════════════════════════════════════════════════════════════════════════
// 2. Fixtures: contexts, namespaces, nodes
// ════════════════════════════════════════════════════════════════════════════

const ARN_CONTEXT = 'arn:aws:eks:ap-southeast-1:111122223333:cluster/platform-production-shared-services-01'
const STAGING_CLUSTER = 'arn:aws:eks:ap-southeast-1:444455556666:cluster/payments-staging'
const GKE_CONTEXT = 'gke_example-project-123456_europe-west1-b_analytics-cluster'

// `exec` says whether the kubeconfig user signs in through an exec plugin (aws, gke-gcloud-auth-plugin).
// The kind cluster uses a client certificate, so it cannot be mapped to an AWS profile or role.
const CONTEXTS = [
    { name: ARN_CONTEXT, cluster: ARN_CONTEXT, user: ARN_CONTEXT, namespace: '', server: 'https://0A1B2C3D4E5F60718293A4B5C6D7E8F9.gr7.ap-southeast-1.eks.example.com', exec: true },
    { name: 'staging-eks', cluster: STAGING_CLUSTER, user: STAGING_CLUSTER, namespace: 'payments', server: 'https://payments-staging.ap-southeast-1.eks.example.org', exec: true },
    { name: 'kind-bridge-dev', cluster: 'kind-bridge-dev', user: 'kind-bridge-dev', namespace: 'default', server: 'https://127.0.0.1:6443', exec: false },
    { name: GKE_CONTEXT, cluster: GKE_CONTEXT, user: GKE_CONTEXT, namespace: '', server: 'https://analytics-cluster.europe-west1.gke.example.com', exec: true },
]

const LONG_NS = 'team-platform-engineering-shared-infrastructure-staging'
const NAMESPACES = ['default', 'empty-namespace', 'ingress-nginx', 'kube-node-lease', 'kube-public', 'kube-system', 'load-test', 'observability', 'payments', LONG_NS]
const NAMESPACE_AGE = { 'default': 420 * DAY, 'empty-namespace': 3 * MIN, 'load-test': 19 * HOUR, [LONG_NS]: 97 * DAY }

const CONTROL_PLANE = 'ip-10-123-40-10.ap-southeast-1.compute.internal'
const WORKER_A = 'ip-10-123-45-67.ap-southeast-1.compute.internal'
const WORKER_B = 'ip-10-123-46-112.ap-southeast-1.compute.internal'
const WORKER_C = 'ip-10-123-47-9.ap-southeast-1.compute.internal'
const WORKER_DOWN = 'ip-10-123-48-201.ap-southeast-1.compute.internal'

const HEALTHY_CONDITIONS = [
    { type: 'MemoryPressure', status: 'False', reason: 'KubeletHasSufficientMemory', message: 'kubelet has sufficient memory available' },
    { type: 'DiskPressure', status: 'False', reason: 'KubeletHasNoDiskPressure', message: 'kubelet has no disk pressure' },
    { type: 'PIDPressure', status: 'False', reason: 'KubeletHasSufficientPID', message: 'kubelet has sufficient PID available' },
    { type: 'Ready', status: 'True', reason: 'KubeletReady', message: 'kubelet is posting ready status' },
]
const MEMORY_PRESSURE_CONDITIONS = HEALTHY_CONDITIONS.map((c) =>
    c.type === 'MemoryPressure' ? { type: c.type, status: 'True', reason: 'KubeletHasInsufficientMemory', message: 'kubelet has insufficient memory available' } : c,
)
const UNKNOWN_CONDITIONS = HEALTHY_CONDITIONS.map((c) => ({ type: c.type, status: 'Unknown', reason: 'NodeStatusUnknown', message: 'Kubelet stopped posting node status.' }))

/** cpu = [capacity, allocatable] in millicores, memory in bytes, usage = [cpu %, memory %]. */
const NODES = [
    {
        name: CONTROL_PLANE, ready: true, role: 'control-plane', version: 'v1.29.4', ageSec: 420 * DAY,
        cpu: [4000, 3920], memory: [16009248 * 1024, 15394848 * 1024], podSlots: [110, 110], usage: [12, 55],
        zone: 'ap-southeast-1a', instanceType: 'm5.xlarge', arch: 'amd64',
        osImage: 'Ubuntu 22.04.4 LTS', kernelVersion: '5.15.0-1057-aws', containerRuntime: 'containerd://1.7.13',
        taints: [{ key: 'node-role.kubernetes.io/control-plane', value: '', effect: 'NoSchedule' }],
        conditions: HEALTHY_CONDITIONS,
    },
    {
        name: WORKER_A, ready: true, role: 'worker', version: 'v1.29.4-eks-036c24b', ageSec: 97 * DAY,
        cpu: [64000, 63770], memory: [259970052 * 1024, 251674052 * 1024], podSlots: [737, 737], usage: [55, 83],
        zone: 'ap-southeast-1a', instanceType: 'm5.16xlarge', arch: 'amd64',
        osImage: 'Amazon Linux 2023.4.20240611', kernelVersion: '6.1.92-99.174.amzn2023.x86_64', containerRuntime: 'containerd://1.7.11',
        taints: [],
        conditions: HEALTHY_CONDITIONS,
    },
    {
        name: WORKER_B, ready: true, role: 'worker', version: 'v1.29.4-eks-036c24b', ageSec: 97 * DAY,
        cpu: [64000, 63770], memory: [259970052 * 1024, 251674052 * 1024], podSlots: [737, 737], usage: [83, 96],
        zone: 'ap-southeast-1b', instanceType: 'm5.16xlarge', arch: 'amd64',
        osImage: 'Amazon Linux 2023.4.20240611', kernelVersion: '6.1.92-99.174.amzn2023.x86_64', containerRuntime: 'containerd://1.7.11',
        taints: [
            { key: 'dedicated', value: 'payments', effect: 'NoSchedule' },
            { key: 'workload-class', value: 'memory-optimised-batch-and-analytics', effect: 'PreferNoSchedule' },
            { key: 'node.kubernetes.io/memory-pressure', value: '', effect: 'NoSchedule' },
            { key: 'example.com/maintenance-window', value: '2027-01-31T02-00Z', effect: 'NoExecute' },
        ],
        conditions: MEMORY_PRESSURE_CONDITIONS,
        extraLabels: { dedicated: 'payments', 'example.com/cost-centre': 'cc-4471-platform-shared-services-apac' },
    },
    {
        name: WORKER_C, ready: true, role: 'worker', version: 'v1.30.1-eks-e564799', ageSec: 7 * HOUR,
        cpu: [64000, 63770], memory: [257698037760, 249108103168], podSlots: [737, 737], usage: [96, 12],
        zone: 'ap-southeast-1c', instanceType: 'm6g.16xlarge', arch: 'arm64',
        osImage: 'Bottlerocket OS 1.20.3 (aws-k8s-1.30)', kernelVersion: '6.1.92', containerRuntime: 'containerd://1.7.17+bottlerocket',
        taints: [],
        // NetworkUnavailable has neither reason nor message: both are omitempty in the Go DTO.
        conditions: [{ type: 'NetworkUnavailable', status: 'False' }, ...HEALTHY_CONDITIONS],
    },
    {
        name: WORKER_DOWN, ready: false, role: 'worker', version: 'v1.29.4-eks-036c24b', ageSec: 12 * DAY,
        cpu: [16000, 15890], memory: [64 * GIB, 60 * GIB], podSlots: [234, 234], usage: null,
        zone: 'ap-southeast-1b', instanceType: 'm5.4xlarge', arch: 'amd64',
        osImage: 'Amazon Linux 2023.4.20240611', kernelVersion: '6.1.92-99.174.amzn2023.x86_64', containerRuntime: 'containerd://1.7.11',
        taints: [
            { key: 'node.kubernetes.io/unreachable', value: '', effect: 'NoSchedule' },
            { key: 'node.kubernetes.io/unreachable', value: '', effect: 'NoExecute' },
            { key: 'node.kubernetes.io/unschedulable', value: '', effect: 'NoSchedule' },
        ],
        unschedulable: true, // cordoned after it stopped answering
        conditions: UNKNOWN_CONDITIONS,
    },
]
const ALL_NODE_NAMES = NODES.map((n) => n.name)
const nodeIp = (name) => name.match(/^ip-(\d+)-(\d+)-(\d+)-(\d+)/).slice(1).join('.')

function nodeLabels(n) {
    return {
        'beta.kubernetes.io/arch': n.arch,
        'beta.kubernetes.io/instance-type': n.instanceType,
        'beta.kubernetes.io/os': 'linux',
        'kubernetes.io/arch': n.arch,
        'kubernetes.io/hostname': n.name,
        'kubernetes.io/os': 'linux',
        'node.kubernetes.io/instance-type': n.instanceType,
        'topology.kubernetes.io/region': 'ap-southeast-1',
        'topology.kubernetes.io/zone': n.zone,
        ...(n.role === 'control-plane'
            ? { 'node-role.kubernetes.io/control-plane': '', 'node.kubernetes.io/exclude-from-external-load-balancers': '' }
            : { 'eks.amazonaws.com/capacityType': 'ON_DEMAND', 'eks.amazonaws.com/nodegroup': `platform-production-${n.arch}-${n.zone}` }),
        ...n.extraLabels,
    }
}

function nodeAnnotations(n) {
    const instance = `i-0${md5(n.name).slice(0, 16)}`
    return {
        'alpha.kubernetes.io/provided-node-ip': nodeIp(n.name),
        'csi.volume.kubernetes.io/nodeid': JSON.stringify({ 'ebs.csi.aws.com': instance, 'efs.csi.aws.com': instance }),
        'node.alpha.kubernetes.io/ttl': '0',
        'volumes.kubernetes.io/controller-managed-attach-detach': 'true',
    }
}

// ════════════════════════════════════════════════════════════════════════════
// 3. Fixtures: workloads and their pods
// ════════════════════════════════════════════════════════════════════════════
// Workloads are declared with a small DSL that also creates their pods, so deployments,
// pods, topology edges, aggregated logs and "used by" references always agree.

const PODS = []
const DEPLOYMENTS = []
const STATEFUL_SETS = []
const DAEMON_SETS = []
const CRON_JOBS = []

const SCHEDULABLE = [WORKER_A, WORKER_B, WORKER_C]
let nodeCursor = 0
let ipCursor = 0
const nextPodIp = () => {
    ipCursor += 1
    return `10.123.${64 + Math.floor(ipCursor / 250)}.${(ipCursor % 250) + 2}`
}

/** Pod phase behind each list status (the list shows the container reason, not the phase). */
const PHASE_BY_STATUS = {
    Running: 'Running', CrashLoopBackOff: 'Running', OOMKilled: 'Running', Terminating: 'Running',
    Completed: 'Succeeded', Succeeded: 'Succeeded', Error: 'Failed', Failed: 'Failed', Unknown: 'Unknown',
}
/** Statuses where the pod sandbox does not exist yet, so the pod has no IP. */
const NO_SANDBOX = new Set(['ContainerCreating', 'PodInitializing', 'Init:0/2', 'Init:CrashLoopBackOff'])
/** Statuses where no container has started, so there are no logs and nothing to exec into. */
const NOT_STARTED = new Set(['Pending', 'ContainerCreating', 'PodInitializing', 'Init:0/2', 'Init:CrashLoopBackOff', 'ImagePullBackOff', 'ErrImagePull', 'CreateContainerConfigError'])

function addPod(namespace, name, o = {}) {
    const status = o.status ?? 'Running'
    const unscheduled = status === 'Pending'
    const pod = {
        namespace,
        name,
        status,
        phase: PHASE_BY_STATUS[status] ?? 'Pending',
        ready: o.ready ?? status === 'Running',
        restarts: o.restarts ?? 0,
        ageSec: o.age ?? 3 * DAY,
        node: unscheduled ? '' : o.node ?? (status === 'Unknown' ? WORKER_DOWN : SCHEDULABLE[nodeCursor++ % SCHEDULABLE.length]),
        ip: unscheduled || NO_SANDBOX.has(status) ? '' : nextPodIp(),
        containers: o.containers ?? [{ name: 'app', image: o.image ?? image('library/busybox:1.36') }],
        labels: o.labels ?? null,
        annotations: o.annotations ?? null,
        owner: o.owner ?? null,
        priorityClassName: o.priority?.[0] ?? '',
        priority: o.priority?.[1] ?? 0,
        qosClass: o.qos ?? 'Burstable',
        scheduling: o.scheduling ?? null,
    }
    PODS.push(pod)
    return pod
}

/** Options shared by every pod of a workload. */
function podTemplate(name, o) {
    return {
        containers: o.containers ?? [{ name: name.length <= 40 ? name : 'app', image: o.image }],
        priority: o.priority,
        qos: o.qos,
        annotations: o.annotations,
        scheduling: o.scheduling,
    }
}

function deployment(namespace, name, o) {
    const selector = o.selector ?? { app: name }
    const hash = k8sSuffix(`rs:${namespace}/${name}`, 10)
    const template = podTemplate(name, o)
    const ageSec = o.age ?? 30 * DAY
    const specs = o.pods ?? Array.from({ length: o.replicas }, () => ({}))
    const owned = specs.map((spec, i) =>
        addPod(namespace, `${name}-${hash}-${k8sSuffix(`pod:${namespace}/${name}/${i}`, 5)}`, {
            ...template,
            age: Math.min(ageSec, 2 * DAY),
            labels: { ...selector, ...o.labels, 'pod-template-hash': hash },
            owner: { kind: 'Deployment', name },
            ...spec,
        }),
    )
    DEPLOYMENTS.push({
        namespace, name, desired: o.replicas, ready: owned.filter((p) => p.ready).length, total: owned.length,
        images: template.containers.map((c) => c.image), ageSec, selector, uses: o.uses ?? {},
    })
}

function statefulSet(namespace, name, o) {
    const selector = o.selector ?? { app: name }
    const revision = `${name}-${k8sSuffix(`sts:${namespace}/${name}`, 10)}`
    const template = podTemplate(name, o)
    const ageSec = o.age ?? 60 * DAY
    const specs = o.pods ?? Array.from({ length: o.replicas }, () => ({}))
    const owned = specs.map((spec, i) =>
        addPod(namespace, `${name}-${i}`, {
            ...template,
            age: Math.min(ageSec, 9 * DAY),
            labels: { ...selector, 'apps.kubernetes.io/pod-index': String(i), 'controller-revision-hash': revision, 'statefulset.kubernetes.io/pod-name': `${name}-${i}` },
            owner: { kind: 'StatefulSet', name },
            ...spec,
        }),
    )
    STATEFUL_SETS.push({
        namespace, name, desired: o.replicas, ready: owned.filter((p) => p.ready).length,
        images: template.containers.map((c) => c.image), ageSec, selector, uses: o.uses ?? {},
    })
}

/** DaemonSet pods are not evicted from an unreachable node: they keep saying Running but are not ready. */
const DAEMON_SCHEDULING = {
    tolerations: [{ operator: 'Exists' }],
    // The real node affinity of a DaemonSet pod uses matchFields, which the Go DTO does not carry: the term arrives empty.
    affinity: { nodeAffinity: { required: [{}] } },
}

function daemonSet(namespace, name, o) {
    const selector = o.selector ?? { app: name }
    const revision = k8sSuffix(`ds:${namespace}/${name}`, 10)
    const template = podTemplate(name, o)
    const ageSec = o.age ?? 97 * DAY
    const nodes = o.nodes ?? ALL_NODE_NAMES
    const owned = nodes.map((node) =>
        addPod(namespace, `${name}-${k8sSuffix(`pod:${namespace}/${name}/${node}`, 5)}`, {
            ...template,
            age: Math.min(ageSec, NODES.find((n) => n.name === node).ageSec),
            node,
            ready: node !== WORKER_DOWN,
            scheduling: DAEMON_SCHEDULING,
            labels: { ...selector, 'controller-revision-hash': revision, 'pod-template-generation': '3' },
            owner: { kind: 'DaemonSet', name },
            ...o.perNode?.[node],
        }),
    )
    const ready = owned.filter((p) => p.ready).length
    DAEMON_SETS.push({
        namespace, name, desired: nodes.length, current: nodes.length, ready, available: ready,
        images: template.containers.map((c) => c.image), ageSec, selector, nodeSelector: o.nodeSelector, uses: o.uses ?? {},
    })
}

/**
 * last = seconds since the last run (null: never ran). success = seconds since the last run that succeeded:
 * the last run by default, null for none. The API server fills in the policy and both history limits.
 */
function cronJob(namespace, name, schedule, o = {}) {
    const lastSec = o.last ?? null
    CRON_JOBS.push({
        namespace, name, schedule, lastSec, successSec: o.success === undefined ? (lastSec === null ? null : Math.max(0, lastSec - 20)) : o.success,
        suspend: o.suspend ?? false, active: o.active ?? 0, ageSec: o.age ?? 60 * DAY,
        timeZone: o.timeZone, policy: o.policy ?? 'Allow', deadline: o.deadline, keepSuccessful: o.keep?.[0] ?? 3, keepFailed: o.keep?.[1] ?? 1,
    })
}

function jobPod(namespace, job, o = {}) {
    return addPod(namespace, `${job}-${k8sSuffix(`pod:${namespace}/${job}`, 5)}`, {
        labels: { 'batch.kubernetes.io/job-name': job, 'job-name': job },
        owner: { kind: 'Job', name: job },
        ...o,
    })
}

const SYSTEM_NODE_CRITICAL = ['system-node-critical', 2000001000]
const SYSTEM_CLUSTER_CRITICAL = ['system-cluster-critical', 2000000000]

/** Every scheduling field the pod detail sheet can render. */
const SHOWCASE_SCHEDULING = {
    nodeSelector: { 'eks.amazonaws.com/capacityType': 'ON_DEMAND', 'kubernetes.io/arch': 'amd64', 'workload-class': 'latency-sensitive' },
    tolerations: [
        { key: 'dedicated', operator: 'Equal', value: 'payments', effect: 'NoSchedule' },
        { key: 'node.kubernetes.io/not-ready', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
        { key: 'node.kubernetes.io/unreachable', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
        { operator: 'Exists' },
    ],
    topologySpreadConstraints: [
        { maxSkew: 1, topologyKey: 'topology.kubernetes.io/zone', whenUnsatisfiable: 'DoNotSchedule', labelSelector: { app: 'api-gateway' } },
        { maxSkew: 2, topologyKey: 'kubernetes.io/hostname', whenUnsatisfiable: 'ScheduleAnyway' },
    ],
    affinity: {
        nodeAffinity: {
            required: [{
                matchExpressions: [
                    { key: 'topology.kubernetes.io/zone', operator: 'In', values: ['ap-southeast-1a', 'ap-southeast-1b', 'ap-southeast-1c'] },
                    { key: 'node-role.kubernetes.io/control-plane', operator: 'DoesNotExist' },
                ],
            }],
            preferred: [
                { matchExpressions: [{ key: 'node.kubernetes.io/instance-type', operator: 'In', values: ['m5.16xlarge', 'm6g.16xlarge'] }], weight: 80 },
                { matchExpressions: [{ key: 'example.com/cost-centre', operator: 'NotIn', values: ['cc-4471-platform-shared-services-apac'] }], weight: 20 },
            ],
        },
        podAffinity: {
            preferred: [{ topologyKey: 'kubernetes.io/hostname', labelSelector: { app: 'frontend' }, weight: 50 }],
        },
        podAntiAffinity: {
            required: [{ topologyKey: 'kubernetes.io/hostname', labelSelector: { app: 'api-gateway' } }],
            preferred: [{
                topologyKey: 'topology.kubernetes.io/zone',
                matchExpressions: [{ key: 'tier', operator: 'NotIn', values: ['batch'] }],
                namespaces: ['default', 'payments'],
                weight: 100,
            }],
        },
    },
}

/** The 93-character name gives its pod a 110-character name: <name>-<10 chars>-<5 chars>. */
const LONG_DEPLOYMENT = 'customer-notification-preference-synchronisation-service-with-multi-region-failover-and-audit'
/** A long registry path pinned by digest. */
const DIGEST_IMAGE = image(`platform/commerce/checkout/services/checkout-worker@sha256:${md5('checkout-worker:a')}${md5('checkout-worker:b')}`)

// ── default: one pod for every status the UI distinguishes ──────────────────
deployment('default', 'frontend', {
    replicas: 3, age: 12 * DAY, image: image('storefront/frontend:2.14.3'),
    uses: { configMaps: ['frontend-config'], secrets: ['frontend-tls', 'registry-credentials'] },
    pods: [{ age: 3 * MIN }, { age: 7 * HOUR, restarts: 1 }, { status: 'Pending', age: 5 }],
})
deployment('default', 'api-gateway', {
    replicas: 2, age: 12 * DAY, qos: 'Guaranteed', priority: ['high-priority', 1000000],
    containers: [{ name: 'api-gateway', image: image('platform/api-gateway:v4.2.0') }, { name: 'envoy', image: image('envoyproxy/envoy:v1.30.1') }],
    uses: { configMaps: ['api-gateway-routes', 'feature-flags'], secrets: ['api-gateway-secrets', 'db-credentials'] },
    pods: [
        {
            age: 12 * DAY,
            scheduling: SHOWCASE_SCHEDULING,
            annotations: {
                'kubectl.kubernetes.io/default-container': 'api-gateway',
                'kubectl.kubernetes.io/restartedAt': rfc3339(at(12 * DAY)),
                'prometheus.io/path': '/stats/prometheus',
                'prometheus.io/port': '9102',
                'prometheus.io/scrape': 'true',
                'kubectl.kubernetes.io/last-applied-configuration': JSON.stringify({
                    apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'api-gateway', namespace: 'default', labels: { app: 'api-gateway', tier: 'edge' } },
                    spec: { replicas: 2, strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: '25%', maxUnavailable: 0 } }, template: { spec: { terminationGracePeriodSeconds: 60 } } },
                }),
            },
        },
        { status: 'CrashLoopBackOff', restarts: 1284, age: 12 * DAY },
    ],
})
deployment('default', 'checkout-worker', {
    replicas: 1, age: 7 * HOUR, image: DIGEST_IMAGE, uses: { secrets: ['registry-credentials', 'db-credentials'] },
    pods: [{ status: 'ImagePullBackOff', age: 7 * HOUR }],
})
deployment('default', 'image-resizer', {
    replicas: 2, age: 30 * DAY, image: image('media/image-resizer:1.8.0'),
    // The third pod belongs to the previous ReplicaSet and is still shutting down.
    pods: [{ age: 3 * MIN }, { age: 3 * MIN }, { status: 'Terminating', age: 12 * DAY }],
})
deployment('default', 'chatty-logger', { replicas: 1, age: 3 * DAY, image: image('tools/chatty-logger:0.3.1') })
deployment('default', 'oom-victim', {
    replicas: 1, age: 2 * DAY, image: image('analytics/report-renderer:5.0.0-rc.2'),
    pods: [{ status: 'OOMKilled', restarts: 37 }],
})
deployment('default', 'new-rollout', {
    replicas: 3, age: 40, image: image('storefront/recommendations:0.9.0'), uses: { configMaps: ['feature-flags'] },
    pods: [{ status: 'ContainerCreating', age: 5 }, { status: 'PodInitializing', age: 38 }, { status: 'ErrImagePull', age: 40 }],
})
deployment('default', 'config-broken', {
    replicas: 1, age: 3 * HOUR, image: image('storefront/search-indexer:3.3.1'), uses: { configMaps: ['missing-config'] },
    pods: [{ status: 'CreateContainerConfigError', age: 3 * HOUR }],
})
deployment('default', 'maintenance-page', { replicas: 0, age: 200 * DAY, image: image('library/nginx:1.27-alpine') })
deployment('default', LONG_DEPLOYMENT, { replicas: 1, age: 90 * DAY, image: image('notifications/preference-sync:2024.11.3-hotfix.7') })

statefulSet('default', 'legacy-billing-reconciler', {
    replicas: 1, age: 420 * DAY, image: image('finance/legacy-billing-reconciler:1.0.4'), qos: 'Guaranteed',
    uses: { secrets: ['db-credentials'] },
    pods: [{ age: 420 * DAY, restarts: 1 }],
})
statefulSet('default', 'session-store', {
    replicas: 3, age: 45 * DAY, image: image('library/redis:7.2.5-alpine'),
    // "Init:0/2" is how kubectl prints an initialising pod. The Go backend never produces it (it reports
    // PodInitializing or Init:<reason>); it is here because the UI brief asks for it.
    pods: [{}, {}, { status: 'Init:0/2', age: 3 * MIN }],
})
daemonSet('default', 'log-shipper', { image: image('logging/vector:0.39.0-distroless-libc'), uses: { configMaps: ['log-shipper-config'] } })

cronJob('default', 'db-migrate', '0 */6 * * *', { last: 7 * HOUR, success: null, policy: 'Forbid', keep: [0, 10] }) // every run has failed
cronJob('default', 'report-generator', '*/15 * * * *', { last: 3 * MIN, active: 1, success: 18 * MIN, policy: 'Forbid', deadline: 0 })
cronJob('default', 'cache-warmer', '@hourly', { last: 42 * MIN })
cronJob('default', 'stale-session-cleanup', '30 2 * * 1-5', { last: 12 * DAY, suspend: true })
cronJob('default', 'yearly-archive', '0 0 1 1 *', { age: 12 * DAY })
cronJob('default', 'weekly-compliance-evidence-export', 'CRON_TZ=Asia/Singapore 0 9 * * 1', { last: 5 * DAY, age: 420 * DAY })

jobPod('default', 'db-migrate-28951740', { status: 'Completed', age: 7 * HOUR, image: image('platform/db-migrate:4.2.0') })
jobPod('default', 'report-generator-28952175', { status: 'Error', age: 18 * MIN, restarts: 0, image: image('analytics/report-generator:2.1.0') })
jobPod('default', 'report-generator-28952190', { age: 3 * MIN, image: image('analytics/report-generator:2.1.0') })
jobPod('default', 'cache-warmer-28952160', { status: 'Succeeded', age: 42 * MIN, image: image('storefront/cache-warmer:1.4.2') })
jobPod('default', 'ledger-importer-28952100', { status: 'Init:CrashLoopBackOff', restarts: 12, age: 2 * HOUR, image: image('finance/ledger-importer:0.14.0') })
// Bare pods: no owner, and no labels or annotations at all (Go serialises both as null).
addPod('default', 'batch-import-zr8kq', { status: 'Failed', age: 12 * DAY, priority: ['low-priority-batch', -100], qos: 'BestEffort' })
addPod('default', 'orphan-debug-shell', { status: 'Unknown', age: 12 * DAY, qos: 'BestEffort' })

// ── kube-system ──────────────────────────────────────────────────────────────
deployment('kube-system', 'coredns', {
    replicas: 2, age: 420 * DAY, image: image('coredns/coredns:v1.11.1'), selector: { 'k8s-app': 'kube-dns' }, priority: SYSTEM_CLUSTER_CRITICAL,
    uses: { configMaps: ['coredns'] },
})
deployment('kube-system', 'metrics-server', { replicas: 1, age: 97 * DAY, image: image('metrics-server/metrics-server:v0.7.1'), selector: { 'k8s-app': 'metrics-server' }, priority: SYSTEM_CLUSTER_CRITICAL })
deployment('kube-system', 'cluster-autoscaler', { replicas: 1, age: 97 * DAY, image: image('autoscaling/cluster-autoscaler:v1.29.3'), pods: [{ restarts: 4 }] })
deployment('kube-system', 'ebs-csi-controller', {
    replicas: 2, age: 97 * DAY, priority: SYSTEM_CLUSTER_CRITICAL,
    containers: ['ebs-plugin:v1.31.0', 'csi-provisioner:v5.0.1', 'csi-attacher:v4.6.1', 'csi-snapshotter:v8.0.1', 'csi-resizer:v1.11.1', 'liveness-probe:v2.13.0']
        .map((ref) => ({ name: ref.split(':')[0], image: image(`ebs-csi-driver/${ref}`) })),
})
deployment('kube-system', 'aws-load-balancer-controller', {
    replicas: 2, age: 60 * DAY, image: image('eks/aws-load-balancer-controller:v2.8.1'), priority: SYSTEM_CLUSTER_CRITICAL,
    uses: { secrets: ['aws-load-balancer-tls'] },
    pods: [{}, { restarts: 3 }],
})
daemonSet('kube-system', 'aws-node', { image: image('eks/amazon-k8s-cni:v1.18.1-eksbuild.3'), selector: { 'k8s-app': 'aws-node' }, priority: SYSTEM_NODE_CRITICAL, age: 420 * DAY })
daemonSet('kube-system', 'kube-proxy', { image: image('eks/kube-proxy:v1.29.4-minimal-eksbuild.1'), selector: { 'k8s-app': 'kube-proxy' }, priority: SYSTEM_NODE_CRITICAL, age: 420 * DAY, uses: { configMaps: ['kube-proxy-config'] } })
daemonSet('kube-system', 'ebs-csi-node', {
    priority: SYSTEM_NODE_CRITICAL,
    containers: ['ebs-plugin:v1.31.0', 'node-driver-registrar:v2.11.0', 'liveness-probe:v2.13.0'].map((ref) => ({ name: ref.split(':')[0], image: image(`ebs-csi-driver/${ref}`) })),
})
for (const component of ['etcd', 'kube-apiserver', 'kube-controller-manager', 'kube-scheduler']) {
    addPod('kube-system', `${component}-${CONTROL_PLANE}`, {
        age: 420 * DAY, node: CONTROL_PLANE, priority: SYSTEM_NODE_CRITICAL, restarts: component === 'kube-scheduler' ? 1 : 0,
        containers: [{ name: component, image: image(`kubernetes/${component}:${component === 'etcd' ? '3.5.12-0' : 'v1.29.4'}`) }],
        labels: { component, tier: 'control-plane' },
        annotations: { 'kubernetes.io/config.mirror': md5(component), 'kubernetes.io/config.source': 'file' },
        owner: { kind: 'Node', name: CONTROL_PLANE },
    })
}

// ── observability ────────────────────────────────────────────────────────────
statefulSet('observability', 'prometheus-kube-prometheus-stack-prometheus', {
    replicas: 2, age: 60 * DAY, selector: { 'app.kubernetes.io/name': 'prometheus', 'operator.prometheus.io/name': 'kube-prometheus-stack-prometheus' },
    containers: [{ name: 'prometheus', image: image('prometheus/prometheus:v2.53.0') }, { name: 'config-reloader', image: image('prometheus-operator/prometheus-config-reloader:v0.75.0') }],
    uses: { configMaps: ['prometheus-kube-prometheus-stack-prometheus-rulefiles-0'], secrets: ['prometheus-kube-prometheus-stack-prometheus'] },
    pods: [{}, { restarts: 2 }],
})
statefulSet('observability', 'alertmanager-kube-prometheus-stack-alertmanager', {
    replicas: 3, age: 60 * DAY, selector: { 'app.kubernetes.io/name': 'alertmanager' }, image: image('prometheus/alertmanager:v0.27.0'),
    uses: { secrets: ['alertmanager-kube-prometheus-stack-alertmanager'] },
    pods: [{}, { status: 'Pending', age: 7 * HOUR }, { status: 'Pending', age: 7 * HOUR }],
})
statefulSet('observability', 'loki', { replicas: 3, age: 12 * DAY, image: image('grafana/loki:3.0.0'), uses: { configMaps: ['loki'] } })
deployment('observability', 'grafana', {
    replicas: 1, age: 60 * DAY, selector: { 'app.kubernetes.io/name': 'grafana' },
    containers: [{ name: 'grafana', image: image('grafana/grafana:11.0.0') }, { name: 'grafana-sc-dashboard', image: image('kiwigrid/k8s-sidecar:1.26.1') }, { name: 'grafana-sc-datasources', image: image('kiwigrid/k8s-sidecar:1.26.1') }],
    uses: { configMaps: ['grafana', 'grafana-dashboards-default'], secrets: ['grafana-admin-credentials'] },
})
deployment('observability', 'kube-state-metrics', { replicas: 1, age: 60 * DAY, image: image('kube-state-metrics/kube-state-metrics:v2.12.0'), selector: { 'app.kubernetes.io/name': 'kube-state-metrics' } })
deployment('observability', 'kube-prometheus-stack-operator', { replicas: 1, age: 60 * DAY, image: image('prometheus-operator/prometheus-operator:v0.75.0') })
deployment('observability', 'opentelemetry-collector', { replicas: 2, age: 12 * DAY, image: image('otel/opentelemetry-collector-contrib:0.103.0'), uses: { configMaps: ['opentelemetry-collector'] } })
deployment('observability', 'tempo-query-frontend', { replicas: 0, age: 12 * DAY, image: image('grafana/tempo:2.5.0') })
daemonSet('observability', 'fluent-bit', { image: image('fluent/fluent-bit:3.0.7'), selector: { 'app.kubernetes.io/name': 'fluent-bit' }, uses: { configMaps: ['fluent-bit'] } })
daemonSet('observability', 'prometheus-node-exporter', {
    image: image('prometheus/node-exporter:v1.8.1'), selector: { 'app.kubernetes.io/name': 'prometheus-node-exporter' },
    perNode: { [WORKER_B]: { status: 'CrashLoopBackOff', restarts: 311, ready: false } },
})
cronJob('observability', 'loki-retention-compactor', '17 */4 * * *', { last: 2 * HOUR })
cronJob('observability', 'grafana-dashboard-backup', '0 1 * * *', { last: 12 * HOUR, age: 60 * DAY })
cronJob('observability', 'synthetic-checkout-probe', '* * * * *', { last: 40, active: 2 })

// ── payments ─────────────────────────────────────────────────────────────────
deployment('payments', 'payments-api', {
    replicas: 6, age: 97 * DAY, image: image('payments/payments-api:2024.12.2'), qos: 'Guaranteed', priority: ['payments-critical', 900000],
    selector: { app: 'payments-api', tier: 'backend' },
    uses: { configMaps: ['payments-api-config'], secrets: ['payments-api-secrets', 'payments-db-credentials', 'payments-tls'] },
})
deployment('payments', 'ledger', { replicas: 3, age: 97 * DAY, image: image('payments/ledger:8.1.0'), qos: 'Guaranteed', uses: { secrets: ['payments-db-credentials'] } })
deployment('payments', 'fraud-scoring', {
    replicas: 4, age: 12 * DAY, image: image('payments/fraud-scoring:1.17.0-gpu'), uses: { configMaps: ['fraud-model-config'] },
    pods: [{}, {}, { status: 'CrashLoopBackOff', restarts: 58, age: 7 * HOUR }, { status: 'Pending', age: 3 * MIN }],
})
deployment('payments', 'webhook-dispatcher', { replicas: 0, age: 97 * DAY, image: image('payments/webhook-dispatcher:3.0.1') })
deployment('payments', 'chatty-audit-trail', { replicas: 2, age: 12 * DAY, image: image('payments/audit-trail:1.2.0') })
statefulSet('payments', 'payments-postgres', {
    replicas: 3, age: 97 * DAY, qos: 'Guaranteed',
    containers: [{ name: 'postgres', image: image('library/postgres:16.3') }, { name: 'metrics', image: image('prometheuscommunity/postgres-exporter:v0.15.0') }],
    uses: { secrets: ['payments-db-credentials'] },
})
statefulSet('payments', 'payments-redis', {
    replicas: 3, age: 97 * DAY, image: image('library/redis:7.2.5'),
    pods: [{}, { status: 'CrashLoopBackOff', restarts: 204, age: 2 * DAY }, { status: 'Pending', age: 2 * DAY }],
})
daemonSet('payments', 'pci-file-integrity-monitor', { image: image('security/file-integrity-monitor:2.2.0'), nodes: [WORKER_B], nodeSelector: { 'compliance.example.com/pci-scope': 'true' } })
cronJob('payments', 'settlement-reconciliation', '0 2 * * *', { last: 11 * HOUR, active: 1, success: 35 * HOUR, timeZone: 'America/Argentina/ComodRivadavia', policy: 'Replace', deadline: 3600, keep: [30, 30] })
cronJob('payments', 'nightly-ledger-export', '15 3 * * *', { last: 34 * DAY, suspend: true })
cronJob('payments', 'currency-rates-sync', '*/5 * * * *', { last: 2 * MIN })
cronJob('payments', 'chargeback-evidence-collector', '0 0 29 2 *', { age: 97 * DAY })
jobPod('payments', 'settlement-reconciliation-28951560', { age: 11 * HOUR, image: image('payments/settlement:5.4.0') })
jobPod('payments', 'currency-rates-sync-28952215', { status: 'Completed', age: 2 * MIN, image: image('payments/currency-rates:1.0.9') })

// ── ingress-nginx ────────────────────────────────────────────────────────────
deployment('ingress-nginx', 'ingress-nginx-controller', {
    replicas: 2, age: 97 * DAY, image: image('ingress-nginx/controller:v1.10.1'),
    selector: { 'app.kubernetes.io/component': 'controller', 'app.kubernetes.io/instance': 'ingress-nginx', 'app.kubernetes.io/name': 'ingress-nginx' },
    uses: { configMaps: ['ingress-nginx-controller'], secrets: ['ingress-nginx-admission'] },
})
jobPod('ingress-nginx', 'ingress-nginx-admission-create', { status: 'Completed', age: 97 * DAY, image: image('ingress-nginx/kube-webhook-certgen:v1.4.1') })
jobPod('ingress-nginx', 'ingress-nginx-admission-patch', { status: 'Completed', age: 97 * DAY, restarts: 1, image: image('ingress-nginx/kube-webhook-certgen:v1.4.1') })

// ── the namespace with the 55-character name ─────────────────────────────────
deployment(LONG_NS, 'internal-developer-portal-backstage', { replicas: 2, age: 60 * DAY, image: image('platform/backstage:1.28.4'), uses: { configMaps: ['backstage-app-config'], secrets: ['backstage-github-app-credentials'] } })
deployment(LONG_NS, 'shared-infrastructure-terraform-state-locking-and-drift-detection-controller', { replicas: 1, age: 97 * DAY, image: image('platform/terraform-drift-controller:0.22.1') })
deployment(LONG_NS, 'crossplane-provider-aws-family', {
    replicas: 1, age: 12 * DAY, image: image('crossplane/provider-family-aws:v1.7.0'),
    pods: [{ status: 'CrashLoopBackOff', restarts: 9, age: 7 * HOUR }],
})
statefulSet(LONG_NS, 'vault', {
    replicas: 3, age: 97 * DAY, image: image('hashicorp/vault:1.17.1'), uses: { configMaps: ['vault-config'] },
    // vault-2 is sealed: Running, but its readiness probe fails.
    pods: [{}, {}, { ready: false }],
})
cronJob(LONG_NS, 'terraform-drift-detection-nightly-plan-for-shared-infrastructure-accounts', '45 23 * * *', { last: 14 * HOUR })
cronJob(LONG_NS, 'vault-raft-snapshot', '0 */2 * * *', { last: 1 * HOUR })
cronJob(LONG_NS, 'backstage-catalog-refresh', '*/30 * * * *', { last: 19 * MIN, suspend: true })

// ── load-test: 120 deployments x (8 + i % 10) replicas = 1,500 pods ──────────
const LOAD_TEST_STATUSES = [
    [0.7, 'Running'], [0.82, 'Pending'], [0.87, 'CrashLoopBackOff'], [0.9, 'ImagePullBackOff'], [0.93, 'ContainerCreating'],
    [0.95, 'Terminating'], [0.97, 'OOMKilled'], [0.985, 'Error'], [1, 'Unknown'],
]
const LOAD_TEST_AGES = [5, 40, 3 * MIN, 12 * MIN, 47 * MIN, 2 * HOUR, 7 * HOUR, 19 * HOUR]
{
    const rand = prng(0x10ad7e57)
    for (let i = 0; i < 120; i += 1) {
        const replicas = 8 + (i % 10)
        deployment('load-test', `loadgen-shard-${pad(i, 3)}`, {
            replicas, age: 19 * HOUR, image: image('perf/loadgen:3.2.0'), qos: 'BestEffort',
            labels: { 'app.kubernetes.io/part-of': 'load-test' }, uses: { configMaps: ['loadgen-profile'] },
            pods: Array.from({ length: replicas }, () => {
                const roll = rand()
                const status = LOAD_TEST_STATUSES.find(([limit]) => roll < limit)[1]
                const restarts = status === 'CrashLoopBackOff' ? 5 + Math.floor(rand() * 900) : status === 'OOMKilled' ? 1 + Math.floor(rand() * 40) : rand() < 0.05 ? 1 + Math.floor(rand() * 3) : 0
                return { status, restarts, age: LOAD_TEST_AGES[Math.floor(rand() * LOAD_TEST_AGES.length)] }
            }),
        })
    }
}

for (const list of [PODS, DEPLOYMENTS, STATEFUL_SETS, DAEMON_SETS, CRON_JOBS]) list.sort(byNamespaceThenName)

const WORKLOADS_BY_KIND = { Deployment: DEPLOYMENTS, StatefulSet: STATEFUL_SETS, DaemonSet: DAEMON_SETS }
const findPod = (namespace, name) => PODS.find((p) => p.namespace === namespace && p.name === name)

// ════════════════════════════════════════════════════════════════════════════
// 4. Fixtures: network, storage, RBAC, autoscaling
// ════════════════════════════════════════════════════════════════════════════

const uuid = (seed) => md5(seed).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
const elb = (id) => `${id}.ap-southeast-1.elb.example.com`
const NGINX_LB = elb('k8s-ingressn-ingressn-0a1b2c3d4e-5f60718293a4b5c6')
const NGINX_SELECTOR = { 'app.kubernetes.io/component': 'controller', 'app.kubernetes.io/instance': 'ingress-nginx', 'app.kubernetes.io/name': 'ingress-nginx' }

const SERVICES = []
/**
 * ports are [port, nodePort, protocol, { name, targetPort, appProtocol }] tuples; the selector defaults to app=<name>.
 * endpoints ([ready, not ready]) is for services without a selector; the others count the pods they select.
 */
function service(namespace, name, o = {}) {
    const n = SERVICES.length
    SERVICES.push({
        namespace, name,
        type: o.type ?? 'ClusterIP',
        clusterIP: o.clusterIP ?? `10.100.${17 + Math.floor(n / 8) * 11}.${((n * 37) % 240) + 10}`,
        ports: (o.ports ?? [[80]]).map(([port, nodePort = 0, protocol = 'TCP', { name: portName, targetPort = String(port), appProtocol = '' } = {}]) =>
            ({ port, nodePort, protocol, name: portName ?? ((o.ports?.length ?? 1) > 1 ? `port-${port}-${protocol.toLowerCase()}` : ''), targetPort, appProtocol })), // a name is required from two ports on
        selector: o.selector === undefined ? { app: name } : o.selector,
        externalIP: o.externalIP ?? '',
        externalAddresses: o.externalAddresses ?? (o.externalIP ? [o.externalIP] : []),
        externalIPs: o.externalIPs ?? [],
        externalName: o.externalName ?? '',
        sessionAffinity: o.sessionAffinity ?? 'None',
        ipFamilies: o.type === 'ExternalName' ? [] : o.ipFamilies ?? ['IPv4'],
        externalTrafficPolicy: o.type === 'LoadBalancer' || o.type === 'NodePort' ? o.externalTrafficPolicy ?? 'Cluster' : '',
        endpoints: o.endpoints ?? null,
        ageSec: o.age ?? 30 * DAY,
    })
}

service('default', 'kubernetes', { clusterIP: '10.100.0.1', ports: [[443, 0, 'TCP', { name: 'https', targetPort: '6443' }]], selector: null, endpoints: [2, 0], age: 420 * DAY })
service('default', 'frontend', { type: 'LoadBalancer', ports: [[80, 31080, 'TCP', { name: 'http', targetPort: 'http' }], [443, 31443, 'TCP', { name: 'https', targetPort: 'https', appProtocol: 'kubernetes.io/h2c' }]], externalTrafficPolicy: 'Local', sessionAffinity: 'ClientIP', ipFamilies: ['IPv4', 'IPv6'], externalIP: elb('a1b2c3d4e5f60718293a4b5c6d7e8f90-1234567890'), age: 12 * DAY })
service('default', 'api-gateway', { ports: [[8080], [9102]], age: 12 * DAY })
service('default', 'image-resizer', { type: 'NodePort', ports: [[80, 30080, 'TCP', { name: 'http-image-resizer-with-a-long-port-name', targetPort: '8080' }]], externalIPs: ['198.51.100.7', '2001:db8:85a3::8a2e:370:7334'] })
service('default', 'session-store', { clusterIP: 'None', ports: [[6379]], age: 45 * DAY })
service('default', 'legacy-billing-reconciler', { ports: [[8443]], age: 420 * DAY })
service('default', 'chatty-logger', { ports: [[8080]], age: 3 * DAY })
service('default', 'external-payments-provider', { type: 'ExternalName', clusterIP: '', ports: [], selector: null, sessionAffinity: 'None', externalName: 'payments.provider.example.org', age: 200 * DAY })
service('default', 'decommissioned-search', { ports: [[9200], [9300]], selector: { app: 'decommissioned-search' }, age: 200 * DAY })
service('kube-system', 'kube-dns', { clusterIP: '10.100.0.10', ports: [[53, 0, 'UDP'], [53], [9153]], selector: { 'k8s-app': 'kube-dns' }, age: 420 * DAY })
service('kube-system', 'metrics-server', { ports: [[443]], selector: { 'k8s-app': 'metrics-server' }, age: 97 * DAY })
service('kube-system', 'aws-load-balancer-webhook-service', { ports: [[443]], selector: { app: 'aws-load-balancer-controller' }, age: 60 * DAY })
// Twelve ports on one service.
service('observability', 'opentelemetry-collector', {
    ports: [[4317], [4318], [6831, 0, 'UDP'], [6832, 0, 'UDP'], [14250], [14268], [9411], [8888], [8889], [13133], [55679], [1777]], age: 12 * DAY,
})
service('observability', 'grafana', { selector: { 'app.kubernetes.io/name': 'grafana' }, age: 60 * DAY })
service('observability', 'kube-prometheus-stack-prometheus', { ports: [[9090], [8080]], selector: { 'app.kubernetes.io/name': 'prometheus' }, age: 60 * DAY })
service('observability', 'prometheus-operated', { clusterIP: 'None', ports: [[9090]], selector: { 'app.kubernetes.io/name': 'prometheus' }, age: 60 * DAY })
service('observability', 'alertmanager-operated', { clusterIP: 'None', ports: [[9093], [9094], [9094, 0, 'UDP']], selector: { 'app.kubernetes.io/name': 'alertmanager' }, age: 60 * DAY })
service('observability', 'loki', { ports: [[3100], [9095]], age: 12 * DAY })
service('observability', 'kube-state-metrics', { ports: [[8080]], selector: { 'app.kubernetes.io/name': 'kube-state-metrics' }, age: 60 * DAY })
service('observability', 'prometheus-node-exporter', { ports: [[9100]], selector: { 'app.kubernetes.io/name': 'prometheus-node-exporter' }, age: 60 * DAY })
service('payments', 'payments-api', { ports: [[443], [9090]], selector: { app: 'payments-api', tier: 'backend' }, age: 97 * DAY })
service('payments', 'payments-api-public', { type: 'LoadBalancer', ports: [[443, 32443]], selector: { app: 'payments-api', tier: 'backend' }, externalIP: '203.0.113.27', externalAddresses: ['203.0.113.27', '203.0.113.28', '2001:db8::1b'], age: 97 * DAY })
service('payments', 'ledger', { ports: [[8080]], age: 97 * DAY })
service('payments', 'ledger-preview', { type: 'LoadBalancer', ports: [[443, 31943]], selector: { app: 'ledger' }, age: 3 * MIN }) // external address still pending
service('payments', 'fraud-scoring', { ports: [[8080], [50051]], age: 12 * DAY })
service('payments', 'webhook-dispatcher', { ports: [[8080]], age: 97 * DAY }) // its deployment is scaled to zero
service('payments', 'payments-postgres', { clusterIP: 'None', ports: [[5432], [9187]], age: 97 * DAY })
service('payments', 'payments-redis', { ports: [[6379], [26379]], age: 97 * DAY })
service('ingress-nginx', 'ingress-nginx-controller', { type: 'LoadBalancer', ports: [[80, 30080], [443, 30443]], selector: NGINX_SELECTOR, externalIP: NGINX_LB, age: 97 * DAY })
service('ingress-nginx', 'ingress-nginx-controller-admission', { ports: [[443]], selector: NGINX_SELECTOR, age: 97 * DAY })
service(LONG_NS, 'internal-developer-portal-backstage', { ports: [[80], [7007]], age: 60 * DAY })
service(LONG_NS, 'vault', { ports: [[8200], [8201]], age: 97 * DAY })
service(LONG_NS, 'vault-internal', { clusterIP: 'None', ports: [[8200], [8201]], selector: { app: 'vault' }, age: 97 * DAY })
service(LONG_NS, 'shared-infrastructure-terraform-drift-detection-controller-http', {
    ports: [[8080]], selector: { app: 'shared-infrastructure-terraform-state-locking-and-drift-detection-controller' }, age: 97 * DAY,
})
service('load-test', 'loadgen', { ports: [[8080]], selector: { 'app.kubernetes.io/part-of': 'load-test' }, age: 19 * HOUR }) // selects all 1,500 pods
service('load-test', 'loadgen-shard-000', { ports: [[8080]], age: 19 * HOUR })

const INGRESSES = []
/** backends are the service names the rules route to (used for topology edges). rules, tls and defaultBackend have the shape of the API. */
function ingress(namespace, name, hosts, o = {}) {
    INGRESSES.push({
        namespace, name, hosts, class: o.class ?? 'nginx', address: o.address ?? NGINX_LB, backends: o.backends ?? [name], ageSec: o.age ?? 30 * DAY,
        addresses: o.addresses ?? [o.address ?? NGINX_LB].filter(Boolean), rules: o.rules, tls: o.tls ?? [], defaultBackend: o.defaultBackend,
    })
}
ingress('default', 'storefront', ['shop.example.com', 'www.shop.example.com'], {
    backends: ['frontend', 'api-gateway'], age: 12 * DAY,
    tls: [{ hosts: ['shop.example.com', 'www.shop.example.com'], secretName: 'storefront-tls' }],
    rules: [
        { host: 'shop.example.com', paths: [
            { path: '/', pathType: 'Prefix', backend: { service: { name: 'frontend', port: 'http' } } },
            { path: '/api/v2/customers/notification-preferences/synchronisation', pathType: 'Exact', backend: { service: { name: 'api-gateway', port: '8080' } } },
            // Handed to the controller's storage backend, not to a service.
            { path: '/static', pathType: 'ImplementationSpecific', backend: { resource: { apiGroup: 'storage.example.com', kind: 'StorageBucket', name: 'storefront-static-assets' } } },
        ] },
        { host: 'www.shop.example.com', paths: [{ path: '', pathType: 'ImplementationSpecific', backend: { service: { name: 'api-gateway', port: '8080' } } }] },
    ],
})
ingress('default', 'api-gateway', ['api.example.com'], { age: 12 * DAY })
ingress('default', 'image-cdn', ['img.example.org'], { class: 'alb', address: elb('k8s-default-imagecdn-9f8e7d6c5b-1029384756'), backends: ['image-resizer'] })
ingress('default', 'catch-all-default-backend', [], { class: '', address: '', backends: ['frontend'], rules: [], defaultBackend: { service: { name: 'frontend', port: '80' } }, age: 200 * DAY }) // no rule, class or address
ingress('observability', 'grafana', ['grafana.example.com'], { age: 60 * DAY })
ingress('observability', 'prometheus', ['prometheus.internal.example.com', 'alertmanager.internal.example.com'], { backends: ['kube-prometheus-stack-prometheus', 'alertmanager-operated'], age: 60 * DAY })
ingress('observability', 'tempo', ['tempo.example.com'], { address: '', backends: ['tempo-query-frontend'], age: 12 * DAY }) // routes to a service that does not exist
ingress('payments', 'payments-api', ['pay.example.com', 'payments.example.org'], { addresses: [NGINX_LB, '203.0.113.40', '203.0.113.41'], tls: [{ hosts: ['pay.example.com'], secretName: 'pay-example-com-tls' }, { hosts: [], secretName: '' }], age: 97 * DAY })
ingress('payments', 'payments-webhooks', ['webhooks.pay.example.com'], { class: 'alb', address: '203.0.113.27', backends: ['webhook-dispatcher'], age: 97 * DAY })
ingress('payments', 'fraud-scoring-internal', ['fraud.internal.example.test'], { class: 'nginx-internal', address: '10.123.200.15', backends: ['fraud-scoring'], age: 12 * DAY })
// Forty hosts on one ingress, a wildcard certificate and a default backend.
const PREVIEW_HOSTS = Array.from({ length: 40 }, (_, i) => `pr-${1200 + i}.preview.example.com`)
ingress(LONG_NS, 'preview-environments', PREVIEW_HOSTS, {
    backends: ['internal-developer-portal-backstage'], defaultBackend: { service: { name: 'internal-developer-portal-backstage', port: '7007' } },
    tls: [{ hosts: ['*.preview.example.com'], secretName: 'preview-wildcard-tls' }, { hosts: PREVIEW_HOSTS.slice(0, 15), secretName: 'preview-first-fifteen-tls' }], age: 12 * DAY,
})
// Six hosts on one ingress.
ingress(LONG_NS, 'developer-portal', [
    'backstage.example.com', 'portal.example.com', 'docs.example.com', '*.preview.example.com',
    'developer-portal.platform-engineering.internal.example.org', 'techdocs.staging.shared-infrastructure.example.org',
], { backends: ['internal-developer-portal-backstage'], age: 60 * DAY })
ingress(LONG_NS, 'vault', ['vault.example.test'], { class: 'nginx-internal', address: '10.123.200.15', age: 97 * DAY })

const NETWORK_POLICIES = []
/** selector null means no labels: every pod in the namespace, unless there are expressions. No rules in a listed direction denies all of it. */
function networkPolicy(namespace, name, selector, policyTypes, age = 30 * DAY, { expressions = [], ingress: ingressAllowed = [], egress: egressAllowed = [] } = {}) {
    NETWORK_POLICIES.push({ namespace, name, selector, policyTypes, ageSec: age, expressions, ingress: ingressAllowed, egress: egressAllowed })
}
const tcp = (port, endPort) => ({ protocol: 'TCP', port: String(port), ...opt('endPort', endPort) })
const udp = (port) => ({ protocol: 'UDP', port: String(port) })
const labels = (matchLabels) => ({ matchLabels })
const inNamespaceNamed = (name) => labels({ 'kubernetes.io/metadata.name': name })
const INGRESS_CONTROLLER_PEER = { namespaceSelector: inNamespaceNamed('ingress-nginx'), podSelector: labels(NGINX_SELECTOR) }
const PROMETHEUS_PEER = { namespaceSelector: inNamespaceNamed('observability'), podSelector: labels({ 'app.kubernetes.io/name': 'prometheus' }) }

networkPolicy('default', 'default-deny-all', null, ['Ingress', 'Egress'], 200 * DAY)
networkPolicy('default', 'allow-dns-egress', null, ['Egress'], 200 * DAY, {
    egress: [{ peers: [{ namespaceSelector: inNamespaceNamed('kube-system'), podSelector: labels({ 'k8s-app': 'kube-dns' }) }], ports: [udp(53), tcp(53)] }],
})
// One rule without peers and ports: everything is allowed.
networkPolicy('default', 'allow-frontend-ingress', { app: 'frontend' }, ['Ingress'], 12 * DAY, { ingress: [{ peers: [], ports: [] }] })
networkPolicy('default', 'api-gateway-to-backends', { app: 'api-gateway', tier: 'edge' }, ['Ingress', 'Egress'], 12 * DAY, {
    ingress: [{ peers: [INGRESS_CONTROLLER_PEER, { podSelector: labels({ app: 'frontend' }) }], ports: [tcp(8080)] }, { peers: [PROMETHEUS_PEER], ports: [tcp('metrics')] }],
    egress: [{ peers: [{ podSelector: {} }], ports: [] }, { peers: [], ports: [tcp(443), tcp(30000, 32767), { protocol: 'UDP' }] }],
})
// Selected by expressions only: podSelector says "(all pods)" for it, as in Go, and podSelectorDetail does not.
networkPolicy('default', 'quarantine-unlabelled-workloads', null, ['Egress'], 3 * DAY, {
    expressions: [{ key: 'example.com/owner', operator: 'DoesNotExist' }, { key: 'environment', operator: 'NotIn', values: ['production', 'staging', 'pre-production-with-customer-data', 'disaster-recovery'] }],
})
networkPolicy('kube-system', 'allow-metrics-server', { 'k8s-app': 'metrics-server' }, ['Ingress'], 97 * DAY, { ingress: [{ peers: [], ports: [tcp('https')] }] })
networkPolicy('observability', 'allow-prometheus-scrape-from-everywhere', { 'app.kubernetes.io/name': 'prometheus' }, ['Egress'], 60 * DAY, { egress: [{ peers: [{ namespaceSelector: {} }], ports: [] }] })
networkPolicy('observability', 'grafana-ingress', { 'app.kubernetes.io/name': 'grafana' }, ['Ingress'], 60 * DAY, { ingress: [{ peers: [INGRESS_CONTROLLER_PEER], ports: [tcp(3000)] }] })
networkPolicy('observability', 'default-deny-ingress', null, ['Ingress'], 60 * DAY)
networkPolicy('payments', 'default-deny-all', null, ['Ingress', 'Egress'], 97 * DAY)
networkPolicy('payments', 'allow-payments-api-from-ingress', { app: 'payments-api', tier: 'backend' }, ['Ingress'], 97 * DAY, { ingress: [{ peers: [INGRESS_CONTROLLER_PEER], ports: [tcp(8443)] }] })
networkPolicy('payments', 'postgres-allow-ledger-and-api', { app: 'payments-postgres' }, ['Ingress'], 97 * DAY, {
    ingress: [{ peers: [{ podSelector: { matchExpressions: [{ key: 'app', operator: 'In', values: ['ledger', 'payments-api'] }] } }], ports: [tcp(5432)] }],
})
// Address ranges with exceptions, and an allow list long enough to be cut short.
networkPolicy('payments', 'pci-egress-lockdown', { 'pci-scope': 'cardholder-data-environment', tier: 'backend', 'example.com/data-classification': 'restricted' }, ['Egress'], 97 * DAY, {
    egress: [
        { peers: [{ ipBlock: { cidr: '10.0.0.0/8', except: ['10.123.0.0/16', '10.200.14.0/24'] } }, { ipBlock: { cidr: '2001:db8::/32', except: ['2001:db8:dead:beef::/64'] } }], ports: [tcp(443)] },
        { peers: Array.from({ length: 26 }, (_, i) => ({ ipBlock: { cidr: `198.51.100.${i * 8}/29` } })), ports: [tcp(8443), tcp(9443)] },
    ],
})
networkPolicy('ingress-nginx', 'allow-admission-webhook', NGINX_SELECTOR, ['Ingress'], 97 * DAY, { ingress: [{ peers: [], ports: [tcp('webhook')] }] })
networkPolicy(LONG_NS, 'allow-same-namespace-and-ingress-controller-and-monitoring-scrape', null, ['Ingress'], 97 * DAY, { ingress: [{ peers: [{ podSelector: {} }, INGRESS_CONTROLLER_PEER, PROMETHEUS_PEER], ports: [] }] })
networkPolicy(LONG_NS, 'vault-raft-peers', { app: 'vault' }, ['Ingress', 'Egress'], 97 * DAY, {
    ingress: [{ peers: [{ podSelector: labels({ app: 'vault' }) }], ports: [tcp(8200, 8201)] }],
    egress: [{ peers: [{ podSelector: labels({ app: 'vault' }) }], ports: [tcp(8201)] }],
})
networkPolicy('load-test', 'isolate-load-test', null, ['Ingress', 'Egress'], 19 * HOUR, { ingress: [{ peers: [{ podSelector: {} }], ports: [] }], egress: [{ peers: [{ podSelector: {} }], ports: [] }] })

const PVCS = []
function pvc(namespace, name, o = {}) {
    const status = o.status ?? 'Bound'
    PVCS.push({
        namespace, name, status,
        capacity: o.size ?? '8Gi', // for a Pending claim Go reports the requested size
        accessModes: o.modes ?? ['RWO'],
        storageClass: o.class ?? 'gp3',
        volumeName: status === 'Pending' ? '' : `pvc-${uuid(`pvc:${namespace}/${name}`)}`,
        ageSec: o.age ?? 30 * DAY,
    })
}
pvc('default', 'data-session-store-0', { age: 45 * DAY })
pvc('default', 'data-session-store-1', { age: 45 * DAY })
pvc('default', 'data-session-store-2', { status: 'Pending', age: 3 * MIN })
pvc('default', 'legacy-billing-reconciler-data-legacy-billing-reconciler-0', { size: '500Gi', class: 'io2', age: 420 * DAY })
pvc('default', 'shared-uploads', { size: '1Ti', modes: ['RWX'], class: 'efs-sc', age: 200 * DAY })
pvc('default', 'reference-data', { size: '50Gi', modes: ['ROX', 'RWX'], class: 'efs-sc', age: 200 * DAY })
pvc('default', 'single-writer-scratch', { size: '100Mi', modes: ['RWOP'], age: 7 * HOUR })
pvc('default', 'orphaned-scratch', { status: 'Lost', size: '20Gi', class: 'gp2', age: 200 * DAY }) // its volume was deleted
pvc('default', 'no-storage-class', { status: 'Pending', size: '5Gi', class: '', age: 12 * DAY })
for (const i of [0, 1]) pvc('observability', `prometheus-kube-prometheus-stack-prometheus-db-prometheus-kube-prometheus-stack-prometheus-${i}`, { size: '150Gi', age: 60 * DAY })
pvc('observability', 'alertmanager-kube-prometheus-stack-alertmanager-db-alertmanager-kube-prometheus-stack-alertmanager-0', { size: '10Gi', age: 60 * DAY })
for (const i of [1, 2]) pvc('observability', `alertmanager-kube-prometheus-stack-alertmanager-db-alertmanager-kube-prometheus-stack-alertmanager-${i}`, { status: 'Pending', size: '10Gi', age: 7 * HOUR })
for (const i of [0, 1, 2]) pvc('observability', `storage-loki-${i}`, { size: '50Gi', age: 12 * DAY })
for (const i of [0, 1, 2]) pvc('payments', `data-payments-postgres-${i}`, { size: '200Gi', class: 'io2', age: 97 * DAY })
for (const i of [0, 1]) pvc('payments', `redis-data-payments-redis-${i}`, { size: '16Gi', age: 97 * DAY })
pvc('payments', 'redis-data-payments-redis-2', { status: 'Pending', size: '16Gi', age: 2 * DAY })
for (const i of [0, 1, 2]) pvc(LONG_NS, `data-vault-${i}`, { size: '10Gi', class: 'io2', age: 97 * DAY })
for (const i of [0, 1, 2]) pvc(LONG_NS, `audit-vault-${i}`, { size: '10Gi', age: 97 * DAY })

/** One volume per bound claim, plus volumes in the other phases. */
const PVS = [
    ...PVCS.filter((c) => c.status === 'Bound').map((c) => ({
        name: c.volumeName, capacity: c.capacity, accessModes: c.accessModes, reclaimPolicy: c.storageClass === 'io2' ? 'Retain' : 'Delete',
        status: 'Bound', claim: `${c.namespace}/${c.name}`, storageClass: c.storageClass, ageSec: c.ageSec,
    })),
    { name: 'pv-nfs-legacy-reports-archive', capacity: '5Ti', accessModes: ['RWX', 'ROX'], reclaimPolicy: 'Retain', status: 'Available', claim: '', storageClass: '', ageSec: 420 * DAY },
    { name: 'local-pv-nvme1n1-ip-10-123-47-9-ap-southeast-1-compute-internal', capacity: '1788Gi', accessModes: ['RWO'], reclaimPolicy: 'Delete', status: 'Available', claim: '', storageClass: 'local-nvme-instance-store', ageSec: 7 * HOUR },
    { name: `pvc-${uuid('pv:released')}`, capacity: '200Gi', accessModes: ['RWO'], reclaimPolicy: 'Retain', status: 'Released', claim: 'payments/data-payments-postgres-3', storageClass: 'io2', ageSec: 97 * DAY },
    { name: 'pv-recycled-scratch-volume', capacity: '20Gi', accessModes: ['RWO'], reclaimPolicy: 'Recycle', status: 'Failed', claim: 'default/old-scratch', storageClass: '', ageSec: 200 * DAY },
].sort(byName)

const STORAGE_CLASSES = [
    { name: 'efs-sc', provisioner: 'efs.csi.aws.com', reclaimPolicy: 'Delete', volumeBinding: 'Immediate', allowExpansion: false, isDefault: false, ageSec: 200 * DAY },
    { name: 'gp2', provisioner: 'kubernetes.io/aws-ebs', reclaimPolicy: 'Delete', volumeBinding: 'WaitForFirstConsumer', allowExpansion: false, isDefault: false, ageSec: 420 * DAY },
    { name: 'gp3', provisioner: 'ebs.csi.aws.com', reclaimPolicy: 'Delete', volumeBinding: 'WaitForFirstConsumer', allowExpansion: true, isDefault: true, ageSec: 97 * DAY },
    { name: 'io2', provisioner: 'ebs.csi.aws.com', reclaimPolicy: 'Retain', volumeBinding: 'WaitForFirstConsumer', allowExpansion: true, isDefault: false, ageSec: 97 * DAY },
    { name: 'local-nvme-instance-store', provisioner: 'kubernetes.io/no-provisioner', reclaimPolicy: 'Delete', volumeBinding: 'WaitForFirstConsumer', allowExpansion: false, isDefault: false, ageSec: 12 * DAY },
    { name: 'shared-filesystem-multi-az-encrypted-with-customer-managed-key', provisioner: 'storage.example.com/multi-az-filesystem-provisioner', reclaimPolicy: 'Retain', volumeBinding: 'Immediate', allowExpansion: true, isDefault: false, ageSec: 3 * DAY },
]

// ── RBAC ─────────────────────────────────────────────────────────────────────
const rule = (verbs, resources, apiGroups = ['']) => ({ verbs, resources, apiGroups })
/** A nonResourceURLs rule: Go serialises its resources and apiGroups as null. */
const urlRule = (verbs) => ({ verbs, resources: null, apiGroups: null })
const READ = ['get', 'list', 'watch']
const WRITE = ['create', 'delete', 'deletecollection', 'patch', 'update']
const ALL = ['*']

const SERVICE_ACCOUNTS = []
const serviceAccounts = (namespace, age, names) => {
    for (const entry of ['default', ...names]) {
        const [name, secretsCount = 0] = [].concat(entry)
        SERVICE_ACCOUNTS.push({ namespace, name, secretsCount, ageSec: age })
    }
}
serviceAccounts('default', 420 * DAY, ['api-gateway', 'checkout-worker', ['ci-deployer', 1], 'frontend', ['legacy-jenkins-agent', 3], 'log-shipper'])
serviceAccounts('kube-node-lease', 420 * DAY, [])
serviceAccounts('kube-public', 420 * DAY, [])
serviceAccounts('kube-system', 420 * DAY, ['attachdetach-controller', 'aws-load-balancer-controller', 'aws-node', 'cluster-autoscaler', 'coredns', 'ebs-csi-controller-sa', 'ebs-csi-node-sa', 'horizontal-pod-autoscaler', 'kube-proxy', 'metrics-server'])
serviceAccounts('ingress-nginx', 97 * DAY, ['ingress-nginx', 'ingress-nginx-admission'])
serviceAccounts('load-test', 19 * HOUR, ['loadgen'])
serviceAccounts('observability', 60 * DAY, ['fluent-bit', 'grafana', 'kube-prometheus-stack-alertmanager', 'kube-prometheus-stack-operator', 'kube-prometheus-stack-prometheus', 'kube-state-metrics', 'loki', 'opentelemetry-collector', 'prometheus-node-exporter'])
serviceAccounts('payments', 97 * DAY, ['fraud-scoring', 'ledger', 'payments-api', 'payments-postgres', 'pci-file-integrity-monitor'])
serviceAccounts(LONG_NS, 97 * DAY, ['backstage', 'crossplane-provider-aws-family', 'terraform-drift-controller-with-cross-account-assume-role-permissions', 'vault'])

const LEADER_ELECTION_RULES = [
    rule([...READ, 'create', 'update', 'patch', 'delete'], ['configmaps']),
    rule([...READ, 'create', 'update', 'patch', 'delete'], ['leases'], ['coordination.k8s.io']),
    rule(['create', 'patch'], ['events']),
]
const WORKLOAD_RESOURCES = ['daemonsets', 'deployments', 'deployments/rollback', 'deployments/scale', 'replicasets', 'replicasets/scale', 'statefulsets', 'statefulsets/scale']
const CORE_RESOURCES = ['configmaps', 'endpoints', 'persistentvolumeclaims', 'pods', 'pods/attach', 'pods/exec', 'pods/log', 'pods/portforward', 'replicationcontrollers', 'secrets', 'serviceaccounts', 'services', 'services/proxy']
const VIEW_RULES = [
    rule(READ, ['bindings', 'configmaps', 'endpoints', 'events', 'limitranges', 'namespaces', 'namespaces/status', 'persistentvolumeclaims', 'persistentvolumeclaims/status', 'pods', 'pods/log', 'pods/status', 'replicationcontrollers', 'resourcequotas', 'resourcequotas/status', 'serviceaccounts', 'services', 'services/status']),
    rule(READ, ['controllerrevisions', ...WORKLOAD_RESOURCES], ['apps']),
    rule(READ, ['horizontalpodautoscalers', 'horizontalpodautoscalers/status'], ['autoscaling']),
    rule(READ, ['cronjobs', 'cronjobs/status', 'jobs', 'jobs/status'], ['batch']),
    rule(READ, ['ingresses', 'ingresses/status', 'networkpolicies'], ['extensions', 'networking.k8s.io']),
    rule(READ, ['poddisruptionbudgets', 'poddisruptionbudgets/status'], ['policy']),
]
const EDIT_RULES = [
    rule([...READ, ...WRITE], CORE_RESOURCES),
    rule([...READ, ...WRITE], WORKLOAD_RESOURCES, ['apps']),
    rule([...READ, ...WRITE], ['horizontalpodautoscalers'], ['autoscaling']),
    rule([...READ, ...WRITE], ['cronjobs', 'jobs'], ['batch']),
    rule([...READ, ...WRITE], ['ingresses', 'networkpolicies'], ['extensions', 'networking.k8s.io']),
    rule(['impersonate'], ['serviceaccounts']),
]

const ROLES = []
const role = (namespace, name, rules, age = 30 * DAY) => ROLES.push({ namespace, name, rules, ageSec: age })
role('default', 'pod-reader', [rule(READ, ['pods', 'pods/log'])], 200 * DAY)
role('default', 'deployment-manager', [
    rule([...READ, ...WRITE], ['deployments', 'deployments/scale', 'replicasets'], ['apps']),
    rule(READ, ['configmaps', 'events', 'pods', 'pods/log']),
    rule(['create'], ['pods/exec', 'pods/portforward']),
], 200 * DAY)
role('default', 'secret-reader-restricted', [rule(['get'], ['secrets'])], 12 * DAY)
role('default', 'leader-election', LEADER_ELECTION_RULES, 200 * DAY)
role('kube-system', 'extension-apiserver-authentication-reader', [rule(READ, ['configmaps'])], 420 * DAY)
role('kube-system', 'system::leader-locking-kube-controller-manager', [rule(['watch'], ['configmaps']), rule(['get', 'update'], ['configmaps'])], 420 * DAY)
role('kube-system', 'system:controller:bootstrap-signer', [rule(READ, ['secrets'])], 420 * DAY)
role('kube-system', 'eks:addon-manager', [
    rule([...READ, ...WRITE], ['configmaps', 'endpoints', 'events', 'secrets', 'serviceaccounts', 'services']),
    rule([...READ, ...WRITE], ['daemonsets', 'deployments', 'replicasets'], ['apps']),
    rule([...READ, ...WRITE], ['leases'], ['coordination.k8s.io']),
    rule([...READ, ...WRITE], ['rolebindings', 'roles'], ['rbac.authorization.k8s.io']),
    rule([...READ, ...WRITE], ['poddisruptionbudgets'], ['policy']),
    rule(['get', 'patch', 'update'], ['eniconfigs', 'policyendpoints', 'securitygrouppolicies'], ['crd.k8s.amazonaws.com', 'networking.k8s.aws', 'vpcresources.k8s.aws']),
], 420 * DAY)
role('observability', 'grafana', [rule(READ, ['configmaps', 'secrets'])], 60 * DAY)
role('observability', 'kube-prometheus-stack-prometheus-config', [rule(['get'], ['configmaps'])], 60 * DAY)
role('payments', 'payments-operator', [rule([...READ, ...WRITE], CORE_RESOURCES), rule([...READ, 'patch', 'update'], WORKLOAD_RESOURCES, ['apps'])], 97 * DAY)
role('payments', 'pci-auditor-read-only', [
    rule(READ, [...VIEW_RULES[0].resources, ...WORKLOAD_RESOURCES, 'cronjobs', 'horizontalpodautoscalers', 'ingresses', 'jobs', 'networkpolicies', 'poddisruptionbudgets', 'rolebindings', 'roles'],
        ['', 'apps', 'autoscaling', 'batch', 'networking.k8s.io', 'policy', 'rbac.authorization.k8s.io']),
], 97 * DAY)
role('ingress-nginx', 'ingress-nginx', [
    rule(['get'], ['namespaces']),
    rule(READ, ['configmaps', 'endpoints', 'pods', 'secrets', 'services']),
    rule(READ, ['ingressclasses', 'ingresses'], ['networking.k8s.io']),
    rule(['update'], ['ingresses/status'], ['networking.k8s.io']),
    rule([...READ, 'create', 'update'], ['leases'], ['coordination.k8s.io']),
    rule(READ, ['endpointslices'], ['discovery.k8s.io']),
], 97 * DAY)
role(LONG_NS, 'crossplane-provider-aws-family-leader-election-and-provider-config-reader', LEADER_ELECTION_RULES, 12 * DAY)
role(LONG_NS, 'role-without-rules', [], 97 * DAY)
role('load-test', 'loadgen', [rule(READ, ['configmaps', 'pods'])], 19 * HOUR)

const CLUSTER_ROLES = [
    { name: 'admin', rules: [...EDIT_RULES, rule([...READ, ...WRITE], ['rolebindings', 'roles'], ['rbac.authorization.k8s.io']), rule(['create'], ['localsubjectaccessreviews'], ['authorization.k8s.io'])], ageSec: 420 * DAY },
    { name: 'aggregate-to-view-pending', rules: [], ageSec: 3 * MIN }, // an aggregated role before the controller fills it in
    { name: 'aws-load-balancer-controller-role', rules: [
        rule(READ, ['endpoints', 'namespaces', 'nodes', 'pods', 'secrets', 'services']),
        rule([...READ, 'create', 'delete', 'patch', 'update'], ['targetgroupbindings', 'ingressclassparams'], ['elbv2.k8s.aws']),
        rule([...READ, 'patch', 'update'], ['ingresses', 'ingresses/status', 'ingressclasses'], ['extensions', 'networking.k8s.io']),
    ], ageSec: 60 * DAY },
    // cluster-admin and system:discovery carry nonResourceURLs rules: resources and apiGroups are null.
    { name: 'cluster-admin', rules: [rule(ALL, ALL, ALL), urlRule(ALL)], ageSec: 420 * DAY },
    { name: 'crossplane:provider:provider-family-aws-7d9f8c6b5a4e:system:aggregate-to-crossplane-admin', rules: [
        rule(ALL, ['providerconfigs', 'providerconfigusages', 'storeconfigs'], ['aws.upbound.io']),
        rule(ALL, ALL, ['ec2.aws.upbound.io', 'eks.aws.upbound.io', 'iam.aws.upbound.io', 'kms.aws.upbound.io', 'rds.aws.upbound.io', 'route53.aws.upbound.io', 's3.aws.upbound.io']),
    ], ageSec: 12 * DAY },
    { name: 'edit', rules: EDIT_RULES, ageSec: 420 * DAY },
    { name: 'eks:node-bootstrapper', rules: [rule(['create'], ['certificatesigningrequests/selfnodeserver'], ['certificates.k8s.io'])], ageSec: 420 * DAY },
    { name: 'ingress-nginx', rules: [rule(READ, ['configmaps', 'endpoints', 'namespaces', 'nodes', 'pods', 'secrets']), rule(READ, ['ingressclasses', 'ingresses'], ['networking.k8s.io'])], ageSec: 97 * DAY },
    { name: 'kube-prometheus-stack-prometheus', rules: [rule(READ, ['endpoints', 'nodes', 'nodes/metrics', 'pods', 'services']), rule(READ, ['ingresses'], ['networking.k8s.io']), urlRule(['get'])], ageSec: 60 * DAY },
    { name: 'system:discovery', rules: [urlRule(['get'])], ageSec: 420 * DAY },
    { name: 'system:node', rules: [
        rule(['create'], ['tokenreviews'], ['authentication.k8s.io']),
        rule(['create'], ['localsubjectaccessreviews', 'subjectaccessreviews'], ['authorization.k8s.io']),
        rule(READ, ['services']),
        rule(['create', 'get', 'list', 'watch'], ['nodes']),
        rule(['patch', 'update'], ['nodes/status']),
        rule(['create', 'patch', 'update'], ['events']),
        rule(READ, ['pods']),
        rule(['create', 'delete'], ['pods']),
        rule(['patch', 'update'], ['pods/status']),
        rule(['create'], ['pods/eviction']),
        rule(READ, ['configmaps', 'secrets']),
        rule(READ, ['csidrivers', 'csinodes', 'volumeattachments'], ['storage.k8s.io']),
    ], ageSec: 420 * DAY },
    { name: 'view', rules: VIEW_RULES, ageSec: 420 * DAY },
]

const ROLE_BINDINGS = []
const roleBinding = (namespace, name, roleKind, roleRef, subjects, age = 30 * DAY) => ROLE_BINDINGS.push({ namespace, name, roleKind, roleRef, subjects, ageSec: age })
roleBinding('default', 'frontend-pod-reader', 'Role', 'pod-reader', ['ServiceAccount:frontend'], 200 * DAY)
roleBinding('default', 'ci-deployer-deployment-manager', 'Role', 'deployment-manager', ['ServiceAccount:ci-deployer', 'User:ci-bot@example.com'], 200 * DAY)
roleBinding('default', 'developers-edit', 'ClusterRole', 'edit', ['Group:developers', 'Group:sre-oncall', 'User:alice@example.com', 'User:bob@example.com', 'ServiceAccount:legacy-jenkins-agent'], 200 * DAY)
roleBinding('default', 'leader-election', 'Role', 'leader-election', ['ServiceAccount:api-gateway'], 200 * DAY)
roleBinding('default', 'binding-without-subjects', 'ClusterRole', 'view', [], 12 * DAY)
roleBinding('kube-system', 'system::extension-apiserver-authentication-reader', 'Role', 'extension-apiserver-authentication-reader', ['User:system:kube-controller-manager', 'User:system:kube-scheduler'], 420 * DAY)
roleBinding('kube-system', 'eks:addon-manager', 'Role', 'eks:addon-manager', ['User:eks:addon-manager'], 420 * DAY)
roleBinding('kube-system', 'metrics-server-auth-reader', 'Role', 'extension-apiserver-authentication-reader', ['ServiceAccount:metrics-server'], 97 * DAY)
roleBinding('observability', 'grafana', 'Role', 'grafana', ['ServiceAccount:grafana'], 60 * DAY)
roleBinding('observability', 'kube-prometheus-stack-prometheus-config', 'Role', 'kube-prometheus-stack-prometheus-config', ['ServiceAccount:kube-prometheus-stack-prometheus'], 60 * DAY)
roleBinding('payments', 'payments-operator', 'Role', 'payments-operator', ['Group:payments-engineers', 'ServiceAccount:payments-api'], 97 * DAY)
roleBinding('payments', 'pci-auditors', 'Role', 'pci-auditor-read-only', ['Group:pci-auditors', 'User:auditor@example.org', 'User:arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_SecurityAudit_0123456789abcdef/external-auditor@example.org'], 97 * DAY)
roleBinding('ingress-nginx', 'ingress-nginx', 'Role', 'ingress-nginx', ['ServiceAccount:ingress-nginx'], 97 * DAY)
roleBinding(LONG_NS, 'crossplane-provider-aws-family-leader-election-and-provider-config-reader', 'Role', 'crossplane-provider-aws-family-leader-election-and-provider-config-reader', ['ServiceAccount:crossplane-provider-aws-family'], 12 * DAY)
roleBinding(LONG_NS, 'platform-engineering-admins', 'ClusterRole', 'admin', ['Group:platform-engineering', 'Group:platform-engineering-contractors-apac', 'Group:sre-oncall', 'User:carol@example.com'], 97 * DAY)
roleBinding('load-test', 'loadgen', 'Role', 'loadgen', ['ServiceAccount:loadgen'], 19 * HOUR)

const CLUSTER_ROLE_BINDINGS = [
    { name: 'aws-load-balancer-controller-rolebinding', roleKind: 'ClusterRole', roleRef: 'aws-load-balancer-controller-role', subjects: ['ServiceAccount:aws-load-balancer-controller'], ageSec: 60 * DAY },
    { name: 'cluster-admin', roleKind: 'ClusterRole', roleRef: 'cluster-admin', subjects: ['Group:system:masters'], ageSec: 420 * DAY },
    { name: 'eks:aws-auth-admins-and-break-glass-operators', roleKind: 'ClusterRole', roleRef: 'cluster-admin', subjects: [
        'Group:platform-engineering', 'Group:sre-oncall', 'User:alice@example.com',
        'User:arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_AdministratorAccess_0123456789abcdef/alice@example.com',
        'User:arn:aws:iam::111122223333:role/platform-production-break-glass-emergency-operator',
        'ServiceAccount:ci-deployer',
    ], ageSec: 97 * DAY },
    { name: 'ingress-nginx', roleKind: 'ClusterRole', roleRef: 'ingress-nginx', subjects: ['ServiceAccount:ingress-nginx'], ageSec: 97 * DAY },
    { name: 'kube-prometheus-stack-prometheus', roleKind: 'ClusterRole', roleRef: 'kube-prometheus-stack-prometheus', subjects: ['ServiceAccount:kube-prometheus-stack-prometheus'], ageSec: 60 * DAY },
    { name: 'metrics-server:system:auth-delegator', roleKind: 'ClusterRole', roleRef: 'system:auth-delegator', subjects: ['ServiceAccount:metrics-server'], ageSec: 97 * DAY },
    { name: 'system:discovery', roleKind: 'ClusterRole', roleRef: 'system:discovery', subjects: ['Group:system:authenticated'], ageSec: 420 * DAY },
    { name: 'system:node', roleKind: 'ClusterRole', roleRef: 'system:node', subjects: [], ageSec: 420 * DAY }, // no subjects: nodes are authorised by the node authoriser
    { name: 'system:public-info-viewer', roleKind: 'ClusterRole', roleRef: 'system:public-info-viewer', subjects: ['Group:system:authenticated', 'Group:system:unauthenticated'], ageSec: 420 * DAY },
]

// ── Horizontal pod autoscalers ───────────────────────────────────────────────
/** The metrics that are more than one CPU percentage, by autoscaler. */
const HPA_METRICS = {
    // A percentage is read, but the target is an absolute amount.
    'image-resizer': [{ type: 'Resource', name: 'cpu', target: { type: 'AverageValue', averageValue: '250m' }, current: { averageValue: '31m', averageUtilization: 12 } }],
    // One of every kind; the first external metric has no reading yet.
    'payments-api': [
        { type: 'Resource', name: 'cpu', target: { type: 'Utilization', averageUtilization: 65 }, current: { averageValue: '155m', averageUtilization: 62 } },
        { type: 'Resource', name: 'memory', target: { type: 'AverageValue', averageValue: '1536Mi' }, current: { averageValue: '1181116006400m', averageUtilization: 55 } },
        { type: 'ContainerResource', name: 'cpu', container: 'payments-api', target: { type: 'Utilization', averageUtilization: 70 }, current: { averageValue: '182m', averageUtilization: 73 } },
        { type: 'Pods', name: 'http_requests_in_flight', target: { type: 'AverageValue', averageValue: '100' }, current: { averageValue: '41500m' } },
        { type: 'Object', name: 'requests-per-second', object: 'Ingress/payments-api', target: { type: 'Value', value: '2k' }, current: { value: '1240' } },
        {
            type: 'External', name: 'aws_sqs_approximate_number_of_messages_visible_in_the_settlement_reconciliation_queue',
            selector: { matchLabels: { queue: 'settlement-reconciliation-dead-letter' }, matchExpressions: [{ key: 'region', operator: 'In', values: ['ap-southeast-1', 'ap-southeast-2'] }] },
            target: { type: 'AverageValue', averageValue: '30' },
        },
    ],
}
const HPA_BEHAVIOR = {
    'payments-api': {
        scaleUp: { stabilizationWindowSeconds: 0, selectPolicy: 'Max', policies: [{ type: 'Percent', value: 100, periodSeconds: 15 }, { type: 'Pods', value: 4, periodSeconds: 15 }] },
        scaleDown: { stabilizationWindowSeconds: 600, selectPolicy: 'Min', policies: [{ type: 'Pods', value: 1, periodSeconds: 60 }] },
    },
    'fraud-scoring': { scaleDown: { selectPolicy: 'Disabled' } },
}
/** Metrics, conditions and behavior that agree with the numbers of the row. */
function hpaDetails(name, utilization, min, max, current, desired) {
    const [reading, target] = utilization.split('/').map((part) => parseInt(part, 10))
    const hasReading = Number.isFinite(reading)
    const metrics = HPA_METRICS[name] ?? [{
        type: 'Resource', name: 'cpu', target: { type: 'Utilization', averageUtilization: target || 80 },
        ...(hasReading ? { current: { averageValue: reading === 0 ? '0' : `${reading * 2}m`, averageUtilization: reading } } : {}),
    }]
    const condition = (type, ok, reason, message) => ({ type, status: ok ? 'True' : 'False', reason, message })
    const conditions = [condition('AbleToScale', true, 'ReadyForNewScale', 'recommended size matches current size')]
    if (current === 0) {
        conditions.push(condition('ScalingActive', false, 'ScalingDisabled', 'scaling is disabled since the replica count of the target is zero'))
    } else if (!hasReading) {
        conditions.push(condition('ScalingActive', false, 'FailedGetResourceMetric', 'the HPA was unable to compute the replica count: failed to get cpu utilization: unable to get metrics for resource cpu: no metrics returned from resource metrics API'))
    } else {
        conditions.push(condition('ScalingActive', true, 'ValidMetricFound', 'the HPA was able to successfully calculate a replica count from cpu resource utilization (percentage of request)'))
        conditions.push(desired >= max
            ? condition('ScalingLimited', true, 'TooManyReplicas', 'the desired replica count is more than the maximum replica count')
            : desired <= min
                ? condition('ScalingLimited', true, 'TooFewReplicas', 'the desired replica count is less than the minimum replica count')
                : condition('ScalingLimited', false, 'DesiredWithinRange', 'the desired count is within the acceptable range'))
    }
    return { metrics, conditions, ...opt('behavior', HPA_BEHAVIOR[name]) }
}
const lowerFirst = (text) => text[0].toLowerCase() + text.slice(1)
/** A metric as the manifest has it: target for the spec, current for the status. */
function hpaMetricManifest(m, field) {
    const source = {
        Resource: () => ({ name: m.name }),
        ContainerResource: () => ({ name: m.name, container: m.container }),
        Object: () => ({ metric: { name: m.name }, describedObject: { apiVersion: 'networking.k8s.io/v1', kind: m.object.split('/')[0], name: m.object.split('/')[1] } }),
    }[m.type]?.() ?? { metric: { name: m.name, ...opt('selector', m.selector) } }
    return { type: m.type, [lowerFirst(m.type)]: { ...source, [field]: m[field] } }
}
// [namespace, name, target kind, target name, min, max, current, desired, utilization, age]
const HPAS = [
    ['default', 'api-gateway', 'Deployment', 'api-gateway', 2, 20, 2, 6, '187% / 70%', 12 * DAY],
    ['default', 'frontend', 'Deployment', 'frontend', 2, 10, 3, 3, '45% / 80%', 12 * DAY],
    ['default', 'image-resizer', 'Deployment', 'image-resizer', 1, 5, 2, 2, '12%', 30 * DAY],
    ['default', 'legacy-billing-reconciler', 'StatefulSet', 'legacy-billing-reconciler', 1, 1, 1, 1, '-', 420 * DAY],
    ['default', 'maintenance-page', 'Deployment', 'maintenance-page', 1, 3, 0, 0, '-', 200 * DAY],
    ['load-test', 'loadgen-shard-000', 'Deployment', 'loadgen-shard-000', 8, 400, 8, 400, '9413% / 50%', 19 * HOUR],
    ['observability', 'opentelemetry-collector', 'Deployment', 'opentelemetry-collector', 2, 12, 2, 2, '38% / 75%', 12 * DAY],
    ['payments', 'fraud-scoring', 'Deployment', 'fraud-scoring', 4, 16, 4, 9, '143% / 60%', 12 * DAY],
    ['payments', 'ledger', 'Deployment', 'ledger', 3, 9, 3, 3, '0% / 70%', 97 * DAY],
    ['payments', 'payments-api', 'Deployment', 'payments-api', 6, 60, 6, 6, '62% / 65%', 97 * DAY],
    [LONG_NS, 'internal-developer-portal-backstage', 'Deployment', 'internal-developer-portal-backstage', 2, 4, 2, 2, '21% / 80%', 60 * DAY],
    [LONG_NS, 'shared-infrastructure-terraform-state-locking-and-drift-detection-controller', 'Deployment', 'shared-infrastructure-terraform-state-locking-and-drift-detection-controller', 1, 2, 1, 1, '-', 97 * DAY],
].map(([namespace, name, targetKind, targetRef, minReplicas, maxReplicas, currentReplicas, desiredReplicas, utilization, ageSec]) =>
    ({ namespace, name, targetKind, targetRef, minReplicas, maxReplicas, currentReplicas, desiredReplicas, utilization, ageSec, ...hpaDetails(name, utilization, minReplicas, maxReplicas, currentReplicas, desiredReplicas) }))

for (const list of [SERVICES, INGRESSES, NETWORK_POLICIES, PVCS, SERVICE_ACCOUNTS, ROLES, ROLE_BINDINGS]) list.sort(byNamespaceThenName)

// ════════════════════════════════════════════════════════════════════════════
// 5. Fixtures: ConfigMaps, Secrets, Helm, custom resources, quotas
// ════════════════════════════════════════════════════════════════════════════

/** Every credential-like value in this file is a placeholder like these. Nothing here is real. */
const FAKE = 'not-a-real-secret'
const FAKE_USER = 'not-a-real-user'
const FAKE_CERT = '-----BEGIN CERTIFICATE-----\nbm90LWEtcmVhbC1jZXJ0aWZpY2F0ZQ==\n-----END CERTIFICATE-----\n'
const lines = (...rows) => `${rows.join('\n')}\n`

const CONFIG_MAPS = []
/** binarySizes: the binary keys and the size of each value in bytes. The API never sends their content. */
const configMap = (namespace, name, data, age = 30 * DAY, binarySizes = {}) => CONFIG_MAPS.push({ namespace, name, data, binarySizes, ageSec: age })

for (const namespace of NAMESPACES.filter((n) => n !== 'empty-namespace')) {
    configMap(namespace, 'kube-root-ca.crt', { 'ca.crt': FAKE_CERT }, NAMESPACE_AGE[namespace] ?? 97 * DAY)
}
configMap('default', 'frontend-config', {
    API_BASE_URL: 'https://api.example.com',
    FEATURE_NEW_CHECKOUT: 'true',
    LOG_LEVEL: 'info',
    PUBLIC_ASSET_URL: 'https://img.example.org/assets/storefront/2.14.3/',
    SENTRY_DSN: '',
}, 12 * DAY)
configMap('default', 'api-gateway-routes', {
    'routes.yaml': lines(
        'routes:',
        '  - match: { prefix: /api/v2/checkout }',
        '    cluster: checkout-worker',
        '    timeout: 15s',
        '    retries: { attempts: 3, perTryTimeout: 4s, retryOn: "5xx,reset,connect-failure" }',
        '  - match: { prefix: /api/v2/images }',
        '    cluster: image-resizer',
        '  - match: { prefix: / }',
        '    cluster: frontend',
    ),
    'envoy.yaml': lines(
        'static_resources:',
        '  listeners:',
        ...Array.from({ length: 24 }, (_, i) => `    - { name: listener_${i}, address: { socket_address: { address: 0.0.0.0, port_value: ${8080 + i} } } }`),
        'admin:',
        '  address: { socket_address: { address: 127.0.0.1, port_value: 9901 } }',
    ),
}, 12 * DAY)
configMap('default', 'feature-flags', {
    'flags.json': `${JSON.stringify({ newCheckout: { enabled: true, rollout: 0.25 }, recommendations: { enabled: false }, darkMode: { enabled: true, allowList: ['alice@example.com', 'bob@example.com'] } }, null, 2)}\n`,
}, 3 * MIN)
configMap('default', 'log-shipper-config', {
    'vector.toml': lines('[sources.kubernetes]', 'type = "kubernetes_logs"', '', '[sinks.loki]', 'type = "loki"', 'inputs = ["kubernetes"]', 'endpoint = "http://loki.observability.svc:3100"', 'labels.namespace = "{{ kubernetes.pod_namespace }}"'),
})
configMap('default', 'empty-config', {}, 200 * DAY) // no data at all: the detail response omits "data"
configMap('default', 'brand-assets', {}, 45 * DAY, { 'favicon.ico': 15086, 'logo@2x.png': 48213, 'spacer.gif': 1 }) // binary values only
configMap('default', 'java-truststore', { 'truststore.properties': lines('type=PKCS12', 'path=/etc/ssl/truststore.p12') }, 45 * DAY, { 'truststore.p12': 162340 })
// Twelve keys, non-Latin text, and one line that is 4,000 characters long.
configMap('default', 'locale-strings', {
    ...Object.fromEntries(
        [['ar', 'إتمام الشراء'], ['de', 'Zur Kasse gehen'], ['en', 'Proceed to checkout'], ['es', 'Finalizar compra'], ['fr', 'Passer la commande'], ['hi', 'चेकआउट करें'],
            ['ja', 'ご購入手続きへ'], ['ko', '결제하기'], ['my', 'ငွေရှင်းရန်'], ['th', 'ชำระเงิน'], ['zh', '去结算']]
            .map(([locale, text]) => [`messages.${locale}.json`, `${JSON.stringify({ 'checkout.cta': text, 'checkout.locale': locale })}\n`]),
    ),
    'supported-postal-code-patterns.min.txt': Array.from({ length: 250 }, (_, i) => `^[A-Z]{2}${pad(i, 3)}\\d{4}$`).join('|').slice(0, 4000),
}, 45 * DAY)
configMap('kube-system', 'coredns', {
    Corefile: lines('.:53 {', '    errors', '    health {', '       lameduck 5s', '    }', '    ready', '    kubernetes cluster.local in-addr.arpa ip6.arpa {', '       pods insecure', '       fallthrough in-addr.arpa ip6.arpa', '       ttl 30', '    }', '    prometheus :9153', '    forward . /etc/resolv.conf', '    cache 30', '    loop', '    reload', '    loadbalance', '}'),
}, 420 * DAY)
configMap('kube-system', 'aws-auth', {
    mapRoles: lines(
        '- groups:', '  - system:bootstrappers', '  - system:nodes',
        '  rolearn: arn:aws:iam::111122223333:role/platform-production-node-instance-role',
        '  username: system:node:{{EC2PrivateDNSName}}',
        '- groups:', '  - system:masters',
        '  rolearn: arn:aws:iam::111122223333:role/AWSReservedSSO_AdministratorAccess_0123456789abcdef',
        '  username: admin:{{SessionName}}',
    ),
    mapUsers: '[]\n',
}, 420 * DAY)
configMap('kube-system', 'kube-proxy-config', {
    config: lines('apiVersion: kubeproxy.config.k8s.io/v1alpha1', 'kind: KubeProxyConfiguration', 'bindAddress: 0.0.0.0', 'clusterCIDR: 10.123.0.0/16', 'mode: "iptables"', 'conntrack:', '  maxPerCore: 32768', '  min: 131072'),
}, 420 * DAY)
configMap('kube-system', 'extension-apiserver-authentication', {
    'client-ca-file': FAKE_CERT,
    'requestheader-allowed-names': '["front-proxy-client"]',
    'requestheader-client-ca-file': FAKE_CERT,
    'requestheader-extra-headers-prefix': '["X-Remote-Extra-"]',
    'requestheader-group-headers': '["X-Remote-Group"]',
    'requestheader-username-headers': '["X-Remote-User"]',
}, 420 * DAY)
configMap('observability', 'grafana', {
    'grafana.ini': lines('[analytics]', 'check_for_updates = false', '[server]', 'domain = grafana.example.com', 'root_url = https://grafana.example.com', '[auth.generic_oauth]', 'enabled = true', 'client_id = grafana', 'auth_url = https://sso.example.com/oauth2/authorize', 'token_url = https://sso.example.com/oauth2/token'),
}, 60 * DAY)
// A large value: a dashboard of about 12 kB.
configMap('observability', 'grafana-dashboards-default', {
    'cluster-overview.json': `${JSON.stringify({
        title: 'Cluster overview', uid: 'cluster-overview', schemaVersion: 39, refresh: '30s',
        panels: Array.from({ length: 36 }, (_, i) => ({
            id: i + 1, type: i % 3 === 0 ? 'stat' : 'timeseries', title: `Panel ${i + 1}`, gridPos: { h: 8, w: 12, x: (i % 2) * 12, y: Math.floor(i / 2) * 8 },
            targets: [{ refId: 'A', expr: `sum(rate(container_cpu_usage_seconds_total{namespace=~"$namespace",container!=""}[5m])) by (pod) > ${i}` }],
        })),
    }, null, 2)}\n`,
    'payments-slo.json': `${JSON.stringify({ title: 'Payments SLO', uid: 'payments-slo', panels: [] })}\n`,
}, 60 * DAY)
configMap('observability', 'loki', { 'config.yaml': lines('auth_enabled: false', 'server:', '  http_listen_port: 3100', 'limits_config:', '  retention_period: 744h', 'schema_config:', '  configs:', '    - from: "2024-04-01"', '      store: tsdb', '      object_store: s3', '      schema: v13') }, 12 * DAY)
configMap('observability', 'opentelemetry-collector', { relay: lines('receivers:', '  otlp:', '    protocols:', '      grpc: { endpoint: 0.0.0.0:4317 }', '      http: { endpoint: 0.0.0.0:4318 }', 'exporters:', '  otlphttp: { endpoint: https://otlp.example.com }', 'service:', '  pipelines:', '    traces: { receivers: [otlp], exporters: [otlphttp] }') }, 12 * DAY)
configMap('observability', 'fluent-bit', {
    'custom_parsers.conf': lines('[PARSER]', '    Name docker_no_time', '    Format json', '    Time_Keep Off'),
    'fluent-bit.conf': lines('[SERVICE]', '    Daemon Off', '    Flush 1', '    Log_Level info', '[INPUT]', '    Name tail', '    Path /var/log/containers/*.log', '[OUTPUT]', '    Name loki', '    Host loki.observability.svc'),
}, 60 * DAY)
// Fourteen keys with long names.
configMap('observability', 'prometheus-kube-prometheus-stack-prometheus-rulefiles-0', Object.fromEntries(
    ['alertmanager.rules', 'config-reloaders', 'etcd', 'general.rules', 'k8s.rules.container-cpu-usage-seconds-total', 'k8s.rules.container-memory-working-set-bytes', 'kube-apiserver-availability.rules', 'kube-apiserver-burnrate.rules', 'kube-prometheus-node-recording.rules', 'kube-state-metrics', 'kubernetes-apps', 'kubernetes-storage', 'node-exporter.rules', 'prometheus-operator']
        .map((group) => [`observability-kube-prometheus-stack-${group}-${uuid(`rules:${group}`)}.yaml`, lines('groups:', `- name: ${group}`, '  rules:', '  - alert: ExampleAlert', '    expr: up == 0', '    for: 10m', '    labels:', '      severity: warning')]),
), 60 * DAY)
configMap('payments', 'payments-api-config', {
    'application.yaml': lines('server:', '  port: 8443', 'payments:', '  provider-base-url: https://provider.example.org/v3', '  idempotency-window: 24h', '  supported-currencies: [SGD, USD, EUR, JPY, MMK, THB]'),
    LOG_FORMAT: 'json',
}, 97 * DAY)
configMap('payments', 'fraud-model-config', { 'thresholds.json': `${JSON.stringify({ block: 0.92, review: 0.71, modelVersion: '2026-11-30' }, null, 2)}\n` }, 12 * DAY)
configMap('ingress-nginx', 'ingress-nginx-controller', { 'allow-snippet-annotations': 'false', 'proxy-body-size': '64m', 'use-forwarded-headers': 'true', 'worker-shutdown-timeout': '240s' }, 97 * DAY)
configMap(LONG_NS, 'backstage-app-config', { 'app-config.production.yaml': lines('app:', '  baseUrl: https://backstage.example.com', 'backend:', '  baseUrl: https://backstage.example.com', '  database:', '    client: pg', 'techdocs:', '  builder: external') }, 60 * DAY)
configMap(LONG_NS, 'vault-config', { 'extraconfig-from-values.hcl': lines('ui = true', 'listener "tcp" {', '  address = "[::]:8200"', '  cluster_address = "[::]:8201"', '}', 'storage "raft" {', '  path = "/vault/data"', '}', 'service_registration "kubernetes" {}') }, 97 * DAY)
configMap('load-test', 'loadgen-profile', { 'profile.json': `${JSON.stringify({ targetRps: 25000, rampUp: '10m', hold: '6h', scenario: 'checkout-peak' }, null, 2)}\n` }, 19 * HOUR) // used by 1,500 pods

const SECRETS = []
/** A value that is not UTF-8. The bytes mean nothing. */
const FAKE_BINARY = Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37 + 0x80) & 0xff))
const secret = (namespace, name, type, data, age = 30 * DAY) => SECRETS.push({ namespace, name, type, data, ageSec: age })
const fakes = (...keys) => Object.fromEntries(keys.map((key) => [key, FAKE]))
const TLS_DATA = { 'tls.crt': FAKE_CERT, 'tls.key': 'not-a-real-private-key' }
const DOCKER_CONFIG = JSON.stringify({ auths: { 'registry.example.com': { username: FAKE_USER, password: FAKE, auth: 'bm90LWEtcmVhbC1zZWNyZXQ=' } } })
const HELM_PAYLOAD = 'not-a-real-helm-release-payload/'.repeat(64) // one 2 kB value without a line break

secret('default', 'frontend-tls', 'kubernetes.io/tls', TLS_DATA, 12 * DAY)
secret('default', 'storefront-tls', 'kubernetes.io/tls', TLS_DATA, 12 * DAY) // used by an ingress only
secret('default', 'registry-credentials', 'kubernetes.io/dockerconfigjson', { '.dockerconfigjson': DOCKER_CONFIG }, 200 * DAY)
secret('default', 'api-gateway-secrets', 'Opaque', fakes('JWT_SIGNING_KEY', 'OAUTH_CLIENT_SECRET', 'SESSION_ENCRYPTION_KEY', 'UPSTREAM_API_TOKEN'), 12 * DAY)
secret('default', 'db-credentials', 'Opaque', {
    'connection-string': `postgresql://${FAKE_USER}:${FAKE}@storefront-db.internal.example.com:5432/storefront?sslmode=verify-full`,
    database: 'storefront', host: 'storefront-db.internal.example.com', password: FAKE, port: '5432', username: FAKE_USER,
}, 200 * DAY)
secret('default', 'empty-secret', 'Opaque', {}, 200 * DAY)
secret('default', 'kafka-client-keystore', 'Opaque', { 'keystore.p12': FAKE_BINARY, 'keystore.password': FAKE }, 60 * DAY) // one binary value
secret('default', 'basic-auth-admin', 'kubernetes.io/basic-auth', { password: FAKE, username: FAKE_USER }, 45 * DAY)
secret('default', 'legacy-jenkins-agent-token-x7k2p', 'kubernetes.io/service-account-token', { 'ca.crt': FAKE_CERT, namespace: 'default', token: 'not-a-real-token' }, 420 * DAY)
secret('default', 'sh.helm.release.v1.frontend.v14', 'helm.sh/release.v1', { release: HELM_PAYLOAD }, 12 * DAY)
secret('default', 'third-party-integrations', 'Opaque', fakes(
    'ANALYTICS_WRITE_KEY', 'CDN_PURGE_TOKEN', 'CRM_API_KEY', 'EMAIL_PROVIDER_API_KEY', 'ERROR_TRACKING_DSN', 'FEATURE_FLAG_SDK_KEY', 'GEOCODING_API_KEY', 'IDENTITY_PROVIDER_CLIENT_SECRET',
    'MAPS_API_KEY', 'OBJECT_STORAGE_SECRET_ACCESS_KEY', 'PAYMENT_PROVIDER_WEBHOOK_SIGNING_SECRET', 'PUSH_NOTIFICATION_PRIVATE_KEY', 'SEARCH_ADMIN_API_KEY', 'SMS_PROVIDER_AUTH_TOKEN', 'TAX_SERVICE_LICENCE_KEY', 'TRANSLATION_SERVICE_API_KEY',
), 97 * DAY)
secret('kube-system', 'aws-load-balancer-tls', 'kubernetes.io/tls', { 'ca.crt': FAKE_CERT, ...TLS_DATA }, 60 * DAY)
secret('observability', 'grafana-admin-credentials', 'Opaque', { 'admin-password': FAKE, 'admin-user': FAKE_USER }, 60 * DAY)
secret('observability', 'alertmanager-kube-prometheus-stack-alertmanager', 'Opaque', fakes('alertmanager.yaml'), 60 * DAY)
secret('observability', 'prometheus-kube-prometheus-stack-prometheus', 'Opaque', fakes('prometheus.yaml.gz'), 60 * DAY)
secret('observability', 'sh.helm.release.v1.kube-prometheus-stack.v23', 'helm.sh/release.v1', { release: HELM_PAYLOAD }, 2 * DAY)
secret('payments', 'payments-api-secrets', 'Opaque', fakes('CARD_TOKENISATION_KEY', 'HMAC_SIGNING_SECRET', 'PROVIDER_API_KEY', 'PROVIDER_WEBHOOK_SECRET', 'SETTLEMENT_SFTP_PASSWORD', 'THREE_DS_PRIVATE_KEY'), 97 * DAY)
secret('payments', 'payments-db-credentials', 'Opaque', { password: FAKE, 'replication-password': FAKE, username: FAKE_USER }, 97 * DAY)
secret('payments', 'payments-tls', 'kubernetes.io/tls', TLS_DATA, 34 * DAY)
secret('payments', 'registry-credentials', 'kubernetes.io/dockerconfigjson', { '.dockerconfigjson': DOCKER_CONFIG }, 97 * DAY)
secret('ingress-nginx', 'ingress-nginx-admission', 'Opaque', { ca: FAKE_CERT, cert: FAKE_CERT, key: 'not-a-real-private-key' }, 97 * DAY)
secret(LONG_NS, 'backstage-github-app-credentials', 'Opaque', fakes('GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_WEBHOOK_SECRET'), 60 * DAY)
secret(LONG_NS, 'vault-unseal-keys-for-disaster-recovery-do-not-rotate-without-platform-approval', 'Opaque', fakes('recovery-key-1', 'recovery-key-2', 'recovery-key-3', 'recovery-key-4', 'recovery-key-5'), 97 * DAY)

for (const list of [CONFIG_MAPS, SECRETS]) list.sort(byNamespaceThenName)

// ── Helm ─────────────────────────────────────────────────────────────────────
const HELM_DESCRIPTIONS = {
    'failed': (r) => (r.revision === 1 ? `Release "${r.name}" failed: context deadline exceeded` : `Upgrade "${r.name}" failed: timed out waiting for the condition`),
    'pending-install': () => 'Initial install underway',
    'pending-upgrade': () => 'Preparing upgrade',
    'pending-rollback': (r) => `Rollback to ${Math.max(1, r.revision - 2)}`,
    'uninstalling': () => 'Deletion in progress (or silently failed)',
    'unknown': () => '',
}
const HELM_RELEASES = []
/** values null means the release was installed without user-supplied values. */
function helmRelease(namespace, name, chart, chartVersion, appVersion, status, revision, updatedSec, values = null, notes = '') {
    HELM_RELEASES.push({ namespace, name, chart, chartVersion, appVersion, status, revision, updatedSec, values, notes })
}
const PROMETHEUS_NOTES = lines(
    'kube-prometheus-stack has been installed. Check its status by running:',
    '  kubectl --namespace observability get pods -l "release=kube-prometheus-stack"',
    '',
    'Visit https://grafana.example.com to open Grafana. The admin password is stored in the secret grafana-admin-credentials.',
    '',
    ...Array.from({ length: 30 }, (_, i) => `NOTE ${pad(i + 1)}: the ${['Alertmanager', 'Prometheus', 'Grafana'][i % 3]} custom resource definitions are not upgraded by Helm; apply them by hand before upgrading the chart.`),
)
helmRelease('default', 'frontend', 'frontend', '2.14.3', '2.14.3', 'deployed', 14, 3 * MIN, { replicaCount: 3, image: { repository: image('storefront/frontend'), tag: '2.14.3' }, ingress: { enabled: true, hosts: ['shop.example.com', 'www.shop.example.com'] }, resources: { requests: { cpu: '250m', memory: '256Mi' } } }, 'Storefront is available at https://shop.example.com\n')
helmRelease('default', 'api-gateway', 'api-gateway', '4.2.0', 'v4.2.0', 'failed', 7, 12 * DAY, { replicaCount: 2, envoy: { enabled: true, adminPort: 9901 }, autoscaling: { minReplicas: 2, maxReplicas: 20, targetCPUUtilizationPercentage: 70 } })
helmRelease('default', 'checkout-worker', 'generic-worker', '1.9.0', '6.0.0-rc.1', 'pending-upgrade', 3, 7 * HOUR, { image: { digest: DIGEST_IMAGE.split('@')[1] } })
helmRelease('default', 'maintenance-page', 'nginx', '18.1.4', '1.27.0', 'deployed', 1, 200 * DAY) // no user values: "values" is null
helmRelease('default', 'legacy-billing', 'legacy-billing-reconciler', '0.4.0', '1.0.4', 'uninstalling', 2, 2 * HOUR, { persistence: { size: '500Gi', storageClass: 'io2' } })
helmRelease('kube-system', 'aws-load-balancer-controller', 'aws-load-balancer-controller', '1.8.1', 'v2.8.1', 'deployed', 5, 60 * DAY, { clusterName: 'platform-production-shared-services-01', region: 'ap-southeast-1', replicaCount: 2 })
helmRelease('kube-system', 'cluster-autoscaler', 'cluster-autoscaler', '9.37.0', '1.29.3', 'deployed', 9, 97 * DAY, { autoDiscovery: { clusterName: 'platform-production-shared-services-01' }, awsRegion: 'ap-southeast-1' })
helmRelease('kube-system', 'metrics-server', 'metrics-server', '3.12.1', '0.7.1', 'deployed', 2, 97 * DAY)
helmRelease('observability', 'kube-prometheus-stack', 'kube-prometheus-stack', '60.3.0', 'v0.75.0', 'deployed', 23, 2 * DAY, {
    alertmanager: { alertmanagerSpec: { replicas: 3, storage: { volumeClaimTemplate: { spec: { resources: { requests: { storage: '10Gi' } } } } } } },
    grafana: { enabled: true, ingress: { enabled: true, hosts: ['grafana.example.com'] }, admin: { existingSecret: 'grafana-admin-credentials' } },
    prometheus: { prometheusSpec: { replicas: 2, retention: '30d', externalLabels: { cluster: 'platform-production-shared-services-01', region: 'ap-southeast-1' } } },
}, PROMETHEUS_NOTES)
helmRelease('observability', 'loki', 'loki', '6.6.4', '3.0.0', 'pending-install', 1, 40, { deploymentMode: 'SingleBinary', singleBinary: { replicas: 3 } })
helmRelease('observability', 'opentelemetry-collector', 'opentelemetry-collector', '0.95.0', '0.103.0', 'pending-rollback', 6, 12 * MIN, { mode: 'deployment', replicaCount: 2 })
helmRelease('observability', 'tempo', 'tempo-distributed', '1.10.1', '2.5.0', 'failed', 1, 12 * DAY, { queryFrontend: { replicas: 0 } })
helmRelease('payments', 'payments-api', 'payments-api', '2024.12.2', '2024.12.2', 'deployed', 41, 3 * DAY, { replicaCount: 6, podDisruptionBudget: { minAvailable: 4 }, priorityClassName: 'payments-critical' }, 'payments-api 2024.12.2 is live at https://pay.example.com\n')
helmRelease('payments', 'payments-postgres', 'postgresql-ha', '14.2.7', '16.3.0', 'deployed', 4, 97 * DAY, { postgresql: { replicaCount: 3 }, persistence: { size: '200Gi', storageClass: 'io2' } })
helmRelease('payments', 'payments-redis', 'redis', '19.5.5', '7.2.5', 'pending-upgrade', 8, 2 * DAY, { architecture: 'replication', replica: { replicaCount: 3 } })
helmRelease('payments', 'fraud-scoring', 'fraud-scoring', '1.17.0', '1.17.0-gpu', 'failed', 12, 7 * HOUR, { resources: { limits: { 'example.com/gpu': 1 } } })
helmRelease('ingress-nginx', 'ingress-nginx', 'ingress-nginx', '4.10.1', '1.10.1', 'deployed', 6, 97 * DAY, { controller: { replicaCount: 2, service: { type: 'LoadBalancer' }, config: { 'use-forwarded-headers': 'true' } } })
helmRelease(LONG_NS, 'internal-developer-portal-backstage-with-techdocs-and-software-catalog', 'backstage', '1.9.5', '1.28.4', 'deployed', 17, 12 * DAY, { backstage: { image: { tag: '1.28.4' }, extraEnvVarsSecrets: ['backstage-github-app-credentials'] } })
helmRelease(LONG_NS, 'vault', 'vault', '0.28.0', '1.17.1', 'deployed', 3, 97 * DAY, { server: { ha: { enabled: true, replicas: 3, raft: { enabled: true } } } })
helmRelease(LONG_NS, 'crossplane', 'crossplane', '1.16.0', '1.16.0', 'unknown', 2, 7 * HOUR)
helmRelease('load-test', 'loadgen', 'loadgen', '3.2.0', '3.2.0', 'deployed', 2, 19 * HOUR, { shards: 120, targetRps: 25000 })
HELM_RELEASES.sort(byNamespaceThenName)

/** Every revision of a release, oldest first. A failed or pending upgrade leaves the previous revision deployed. */
function helmHistory(r) {
    const unfinished = r.status !== 'deployed'
    return Array.from({ length: r.revision }, (_, i) => {
        const revision = i + 1
        const latest = revision === r.revision
        const status = latest ? r.status : unfinished && revision === r.revision - 1 ? 'deployed' : 'superseded'
        const description = latest && HELM_DESCRIPTIONS[r.status] ? HELM_DESCRIPTIONS[r.status](r) : revision === 1 ? 'Install complete' : 'Upgrade complete'
        return {
            revision,
            updated: localStamp(at(r.updatedSec + (r.revision - revision) * 6 * DAY)),
            status,
            chart: `${r.chart}-${r.chartVersion}`,
            appVersion: r.appVersion,
            description,
        }
    })
}

const helmManifest = (r) => lines(
    '---',
    `# Source: ${r.chart}/templates/serviceaccount.yaml`,
    'apiVersion: v1', 'kind: ServiceAccount', 'metadata:', `  name: ${r.name}`, `  namespace: ${r.namespace}`,
    '---',
    `# Source: ${r.chart}/templates/deployment.yaml`,
    'apiVersion: apps/v1', 'kind: Deployment', 'metadata:', `  name: ${r.name}`, `  namespace: ${r.namespace}`, '  labels:',
    `    helm.sh/chart: ${r.chart}-${r.chartVersion}`, `    app.kubernetes.io/version: "${r.appVersion}"`, '    app.kubernetes.io/managed-by: Helm',
)

// ── Custom resource definitions and their objects ────────────────────────────
const READY_STATUS = '.status.conditions[?(@.type=="Ready")].status'
const READY_MESSAGE = '.status.conditions[?(@.type=="Ready")].message'
const column = (name, jsonPath, type = 'string', extra = {}) => ({ name, type, jsonPath, ...extra })
const readyCondition = (ready, message) => [{ type: 'Ready', status: ready ? 'True' : 'False', reason: ready ? 'Ready' : 'Failed', message, lastTransitionTime: rfc3339(at(7 * HOUR)) }]

/** One custom object: [namespace ('' when cluster-scoped), name, age in seconds, spec, status]. */
function customResource(group, version, kind, plural, namespaced, columns, objects) {
    return {
        group, version, kind, name: plural, namespaced, columns,
        items: objects.map(([namespace, name, ageSec, spec, status]) => ({
            apiVersion: `${group}/${version}`,
            kind,
            metadata: {
                creationTimestamp: rfc3339(at(ageSec)),
                generation: 1 + (name.length % 4),
                name,
                ...(namespaced ? { namespace } : {}),
                resourceVersion: String(100000 + name.length * 7919),
                uid: uuid(`${plural}.${group}:${namespace}/${name}`),
            },
            ...(spec ? { spec } : {}),
            ...(status ? { status } : {}),
        })),
    }
}
const certificate = (namespace, name, ageSec, hosts, ready, message) =>
    [namespace, name, ageSec, { secretName: `${name}-tls`, dnsNames: hosts, issuerRef: { kind: 'ClusterIssuer', name: 'letsencrypt-production' } },
        ready === null ? null : { conditions: readyCondition(ready, message), notAfter: rfc3339(at(-60 * DAY)) }]

const CUSTOM_RESOURCES = [
    customResource('argoproj.io', 'v1alpha1', 'Application', 'applications', true, [
        column('Sync Status', '.status.sync.status'), column('Health Status', '.status.health.status'), column('Revision', '.status.sync.revision', 'string', { priority: 10 }),
    ], [
        ['default', 'storefront', 12 * DAY, { project: 'default', source: { repoURL: 'https://git.example.com/storefront/deploy.git', path: 'overlays/production' } }, { sync: { status: 'Synced', revision: md5('storefront') }, health: { status: 'Healthy' } }],
        ['payments', 'payments-platform', 97 * DAY, { project: 'payments' }, { sync: { status: 'OutOfSync', revision: md5('payments') }, health: { status: 'Degraded' } }],
        ['observability', 'kube-prometheus-stack', 60 * DAY, { project: 'platform' }, { sync: { status: 'Unknown' }, health: { status: 'Progressing' } }],
    ]),
    customResource('argoproj.io', 'v1alpha1', 'Rollout', 'rollouts', true, [
        column('Desired', '.spec.replicas', 'integer', { description: 'Number of desired pods' }), column('Current', '.status.replicas', 'integer'),
        column('Up-to-date', '.status.updatedReplicas', 'integer'), column('Available', '.status.availableReplicas', 'integer'),
    ], [
        ['payments', 'payments-api-canary', 3 * DAY, { replicas: 6, strategy: { canary: { steps: [{ setWeight: 10 }, { pause: { duration: '10m' } }, { setWeight: 50 }] } } }, { replicas: 7, updatedReplicas: 1, availableReplicas: 6, phase: 'Paused' }],
    ]),
    customResource('cert-manager.io', 'v1', 'Certificate', 'certificates', true, [
        column('Ready', READY_STATUS), column('Secret', '.spec.secretName'), column('Issuer', '.spec.issuerRef.name', 'string', { priority: 1 }),
        column('Status', READY_MESSAGE, 'string', { priority: 1 }), column('Age', '.metadata.creationTimestamp', 'date', { description: 'CreationTimestamp is a timestamp representing the server time when this object was created.' }),
    ], [
        certificate('default', 'frontend', 12 * DAY, ['shop.example.com', 'www.shop.example.com'], true, 'Certificate is up to date and has not expired'),
        certificate('default', 'api-gateway', 12 * DAY, ['api.example.com'], false, 'Issuing certificate as Secret does not exist'),
        certificate('default', 'image-cdn', 5, ['img.example.org'], null),
        certificate('observability', 'grafana', 60 * DAY, ['grafana.example.com'], true, 'Certificate is up to date and has not expired'),
        certificate('payments', 'payments', 34 * DAY, ['pay.example.com', 'payments.example.org', 'webhooks.pay.example.com'], true, 'Certificate is up to date and has not expired'),
        certificate(LONG_NS, 'developer-portal-wildcard-preview-environments', 60 * DAY, ['*.preview.example.com'], false, 'The certificate request has failed to complete and will be retried: Failed to wait for order resource "developer-portal-wildcard-preview-environments-1-2749513768" to become ready: order is in "errored" state: Failed to create Order: 429 urn:ietf:params:acme:error:rateLimited: Error creating new order :: too many certificates already issued for "example.com"'),
    ]),
    customResource('cert-manager.io', 'v1', 'ClusterIssuer', 'clusterissuers', false, [column('Ready', READY_STATUS), column('Status', READY_MESSAGE, 'string', { priority: 1 })], [
        ['', 'letsencrypt-production', 420 * DAY, { acme: { server: 'https://acme.example.org/directory', email: 'platform@example.com' } }, { conditions: readyCondition(true, 'The ACME account was registered with the ACME server') }],
        ['', 'letsencrypt-staging', 420 * DAY, { acme: { server: 'https://acme-staging.example.org/directory', email: 'platform@example.com' } }, { conditions: readyCondition(false, 'Failed to register ACME account: 503 Service Unavailable') }],
        ['', 'internal-ca', 97 * DAY, { ca: { secretName: 'internal-ca-key-pair' } }, null],
    ]),
    customResource('cert-manager.io', 'v1', 'Issuer', 'issuers', true, [column('Ready', READY_STATUS)], [
        ['payments', 'payments-internal-mtls', 97 * DAY, { ca: { secretName: 'payments-internal-ca' } }, { conditions: readyCondition(true, 'Signing CA verified') }],
    ]),
    customResource('empty.example.org', 'v1', 'Widget', 'widgets', true, null, []), // a definition with no objects anywhere
    customResource('external-secrets.io', 'v1beta1', 'ClusterSecretStore', 'clustersecretstores', false, [column('Status', '.status.conditions[0].reason'), column('Capabilities', '.status.capabilities'), column('Ready', '.status.conditions[0].status')], [
        ['', 'aws-secrets-manager', 97 * DAY, { provider: { aws: { service: 'SecretsManager', region: 'ap-southeast-1' } } }, { capabilities: 'ReadWrite', conditions: [{ type: 'Ready', status: 'True', reason: 'Valid' }] }],
    ]),
    customResource('external-secrets.io', 'v1beta1', 'ExternalSecret', 'externalsecrets', true, [
        column('Store', '.spec.secretStoreRef.name'), column('Refresh Interval', '.spec.refreshInterval'), column('Status', '.status.conditions[0].reason'), column('Ready', '.status.conditions[0].status'),
    ], [
        ['default', 'db-credentials', 200 * DAY, { secretStoreRef: { kind: 'ClusterSecretStore', name: 'aws-secrets-manager' }, refreshInterval: '1h' }, { conditions: [{ type: 'Ready', status: 'True', reason: 'SecretSynced' }] }],
        ['payments', 'payments-api-secrets', 97 * DAY, { secretStoreRef: { kind: 'ClusterSecretStore', name: 'aws-secrets-manager' }, refreshInterval: '15m' }, { conditions: [{ type: 'Ready', status: 'False', reason: 'SecretSyncedError' }] }],
        ['payments', 'payments-db-credentials', 97 * DAY, { secretStoreRef: { kind: 'ClusterSecretStore', name: 'aws-secrets-manager' }, refreshInterval: '15m' }, { conditions: [{ type: 'Ready', status: 'True', reason: 'SecretSynced' }] }],
    ]),
    customResource('karpenter.sh', 'v1beta1', 'NodePool', 'nodepools', false, [column('NodeClass', '.spec.template.spec.nodeClassRef.name'), column('Weight', '.spec.weight', 'integer', { priority: 1 })], [
        ['', 'general-purpose-amd64', 97 * DAY, { weight: 50, template: { spec: { nodeClassRef: { name: 'default' } } }, limits: { cpu: '2000' } }, { resources: { cpu: '192', memory: '744Gi' } }],
        ['', 'general-purpose-arm64-graviton-spot-with-on-demand-fallback', 7 * HOUR, { weight: 10, template: { spec: { nodeClassRef: { name: 'bottlerocket-arm64' } } } }, null],
    ]),
    customResource('monitoring.coreos.com', 'v1', 'Prometheus', 'prometheuses', true, [
        column('Version', '.spec.version', 'string', { description: 'The version of Prometheus' }), column('Desired', '.spec.replicas', 'integer'), column('Ready', '.status.availableReplicas', 'integer'),
        column('Reconciled', '.status.conditions[?(@.type == \'Reconciled\')].status'), column('Available', '.status.conditions[?(@.type == \'Available\')].status'), column('Paused', '.status.paused', 'boolean', { priority: 1 }),
    ], [
        ['observability', 'kube-prometheus-stack-prometheus', 60 * DAY, { version: 'v2.53.0', replicas: 2, retention: '30d' }, { availableReplicas: 2, paused: false, conditions: [{ type: 'Available', status: 'True' }, { type: 'Reconciled', status: 'True' }] }],
    ]),
    // The ServiceMonitor definition has no printer columns: Bridge falls back to Name, Namespace and Age.
    customResource('monitoring.coreos.com', 'v1', 'ServiceMonitor', 'servicemonitors', true, null, [
        ['default', 'api-gateway', 12 * DAY, { selector: { matchLabels: { app: 'api-gateway' } }, endpoints: [{ port: 'metrics', interval: '30s' }] }],
        ['observability', 'kube-prometheus-stack-grafana', 60 * DAY, { selector: { matchLabels: { 'app.kubernetes.io/name': 'grafana' } }, endpoints: [{ port: 'http-web' }] }],
        ['observability', 'kube-prometheus-stack-kube-state-metrics', 60 * DAY, { endpoints: [{ port: 'http', honorLabels: true }] }],
        ['observability', 'kube-prometheus-stack-prometheus-node-exporter', 60 * DAY, { endpoints: [{ port: 'http-metrics' }] }],
        ['payments', 'payments-api', 97 * DAY, { selector: { matchLabels: { app: 'payments-api' } }, endpoints: [{ port: 'metrics', interval: '15s' }] }],
        [LONG_NS, 'vault', 97 * DAY, { endpoints: [{ port: 'http', path: '/v1/sys/metrics', params: { format: ['prometheus'] } }] }],
    ]),
    customResource('platform.example.com', 'v1alpha1', 'SharedInfrastructureTerraformWorkspaceReconciliationPolicy', 'sharedinfrastructureterraformworkspacereconciliationpolicies', true, [
        column('Workspace', '.spec.workspace'), column('Drift', '.status.driftDetected', 'boolean'), column('Last Plan', '.status.lastPlanTime', 'date'), column('Resources', '.status.managedResources', 'integer'),
    ], [
        [LONG_NS, 'shared-network-hub-ap-southeast-1-transit-gateway-attachments-and-route-tables', 97 * DAY, { workspace: 'network-hub/ap-southeast-1/transit-gateway' }, { driftDetected: true, lastPlanTime: rfc3339(at(14 * HOUR)), managedResources: 1284 }],
        [LONG_NS, 'identity-centre-permission-sets', 60 * DAY, { workspace: 'identity/permission-sets' }, { driftDetected: false, lastPlanTime: rfc3339(at(14 * HOUR)), managedResources: 0 }],
        [LONG_NS, 'never-planned', 3 * MIN, { workspace: 'sandbox/new' }, null],
    ]),
]

// ── Resource quotas ──────────────────────────────────────────────────────────
// Each limit is [used, hard]: CPU in millicores, memory and storage in MiB, everything else as a number.
// used is null while the cluster has not counted the usage yet.
const GI = 1024
const RESOURCE_QUOTAS = [
    { namespace: 'default', name: 'default-quota', limits: { cpu: [4250, 20000], memory: [18944, 65536], pods: [32, 50] } },
    {
        namespace: 'payments', name: 'compute-quota',
        limits: { 'requests.cpu': [31500, 40000], 'limits.cpu': [58000, 80000], 'requests.memory': [119808, 131072], 'limits.memory': [150 * GI, 256 * GI], pods: [24, 100] },
    },
    {
        namespace: 'payments', name: 'object-counts', // a limit of 0 allows none
        limits: { 'count/cronjobs.batch': [4, 10], 'count/deployments.apps': [7, 30], configmaps: [2, 40], secrets: [38, 40], 'services.loadbalancers': [0, 0], 'services.nodeports': [0, 0] },
    },
    { namespace: 'load-test', name: 'load-test-quota', limits: { cpu: [200000, 200000], memory: [522240, 524288], pods: [1500, 1500] } },
    { namespace: LONG_NS, name: 'team-platform-engineering-shared-infrastructure-staging-compute-and-object-count-quota', limits: { cpu: [1900, 8000], memory: [6144, 32768], pods: [7, 40] } },
    {
        namespace: LONG_NS, name: 'storage-only',
        limits: {
            'requests.storage': [1310 * GI, 2048 * GI], persistentvolumeclaims: [11, 20], 'limits.ephemeral-storage': [512, 20 * GI],
            'gp3.storageclass.storage.k8s.io/requests.storage': [810 * GI, 1024 * GI],
            'shared-infrastructure-replicated-encrypted-io2.storageclass.storage.k8s.io/requests.storage': [500 * GI, 500 * GI],
            'shared-infrastructure-replicated-encrypted-io2.storageclass.storage.k8s.io/persistentvolumeclaims': [2, 5],
        },
    },
    { namespace: LONG_NS, name: 'accelerators-and-custom-resources', limits: { 'requests.nvidia.com/gpu': [1, 4], 'count/sharedinfrastructureterraformworkspacereconciliationpolicies.platform.example.com': [null, 25] } },
]
/** classifyQuotaResource from handlers/quota.go: [group, unit]. */
function classifyQuotaResource(name) {
    const storageClassKey = /class\.storage\.k8s\.io\/(.+)$/.exec(name)?.[1]
    if (storageClassKey) return ['storage', storageClassKey === 'requests.storage' ? 'bytes' : 'count']
    const resource = name.replace(/^(requests|limits)\./, '')
    if (resource === 'cpu') return ['compute', 'cpu']
    if (resource === 'memory' || resource.startsWith('hugepages-')) return ['compute', 'bytes']
    if (resource === 'ephemeral-storage' || name === 'requests.storage') return ['storage', 'bytes']
    return resource === name ? ['objects', 'count'] : ['compute', 'count'] // requests.<vendor>/<device>
}
/** Kubernetes quantity strings: whole cores as "20", otherwise millicores; memory as Gi when it divides evenly. */
const cpuQuantity = (millis) => (millis % 1000 === 0 ? String(millis / 1000) : `${millis}m`)
const memoryQuantity = (mib) => (mib % 1024 === 0 ? `${mib / 1024}Gi` : `${mib}Mi`)

// ════════════════════════════════════════════════════════════════════════════
// 6. Fixtures: events
// ════════════════════════════════════════════════════════════════════════════
// Kubernetes keeps an event for an hour, so only things that happened, or last repeated,
// within the hour exist. Pod events are derived from the pod fixtures so that the Events
// tab of every pod agrees with its status.

const EVENTS = []
/** first and last are "seconds ago". */
function event(namespace, type, reason, kind, name, message, o = {}) {
    const lastSec = o.last ?? 0
    EVENTS.push({
        namespace, type, reason, kind, name, message,
        objectNs: o.objectNs ?? namespace,
        count: o.count ?? 1,
        firstSec: Math.max(o.first ?? lastSec, lastSec),
        lastSec,
        source: o.source ?? 'kubelet',
    })
}

/** Exactly 600 characters. */
const LONG_SCHEDULING_MESSAGE = [
    '0/5 nodes are available: ',
    '1 node(s) had untolerated taint {node-role.kubernetes.io/control-plane: }, ',
    '1 node(s) had untolerated taint {node.kubernetes.io/unreachable: }, ',
    '1 node(s) had untolerated taint {dedicated: payments}, ',
    '1 Insufficient cpu, 1 Insufficient memory. ',
    'preemption: 0/5 nodes are available: ',
    '2 No preemption victims found for incoming pod, ',
    '3 Preemption is not helpful for scheduling. ',
    'The pod requests cpu=500m and memory=6Gi, ',
    'and the cluster autoscaler reports that node group platform-production-amd64-ap-southeast-1a has reached its maximum size of 9 nodes, ',
    'so no scale-up was triggered.',
].join('')
const SCHEDULING_MESSAGE = '0/5 nodes are available: 1 node(s) had untolerated taint {node-role.kubernetes.io/control-plane: }, 1 node(s) had untolerated taint {node.kubernetes.io/unreachable: }, 3 Insufficient cpu. preemption: 0/5 nodes are available: 2 Preemption is not helpful for scheduling, 3 No preemption victims found for incoming pod.'

function addPodEvents(p) {
    const c = p.containers[0]
    const podEvent = (type, reason, message, o = {}) => event(p.namespace, type, reason, 'Pod', p.name, message, { first: p.ageSec, last: p.ageSec, ...o })
    /** A warning that has repeated since the pod was created and last fired a few seconds ago. */
    const repeating = (lastSec, count = p.ageSec / 20) => ({ last: Math.min(p.ageSec, lastSec), count: Math.max(2, Math.min(Math.floor(count), 99999)) })
    const fresh = p.ageSec < HOUR

    if (p.status === 'Pending') {
        const message = p.namespace === 'default' ? LONG_SCHEDULING_MESSAGE : SCHEDULING_MESSAGE
        return podEvent('Warning', 'FailedScheduling', message, { ...repeating(4), source: 'default-scheduler' })
    }
    if (fresh) podEvent('Normal', 'Scheduled', `Successfully assigned ${p.namespace}/${p.name} to ${p.node}`, { source: 'default-scheduler' })

    switch (p.status) {
        case 'CrashLoopBackOff':
        case 'Init:CrashLoopBackOff':
        case 'OOMKilled':
            return podEvent('Warning', 'BackOff', `Back-off restarting failed container ${c.name} in pod ${p.name}_${p.namespace}(${uuid(`pod:${p.namespace}/${p.name}`)})`, repeating(12, p.restarts * 4))
        case 'ImagePullBackOff':
        case 'ErrImagePull':
            podEvent('Warning', 'Failed', `Failed to pull image "${c.image}": rpc error: code = NotFound desc = failed to pull and unpack image "${c.image}": failed to resolve reference "${c.image}": ${c.image}: not found`, repeating(50, p.ageSec / 300))
            podEvent('Warning', 'Failed', 'Error: ErrImagePull', repeating(50, p.ageSec / 300))
            return podEvent('Normal', 'BackOff', `Back-off pulling image "${c.image}"`, repeating(9))
        case 'CreateContainerConfigError':
            return podEvent('Warning', 'Failed', 'Error: configmap "missing-config" not found', repeating(7))
        case 'ContainerCreating':
            return podEvent('Normal', 'Pulling', `Pulling image "${c.image}"`)
        case 'PodInitializing':
        case 'Init:0/2':
            return podEvent('Normal', 'Pulling', `Pulling image "${image('library/busybox:1.36')}"`)
        case 'Terminating':
            return podEvent('Normal', 'Killing', `Stopping container ${c.name}`, { last: Math.min(p.ageSec, 25) })
        case 'Unknown':
            return podEvent('Warning', 'NodeNotReady', 'Node is not ready', { first: 38 * MIN, last: 38 * MIN, source: 'node-controller' })
        default:
            if (fresh) {
                podEvent('Normal', 'Pulled', `Container image "${c.image}" already present on machine`)
                podEvent('Normal', 'Started', `Started container ${c.name}`)
            }
            if (p.status === 'Running' && !p.ready) podEvent('Warning', 'Unhealthy', 'Readiness probe failed: HTTP probe failed with statuscode: 503', repeating(6, p.ageSec / 10))
    }
}
for (const pod of PODS) addPodEvents(pod)

const podNamed = (namespace, prefix) => PODS.find((p) => p.namespace === namespace && p.name.startsWith(prefix))?.name ?? prefix
// Node events live in the "default" namespace and their object has no namespace.
event('default', 'Warning', 'NodeNotReady', 'Node', WORKER_DOWN, `Node ${WORKER_DOWN} status is now: NodeNotReady`, { objectNs: '', first: 38 * MIN, last: 38 * MIN, source: 'node-controller' })
event('default', 'Warning', 'NodeHasInsufficientMemory', 'Node', WORKER_B, `Node ${WORKER_B} status is now: NodeHasInsufficientMemory`, { objectNs: '', first: 47 * MIN, last: 9 * MIN, count: 3 })
event('default', 'Warning', 'SystemOOM', 'Node', WORKER_A, 'System OOM encountered, victim process: report-renderer, pid: 28951', { objectNs: '', first: 2 * DAY, last: 2 * MIN, count: 37 })
event('default', 'Normal', 'ScalingReplicaSet', 'Deployment', 'new-rollout', `Scaled up replica set new-rollout-${k8sSuffix('rs:default/new-rollout', 10)} to 3`, { last: 40, source: 'deployment-controller' })
event('default', 'Normal', 'SuccessfulRescale', 'HorizontalPodAutoscaler', 'api-gateway', 'New size: 6; reason: cpu resource utilization (percentage of request) above target', { last: 3 * MIN, source: 'horizontal-pod-autoscaler' })
event('default', 'Warning', 'FailedGetResourceMetric', 'HorizontalPodAutoscaler', 'maintenance-page', 'failed to get cpu utilization: unable to get metrics for resource cpu: no metrics returned from resource metrics API', { first: 200 * DAY, last: 15, count: 5136, source: 'horizontal-pod-autoscaler' })
event('default', 'Warning', 'ProvisioningFailed', 'PersistentVolumeClaim', 'data-session-store-2', `failed to provision volume with StorageClass "gp3": rpc error: code = Internal desc = Could not create volume "pvc-${uuid('pvc:default/data-session-store-2')}": could not create volume in EC2: operation error EC2: CreateVolume, api error VolumeLimitExceeded: You have exceeded your maximum gp3 storage limit of 50 TiB in this region.`, { first: 3 * MIN, last: 20, count: 9, source: 'ebs.csi.aws.com_ebs-csi-controller' })
event('default', 'Warning', 'FailedBinding', 'PersistentVolumeClaim', 'no-storage-class', 'no persistent volumes available for this claim and no storage class is set', { first: 12 * DAY, last: 8, count: 69120, source: 'persistentvolume-controller' })
event('default', 'Normal', 'SuccessfulCreate', 'CronJob', 'report-generator', 'Created job report-generator-28952190', { last: 3 * MIN, source: 'cronjob-controller' })
event('default', 'Warning', 'BackoffLimitExceeded', 'Job', 'report-generator-28952175', 'Job has reached the specified backoff limit', { last: 17 * MIN, source: 'job-controller' })
event('default', 'Normal', 'Sync', 'Ingress', 'storefront', 'Scheduled for sync', { first: 12 * DAY, last: 12 * MIN, count: 2, source: 'nginx-ingress-controller' })
event('kube-system', 'Normal', 'LeaderElection', 'Lease', 'cluster-autoscaler', `${podNamed('kube-system', 'cluster-autoscaler')} became leader`, { last: 47 * MIN, source: 'cluster-autoscaler' })
event('kube-system', 'Normal', 'ScaledUpGroup', 'ConfigMap', 'cluster-autoscaler-status', 'Scale-up: setting group platform-production-arm64-ap-southeast-1c size to 1 instead of 0 (max: 12)', { last: 55 * MIN, source: 'cluster-autoscaler' })
event('ingress-nginx', 'Normal', 'RELOAD', 'Pod', podNamed('ingress-nginx', 'ingress-nginx-controller'), 'NGINX reload triggered due to a change in configuration', { first: 97 * DAY, last: 12 * MIN, count: 214, source: 'nginx-ingress-controller' })
event('observability', 'Warning', 'FailedDaemonPod', 'DaemonSet', 'prometheus-node-exporter', `Found failed daemon pod observability/${podNamed('observability', 'prometheus-node-exporter')} on node ${WORKER_B}, will try to kill it`, { first: 12 * DAY, last: 90, count: 311, source: 'daemonset-controller' })
event('observability', 'Warning', 'Rejected', 'Ingress', 'tempo', 'Error obtaining Endpoints for Service "observability/tempo-query-frontend": no object matching key "observability/tempo-query-frontend" in local store', { first: 12 * DAY, last: 5 * MIN, count: 3456, source: 'nginx-ingress-controller' })
event('payments', 'Normal', 'WaitForFirstConsumer', 'PersistentVolumeClaim', 'redis-data-payments-redis-2', 'waiting for first consumer to be created before binding', { first: 2 * DAY, last: 10, count: 11520, source: 'persistentvolume-controller' })
event('payments', 'Normal', 'SuccessfulRescale', 'HorizontalPodAutoscaler', 'fraud-scoring', 'New size: 9; reason: cpu resource utilization (percentage of request) above target', { last: 3 * MIN, source: 'horizontal-pod-autoscaler' })
event('payments', 'Normal', 'SuccessfulCreate', 'CronJob', 'currency-rates-sync', 'Created job currency-rates-sync-28952215', { last: 2 * MIN, source: 'cronjob-controller' })
event('payments', 'Warning', 'SyncLoadBalancerFailed', 'Service', 'ledger-preview', 'Error syncing load balancer: failed to ensure load balancer: could not find any suitable subnets for creating the ELB', { first: 3 * MIN, last: 30, count: 6, source: 'service-controller' })
event(LONG_NS, 'Warning', 'DriftDetected', 'SharedInfrastructureTerraformWorkspaceReconciliationPolicy', 'shared-network-hub-ap-southeast-1-transit-gateway-attachments-and-route-tables', 'drift detected in 17 of 1284 managed resources; the plan requires manual approval before it can be applied', { first: 14 * HOUR, last: 21 * MIN, count: 40, source: 'terraform-drift-controller' })
event('load-test', 'Warning', 'FailedCreate', 'ReplicaSet', `loadgen-shard-007-${k8sSuffix('rs:load-test/loadgen-shard-007', 10)}`, `Error creating: pods "loadgen-shard-007-${k8sSuffix('rs:load-test/loadgen-shard-007', 10)}-" is forbidden: exceeded quota: load-test-quota, requested: pods=1, used: pods=1500, limited: pods=1500`, { first: 19 * HOUR, last: 3, count: 9413, source: 'replicaset-controller' })

// Newest first, as the handler sorts them. Array.prototype.sort is stable, so ties keep their order.
EVENTS.sort((a, b) => a.lastSec - b.lastSec)

// ════════════════════════════════════════════════════════════════════════════
// 7. Mutable state: scenarios, current context, access grants, AWS SSO, tunnels
// ════════════════════════════════════════════════════════════════════════════

const parseScenarios = (text) => String(text ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s !== 'normal')
const state = {
    currentContext: ARN_CONTEXT,
    scenarios: parseScenarios(process.env.MOCK_SCENARIO).filter((s) => SCENARIOS.includes(s)),
    apiRequests: 0, // counted for the "flaky" scenario
    yamlEdits: new Map(), // YAML saved through PUT /yaml, keyed by resource
    resourceVersions: new Map(), // the resourceVersion after the last PUT /yaml, keyed by resource
    tunnelSequence: 0,
    protectionOverrides: new Map(), // the user's decision per context: true or false
    unlockedUntil: new Map(), // when the unlock of a context ends, in epoch milliseconds
}
const currentContext = () => CONTEXTS.find((c) => c.name === state.currentContext)

// ── Access grants (Bridge-managed ServiceAccount + Role + RoleBinding) ───────
/** sanitizeName from handlers/access.go. */
const sanitizeName = (label) => label.toLowerCase().replace(/[ _]/g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '')

const ACCESS_GRANTS = []
function addAccessGrant(userLabel, namespace, createdAt, expiresAt, permissions) {
    const name = sanitizeName(userLabel)
    const grant = { name, namespace, createdAt, expiresAt, resources: permissions.resources, verbs: permissions.verbs }
    ACCESS_GRANTS.push(grant)
    ACCESS_GRANTS.sort(byNamespaceThenName)
    return grant
}
const READ_ONLY = { resources: ['pods', 'pods/log', 'services', 'configmaps'], verbs: ['get', 'list', 'watch'] }
const DEBUGGER = { resources: ['pods', 'pods/log', 'pods/exec', 'pods/portforward', 'deployments', 'events'], verbs: ['get', 'list', 'watch', 'create'] }
addAccessGrant('ci-deployer', 'default', at(200 * DAY), null, { resources: ['deployments', 'pods', 'services'], verbs: ['get', 'list', 'watch', 'create', 'update', 'patch'] }) // permanent
addAccessGrant('contractor-bob', 'default', at(7 * HOUR + 15 * MIN), at(-45 * MIN), READ_ONLY) // expires in 45 minutes
addAccessGrant('pager-duty-handover', 'default', at(55 * MIN), at(-5 * MIN), READ_ONLY) // five minutes left: too short for a new token
addAccessGrant('former-intern', 'default', at(10 * DAY), at(3 * DAY), READ_ONLY) // expired three days ago, not yet cleaned up
addAccessGrant('data-team-readonly', 'observability', at(13 * HOUR), at(-11 * HOUR), READ_ONLY) // expires within 24 hours
addAccessGrant('alice-oncall', 'payments', at(DAY), at(-6 * DAY), DEBUGGER) // six days left
addAccessGrant('vendor-audit-2026', 'payments', at(2 * HOUR), at(-6 * HOUR), READ_ONLY)
addAccessGrant('Platform Engineering Shared Infrastructure Break-Glass Emergency Operator', LONG_NS, at(97 * DAY), null, DEBUGGER) // permanent, 63-character name

/** The label Bridge stores: RFC 3339 with dashes instead of colons, because colons are not valid in label values. */
const createdAtLabel = (date) => rfc3339(date).replace(/:/g, '-')
const grantExpired = (grant) => grant.expiresAt !== null && grant.expiresAt.getTime() <= Date.now()

/** Shaped like the kubeconfig Bridge builds (sigs.k8s.io/yaml sorts the keys); every value is a placeholder. */
const fakeKubeconfig = (userLabel, namespace) => toYaml({
    apiVersion: 'v1',
    kind: 'Config',
    clusters: [{ name: 'cluster', cluster: { server: currentContext().server, 'certificate-authority-data': 'bm90LWEtcmVhbC1jZXJ0aWZpY2F0ZQ==' } }],
    contexts: [{ name: `${userLabel}@cluster`, context: { cluster: 'cluster', namespace, user: userLabel } }],
    'current-context': `${userLabel}@cluster`,
    users: [{ name: userLabel, user: { token: 'not-a-real-token' } }],
})

// ── AWS (legacy profile flow and native SSO) ─────────────────────────────────
const SSO_START_URL = 'https://example-corp.awsapps.example.com/start'
const AWS_PROFILES = [
    'default', '111122223333_AdministratorAccess', '444455556666_PowerUserAccess', 'example-corp-shared-services-network-hub-ap-southeast-1-readonly',
    'legacy-iam-user', 'payments-staging', 'platform-prod-admin', 'platform-prod-readonly', 'sandbox',
]
const LEGACY_SSO_SESSIONS = [
    { name: 'example-corp', startUrl: SSO_START_URL, region: 'ap-southeast-1' },
    { name: 'example-labs', startUrl: 'https://example-labs.awsapps.example.org/start', region: 'us-east-1' },
]
const LEGACY_PROFILE_BY_CONTEXT = new Map([[ARN_CONTEXT, 'platform-prod-admin'], ['staging-eks', 'payments-staging']])

const SSO_ACCOUNTS = [
    { accountId: '111122223333', accountName: 'platform-production', email: 'aws-platform-production@example.com', roles: ['AdministratorAccess', 'EKSClusterAdmin', 'ReadOnlyAccess'] },
    { accountId: '444455556666', accountName: 'payments-staging', email: 'aws-payments-staging@example.com', roles: ['PowerUserAccess', 'ReadOnlyAccess'] },
    {
        accountId: '777788889999', accountName: 'sandbox-shared-experimentation-account-with-a-very-long-alias', email: 'aws-sandbox-shared-experimentation@example.com',
        roles: ['AdministratorAccess', 'BillingReadOnly', 'DataScientist', 'DatabaseAdministrator', 'NetworkAdministrator', 'PowerUserAccess', 'ReadOnlyAccess', 'SecurityAudit', 'SupportUser', 'SystemAdministrator-With-Session-Manager-And-Break-Glass'],
    },
    { accountId: '000011112222', accountName: 'audit-log-archive', email: '', roles: [] }, // no e-mail and no roles
]
/**
 * tokenExpiry is what the session recorded at its last sync (null: never synced). Whether a session
 * is signed in right now is decided by SSO_TOKENS and SSO_RENEWABLE, as in the backend, so the two can disagree.
 */
const SSO_SESSIONS = [
    { name: 'example-corp', startUrl: SSO_START_URL, region: 'ap-southeast-1', tokenExpiry: at(HOUR), lastSynced: at(2 * HOUR), accounts: SSO_ACCOUNTS }, // renewable: signed in although this access token is over
    { name: 'example-labs', startUrl: 'https://example-labs.awsapps.example.org/start', region: 'us-east-1', tokenExpiry: at(3 * DAY), lastSynced: at(12 * DAY), accounts: SSO_ACCOUNTS.slice(2, 3) }, // token expired
    { name: 'example-partners', startUrl: 'https://example-partners.awsapps.example.net/start', region: 'us-east-1', tokenExpiry: at(-43 * 60), lastSynced: at(17 * 60), accounts: SSO_ACCOUNTS.slice(1, 2) }, // signed in before Bridge could renew sign-ins
    { name: 'newly-acquired-subsidiary-identity-centre', startUrl: 'https://subsidiary.awsapps.example.com/start', region: 'eu-west-1', tokenExpiry: null, lastSynced: null, accounts: [] },
]
/**
 * Accounts AWS lists but whose roles cannot be read, by start URL: every sync reports them. A sync adds
 * previousRolesKept: the session still has the account, with the roles of an earlier sync.
 */
const SSO_FAILING_ACCOUNTS = {
    [SSO_START_URL]: [
        { accountId: '444455556666', accountName: 'payments-staging', reason: 'AWS is limiting requests at the moment.' },
        { accountId: '222233334444', accountName: 'data-lake-production', reason: 'AWS is limiting requests at the moment.' },
        { accountId: '333344445555', accountName: 'partner-integration', reason: 'AWS refused the request (InvalidRequestException).' },
    ],
}
/** Cached SSO tokens by start URL: the expiry time of each. */
const SSO_TOKENS = new Map(SSO_SESSIONS.filter((s) => s.tokenExpiry).map((s) => [s.startUrl, s.tokenExpiry]))
/** Start URLs whose sign-in Bridge renews by itself. A sign-in through the mock adds its own. */
const SSO_RENEWABLE = new Set([SSO_START_URL])
/** Start URLs signed in to while the mock runs. */
const SSO_SIGNED_IN_HERE = new Set()
/**
 * In the `expired` scenario the IAM Identity Center session behind a renewable sign-in has ended, until the
 * user signs in again. `ctx` may be left out where the scenario does not matter.
 */
const ssoSessionEnded = (startUrl, ctx) => Boolean(ctx?.expired) && SSO_RENEWABLE.has(startUrl) && !SSO_SIGNED_IN_HERE.has(startUrl)
const ssoRenewable = (startUrl, ctx) => SSO_RENEWABLE.has(startUrl) && !ssoSessionEnded(startUrl, ctx)
const ssoLoggedIn = (startUrl, ctx) => !ssoSessionEnded(startUrl, ctx) && (ssoRenewable(startUrl, ctx) || (SSO_TOKENS.get(startUrl)?.getTime() ?? 0) > Date.now())

/**
 * Context-to-role mappings as Bridge stores them: the start URL and region are copied from the session
 * when the mapping is made. The account name is not stored; it is looked up in the sessions on every list.
 */
const SSO_CONTEXT_MAPPINGS = [
    { contextName: ARN_CONTEXT, sessionName: 'example-corp', accountId: '111122223333', roleName: 'EKSClusterAdmin', startUrl: SSO_START_URL, region: 'ap-southeast-1', updatedAt: at(2 * HOUR) },
    { contextName: 'staging-eks', sessionName: 'example-corp', accountId: '444455556666', roleName: 'PowerUserAccess', startUrl: SSO_START_URL, region: 'ap-southeast-1', updatedAt: at(12 * DAY) },
    // A stale mapping: its context is no longer in the kubeconfig (clusterName is "") and no session
    // knows its account any more (accountName is omitted).
    { contextName: 'arn:aws:eks:us-east-1:999900001111:cluster/decommissioned-sandbox', sessionName: 'example-labs', accountId: '999900001111', roleName: 'AdministratorAccess', startUrl: 'https://example-labs.awsapps.example.org/start', region: 'us-east-1', updatedAt: at(200 * DAY) },
]

// ── Port-forward tunnels ─────────────────────────────────────────────────────
// A tunnel remembers the context it was opened against and keeps forwarding there after a switch,
// so one of these belongs to a context other than the one the mock starts in.
const TUNNELS = [
    { id: '3f9a1c2e', context: ARN_CONTEXT, namespace: 'observability', resourceType: 'service', resourceName: 'grafana', podName: podNamed('observability', 'grafana'), targetPort: 3000, localPort: 9000, status: 'Active', createdAt: at(2 * HOUR), errorMsg: '' },
    { id: 'b47d0e19', context: 'staging-eks', namespace: 'payments', resourceType: 'pod', resourceName: 'payments-postgres-0', podName: 'payments-postgres-0', targetPort: 5432, localPort: 15432, status: 'Active', createdAt: at(7 * HOUR), errorMsg: '' },
    { id: '0c5e8a7f', context: ARN_CONTEXT, namespace: 'default', resourceType: 'service', resourceName: 'api-gateway', podName: podNamed('default', 'api-gateway'), targetPort: 8080, localPort: 9001, status: 'Dead', createdAt: at(3 * DAY), errorMsg: 'port forward failed: error upgrading connection: unable to upgrade connection: container not found ("api-gateway")' },
]

// ════════════════════════════════════════════════════════════════════════════
// 8. HTTP plumbing: errors, responses, request binding, YAML
// ════════════════════════════════════════════════════════════════════════════

/** An error in the backend's envelope, handlers.ErrorResponse: {"error": "CODE", "message": "text"}. */
class ApiError extends Error {
    constructor(status, code, message) {
        super(message)
        this.status = status
        this.code = code
    }
}
const fail = (status, code, message) => {
    throw new ApiError(status, code, message)
}
/** A response with a status other than 200. An undefined body sends no body at all. */
class Reply {
    constructor(status, body) {
        this.status = status
        this.body = body
    }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** NoStoreRoutes() in router.go: responses with secret values, which the browser must not write to its disk cache. */
const NO_STORE = [/^\/secrets\/[^/]+\/[^/]+\/reveal$/, /^\/yaml\//, /^\/bridge\/access\/[^/]+\/[^/]+\/kubeconfig$/, /^\/helm\/releases\/[^/]+\/[^/]+(\/values)?$/]
/** Creating a grant answers with a kubeconfig, too. */
const mustNotBeStored = (req, path) => {
    const route = path.startsWith(API) ? path.slice(API.length) : ''
    return req.method === 'GET' ? NO_STORE.some((pattern) => pattern.test(route)) : req.method === 'POST' && ['/bridge/access', '/access/generate'].includes(route)
}
/** middleware.ETag(): GET only, never for log, exec or stream paths, error statuses or empty bodies. */
const etagApplies = (req, path, status, text) =>
    req.method === 'GET' && path.startsWith(`${API}/`) && status < 400 && text.length > 0 && !['/logs', '/exec', '/stream'].some((part) => path.includes(part))

/** Writes a JSON response the way gin does and returns the status that was sent. */
function sendJson(req, res, path, status, body) {
    if (body === undefined) {
        res.writeHead(status, { 'Content-Length': 0 })
        res.end()
        return status
    }
    const text = JSON.stringify(body)
    const headers = { 'Content-Type': 'application/json; charset=utf-8' }
    if (mustNotBeStored(req, path)) {
        headers['Cache-Control'] = 'no-store'
    } else if (etagApplies(req, path, status, text)) {
        headers.ETag = `"${md5(text)}"`
        headers['Cache-Control'] = 'private, must-revalidate'
        if (req.headers['if-none-match'] === headers.ETag) {
            res.writeHead(304, headers)
            res.end()
            return 304
        }
    }
    res.writeHead(status, { ...headers, 'Content-Length': Buffer.byteLength(text) })
    res.end(text)
    return status
}

/** router.go, DefaultBodyLimit: the request body limit of every API route that does not name its own. */
const DEFAULT_BODY_LIMIT = 1024 * 1024
/** handlers/system.go, MaxSaveFileBodyBytes. */
const MAX_SAVE_FILE_BODY = 5 * 1024 * 1024

/**
 * Reads a request body as text. A body over the limit is answered as middleware.BodyLimit does, with
 * 413 PAYLOAD_TOO_LARGE. The mock reads it to its end first (without keeping it), so that a browser
 * still uploading gets the answer instead of a reset connection.
 */
function readBody(req, limit = DEFAULT_BODY_LIMIT) {
    return new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        req.on('data', (chunk) => {
            size += chunk.length
            if (size <= limit) chunks.push(chunk)
        })
        req.on('end', () => (size > limit
            ? reject(new ApiError(413, 'PAYLOAD_TOO_LARGE', `The request body is larger than the ${limit} byte limit for this endpoint.`))
            : resolve(Buffer.concat(chunks).toString('utf8'))))
        req.on('error', reject)
    })
}

const isZeroValue = (value) => value === undefined || value === null || value === '' || value === 0 || value === false || (Array.isArray(value) && value.length === 0)

/**
 * gin's ShouldBindJSON. `required` lists [JSON field, Go field] pairs carrying `binding:"required"`.
 * That tag rejects zero values, so 0, "" and false count as missing, exactly as in the backend.
 */
function bind(ctx, struct, required = [], prefix = '') {
    const text = ctx.rawBody.trim()
    if (text === '') fail(400, 'INVALID_REQUEST', `${prefix}EOF`)
    let body
    try {
        body = JSON.parse(text)
    } catch {
        fail(400, 'INVALID_REQUEST', `${prefix}invalid character '${text[0]}' looking for beginning of value`)
    }
    if (body === null) body = {}
    if (typeof body !== 'object' || Array.isArray(body)) {
        fail(400, 'INVALID_REQUEST', `${prefix}json: cannot unmarshal ${Array.isArray(body) ? 'array' : typeof body} into Go value of type handlers.${struct}`)
    }
    const missing = required.filter(([field]) => isZeroValue(body[field]))
    if (missing.length > 0) {
        fail(400, 'INVALID_REQUEST', prefix + missing.map(([, goField]) => `Key: '${struct}.${goField}' Error:Field validation for '${goField}' failed on the 'required' tag`).join('\n'))
    }
    return body
}

// ── YAML output in the style of sigs.k8s.io/yaml: sorted keys, list items level with their key ──
const YAML_AMBIGUOUS = /^(~|null|true|false|yes|no|on|off|y|n|[-+]?(\.\d+|\d[\d_]*(\.\d*)?)(e[-+]?\d+)?|0x[0-9a-f]+|0o[0-7]+|[-+]?\.(inf|nan)|\d{4}-\d{2}-\d{2}([t ].*)?)$/i
function yamlScalar(value) {
    if (value === null || value === undefined) return 'null'
    if (typeof value !== 'string') return String(value)
    const plain = value !== '' && !YAML_AMBIGUOUS.test(value) && /^[^\s\-?:,[\]{}#&*!|>'"%@`]/.test(value) && !/: |\s#|[:\s]$|[\n\r\t]/.test(value)
    return plain ? value : JSON.stringify(value)
}
/** Multi-line text that can be written as a "|" block: no tabs, no trailing blanks, at most one final newline. */
const isBlockString = (value) => typeof value === 'string' && /[^\n]\n/.test(value) && !/[ \t]\n|[ \t]$|^[ \t\n]|[\r\t]|\n\n$/.test(value)

function yamlLines(value, indent) {
    const padding = ' '.repeat(indent)
    const isList = Array.isArray(value)
    const entries = isList ? value.map((item) => ['-', item]) : Object.keys(value).sort().map((key) => [`${yamlScalar(key)}:`, value[key]])
    const out = []
    for (const [head, item] of entries) {
        if (item !== null && typeof item === 'object') {
            if ((Array.isArray(item) ? item : Object.keys(item)).length === 0) out.push(`${padding}${head} ${Array.isArray(item) ? '[]' : '{}'}`)
            else if (isList) {
                const nested = yamlLines(item, indent + 2)
                out.push(`${padding}- ${nested[0].trimStart()}`, ...nested.slice(1))
            } else out.push(`${padding}${head}`, ...yamlLines(item, Array.isArray(item) ? indent : indent + 2))
        } else if (isBlockString(item)) {
            const body = item.replace(/\n$/, '').split('\n').map((line) => (line === '' ? '' : `${padding}  ${line}`))
            out.push(`${padding}${head} ${item.endsWith('\n') ? '|' : '|-'}`, ...body)
        } else out.push(`${padding}${head} ${yamlScalar(item)}`)
    }
    return out
}
function toYaml(value) {
    if (value === null || value === undefined) return 'null\n'
    if (typeof value !== 'object') return `${yamlScalar(value)}\n`
    if ((Array.isArray(value) ? value : Object.keys(value)).length === 0) return Array.isArray(value) ? '[]\n' : '{}\n'
    return `${yamlLines(value, 0).join('\n')}\n`
}

// ════════════════════════════════════════════════════════════════════════════
// 9. Handlers
// ════════════════════════════════════════════════════════════════════════════
// A handler gets a context { params, query(name), defaultQuery(name, fallback), rawBody, empty, desktop }
// and returns the body of a 200 response or a Reply. It calls fail() for an error envelope.
// `empty` is true in the "empty" scenario: every list then returns zero items, encoded the way
// Go encodes that list when it is empty ([] for most, null for a few, see nullIfEmpty).
// `desktop` is true in the "desktop" scenario: Bridge then claims to run inside its desktop shell.
// `restricted` and `noMetrics` are true in the scenarios of those names.

/** The items to list: none in the "empty" scenario. */
const listed = (ctx, items) => (ctx.empty ? [] : items)
/** Go encodes a nil slice as null; most handlers allocate the slice first and send []. */
const nullIfEmpty = (items) => (items.length === 0 ? null : items)

/**
 * The namespace filter shared by the workload, network, storage, RBAC, HPA and event lists:
 * DefaultQuery("namespace", "default"), where "" and "all" both mean every namespace and "" is echoed as "all".
 */
function namespacedList(ctx, key, items, toDto) {
    const namespace = ctx.defaultQuery('namespace', 'default')
    const everywhere = namespace === '' || namespace === 'all'
    const selected = listed(ctx, items).filter((item) => everywhere || item.namespace === namespace)
    return { [key]: selected.map(toDto), namespace: namespace === '' ? 'all' : namespace, count: selected.length }
}
const clusterList = (ctx, key, items, toDto) => {
    const selected = listed(ctx, items)
    return { [key]: selected.map(toDto), count: selected.length }
}

// ── Bridge itself and its desktop shell (handlers/system.go) ─────────────────
const MOCK_VERSION = 'v1.2.0-beta.2-mock'
const MOCK_BUILD_TIME = '2026-12-01_09:30:00' // the format of the Makefile's BUILD_TIME
/** Go's names for what Node calls win32 and x64. */
const GO_OS = { win32: 'windows', sunos: 'solaris' }[process.platform] ?? process.platform
const GO_ARCH = { x64: 'amd64', ia32: '386', ppc64: 'ppc64le' }[process.arch] ?? process.arch
function getSystemInfo(ctx) {
    return { version: MOCK_VERSION, buildTime: MOCK_BUILD_TIME, desktop: ctx.desktop, platform: GO_OS, arch: GO_ARCH }
}
/** The two routes below exist only inside the desktop shell. The frontend asks /system/info before it calls them. */
function requireDesktop(ctx) {
    if (!ctx.desktop) fail(404, 'NOT_AVAILABLE', 'This action is only available in the Bridge desktop app.')
}
/**
 * externalURL in handlers/system.go: an absolute http or https URL with a host and without credentials,
 * so that a page can never make the shell open a local file or another application's URL scheme.
 */
function isExternalUrl(raw) {
    if (typeof raw !== 'string' || raw === '' || Buffer.byteLength(raw) > 8192 || raw.trim() !== raw) return false
    const authority = /^https?:\/\/([^/?#]*)/i.exec(raw)?.[1]
    if (authority === undefined || authority.includes('@') || authority.replace(/:\d*$/, '') === '') return false
    try {
        return new URL(raw).hostname !== ''
    } catch {
        return false
    }
}
/** POST /system/open-external {url}. The mock opens nothing. */
function openExternal(ctx) {
    requireDesktop(ctx)
    const { url = '' } = bind(ctx, 'OpenExternalRequest')
    if (typeof url !== 'string') fail(400, 'INVALID_REQUEST', `json: cannot unmarshal ${typeof url} into Go struct field OpenExternalRequest.url of type string`)
    if (!isExternalUrl(url)) fail(400, 'INVALID_URL', 'Only absolute http and https URLs can be opened.')
    return { success: true }
}
/** POST /system/appearance {theme, followsSystem}. The mock has no window to restyle. */
function setAppearance(ctx) {
    requireDesktop(ctx)
    const { theme = '' } = bind(ctx, 'AppearanceRequest')
    if (theme !== 'dark' && theme !== 'light') fail(400, 'INVALID_THEME', 'theme must be "dark" or "light"')
    return { success: true }
}
/**
 * POST /system/save-file {filename, content}. The mock writes nothing: it answers as if the user had
 * picked the Downloads folder in the save dialog. A file name that contains "cancel" answers as if the
 * dialog had been cancelled: {"saved": false}, without a path.
 */
function saveFile(ctx) {
    requireDesktop(ctx)
    let body
    try {
        body = JSON.parse(ctx.rawBody)
    } catch {
        body = undefined
    }
    const { filename = '', content = '' } = body ?? {}
    // Not the parser's own message: a JSON syntax error can quote part of the content.
    if (body === undefined || typeof body !== 'object' || Array.isArray(body) || typeof filename !== 'string' || typeof content !== 'string') {
        fail(400, 'INVALID_REQUEST', 'The request body is not valid JSON.')
    }
    // saveFileName: the last path element in either separator style, never empty, "." or "..", no control characters.
    const base = filename.replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop().trim()
    // eslint-disable-next-line no-control-regex
    if (base === '' || base === '.' || base === '..' || /[\u0000-\u001f\u007f]/.test(base)) fail(400, 'INVALID_FILENAME', 'A file name without a directory is required.')
    if (/cancel/i.test(base)) return { saved: false }
    return { saved: true, path: `/home/mock/Downloads/${base}` }
}

// ── Protected contexts (internal/protection, handlers/context_protection.go) ─
const PROTECTION_DAMAGED = 'the list of protected contexts is damaged: /home/mock/.bridge/context-protection.json'
const protectedByDefault = (name) => /prod|(^|[^\p{L}\p{N}])prd([^\p{L}\p{N}]|$)/iu.test(name)
/** The protection of a context as the API reports it. */
function protectionInfo(name, damaged) {
    const decision = damaged ? undefined : state.protectionOverrides.get(name)
    if (!(decision ?? (damaged || protectedByDefault(name)))) return { protected: false, protectedBy: null }
    const until = state.unlockedUntil.get(name) ?? 0
    return { protected: true, protectedBy: decision ? 'user' : 'default', ...(until > Date.now() ? { unlockedUntil: rfc3339(new Date(until)) } : {}) }
}
const requireContext = (name) => {
    if (!CONTEXTS.some((c) => c.name === name)) fail(404, 'CONTEXT_NOT_FOUND', `The kubeconfig has no context called ${JSON.stringify(name)}.`)
}
function unlockContext(ctx) {
    const { contextName, minutes: requested } = bind(ctx, 'UnlockContextRequest', [['contextName', 'ContextName']])
    const minutes = requested ?? 15
    if (!Number.isInteger(minutes)) fail(400, 'INVALID_REQUEST', `json: cannot unmarshal ${typeof minutes} into Go struct field UnlockContextRequest.minutes of type int`)
    if (minutes < 1 || minutes > 60) fail(400, 'INVALID_DURATION', 'minutes must be a whole number from 1 to 60.')
    requireContext(contextName)
    if (!protectionInfo(contextName, ctx.protectionDamaged).protected) fail(409, 'CONTEXT_NOT_PROTECTED', `${JSON.stringify(contextName)} is not protected, so there is nothing to unlock.`)
    state.unlockedUntil.set(contextName, Date.now() + minutes * MIN * 1000)
    return { contextName, ...protectionInfo(contextName, ctx.protectionDamaged) }
}
function lockContext(ctx) {
    const { contextName } = bind(ctx, 'SwitchContextRequest', [['contextName', 'ContextName']])
    state.unlockedUntil.delete(contextName)
    return { contextName, ...protectionInfo(contextName, ctx.protectionDamaged) }
}
function setContextProtection(ctx) {
    const { contextName, protected: decision } = bind(ctx, 'SetContextProtectionRequest', [['contextName', 'ContextName']])
    if (decision !== null && typeof decision !== 'boolean') fail(400, 'INVALID_REQUEST', 'protected must be true, false, or null for the default rule.')
    requireContext(contextName)
    if (ctx.protectionDamaged) fail(500, 'PROTECTION_NOT_SAVED', `The change was not saved: ${PROTECTION_DAMAGED}. Correct the file or delete it, then try again.`)
    if (decision === null) state.protectionOverrides.delete(contextName)
    else state.protectionOverrides.set(contextName, decision)
    state.unlockedUntil.delete(contextName) // a new decision ends an unlock
    return { contextName, ...protectionInfo(contextName, false) }
}

// ── Contexts and namespaces ──────────────────────────────────────────────────
function listContexts(ctx) {
    const current = currentContext()
    // ClientManager.ListContexts sorts by name
    const contexts = [...listed(ctx, CONTEXTS)].sort(byName).map((c) => ({ name: c.name, cluster: c.cluster, user: c.user, namespace: c.namespace, isCurrent: c.name === current.name, ...protectionInfo(c.name, ctx.protectionDamaged) }))
    const problem = ctx.protectionDamaged ? { protectionError: `Every context is treated as protected: ${PROTECTION_DAMAGED}. Correct the file or delete it.` } : {}
    return { contexts, currentContext: current.name, currentCluster: current.cluster, currentServer: current.server, count: contexts.length, ...problem }
}
function getCurrentContext() {
    const current = currentContext()
    return { context: current.name, cluster: current.cluster, server: current.server }
}
function switchContext(ctx) {
    const { contextName } = bind(ctx, 'SwitchContextRequest', [['contextName', 'ContextName']])
    const target = CONTEXTS.find((c) => c.name === contextName)
    if (!target) fail(400, 'SWITCH_FAILED', `context '${contextName}' not found in kubeconfig`)
    const changed = target.name !== state.currentContext
    state.currentContext = target.name
    // Log streams and shells belong to the context they were opened for: a switch to another context ends them
    // (close code 4001). Selecting the context that is already active is not a change. Tunnels stay.
    if (changed) for (const connection of [...openConnections]) connection.finish(WS_CLOSE_CONTEXT_SWITCHED, WS_REASON_CONTEXT_SWITCHED)
    return { message: 'Successfully switched context', currentContext: target.name, currentCluster: target.cluster, currentServer: target.server }
}
/** handlers/context.go, ReloadContext: reconnects to the active context, and never changes which one is active. */
function reloadContext(ctx) {
    const { contextName } = bind(ctx, 'SwitchContextRequest', [['contextName', 'ContextName']])
    const result = reconnect(contextName, ctx)
    if (result.connection === 'failed') fail(400, 'RECONNECT_FAILED', result.reconnectError)
    return result
}
function listNamespaces(ctx) {
    const namespaces = listed(ctx, NAMESPACES)
    return { namespaces, count: namespaces.length }
}

// ── Pods ─────────────────────────────────────────────────────────────────────
const podPriority = (p) => ({ ...opt('priorityClassName', p.priorityClassName), ...opt('priority', p.priority), schedulerName: 'default-scheduler', ...opt('qosClass', p.qosClass) })
const podInfo = (p) => ({
    name: p.name, namespace: p.namespace, status: p.status, restarts: p.restarts, age: goAge(p.ageSec),
    ip: p.ip || '<pending>', // the list substitutes a placeholder; the detail response sends ""
    node: p.node,
    ...podPriority(p),
})
function listPods(ctx) {
    const namespace = ctx.query('namespace')
    const everywhere = namespace === '' || namespace === 'all'
    const pods = listed(ctx, PODS).filter((p) => everywhere || p.namespace === namespace)
    return { pods: pods.map(podInfo), namespace: everywhere ? 'all' : namespace, count: pods.length }
}

/** [state of the first container, state of the others] for statuses that are not a shared waiting reason. */
const CONTAINER_STATES = {
    'Running': ['Running', 'Running'], 'Terminating': ['Running', 'Running'], 'Unknown': ['Running', 'Running'],
    'CrashLoopBackOff': ['CrashLoopBackOff', 'Running'], 'OOMKilled': ['OOMKilled', 'Running'],
    'Completed': ['Completed', 'Completed'], 'Succeeded': ['Completed', 'Completed'], 'Error': ['Error', 'Completed'], 'Failed': ['Error', 'Error'],
    'Init:0/2': ['PodInitializing', 'PodInitializing'], 'Init:CrashLoopBackOff': ['PodInitializing', 'PodInitializing'],
    'Pending': ['', ''], // unscheduled: there are no container statuses yet
}
function containerInfo(p, container, index) {
    const containerState = (CONTAINER_STATES[p.status] ?? [p.status, p.status])[index === 0 ? 0 : 1]
    const ready = containerState === 'Running' && p.status !== 'Unknown' && (index > 0 || p.ready)
    return { name: container.name, image: container.image, ready, restartCount: index === 0 ? p.restarts : 0, state: containerState }
}
function getPod(ctx) {
    const { namespace, name } = ctx.params
    const p = findPod(namespace, name)
    if (!p) fail(404, 'NOT_FOUND', `failed to get pod ${namespace}/${name}: pods "${name}" not found`)
    const scheduling = p.scheduling ?? {}
    return {
        name: p.name, namespace: p.namespace, status: p.status, ip: p.ip, node: p.node,
        createdAt: rfc3339Local(at(p.ageSec)), age: goAge(p.ageSec),
        labels: sortedKeys(p.labels), annotations: sortedKeys(p.annotations), // null when the pod has none
        containers: p.containers.map((container, index) => containerInfo(p, container, index)),
        restarts: p.restarts,
        ...opt('nodeSelector', sortedKeys(scheduling.nodeSelector)), ...opt('tolerations', scheduling.tolerations),
        ...opt('topologySpreadConstraints', scheduling.topologySpreadConstraints), ...opt('affinity', scheduling.affinity),
        ...podPriority(p),
    }
}

// ── Nodes ────────────────────────────────────────────────────────────────────
/** Pods that occupy a node: Succeeded and Failed ones name it but take up no room (k8s/service.go). */
const POD_COUNT_BY_NODE = new Map(ALL_NODE_NAMES.map((name) => [name, PODS.filter((p) => p.node === name && p.phase !== 'Succeeded' && p.phase !== 'Failed').length]))
/** What the metrics API measured, as [CPU in millicores, memory in bytes], or null for a node that does not report. */
const measuredUsage = (ctx, n) => (ctx.noMetrics || !n.usage ? null : [Math.round((n.cpu[0] * n.usage[0]) / 100), Math.round((n.memory[0] * n.usage[1]) / 100)])
function nodeInfo(ctx, n) {
    const usage = measuredUsage(ctx, n)
    return {
        name: n.name, status: n.ready ? 'Ready' : 'NotReady', role: n.role, version: n.version,
        labels: sortedKeys(nodeLabels(n)), annotations: sortedKeys(nodeAnnotations(n)), taints: n.taints, unschedulable: n.unschedulable === true, conditions: n.conditions,
        cpuCapacity: n.cpu[0], cpuAllocatable: n.cpu[1],
        memoryCapacity: n.memory[0], memoryAllocatable: n.memory[1],
        // Left out when nobody measured them, never estimated.
        ...(usage ? {
            cpuUsage: usage[0], cpuUsagePercent: Math.round((usage[0] * 100) / n.cpu[0]),
            memoryUsage: usage[1], memoryUsagePercent: Math.round((usage[1] * 100) / n.memory[0]),
        } : {}),
        podsCapacity: n.podSlots[0], podsAllocatable: n.podSlots[1], ...(ctx.restricted ? {} : { podCount: POD_COUNT_BY_NODE.get(n.name) }),
        age: goAge(n.ageSec), osImage: n.osImage, kernelVersion: n.kernelVersion, containerRuntime: n.containerRuntime, architecture: n.arch,
    }
}
const listNodes = (ctx) => ({
    ...clusterList(ctx, 'nodes', NODES, (n) => nodeInfo(ctx, n)),
    podCountsAvailable: !ctx.restricted,
    metricsAvailable: listed(ctx, NODES).some((n) => measuredUsage(ctx, n) !== null),
})

// ── Workloads ────────────────────────────────────────────────────────────────
const replicaFields = (w) => ({ name: w.name, namespace: w.namespace, replicas: `${w.ready}/${w.desired}`, readyCount: w.ready, desiredCount: w.desired, images: w.images, age: goAge(w.ageSec) })
const listDeployments = (ctx) => namespacedList(ctx, 'deployments', DEPLOYMENTS, (d) => ({ ...replicaFields(d), ...opt('selector', sortedKeys(d.selector)) }))
const listStatefulSets = (ctx) => namespacedList(ctx, 'statefulSets', STATEFUL_SETS, (w) => ({ ...replicaFields(w), ...opt('selector', sortedKeys(w.selector)) }))
const listDaemonSets = (ctx) => namespacedList(ctx, 'daemonSets', DAEMON_SETS, (d) => ({
    name: d.name, namespace: d.namespace, desired: d.desired, current: d.current, ready: d.ready, available: d.available, images: d.images, age: goAge(d.ageSec),
    ...opt('selector', sortedKeys(d.selector)), ...opt('nodeSelector', sortedKeys(d.nodeSelector)),
}))
const listCronJobs = (ctx) => namespacedList(ctx, 'cronJobs', CRON_JOBS, (c) => ({
    name: c.name, namespace: c.namespace, schedule: c.schedule,
    lastScheduleTime: c.lastSec === null ? 'Never' : `${goAge(c.lastSec)} ago`,
    suspend: c.suspend, active: c.active, age: goAge(c.ageSec),
    ...opt('timeZone', c.timeZone),
    ...(c.lastSec === null ? {} : { lastScheduledAt: rfc3339(at(c.lastSec)) }),
    ...(c.successSec === null ? {} : { lastSuccessfulAt: rfc3339(at(c.successSec)) }),
    concurrencyPolicy: c.policy,
    // Pointers in Go: absent when unset, sent when 0.
    ...(c.deadline === undefined ? {} : { startingDeadlineSeconds: c.deadline }),
    successfulJobsHistoryLimit: c.keepSuccessful, failedJobsHistoryLimit: c.keepFailed,
}))

const RESTARTABLE = { deployment: 'Deployment', deployments: 'Deployment', statefulset: 'StatefulSet', statefulsets: 'StatefulSet', daemonset: 'DaemonSet', daemonsets: 'DaemonSet' }
const API_RESOURCE = { Deployment: 'deployments.apps', StatefulSet: 'statefulsets.apps', DaemonSet: 'daemonsets.apps' }
const findWorkload = (kind, namespace, name) => WORKLOADS_BY_KIND[kind].find((w) => w.namespace === namespace && w.name === name)

/** `binding:"required"` on a pointer field: the key has to be there, with a value. 0 and false are values. */
const requirePresent = (value, struct, goField) => {
    if (value === undefined || value === null) fail(400, 'INVALID_REQUEST', `Key: '${struct}.${goField}' Error:Field validation for '${goField}' failed on the 'required' tag`)
}
// The kind in the URL is matched as written: "deployment" and "deployments" are known, "Deployment" is not.
function restartWorkload(ctx) {
    const { kind, namespace, name } = ctx.params
    const workloadKind = RESTARTABLE[kind]
    if (!workloadKind) fail(400, 'INVALID_KIND', `Unsupported workload kind: ${kind}`)
    if (!findWorkload(workloadKind, namespace, name)) fail(404, 'NOT_FOUND', `${API_RESOURCE[workloadKind]} "${name}" not found`)
    return { success: true, message: `Rolling restart triggered for ${kind}/${name}` }
}
function scaleWorkload(ctx) {
    const { kind, namespace, name } = ctx.params
    // ScaleRequest.Replicas is a pointer with `binding:"required,min=0"`: it must be present, and 0 is allowed.
    const { replicas } = bind(ctx, 'ScaleRequest')
    requirePresent(replicas, 'ScaleRequest', 'Replicas')
    if (typeof replicas !== 'number') fail(400, 'INVALID_REQUEST', `json: cannot unmarshal ${typeof replicas} into Go struct field ScaleRequest.replicas of type int32`)
    if (!Number.isInteger(replicas) || Math.abs(replicas) > 2147483647) fail(400, 'INVALID_REQUEST', `json: cannot unmarshal number ${replicas} into Go struct field ScaleRequest.replicas of type int32`)
    if (replicas < 0) fail(400, 'INVALID_REQUEST', "Key: 'ScaleRequest.Replicas' Error:Field validation for 'Replicas' failed on the 'min' tag")
    const workloadKind = RESTARTABLE[kind]
    if (!workloadKind || workloadKind === 'DaemonSet') fail(400, 'INVALID_KIND', `Scaling not supported for kind: ${kind}`)
    const workload = findWorkload(workloadKind, namespace, name)
    if (!workload) fail(404, 'NOT_FOUND', `${API_RESOURCE[workloadKind]} "${name}" not found`)
    // Only the counts change: a healthy workload is ready at its new size, a degraded one keeps its ready pods.
    workload.ready = workload.ready >= workload.desired ? replicas : Math.min(workload.ready, replicas)
    workload.desired = replicas
    workload.total = replicas
    return { success: true, message: `Scaled ${kind}/${name} to ${replicas} replicas` }
}
function suspendCronJob(ctx) {
    const { namespace, name } = ctx.params
    // SuspendRequest.Suspend is a pointer: a body without the field is refused instead of being read as "resume".
    const { suspend } = bind(ctx, 'SuspendRequest')
    requirePresent(suspend, 'SuspendRequest', 'Suspend')
    if (typeof suspend !== 'boolean') fail(400, 'INVALID_REQUEST', `json: cannot unmarshal ${typeof suspend} into Go struct field SuspendRequest.suspend of type bool`)
    const job = CRON_JOBS.find((c) => c.namespace === namespace && c.name === name)
    if (!job) fail(404, 'NOT_FOUND', `cronjobs.batch "${name}" not found`)
    job.suspend = suspend
    return { success: true, message: `CronJob ${name} ${suspend ? 'suspended' : 'resumed'}` }
}

// ── Network ──────────────────────────────────────────────────────────────────
const portText = (p, withNodePort = true) => (withNodePort && p.nodePort ? `${p.port}:${p.nodePort}/${p.protocol}` : `${p.port}/${p.protocol}`)
/** What the endpoint slices of a service would say: the pods it selects that run and have an address. */
function serviceEndpoints(s) {
    if (!s.selector) return { ready: s.endpoints?.[0] ?? 0, notReady: s.endpoints?.[1] ?? 0 }
    const pods = PODS.filter((p) => p.namespace === s.namespace && p.ip && !['Succeeded', 'Failed'].includes(p.phase) && matchesLabels(s.selector, p.labels))
    const ready = pods.filter((p) => p.ready).length
    return { ready, notReady: pods.length - ready }
}
/** "restricted" also hides the endpoint slices: the services then come without counts, never with zeros. */
const listServices = (ctx) => {
    const endpointsAvailable = !ctx.restricted
    return {
        ...namespacedList(ctx, 'services', SERVICES, (s) => ({
            name: s.name, namespace: s.namespace, type: s.type, clusterIP: s.clusterIP, ports: s.ports.map((p) => portText(p)), age: goAge(s.ageSec),
            portDetails: s.ports.map((p) => ({ ...opt('name', p.name), port: p.port, targetPort: p.targetPort, ...opt('nodePort', p.nodePort), protocol: p.protocol, ...opt('appProtocol', p.appProtocol) })),
            ...opt('selector', sortedKeys(s.selector)), ...opt('externalIPs', s.externalIPs), ...opt('externalAddresses', s.externalAddresses), ...opt('externalName', s.externalName),
            ...opt('sessionAffinity', s.sessionAffinity), ...opt('ipFamilies', s.ipFamilies), ...opt('externalTrafficPolicy', s.externalTrafficPolicy),
            headless: s.clusterIP === 'None',
            ...(endpointsAvailable && s.type !== 'ExternalName' ? { endpoints: serviceEndpoints(s) } : {}),
        })),
        endpointsAvailable,
    }
}
const serviceBackend = (name, port = '80') => ({ service: { name, port } })
/** The rules of an ingress: its own when the fixture spells them out, otherwise one path per host. */
const ingressRuleList = (i) => i.rules ?? ingressRules(i).map(([host, backend]) => ({ host, paths: [{ path: '/', pathType: 'Prefix', backend: serviceBackend(backend) }] }))
const listIngresses = (ctx) => namespacedList(ctx, 'ingresses', INGRESSES, (i) => ({
    name: i.name, namespace: i.namespace, hosts: i.hosts, address: i.address, class: i.class, age: goAge(i.ageSec),
    addresses: i.addresses, rules: ingressRuleList(i), tls: i.tls, ...opt('defaultBackend', i.defaultBackend),
}))
const listNetworkPolicies = (ctx) => namespacedList(ctx, 'networkPolicies', NETWORK_POLICIES, (n) => ({
    name: n.name, namespace: n.namespace,
    podSelector: n.selector ? Object.entries(n.selector).map(([key, value]) => `${key}=${value}`).sort().join(', ') : '(all pods)',
    policyTypes: n.policyTypes, age: goAge(n.ageSec),
    podSelectorDetail: { ...opt('matchLabels', sortedKeys(n.selector)), ...opt('matchExpressions', n.expressions) },
    ingressRules: n.ingress, egressRules: n.egress,
}))

// ── Storage ──────────────────────────────────────────────────────────────────
const listPVCs = (ctx) => namespacedList(ctx, 'pvcs', PVCS, (c) => ({
    name: c.name, namespace: c.namespace, status: c.status, capacity: c.capacity, accessModes: c.accessModes, storageClass: c.storageClass, volumeName: c.volumeName, age: goAge(c.ageSec),
}))
const listPVs = (ctx) => clusterList(ctx, 'pvs', PVS, (v) => ({
    name: v.name, capacity: v.capacity, accessModes: v.accessModes, reclaimPolicy: v.reclaimPolicy, status: v.status, claim: v.claim, storageClass: v.storageClass, age: goAge(v.ageSec),
}))
const listStorageClasses = (ctx) => clusterList(ctx, 'storageClasses', STORAGE_CLASSES, (s) => ({
    name: s.name, provisioner: s.provisioner, reclaimPolicy: s.reclaimPolicy, volumeBinding: s.volumeBinding, allowExpansion: s.allowExpansion, isDefault: s.isDefault, age: goAge(s.ageSec),
}))

// ── RBAC (an access grant adds a ServiceAccount, a Role and a RoleBinding, and a token Secret when permanent) ──
const grantAge = (grant) => Math.max(0, Math.floor((BOOT - grant.createdAt.getTime()) / 1000))
const withGrants = (items, toItem) => [...items, ...ACCESS_GRANTS.map(toItem)].sort(byNamespaceThenName)
const allServiceAccounts = () => withGrants(SERVICE_ACCOUNTS, (g) => ({ namespace: g.namespace, name: `${g.name}-sa`, secretsCount: 0, ageSec: grantAge(g) }))
const allRoles = () => withGrants(ROLES, (g) => ({ namespace: g.namespace, name: `${g.name}-role`, rules: [rule(g.verbs, g.resources, ['', 'apps', 'batch', 'extensions'])], ageSec: grantAge(g) }))
const allRoleBindings = () => withGrants(ROLE_BINDINGS, (g) => ({ namespace: g.namespace, name: `${g.name}-binding`, roleKind: 'Role', roleRef: `${g.name}-role`, subjects: [`ServiceAccount:${g.name}-sa`], ageSec: grantAge(g) }))
const allSecrets = () => [
    ...SECRETS,
    ...ACCESS_GRANTS.filter((g) => g.expiresAt === null).map((g) => ({ namespace: g.namespace, name: `${g.name}-token`, type: 'kubernetes.io/service-account-token', data: { 'ca.crt': FAKE_CERT, namespace: g.namespace, token: 'not-a-real-token' }, ageSec: grantAge(g) })),
].sort(byNamespaceThenName)

const listServiceAccounts = (ctx) => namespacedList(ctx, 'serviceAccounts', allServiceAccounts(), (s) => ({ name: s.name, namespace: s.namespace, secretsCount: s.secretsCount, age: goAge(s.ageSec) }))
const listRoles = (ctx) => namespacedList(ctx, 'roles', allRoles(), (r) => ({ name: r.name, namespace: r.namespace, rules: r.rules, age: goAge(r.ageSec) }))
const listClusterRoles = (ctx) => clusterList(ctx, 'clusterRoles', CLUSTER_ROLES, (r) => ({ name: r.name, rules: r.rules, age: goAge(r.ageSec) }))
const listRoleBindings = (ctx) => namespacedList(ctx, 'roleBindings', allRoleBindings(), (b) => ({ name: b.name, namespace: b.namespace, roleRef: b.roleRef, roleKind: b.roleKind, subjects: b.subjects, age: goAge(b.ageSec) }))
const listClusterRoleBindings = (ctx) => clusterList(ctx, 'clusterRoleBindings', CLUSTER_ROLE_BINDINGS, (b) => ({ name: b.name, roleRef: b.roleRef, roleKind: b.roleKind, subjects: b.subjects, age: goAge(b.ageSec) }))

// ── Autoscaling and events ───────────────────────────────────────────────────
const listHPAs = (ctx) => namespacedList(ctx, 'hpas', HPAS, ({ ageSec, ...hpa }) => ({ ...hpa, age: goAge(ageSec) }))

/** The fields the frontend filters on, as a Kubernetes field selector ("a=b,c=d"). */
const EVENT_FIELDS = { 'involvedObject.name': 'name', 'involvedObject.kind': 'kind', 'involvedObject.namespace': 'objectNs', 'type': 'type', 'reason': 'reason' }
function listEvents(ctx) {
    const requirements = ctx.query('fieldSelector').split(',').filter(Boolean).map((part) => {
        const [field, value = ''] = part.split(/==?/)
        if (!EVENT_FIELDS[field.trim()]) fail(400, 'BAD_REQUEST', `field label not supported: ${field.trim()}`)
        return [EVENT_FIELDS[field.trim()], value.trim()]
    })
    const matching = EVENTS.filter((e) => requirements.every(([key, value]) => e[key] === value))
    return namespacedList(ctx, 'events', matching, (e) => ({
        type: e.type, reason: e.reason, objectKind: e.kind, objectName: e.name, objectNs: e.objectNs, message: e.message, count: e.count,
        firstSeen: goAge(e.firstSec), lastSeen: localStamp(at(e.lastSec)), lastSeenAge: goAge(e.lastSec), sourceComponent: e.source,
    }))
}

// ── Helm ─────────────────────────────────────────────────────────────────────
const releaseInfo = (r) => ({
    name: r.name, namespace: r.namespace, revision: r.revision, status: r.status, chart: r.chart, chartVersion: r.chartVersion, appVersion: r.appVersion, updated: localStamp(at(r.updatedSec)),
})
function listHelmReleases(ctx) {
    const namespace = ctx.query('namespace')
    const everywhere = namespace === '' || namespace === 'all'
    const releases = listed(ctx, HELM_RELEASES).filter((r) => everywhere || r.namespace === namespace)
    return { releases: releases.map(releaseInfo), count: releases.length }
}
function findRelease(ctx) {
    const release = HELM_RELEASES.find((r) => r.namespace === ctx.params.namespace && r.name === ctx.params.name)
    if (!release) fail(404, 'NOT_FOUND', 'release: not found')
    return release
}
function getHelmRelease(ctx) {
    const release = findRelease(ctx)
    return { ...releaseInfo(release), ...opt('notes', release.notes), values: sortedKeys(release.values), manifest: helmManifest(release) }
}
function getHelmValues(ctx) {
    const release = findRelease(ctx)
    return { name: release.name, namespace: release.namespace, values: toYaml(release.values) } // "null\n" without user values
}
function getHelmHistory(ctx) {
    const release = findRelease(ctx)
    return { name: release.name, namespace: release.namespace, history: helmHistory(release) } // the ?max= parameter has no effect in the backend either
}

// ── ConfigMaps and Secrets ───────────────────────────────────────────────────
const keysOf = (item) => Object.keys(item.data).sort()
const binaryKeysOf = (item) => Object.keys(item.binarySizes).sort().map((key) => ({ key, size: item.binarySizes[key] }))
const listConfigMaps = (ctx) => namespacedList(ctx, 'configMaps', CONFIG_MAPS, (c) => ({ name: c.name, namespace: c.namespace, keys: keysOf(c), ...opt('binaryData', binaryKeysOf(c)), age: goAge(c.ageSec) }))
const listSecrets = (ctx) => namespacedList(ctx, 'secrets', allSecrets(), (s) => ({ name: s.name, namespace: s.namespace, type: s.type, keys: keysOf(s), age: goAge(s.ageSec) }))

/** Service accounts that reference a secret: image pull secrets and legacy token secrets. */
const SECRET_SERVICE_ACCOUNTS = { 'registry-credentials': ['default'], 'legacy-jenkins-agent-token-x7k2p': ['legacy-jenkins-agent'] }
/** Cron jobs whose job template uses a ConfigMap or Secret, as "namespace/name". */
const CRON_JOB_USES = {
    configMaps: { 'feature-flags': ['default/cache-warmer'], 'payments-api-config': ['payments/currency-rates-sync'] },
    secrets: { 'db-credentials': ['default/db-migrate', 'default/report-generator'], 'payments-db-credentials': ['payments/settlement-reconciliation'] },
}
/**
 * What uses a ConfigMap or Secret, in the order the backend looks: pods, deployments, stateful sets, daemon sets,
 * cron jobs, and for secrets service accounts and ingresses. Kinds it could not list are in `unchecked`.
 */
function references(ctx, kind, namespace, name) {
    const unchecked = !ctx.restricted ? [] : kind === 'secrets' ? ['CronJob', 'Ingress'] : ['CronJob']
    const users = Object.entries(WORKLOADS_BY_KIND).flatMap(([workloadKind, workloads]) =>
        workloads.filter((w) => w.namespace === namespace && w.uses[kind]?.includes(name)).map((w) => [workloadKind, w.name]))
    const owned = PODS.filter((p) => p.namespace === namespace && p.owner && users.some(([workloadKind, workload]) => p.owner.kind === workloadKind && p.owner.name === workload))
    const accounts = kind === 'secrets' && SERVICE_ACCOUNTS.some((s) => s.namespace === namespace) ? SECRET_SERVICE_ACCOUNTS[name] ?? [] : []
    const here = (qualified = []) => qualified.filter((q) => q.startsWith(`${namespace}/`)).map((q) => q.slice(namespace.length + 1))
    const found = [
        ...owned.map((p) => ['Pod', p.name]),
        ...users,
        ...here(CRON_JOB_USES[kind][name]).map((cron) => ['CronJob', cron]),
        ...accounts.map((account) => ['ServiceAccount', account]),
        ...(kind === 'secrets' ? INGRESSES.filter((i) => i.namespace === namespace && i.tls.some((t) => t.secretName === name)).map((i) => ['Ingress', i.name]) : []),
    ]
    return { referencedBy: found.filter(([k]) => !unchecked.includes(k)).map(([k, n]) => ({ kind: k, name: n, namespace })), unchecked }
}
function getConfigMap(ctx) {
    const { namespace, name } = ctx.params
    const configMapItem = CONFIG_MAPS.find((c) => c.namespace === namespace && c.name === name)
    if (!configMapItem) fail(404, 'NOT_FOUND', `failed to get configmap ${namespace}/${name}: configmaps "${name}" not found`)
    return { name, namespace, keys: keysOf(configMapItem), ...opt('data', sortedKeys(configMapItem.data)), ...opt('binaryData', binaryKeysOf(configMapItem)), age: goAge(configMapItem.ageSec), ...references(ctx, 'configMaps', namespace, name) }
}
const findSecret = (namespace, name) => allSecrets().find((s) => s.namespace === namespace && s.name === name)
function getSecret(ctx) {
    const { namespace, name } = ctx.params
    const secretItem = findSecret(namespace, name)
    if (!secretItem) fail(404, 'NOT_FOUND', 'Secret not found')
    return { name, namespace, type: secretItem.type, keys: keysOf(secretItem), age: goAge(secretItem.ageSec), ...references(ctx, 'secrets', namespace, name) }
}
function revealSecret(ctx) {
    const { namespace, name } = ctx.params
    const secretItem = findSecret(namespace, name)
    if (!secretItem) fail(404, 'NOT_FOUND', `failed to get secret ${namespace}/${name}: secrets "${name}" not found`)
    // Placeholders only, see FAKE. A value that is not UTF-8 is sent as base64 and described in "binary".
    const data = {}
    const binary = {}
    for (const key of keysOf(secretItem)) {
        const value = secretItem.data[key]
        data[key] = Buffer.isBuffer(value) ? value.toString('base64') : value
        if (Buffer.isBuffer(value)) binary[key] = { encoding: 'base64', size: value.length }
    }
    return { name, namespace, data, ...opt('binary', binary) }
}

// ── YAML view and edit ───────────────────────────────────────────────────────
const ACCESS_MODE_NAMES = { RWO: 'ReadWriteOnce', ROX: 'ReadOnlyMany', RWX: 'ReadWriteMany', RWOP: 'ReadWriteOncePod' }
const podTemplateSpec = (containers) => ({
    containers: containers.map((c) => ({ name: c.name, image: c.image, imagePullPolicy: 'IfNotPresent', resources: { requests: { cpu: '100m', memory: '128Mi' } } })),
    restartPolicy: 'Always', serviceAccountName: 'default', terminationGracePeriodSeconds: 30,
})
/** The containers of a workload's pod template: those of one of its pods, so the names agree with the pod views. */
const workloadContainers = (kind, w) =>
    PODS.find((p) => p.namespace === w.namespace && p.owner?.kind === kind && p.owner.name === w.name)?.containers
    ?? w.images.map((image, i) => ({ name: i === 0 ? w.name : `sidecar-${i}`, image }))
const workloadManifest = (apiVersion, kind, w, spec, status) => ({
    apiVersion, kind,
    metadata: { name: w.name, namespace: w.namespace, labels: w.selector, annotations: { 'deployment.kubernetes.io/revision': '3' } },
    spec: { selector: { matchLabels: w.selector }, template: { metadata: { labels: w.selector }, spec: podTemplateSpec(workloadContainers(kind, w)) }, ...spec },
    status,
})
const subjectManifest = (text, namespace) => {
    const [kind, ...rest] = text.split(':')
    const name = rest.join(':')
    return kind === 'ServiceAccount' ? { kind, name, namespace: namespace || 'kube-system' } : { apiGroup: 'rbac.authorization.k8s.io', kind, name }
}
const ruleManifest = (r) => (r.resources === null ? { nonResourceURLs: ['*'], verbs: r.verbs } : { apiGroups: r.apiGroups, resources: r.resources, verbs: r.verbs })
/** A Deployment owns its pods through a ReplicaSet, whose name is the pod name without its last segment. */
function ownerReferences(p) {
    if (!p.owner) return []
    const viaReplicaSet = p.owner.kind === 'Deployment'
    return [{
        apiVersion: { Job: 'batch/v1', Node: 'v1' }[p.owner.kind] ?? 'apps/v1',
        kind: viaReplicaSet ? 'ReplicaSet' : p.owner.kind,
        name: viaReplicaSet ? p.name.replace(/-[^-]+$/, '') : p.owner.name,
        controller: true,
    }]
}
const numberOrName = (port) => (/^\d+$/.test(port) ? Number(port) : port)
const addressManifest = (address) => (/^[\d.]+$|:/.test(address) ? { ip: address } : { hostname: address })
const backendManifest = ({ service: target, resource }) => (target ? { service: { name: target.name, port: /^\d+$/.test(target.port) ? { number: Number(target.port) } : { name: target.port } } } : { resource })
const policyRuleManifest = (side) => (r) => ({
    ...opt(side, r.peers),
    ...opt('ports', r.ports.map((p) => ({ protocol: p.protocol, ...(p.port ? { port: numberOrName(p.port) } : {}), ...opt('endPort', p.endPort) }))),
})
const inNamespace = (items, namespace, name) => items.find((item) => item.namespace === namespace && item.name === name)
const named = (items, name) => items.find((item) => item.name === name)

/**
 * A plausible manifest per resource type, built from the fixtures. Like the backend, the result has no
 * managedFields, uid, creationTimestamp or generation. getYaml adds the resourceVersion. Secrets are missing
 * on purpose: the YAML endpoints refuse them.
 * Each entry is [qualified resource name for "not found" errors, builder(namespace, name)].
 */
const MANIFESTS = {
    pods: ['pods', (ns, name) => {
        const p = findPod(ns, name)
        return p && {
            apiVersion: 'v1', kind: 'Pod',
            metadata: { name, namespace: ns, ...opt('labels', p.labels), ...opt('annotations', p.annotations), ...opt('ownerReferences', ownerReferences(p)) },
            spec: { ...podTemplateSpec(p.containers), ...opt('nodeName', p.node), ...opt('priorityClassName', p.priorityClassName), ...opt('priority', p.priority), schedulerName: 'default-scheduler', ...opt('nodeSelector', p.scheduling?.nodeSelector), ...opt('tolerations', p.scheduling?.tolerations) },
            status: { phase: p.phase, ...opt('podIP', p.ip), ...opt('hostIP', p.node && nodeIp(p.node)), qosClass: p.qosClass, startTime: rfc3339(at(p.ageSec)) },
        }
    }],
    deployments: ['deployments.apps', (ns, name) => {
        const d = inNamespace(DEPLOYMENTS, ns, name)
        return d && workloadManifest('apps/v1', 'Deployment', d, { replicas: d.desired, strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: '25%', maxUnavailable: '25%' } } }, { replicas: d.total, readyReplicas: d.ready, updatedReplicas: d.total, availableReplicas: d.ready })
    }],
    statefulsets: ['statefulsets.apps', (ns, name) => {
        const s = inNamespace(STATEFUL_SETS, ns, name)
        return s && workloadManifest('apps/v1', 'StatefulSet', s, { replicas: s.desired, serviceName: s.name, podManagementPolicy: 'OrderedReady' }, { replicas: s.desired, readyReplicas: s.ready })
    }],
    daemonsets: ['daemonsets.apps', (ns, name) => {
        const d = inNamespace(DAEMON_SETS, ns, name)
        return d && workloadManifest('apps/v1', 'DaemonSet', d, { updateStrategy: { type: 'RollingUpdate' } }, { desiredNumberScheduled: d.desired, currentNumberScheduled: d.current, numberReady: d.ready, numberAvailable: d.available })
    }],
    replicasets: ['replicasets.apps', () => null],
    cronjobs: ['cronjobs.batch', (ns, name) => {
        const c = inNamespace(CRON_JOBS, ns, name)
        return c && {
            apiVersion: 'batch/v1', kind: 'CronJob', metadata: { name, namespace: ns },
            spec: { schedule: c.schedule, ...opt('timeZone', c.timeZone), suspend: c.suspend, concurrencyPolicy: c.policy, ...(c.deadline === undefined ? {} : { startingDeadlineSeconds: c.deadline }), successfulJobsHistoryLimit: c.keepSuccessful, failedJobsHistoryLimit: c.keepFailed, jobTemplate: { spec: { backoffLimit: 2, template: { spec: { ...podTemplateSpec([{ name, image: image('library/busybox:1.36') }]), restartPolicy: 'OnFailure' } } } } },
            status: { ...(c.lastSec === null ? {} : { lastScheduleTime: rfc3339(at(c.lastSec)) }), ...(c.successSec === null ? {} : { lastSuccessfulTime: rfc3339(at(c.successSec)) }) },
        }
    }],
    jobs: ['jobs.batch', () => null],
    horizontalpodautoscalers: ['horizontalpodautoscalers.autoscaling', (ns, name) => {
        const h = inNamespace(HPAS, ns, name)
        return h && {
            apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler', metadata: { name, namespace: ns },
            spec: {
                scaleTargetRef: { apiVersion: 'apps/v1', kind: h.targetKind, name: h.targetRef }, minReplicas: h.minReplicas, maxReplicas: h.maxReplicas,
                metrics: h.metrics.map((m) => hpaMetricManifest(m, 'target')), ...opt('behavior', h.behavior),
            },
            status: {
                currentReplicas: h.currentReplicas, desiredReplicas: h.desiredReplicas,
                ...opt('currentMetrics', h.metrics.filter((m) => m.current).map((m) => hpaMetricManifest(m, 'current'))), conditions: h.conditions,
            },
        }
    }],
    services: ['services', (ns, name) => {
        const s = inNamespace(SERVICES, ns, name)
        return s && {
            apiVersion: 'v1', kind: 'Service', metadata: { name, namespace: ns },
            spec: { type: s.type, ...opt('clusterIP', s.clusterIP), ...opt('selector', s.selector), ...opt('ports', s.ports.map((p) => ({ ...opt('name', p.name), port: p.port, targetPort: numberOrName(p.targetPort), protocol: p.protocol, ...opt('nodePort', p.nodePort), ...opt('appProtocol', p.appProtocol) }))), ...opt('externalName', s.externalName), ...opt('externalIPs', s.externalIPs), ...opt('sessionAffinity', s.sessionAffinity), ...opt('ipFamilies', s.ipFamilies), ...opt('externalTrafficPolicy', s.externalTrafficPolicy) },
            status: { loadBalancer: opt('ingress', s.externalAddresses.map(addressManifest)) },
        }
    }],
    ingresses: ['ingresses.networking.k8s.io', (ns, name) => {
        const i = inNamespace(INGRESSES, ns, name)
        return i && {
            apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: { name, namespace: ns, annotations: { 'nginx.ingress.kubernetes.io/proxy-body-size': '64m' } },
            spec: { ...opt('ingressClassName', i.class), ...opt('defaultBackend', i.defaultBackend && backendManifest(i.defaultBackend)), ...opt('tls', i.tls.map((t) => ({ ...opt('hosts', t.hosts), ...opt('secretName', t.secretName) }))), ...opt('rules', ingressRuleList(i).map((r) => ({ ...opt('host', r.host), http: { paths: r.paths.map((path) => ({ ...opt('path', path.path), pathType: path.pathType, backend: backendManifest(path.backend) })) } }))) },
            status: { loadBalancer: opt('ingress', i.addresses.map(addressManifest)) },
        }
    }],
    networkpolicies: ['networkpolicies.networking.k8s.io', (ns, name) => {
        const n = inNamespace(NETWORK_POLICIES, ns, name)
        return n && { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name, namespace: ns }, spec: { podSelector: { ...opt('matchLabels', n.selector), ...opt('matchExpressions', n.expressions) }, policyTypes: n.policyTypes, ...opt('ingress', n.ingress.map(policyRuleManifest('from'))), ...opt('egress', n.egress.map(policyRuleManifest('to'))) } }
    }],
    persistentvolumeclaims: ['persistentvolumeclaims', (ns, name) => {
        const c = inNamespace(PVCS, ns, name)
        return c && {
            apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name, namespace: ns, finalizers: ['kubernetes.io/pvc-protection'] },
            spec: { accessModes: c.accessModes.map((m) => ACCESS_MODE_NAMES[m]), resources: { requests: { storage: c.capacity } }, ...opt('storageClassName', c.storageClass), ...opt('volumeName', c.volumeName), volumeMode: 'Filesystem' },
            status: { phase: c.status, ...(c.status === 'Bound' ? { capacity: { storage: c.capacity }, accessModes: c.accessModes.map((m) => ACCESS_MODE_NAMES[m]) } : {}) },
        }
    }],
    persistentvolumes: ['persistentvolumes', (_ns, name) => {
        const v = named(PVS, name)
        return v && {
            apiVersion: 'v1', kind: 'PersistentVolume', metadata: { name, finalizers: ['kubernetes.io/pv-protection'] },
            spec: { capacity: { storage: v.capacity }, accessModes: v.accessModes.map((m) => ACCESS_MODE_NAMES[m]), persistentVolumeReclaimPolicy: v.reclaimPolicy, ...opt('storageClassName', v.storageClass), ...(v.claim ? { claimRef: { kind: 'PersistentVolumeClaim', namespace: v.claim.split('/')[0], name: v.claim.split('/')[1] } } : {}) },
            status: { phase: v.status },
        }
    }],
    storageclasses: ['storageclasses.storage.k8s.io', (_ns, name) => {
        const s = named(STORAGE_CLASSES, name)
        return s && {
            apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass',
            metadata: { name, ...(s.isDefault ? { annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' } } : {}) },
            provisioner: s.provisioner, reclaimPolicy: s.reclaimPolicy, volumeBindingMode: s.volumeBinding, allowVolumeExpansion: s.allowExpansion,
        }
    }],
    configmaps: ['configmaps', (ns, name) => {
        const c = inNamespace(CONFIG_MAPS, ns, name)
        return c && { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name, namespace: ns }, ...opt('data', c.data), ...opt('binaryData', Object.fromEntries(Object.keys(c.binarySizes).map((key) => [key, 'bm90LWEtcmVhbC1maWxl']))) }
    }],
    serviceaccounts: ['serviceaccounts', (ns, name) => inNamespace(allServiceAccounts(), ns, name) && { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { name, namespace: ns }, automountServiceAccountToken: true }],
    roles: ['roles.rbac.authorization.k8s.io', (ns, name) => {
        const r = inNamespace(allRoles(), ns, name)
        return r && { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'Role', metadata: { name, namespace: ns }, rules: r.rules.map(ruleManifest) }
    }],
    rolebindings: ['rolebindings.rbac.authorization.k8s.io', (ns, name) => {
        const b = inNamespace(allRoleBindings(), ns, name)
        return b && { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: { name, namespace: ns }, roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: b.roleKind, name: b.roleRef }, subjects: b.subjects.map((s) => subjectManifest(s, ns)) }
    }],
    clusterroles: ['clusterroles.rbac.authorization.k8s.io', (_ns, name) => {
        const r = named(CLUSTER_ROLES, name)
        return r && { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRole', metadata: { name }, rules: r.rules.map(ruleManifest) }
    }],
    clusterrolebindings: ['clusterrolebindings.rbac.authorization.k8s.io', (_ns, name) => {
        const b = named(CLUSTER_ROLE_BINDINGS, name)
        return b && { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRoleBinding', metadata: { name }, roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: b.roleKind, name: b.roleRef }, subjects: b.subjects.map((s) => subjectManifest(s, '')) }
    }],
    nodes: ['nodes', (_ns, name) => {
        const n = named(NODES, name)
        return n && {
            apiVersion: 'v1', kind: 'Node', metadata: { name, labels: nodeLabels(n), annotations: nodeAnnotations(n) },
            spec: { providerID: `aws:///${n.zone}/i-0${md5(n.name).slice(0, 16)}`, ...opt('taints', n.taints.map((t) => ({ key: t.key, ...opt('value', t.value), effect: t.effect }))), ...opt('unschedulable', n.unschedulable) },
            status: {
                capacity: { cpu: cpuQuantity(n.cpu[0]), memory: `${Math.floor(n.memory[0] / 1024)}Ki`, pods: String(n.podSlots[0]) },
                allocatable: { cpu: cpuQuantity(n.cpu[1]), memory: `${Math.floor(n.memory[1] / 1024)}Ki`, pods: String(n.podSlots[1]) },
                conditions: n.conditions,
                addresses: [{ type: 'InternalIP', address: nodeIp(n.name) }, { type: 'Hostname', address: n.name }],
                nodeInfo: { architecture: n.arch, containerRuntimeVersion: n.containerRuntime, kernelVersion: n.kernelVersion, kubeletVersion: n.version, operatingSystem: 'linux', osImage: n.osImage },
            },
        }
    }],
    namespaces: ['namespaces', (_ns, name) => NAMESPACES.includes(name) && { apiVersion: 'v1', kind: 'Namespace', metadata: { name, labels: { 'kubernetes.io/metadata.name': name } }, spec: { finalizers: ['kubernetes'] }, status: { phase: 'Active' } }],
}
/** getGVR in handlers/yaml.go accepts singular and plural names, plus "pvc", "pv" and "hpa", in any letter case. */
const YAML_TYPES = Object.fromEntries(Object.keys(MANIFESTS).flatMap((plural) => {
    const singular = plural.endsWith('ies') ? `${plural.slice(0, -3)}y` : plural.endsWith('sses') ? plural.slice(0, -2) : plural.slice(0, -1)
    return [[plural, plural], [singular, plural]]
}))
Object.assign(YAML_TYPES, { pvc: 'persistentvolumeclaims', pv: 'persistentvolumes', hpa: 'horizontalpodautoscalers' })
const SECRET_TYPES = new Set(['secret', 'secrets'])
const CLUSTER_SCOPED_TYPES = new Set(['nodes', 'namespaces', 'persistentvolumes', 'storageclasses', 'clusterroles', 'clusterrolebindings'])

/** The API server's answer for a URL in the wrong scope, such as a namespaced resource requested without a namespace. */
const NO_SUCH_RESOURCE = 'the server could not find the requested resource'
/** handlers/yaml.go, MaxYAMLBodyBytes. */
const MAX_YAML_BODY = 4 * 1024 * 1024

/**
 * Finds the object a YAML request addresses: { key, object } or { key, missing } with the API server's error text.
 * The route always has a namespace segment. "_" stands for "none", and the segment is ignored for
 * cluster-scoped kinds. A custom resource (?group=&version=) is namespaced exactly when a namespace is given.
 */
function yamlTarget(ctx) {
    const { resourceType, name } = ctx.params
    const group = ctx.query('group')
    const version = ctx.query('version')
    if (group !== '' && version !== '') {
        const namespace = ctx.params.namespace === '_' ? '' : ctx.params.namespace
        const key = `${group}/${version}/${resourceType}/${namespace}/${name}`
        const definition = CUSTOM_RESOURCES.find((r) => r.group === group && r.version === version && r.name === resourceType)
        if (!definition || definition.namespaced !== (namespace !== '')) return { key, missing: NO_SUCH_RESOURCE }
        const item = definition.items.find((i) => i.metadata.name === name && (!definition.namespaced || i.metadata.namespace === namespace))
        if (!item) return { key, missing: `${resourceType}.${group} "${name}" not found` }
        const { uid, creationTimestamp, generation, ...metadata } = item.metadata
        return { key, object: { ...item, metadata } }
    }
    if (SECRET_TYPES.has(resourceType.toLowerCase())) {
        fail(403, 'SECRETS_NOT_EDITABLE', 'Secrets cannot be viewed or edited as YAML, because that would show every value. Open the secret and use Reveal to see its values.')
    }
    const type = YAML_TYPES[resourceType.toLowerCase()]
    if (!type) fail(400, 'INVALID_RESOURCE_TYPE', `Unsupported resource type: ${resourceType}`)
    const clusterScoped = CLUSTER_SCOPED_TYPES.has(type)
    const namespace = clusterScoped || ctx.params.namespace === '_' ? '' : ctx.params.namespace
    const key = `${type}/${namespace}/${name}`
    if (!clusterScoped && namespace === '') return { key, missing: NO_SUCH_RESOURCE }
    const [resource, build] = MANIFESTS[type]
    const object = build(namespace, name)
    return object ? { key, object } : { key, missing: `${resource} "${name}" not found` }
}
/** The object's current version: of its last edit, of the fixture, or an invented one that stays the same. */
const currentVersion = ({ key, object }) => state.resourceVersions.get(key) ?? object.metadata.resourceVersion ?? String(100000 + parseInt(md5(key).slice(0, 5), 16))
/** The line of a key directly below metadata in a manifest in block style, or null: { index of the line, indent, value as written }. */
function metadataLine(lines, key) {
    let indent = null // of the keys directly below "metadata:"
    for (let index = lines.findIndex((line) => /^metadata:\s*(#.*)?$/.test(line)) + 1; index > 0 && index < lines.length; index += 1) {
        const line = lines[index]
        if (line.trim() === '' || line.trimStart().startsWith('#')) continue
        const depth = line.length - line.trimStart().length
        if (depth === 0) return null
        indent ??= depth
        const match = depth === indent && new RegExp(`^${key}:\\s*("[^"]*"|'[^']*'|[^\\s#]*)`).exec(line.trimStart())
        if (match) return { index, indent, value: match[1] }
    }
    return null
}
function getYaml(ctx) {
    const { resourceType, namespace, name } = ctx.params
    const target = yamlTarget(ctx)
    if (target.missing) fail(404, 'NOT_FOUND', target.missing)
    const { object } = target
    const manifest = () => toYaml({ ...object, metadata: { ...object.metadata, resourceVersion: currentVersion(target) } })
    return { yaml: state.yamlEdits.get(target.key) ?? manifest(), resourceType, name, namespace } // the namespace segment is echoed as sent
}
/**
 * What is wrong with the first document of a manifest, worded like the backend's parser, or null.
 *
 * An approximation, not a YAML parser. The backend parses strictly (parseManifest in internal/k8s/manifest.go);
 * this finds the slips people make in an editor: a flow list or map that is not closed or is closed wrongly, a
 * quote without its end, and a key that is there twice at the top level or directly below metadata or spec.
 * Anything else it does not understand passes.
 */
function yamlProblem(text) {
    const lines = text.split('\n')
    const duplicates = []
    const seen = new Map() // the keys of the top level (''), metadata and spec
    let section = '' // the top-level key the current line is below
    let sectionIndent = null // of the keys directly below it
    let started = false

    /** Reads a quoted scalar from its opening quote. Returns the position after its end, or null at the end of the text. */
    const skipQuoted = (row, column) => {
        const quote = lines[row][column]
        for (let at = column + 1; row < lines.length; row += 1, at = 0) {
            for (; at < lines[row].length; at += 1) {
                if (quote === '"' && lines[row][at] === '\\') at += 1
                else if (lines[row][at] === quote) {
                    if (quote === "'" && lines[row][at + 1] === "'") at += 1
                    else return { row, column: at + 1 }
                }
            }
        }
        return null
    }
    /** Reads a flow list or map from its opening bracket. Returns the position after its end, or { problem }. */
    const skipFlow = (row, column) => {
        const open = []
        const expected = () => `did not find expected ',' or '${open.at(-1)}'`
        const first = row
        let tokenStart = true // a quote opens a scalar only where a value or key can start
        for (let at = column; row < lines.length; row += 1, at = 0) {
            while (at < lines[row].length) {
                const char = lines[row][at]
                if (char === '#' && (at === 0 || /\s/.test(lines[row][at - 1]))) break
                if (tokenStart && (char === '"' || char === "'")) {
                    const end = skipQuoted(row, at)
                    if (!end) return { problem: `line ${lines.length}: found unexpected end of stream` }
                    ;({ row, column: at } = end)
                    tokenStart = false
                    continue
                }
                if (char === '[' || char === '{') open.push(char === '[' ? ']' : '}')
                else if (char === ']' || char === '}') {
                    if (open.at(-1) !== char) return { problem: `line ${row + 1}: ${expected()}` }
                    open.pop()
                    if (open.length === 0) return { row, column: at + 1 }
                }
                if (/[[{,:]/.test(char)) tokenStart = true
                else if (/\S/.test(char)) tokenStart = false
                at += 1
            }
        }
        const nothingInside = lines.slice(first).join(' ').slice(column + 1).trim() === ''
        return { problem: `line ${first + 1}: ${nothingInside ? 'did not find expected node content' : expected()}` }
    }

    for (let row = 0; row < lines.length; row += 1) {
        const line = lines[row]
        if (/^(---|\.\.\.)(\s|$)/.test(line)) {
            if (started) break // the next document
            continue
        }
        if (line.trim() === '' || line.trimStart().startsWith('#')) continue
        started = true
        const indent = line.length - line.trimStart().length
        const [prefix, dashes] = /^\s*((?:-\s+)*)/.exec(line)
        const key = /^("[^"]*"|'[^']*'|[^\s"'[\]{}#&*!|>%@`][^:#]*?)\s*:(?=\s|$)/.exec(line.slice(prefix.length))

        if (key && dashes === '') {
            const name = key[1].replace(/^(["'])(.*)\1$/, '$2')
            if (indent === 0) {
                section = name
                sectionIndent = null
            } else sectionIndent ??= indent
            const scope = indent === 0 ? '' : indent === sectionIndent && (section === 'metadata' || section === 'spec') ? section : null
            if (scope !== null) {
                const keys = seen.get(scope) ?? seen.set(scope, new Set()).get(scope)
                if (keys.has(name)) duplicates.push(`  line ${row + 1}: key ${JSON.stringify(name)} already set in map`)
                keys.add(name)
            }
        }

        const rest = line.slice(prefix.length + (key ? key[0].length : 0))
        const start = line.length - rest.trimStart().length
        if (/^[|>][-+\d]*\s*(#.*)?$/.test(rest.trimStart())) {
            // A block of text: everything indented deeper than its key.
            while (row + 1 < lines.length && (lines[row + 1].trim() === '' || lines[row + 1].search(/\S/) > indent)) row += 1
            continue
        }
        const opening = line[start]
        if (opening !== '[' && opening !== '{' && opening !== '"' && opening !== "'") continue
        const end = opening === '[' || opening === '{' ? skipFlow(row, start) : skipQuoted(row, start)
        if (!end) return `yaml: line ${lines.length}: found unexpected end of stream`
        if (end.problem) return `yaml: ${end.problem}`
        if (!/^\s*(#.*|:.*)?$/.test(lines[end.row].slice(end.column))) return `yaml: line ${end.row + 1}: did not find expected key`
        row = end.row
    }
    return duplicates.length > 0 ? `yaml: unmarshal errors:\n${duplicates.join('\n')}` : null
}
function applyYaml(ctx) {
    const { name } = ctx.params
    const target = yamlTarget(ctx) // before the body, as in the backend
    const { yaml = '' } = bind(ctx, 'ApplyYAMLRequest', [], 'Invalid request body: ')
    if (typeof yaml !== 'string') fail(400, 'INVALID_REQUEST', `Invalid request body: json: cannot unmarshal ${typeof yaml} into Go struct field ApplyYAMLRequest.yaml of type string`)
    // The mock has no YAML parser. It rejects the mistakes that are cheap to detect: tabs, what yamlProblem finds,
    // a second document, a document that is not a mapping, one with nothing in it, and one for another object.
    const content = yaml.split('\n').filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#') && line.trim() !== '---')
    const tabbed = yaml.split('\n').findIndex((line) => /^ *\t/.test(line))
    if (tabbed >= 0) fail(400, 'YAML_ERROR', `Invalid YAML: yaml: line ${tabbed + 1}: found character that cannot start any token`)
    const problem = yamlProblem(yaml)
    if (problem) fail(400, 'YAML_ERROR', `Invalid YAML: ${problem}`)
    const documents = yaml.split(/^(?:---|\.\.\.)(?=\s|$)/m).filter((text) => text.split('\n').some((line) => line.trim() !== '' && !line.trimStart().startsWith('#')))
    if (documents.length > 1) fail(400, 'YAML_ERROR', 'Invalid YAML: there is more than one YAML document, separated by "---"; this editor changes one object, so keep only that one')
    if (content.length === 0 || content.join('').trim() === '{}') fail(400, 'YAML_ERROR', 'Invalid YAML: the document is empty')
    if (!/^[^\s#][^#]*:(\s|$)/.test(content[0])) {
        fail(400, 'YAML_ERROR', 'Invalid YAML: the document must be an object with fields such as kind and metadata')
    }
    const lines = yaml.split('\n')
    const sent = metadataLine(lines, 'resourceVersion')
    const quoted = sent !== null && /^["']/.test(sent.value)
    const sentVersion = sent === null ? '' : quoted ? sent.value.slice(1, -1) : sent.value
    if (sentVersion === '' || (!quoted && /^(null|~)$/i.test(sentVersion))) {
        fail(400, 'RESOURCE_VERSION_REQUIRED', 'The metadata.resourceVersion line is missing. Put it back, or reload the YAML: Bridge needs it to make sure nobody else changed the object since you opened it.')
    }
    if (!quoted && /^[\d.]+$/.test(sentVersion)) fail(400, 'YAML_ERROR', 'Invalid YAML: metadata.resourceVersion must be a quoted string')
    const unquoted = (value = '') => value.replace(/^(["'])(.*)\1$/, '$2')
    for (const key of ['name', 'namespace']) {
        const value = unquoted(metadataLine(lines, key)?.value)
        const opened = key === 'name' ? name : target.key.split('/').at(-2)
        if (value !== '' && value !== opened) fail(400, 'YAML_ERROR', `Invalid YAML: metadata.${key} was changed to "${value}". This editor changes one object in place; renaming it or moving it to another namespace is not supported`)
    }
    if (target.missing) fail(404, 'NOT_FOUND', `failed to update resource: ${target.missing}`)
    const kind = unquoted(/^kind:\s*("[^"]*"|'[^']*'|[^\s#]*)/m.exec(yaml)?.[1])
    if (kind === '') fail(400, 'YAML_ERROR', 'Invalid YAML: kind is missing')
    if (kind !== target.object.kind) fail(400, 'YAML_ERROR', `Invalid YAML: kind was changed from ${target.object.kind} to ${kind}. This editor changes one object in place; changing its kind is not supported`)
    const version = currentVersion(target)
    if (sentVersion !== version) {
        fail(409, 'CONFLICT', `${name} was changed by someone or something else since you opened it. Nothing was applied. Reload the latest version and make your changes again.`)
    }
    const nextVersion = String(Number(version) + 1)
    lines[sent.index] = `${' '.repeat(sent.indent)}resourceVersion: "${nextVersion}"`
    // Otherwise kept as sent. The backend would return the object as the API server stored it (keys sorted, defaults added).
    state.yamlEdits.set(target.key, lines.join('\n'))
    state.resourceVersions.set(target.key, nextVersion)
    return { message: 'Resource updated successfully', name }
}

// ── Team access (Bridge-managed grants) ──────────────────────────────────────
const MIN_TOKEN_LIFETIME = 10 * MIN * 1000 // milliseconds
const DURATION_UNITS = { ns: 1e-6, us: 1e-3, 'µs': 1e-3, ms: 1, s: 1000, m: 60 * 1000, h: 3600 * 1000 }
/** parseDuration from handlers/access.go: a Go duration, or "<n>d" for days. "" and "0" mean permanent. Returns milliseconds. */
function parseDuration(text) {
    if (text === '' || text === '0') return 0
    if (/^-[\d.]+[a-zµ]/.test(text)) fail(400, 'INVALID_DURATION', `Invalid duration: duration must not be negative: ${text}`)
    const days = text.endsWith('d')
    const source = days ? `${text.slice(0, -1)}h` : text
    const parts = source.match(/\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h)/g) ?? []
    if (source === '' || parts.join('') !== source) {
        fail(400, 'INVALID_DURATION', `Invalid duration: ${days ? `invalid duration: ${text}` : `time: invalid duration ${JSON.stringify(text)}`}`)
    }
    const total = parts.reduce((sum, part) => sum + parseFloat(part) * DURATION_UNITS[part.replace(/^[\d.]+/, '')], 0)
    return total * (days ? 24 : 1)
}
const grantNames = (name) => ({ serviceAccount: `${name}-sa`, role: `${name}-role`, roleBinding: `${name}-binding` })
const expiryField = (expiresAt) => (expiresAt ? { expiresAt: rfc3339Local(expiresAt) } : {}) // time.Now().Add(d).Format(time.RFC3339): local zone

function createAccess(ctx) {
    const body = bind(ctx, 'CreateBridgeAccessRequest')
    const { userLabel = '', namespace = '', permissions = {}, duration = '' } = body
    if (userLabel === '') fail(400, 'INVALID_REQUEST', 'userLabel is required')
    const name = sanitizeName(userLabel)
    if (name === '') fail(400, 'INVALID_REQUEST', 'userLabel must contain at least one letter or digit')
    if (namespace === '') fail(400, 'INVALID_REQUEST', 'namespace is required')
    if (!Array.isArray(permissions.resources) || permissions.resources.length === 0) fail(400, 'INVALID_REQUEST', 'at least one resource is required')
    if (!Array.isArray(permissions.verbs) || permissions.verbs.length === 0) fail(400, 'INVALID_REQUEST', 'at least one verb is required')
    const lifetime = parseDuration(String(duration))
    if (lifetime > 0 && lifetime < MIN_TOKEN_LIFETIME) fail(400, 'INVALID_DURATION', 'Invalid duration: Kubernetes does not issue tokens for less than 10 minutes')
    if (!NAMESPACES.includes(namespace)) fail(404, 'NOT_FOUND', `Failed to create ServiceAccount: namespaces "${namespace}" not found`)
    // Also when the ServiceAccount is not Bridge's: nothing that exists is ever reused.
    if (inNamespace(allServiceAccounts(), namespace, `${name}-sa`)) {
        fail(409, 'ALREADY_EXISTS', `Access for '${userLabel}' cannot be created in namespace '${namespace}': the ServiceAccount '${name}-sa' already exists. Revoke the existing access first or use a different name.`)
    }
    const expiresAt = lifetime === 0 ? null : new Date(Date.now() + lifetime)
    addAccessGrant(userLabel, namespace, new Date(), expiresAt, permissions)
    return {
        kubeconfig: fakeKubeconfig(userLabel, namespace),
        ...grantNames(name),
        ...expiryField(expiresAt),
        message: `Successfully created Bridge access for '${userLabel}' in namespace '${namespace}'${expiresAt ? ` (expires at ${rfc3339Local(expiresAt)})` : ''}`,
    }
}
function listAccess(ctx) {
    const users = listed(ctx, ACCESS_GRANTS).map((g) => ({
        name: g.name, namespace: g.namespace, username: g.name,
        createdAt: createdAtLabel(g.createdAt), // "2026-12-25T06-51-05Z": not a date JavaScript can parse
        ...expiryField(g.expiresAt), ...grantNames(g.name),
    }))
    return { users, count: users.length }
}
function findGrant(ctx) {
    const { namespace, name } = ctx.params
    const grant = ACCESS_GRANTS.find((g) => g.namespace === namespace && g.name === name)
    if (!grant) fail(404, 'NOT_FOUND', `Bridge access user '${name}' not found in namespace '${namespace}'`)
    return grant
}
function getAccessKubeconfig(ctx) {
    const grant = findGrant(ctx)
    if (grantExpired(grant)) fail(410, 'TOKEN_EXPIRED', 'This access token has expired and is no longer valid')
    if (grant.expiresAt && grant.expiresAt.getTime() - Date.now() < MIN_TOKEN_LIFETIME) {
        fail(422, 'TOKEN_REQUEST_FAILED', 'This access expires in less than 10 minutes, which is shorter than any token Kubernetes issues. Create a new access grant instead.')
    }
    return { kubeconfig: fakeKubeconfig(grant.name, grant.namespace), ...expiryField(grant.expiresAt), username: grant.name, namespace: grant.namespace }
}
function revokeAccess(ctx) {
    const grant = findGrant(ctx)
    ACCESS_GRANTS.splice(ACCESS_GRANTS.indexOf(grant), 1)
    return { message: `Successfully revoked Bridge access for '${grant.name}' in namespace '${grant.namespace}'` }
}

// ── Topology, dashboard, quotas ──────────────────────────────────────────────
/** One rule per host (a single host-less rule when there are none), each routing to one backend service. */
const ingressRules = (i) => (i.hosts.length > 0 ? i.hosts : ['']).map((host, index) => [host, i.backends[index % i.backends.length]])
const WAITING_REASONS = new Set(['CrashLoopBackOff', 'ImagePullBackOff', 'ErrImagePull', 'CreateContainerConfigError', 'ContainerCreating', 'PodInitializing'])
/** The topology handler shows the phase, or the first waiting reason; it knows nothing of Terminating or terminated containers. */
const topologyPodStatus = (p) => (WAITING_REASONS.has(p.status) ? p.status : p.status.startsWith('Init:') ? 'PodInitializing' : p.phase)

const TOPOLOGY_KIND_ORDER = ['ingress', 'service', 'deployment', 'pod']
/** strings.Compare: by code unit, which for these names is by byte. */
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function getTopology(ctx) {
    // Only "" falls back to "default". The literal "all" is looked up as a namespace and yields an empty graph.
    const namespace = ctx.query('namespace') || 'default'
    const unavailable = !ctx.restricted ? [] : namespace === 'default' ? ['services', 'replicaSets'] : ['pods']
    const list = (kind, items) => (ctx.empty || unavailable.includes(kind) ? [] : items.filter((item) => item.namespace === namespace))
    const graphNode = (type, name, data) => ({ id: `${type}-${name}`, type, position: { x: 0, y: 0 }, data: { label: name, name, kind: type[0].toUpperCase() + type.slice(1), namespace, ...data } })
    const nodes = []
    const edges = []
    for (const i of list('ingresses', INGRESSES)) {
        nodes.push(graphNode('ingress', i.name, { hosts: i.hosts, class: i.class, address: i.address, age: topologyAge(i.ageSec) }))
        // One edge per rule, as in the backend: several hosts on one service repeat the same edge id,
        // and a rule for a service that does not exist (or could not be listed) still gets its edge.
        for (const [, backend] of ingressRules(i)) edges.push({ id: `ingress-${i.name}-to-svc-${backend}`, source: `ingress-${i.name}`, target: `service-${backend}`, type: 'smoothstep' })
    }
    const services = list('services', SERVICES)
    for (const s of services) {
        nodes.push(graphNode('service', s.name, { type: s.type, clusterIP: s.clusterIP, ports: s.ports.map((p) => portText(p, false)), externalIP: s.externalIP, selector: sortedKeys(s.selector), age: topologyAge(s.ageSec) }))
    }
    for (const d of list('deployments', DEPLOYMENTS)) {
        nodes.push(graphNode('deployment', d.name, { replicas: d.total, ready: d.ready, readyCount: d.ready, desiredCount: d.desired, images: d.images, selector: sortedKeys(d.selector), age: topologyAge(d.ageSec) }))
    }
    const pods = list('pods', PODS)
    for (const p of pods) nodes.push(graphNode('pod', p.name, { status: topologyPodStatus(p), ip: p.ip }))
    for (const s of services) {
        for (const p of pods) {
            if (matchesLabels(s.selector, p.labels)) edges.push({ id: `svc-${s.name}-to-pod-${p.name}`, source: `service-${s.name}`, target: `pod-${p.name}`, type: 'smoothstep', animated: true })
        }
    }
    // The owner of a pod is found through its ReplicaSet.
    for (const p of unavailable.includes('replicaSets') ? [] : pods) {
        if (p.owner?.kind === 'Deployment') edges.push({ id: `dep-${p.owner.name}-to-pod-${p.name}`, source: `deployment-${p.owner.name}`, target: `pod-${p.name}`, type: 'smoothstep' })
    }
    nodes.sort((a, b) => TOPOLOGY_KIND_ORDER.indexOf(a.type) - TOPOLOGY_KIND_ORDER.indexOf(b.type) || compareText(a.id, b.id))
    edges.sort((a, b) => compareText(a.source, b.source) || compareText(a.target, b.target))
    return { nodes, edges, unavailable, forbidden: unavailable }
}

function getDashboardStats(ctx) {
    const nodes = listed(ctx, NODES)
    const notReady = nodes.filter((n) => !n.ready).length
    // Usage and capacity of the nodes that report metrics. The NotReady node does not, so neither counts it.
    const reporting = nodes.map((n) => ({ n, usage: measuredUsage(ctx, n) })).filter(({ usage }) => usage !== null)
    const sum = (figure) => reporting.reduce((total, entry) => total + figure(entry), 0)
    const cpuCapacity = sum(({ n }) => n.cpu[0])
    const memoryCapacity = sum(({ n }) => n.memory[0])
    const cpuUsage = sum(({ usage }) => usage[0])
    const memoryUsage = sum(({ usage }) => usage[1])
    // A kind that cannot be listed counts 0 and is named in "unavailable".
    const unavailable = ctx.restricted ? ['namespaces', 'accessGrants'] : []
    const grants = ctx.restricted ? [] : listed(ctx, ACCESS_GRANTS).filter((g) => !grantExpired(g))
    const soon = Date.now() + 24 * HOUR * 1000
    return {
        clusterHealth: { status: notReady > 0 ? 'Degraded' : 'Healthy', totalNodes: nodes.length, readyNodes: nodes.length - notReady, notReady },
        namespaceCount: ctx.restricted ? 0 : listed(ctx, NAMESPACES).length,
        accessStats: {
            activeUsers: grants.length,
            expiringSoon: grants.filter((g) => g.expiresAt !== null && g.expiresAt.getTime() < soon).length,
            permanent: grants.filter((g) => g.expiresAt === null).length,
        },
        // Both are omitted when no node reports metrics.
        ...(cpuCapacity > 0 ? { cpu: { usage: `${cpuUsage}m`, capacity: `${cpuCapacity}m`, percentage: Math.floor((cpuUsage * 100) / cpuCapacity) } } : {}),
        ...(memoryCapacity > 0 ? { memory: { usage: `${(memoryUsage / GIB).toFixed(1)}Gi`, capacity: `${(memoryCapacity / GIB).toFixed(1)}Gi`, percentage: Math.floor((memoryUsage * 100) / memoryCapacity) } } : {}),
        nodesWithMetrics: reporting.length,
        unavailable,
        forbidden: unavailable,
    }
}

const QUOTA_QUANTITY = { cpu: cpuQuantity, bytes: memoryQuantity, count: String }
/** One entry of a quota's "resources": every limit, with its values in millicores, bytes or as a count. */
function quotaResource(name, [used, hard]) {
    const [group, unit] = classifyQuotaResource(name)
    const scale = unit === 'bytes' ? 1024 * 1024 : 1
    return {
        name, group, unit, hard: QUOTA_QUANTITY[unit](hard), used: used === null ? '' : QUOTA_QUANTITY[unit](used),
        hardValue: hard * scale, usedValue: (used ?? 0) * scale, percent: hard > 0 ? ((used ?? 0) / hard) * 100 : 0,
    }
}
function getResourceQuotas(ctx) {
    const quotas = listed(ctx, RESOURCE_QUOTAS).filter((q) => q.namespace === ctx.params.namespace).map((q) => {
        const resources = Object.keys(q.limits).sort().map((name) => quotaResource(name, q.limits[name]))
        // The summary fields cover the plain keys only and are blank for a limit the quota does not set.
        const { cpu, memory, pods } = Object.fromEntries(resources.map((item) => [item.name, item]))
        return {
            name: q.name, namespace: q.namespace,
            hardCPU: cpu?.hard ?? '', hardMemory: memory?.hard ?? '', hardPods: pods?.hard ?? '',
            usedCPU: cpu?.used ?? '', usedMemory: memory?.used ?? '', usedPods: pods?.used ?? '',
            cpuUsagePercent: cpu?.percent ?? 0, memoryUsagePercent: memory?.percent ?? 0, podsUsagePercent: pods?.percent ?? 0,
            resources,
        }
    })
    return { quotas }
}

// ── Custom resources ─────────────────────────────────────────────────────────
function listCRDs(ctx) {
    const groups = new Map()
    for (const r of listed(ctx, CUSTOM_RESOURCES)) {
        if (!groups.has(r.group)) groups.set(r.group, [])
        groups.get(r.group).push({ kind: r.kind, name: r.name, version: r.version, namespaced: r.namespaced })
    }
    // A bare array, groups sorted by name and resources by kind.
    return [...groups.keys()].sort().map((group) => ({ group, resources: groups.get(group).sort((a, b) => (a.kind < b.kind ? -1 : 1)) }))
}
function listCustomResources(ctx) {
    const { group, version, resource } = ctx.params
    const definition = CUSTOM_RESOURCES.find((r) => r.group === group && r.version === version && r.name === resource)
    if (!definition) fail(404, 'NOT_FOUND', 'Failed to list resources: the server could not find the requested resource')
    // The namespace is ignored for cluster-scoped resources. Any other value, "all" included, is used as a namespace name.
    const namespace = definition.namespaced ? ctx.query('namespace') : ''
    const items = listed(ctx, definition.items).filter((item) => namespace === '' || item.metadata.namespace === namespace)
    const extra = definition.columns ?? []
    const columns = [
        column('Name', '.metadata.name'),
        ...(definition.namespaced ? [column('Namespace', '.metadata.namespace')] : []),
        ...extra,
        ...(extra.some((c) => c.name === 'Age') ? [] : [column('Age', '.metadata.creationTimestamp', 'date')]),
    ]
    return { columns, items: sortedKeys(items), ...opt('namespace', namespace), count: items.length }
}

// ── AWS: legacy profile flow (the real handlers read ~/.aws and run the AWS CLI; the mock touches nothing) ──
function listAwsProfiles(ctx) {
    const profiles = listed(ctx, AWS_PROFILES)
    return { profiles, count: profiles.length }
}
function legacyProfileLogin(ctx) {
    const { profile } = bind(ctx, 'SSOLoginRequest', [['profile', 'Profile']])
    return { success: true, message: `SSO login initiated for profile '${profile}'. A browser window should open for authentication.`, profile }
}
function listLegacySsoSessions(ctx) {
    const sessions = listed(ctx, LEGACY_SSO_SESSIONS)
    return { sessions: nullIfEmpty(sessions), count: sessions.length }
}
/** generateProfileName in handlers/aws.go: "<account>-<role>", lower case, spaces as dashes, nothing else but a-z, 0-9 and "-". */
const legacyProfileName = (accountName, roleName) => [accountName, roleName].map((part) => part.toLowerCase().replace(/ /g, '-').replace(/[^a-z0-9-]/g, '')).join('-')
/** Go's default format for a time.Time ("%v"): "2026-12-22 14:51:09 +0700 +07". */
function goTimeString(date) {
    const offset = -date.getTimezoneOffset()
    const sign = offset < 0 ? '-' : '+'
    const hours = pad(Math.floor(Math.abs(offset) / 60))
    const minutes = pad(Math.abs(offset) % 60)
    return `${localStamp(date)} ${sign}${hours}${minutes} ${offset === 0 ? 'UTC' : `${sign}${hours}${minutes === '00' ? '' : minutes}`}`
}
function legacySsoSync(ctx) {
    // Only a body that does not bind (an empty one, say) falls back to the first sso-session of the AWS
    // config. "{}" binds, so it is rejected below for its missing start URL: the backend does the same.
    let request
    try {
        request = bind(ctx, 'SSOSyncRequest')
    } catch (error) {
        if (!(error instanceof ApiError)) throw error
        const [first] = listed(ctx, LEGACY_SSO_SESSIONS)
        if (!first) fail(400, 'INVALID_REQUEST', 'No SSO session info provided and no existing sessions found in config')
        request = { ssoStartUrl: first.startUrl, ssoRegion: first.region }
    }
    const { ssoStartUrl = '', ssoRegion = '' } = request
    if (ssoStartUrl === '' || ssoRegion === '') fail(400, 'INVALID_REQUEST', 'ssoStartUrl and ssoRegion are required')
    // The real handler reads the AWS CLI's token cache. The mock has one sign-in state per start URL for both flows.
    if (!ssoLoggedIn(ssoStartUrl)) {
        const expiry = SSO_TOKENS.get(ssoStartUrl)
        fail(401, 'SSO_LOGIN_REQUIRED', `SSO login required: ${expiry ? `SSO token expired at ${goTimeString(expiry)}` : `no cached token found for ${ssoStartUrl}`}. Please login first using 'aws sso login'.`)
    }
    const accounts = listed(ctx, SSO_SESSIONS.find((s) => s.startUrl === ssoStartUrl)?.accounts ?? [])
    if (accounts.length === 0) return { success: true, message: 'No accounts found for this SSO session', newProfiles: 0, totalAccounts: 0, totalRoles: 0, profiles: [] }
    const profiles = [...new Set(accounts.flatMap((a) => a.roles.map((roleName) => legacyProfileName(a.accountName, roleName))))].filter((profile) => !AWS_PROFILES.includes(profile))
    AWS_PROFILES.push(...profiles) // GET /aws/profiles comes out of a Go map: the order means nothing
    return {
        success: true,
        message: `Successfully synced ${profiles.length} new profiles from ${accounts.length} accounts`,
        newProfiles: profiles.length, totalAccounts: accounts.length, totalRoles: accounts.reduce((sum, a) => sum + a.roles.length, 0),
        profiles: nullIfEmpty(profiles), // a nil slice when every profile already exists
    }
}
function legacySessionLogin(ctx) {
    const { sessionName = '', startUrl = '', region = '' } = bind(ctx, 'NativeSSOLoginRequest')
    if (sessionName === '' && (startUrl === '' || region === '')) fail(400, 'INVALID_REQUEST', 'Either sessionName or both startUrl and region are required')
    return { success: true, message: 'SSO login initiated. A browser window should open for authentication.' }
}
function listLegacyContextMappings(ctx) {
    const mappings = listed(ctx, CONTEXTS).map((c) => ({ contextName: c.name, clusterName: c.cluster, userName: c.user, awsProfile: LEGACY_PROFILE_BY_CONTEXT.get(c.name) ?? '' }))
    return { mappings, count: mappings.length }
}
function setLegacyContextProfile(ctx) {
    const { contextName, awsProfile } = bind(ctx, 'SetAWSProfileRequest', [['contextName', 'ContextName'], ['awsProfile', 'AWSProfile']])
    const target = CONTEXTS.find((c) => c.name === contextName)
    if (!target) fail(404, 'CONTEXT_NOT_FOUND', `Context '${contextName}' not found in kubeconfig`)
    if (!target.exec) fail(400, 'NO_EXEC_CONFIG', `User '${target.user}' does not have an exec config. AWS profile mapping only works with EKS clusters using aws-cli authentication.`)
    LEGACY_PROFILE_BY_CONTEXT.set(contextName, awsProfile)
    return { success: true, message: `AWS profile '${awsProfile}' set for context '${contextName}'`, contextName, awsProfile }
}

// ── AWS: native Bridge SSO ───────────────────────────────────────────────────
const ZERO_TIME = '0001-01-01T00:00:00Z'
/**
 * Bridge keeps one JSON file per session and per token under ~/.bridge. The mock keeps them in memory, but
 * its "file not found" errors name the same (invented) paths, because the backend passes those errors on.
 */
const BRIDGE_HOME = '/home/mock/.bridge'
/** sanitizeName in internal/aws/sso_native.go: letters, digits, "-" and "_" in lower case, spaces as dashes. */
const sanitizeSsoName = (name) => [...String(name)].map((c) => (/[A-Za-z0-9_-]/.test(c) ? c.toLowerCase() : c === ' ' ? '-' : '')).join('')
const sessionFileName = (name) => `${sanitizeSsoName(name)}.json`
const tokenFile = (startUrl) => `${BRIDGE_HOME}/tokens/${createHash('sha256').update(startUrl).digest('hex').slice(0, 16)}.json`
const noSuchFile = (operation, path) => `${operation} ${path}: no such file or directory`
/** Sessions are files named after the sanitized session name, so two names that sanitize alike are one session. */
const findSsoSession = (name) => SSO_SESSIONS.find((s) => sessionFileName(s.name) === sessionFileName(name))
/** A session list is a directory listing: in file-name order. */
const ssoSessionsInOrder = () => [...SSO_SESSIONS].sort((a, b) => (sessionFileName(a.name) < sessionFileName(b.name) ? -1 : 1))
/** The account name is looked up by id in every session; the last session that knows the account wins. */
function ssoAccountName(accountId) {
    let accountName = ''
    for (const session of ssoSessionsInOrder()) for (const account of session.accounts) if (account.accountId === accountId) accountName = account.accountName
    return accountName
}
/** The error text of internal/aws when a start URL has no usable token. */
const loginRequiredMessage = (startUrl) => (SSO_TOKENS.has(startUrl) ? 'token expired, please login again' : `no valid token found: ${noSuchFile('open', tokenFile(startUrl))} (please login first)`)
/** Started sign-ins by ID. The device code and client secret behind an ID never leave the real backend either. */
const PENDING_SIGN_INS = new Map()

function startDeviceAuth(ctx) {
    const { startUrl, region } = bind(ctx, 'StartDeviceAuthRequest', [['startUrl', 'StartUrl'], ['region', 'Region']])
    const authorizationId = randomBytes(16).toString('hex')
    PENDING_SIGN_INS.set(authorizationId, startUrl)
    const verificationUri = `https://device.sso.${region}.example.com/`
    return {
        userCode: 'MOCK-CODE', verificationUri, verificationUriComplete: `${verificationUri}?user_code=MOCK-CODE`,
        expiresIn: 600, interval: 1, authorizationId,
    }
}
async function completeDeviceAuth(ctx) {
    const { authorizationId } = bind(ctx, 'CompleteAuthRequest', [['authorizationId', 'AuthorizationId']])
    const startUrl = PENDING_SIGN_INS.get(authorizationId)
    if (startUrl === undefined) fail(404, 'AUTHORIZATION_NOT_FOUND', 'This AWS sign-in is no longer active. Start it again to get a new code.')
    PENDING_SIGN_INS.delete(authorizationId) // an ID works once
    await sleep(1500) // the backend blocks here, polling until the user approves in the browser (up to five minutes)
    if (ctx.disconnected()) fail(401, 'TOKEN_CREATION_FAILED', 'context canceled') // a cancelled sign-in stores no token
    const expiresAt = new Date(Date.now() + HOUR * 1000)
    SSO_TOKENS.set(startUrl, expiresAt)
    SSO_RENEWABLE.add(startUrl)
    SSO_SIGNED_IN_HERE.add(startUrl)
    return { success: true, message: 'Successfully authenticated', expiresAt: jsonTime(expiresAt) }
}
function checkAuthStatus(ctx) {
    const startUrl = ctx.query('startUrl')
    if (startUrl === '') fail(400, 'INVALID_REQUEST', 'startUrl is required')
    const expiry = SSO_TOKENS.get(startUrl)
    return { isLoggedIn: ssoLoggedIn(startUrl, ctx), tokenExpiry: expiry ? jsonTime(expiry) : ZERO_TIME, renewable: ssoRenewable(startUrl, ctx) }
}
function listSsoSessions(ctx) {
    const sessions = listed(ctx, ssoSessionsInOrder()).map((s) => ({
        name: s.name, startUrl: s.startUrl, region: s.region, isLoggedIn: ssoLoggedIn(s.startUrl, ctx),
        // omitempty: both are left out when they are false
        ...(ssoRenewable(s.startUrl, ctx) ? { renewable: true } : {}),
        ...(ssoSessionEnded(s.startUrl, ctx) ? { sessionEnded: true } : {}),
        ...(s.tokenExpiry ? { tokenExpiry: jsonTime(s.tokenExpiry) } : {}),
        ...(s.lastSynced ? { lastSynced: jsonTime(s.lastSynced) } : {}),
        // omitempty: a session without accounts has no "accounts" key at all
        ...opt('accounts', s.accounts.map((a) => ({ accountId: a.accountId, accountName: a.accountName, ...opt('email', a.email), roles: a.roles }))),
    }))
    return { sessions: nullIfEmpty(sessions), count: sessions.length } // null, not [], when there are none
}
/** Records a sync: the session takes the token's expiry and, the first time, discovers up to two accounts. */
function syncSsoSession(ctx, session) {
    if (!ssoLoggedIn(session.startUrl, ctx)) fail(401, 'SSO_LOGIN_REQUIRED', loginRequiredMessage(session.startUrl))
    // As in the backend, the call renews an access token that is over.
    if (SSO_TOKENS.get(session.startUrl).getTime() <= Date.now()) SSO_TOKENS.set(session.startUrl, new Date(Date.now() + HOUR * 1000))
    session.tokenExpiry = SSO_TOKENS.get(session.startUrl)
    session.lastSynced = new Date()
    const failedAccounts = (SSO_FAILING_ACCOUNTS[session.startUrl] ?? [])
        .map((failed) => ({ ...failed, previousRolesKept: session.accounts.some((a) => a.accountId === failed.accountId) }))
    if (session.accounts.length === 0) session.accounts = SSO_ACCOUNTS.slice(0, 2).filter((a) => !failedAccounts.some((failed) => failed.accountId === a.accountId))
    return { accountsCount: session.accounts.length, failedAccounts }
}
function addSsoSession(ctx) {
    const { sessionName, startUrl, region } = bind(ctx, 'AddSessionRequest', [['sessionName', 'SessionName'], ['startUrl', 'StartUrl'], ['region', 'Region']])
    const existing = findSsoSession(sessionName)
    // Checked before anything is stored: a session that cannot be synced is not added.
    const session = { accounts: [], tokenExpiry: null, lastSynced: null, ...existing, name: sessionName, startUrl, region }
    const { accountsCount, failedAccounts } = syncSsoSession(ctx, session)
    if (existing) SSO_SESSIONS.splice(SSO_SESSIONS.indexOf(existing), 1, session)
    else SSO_SESSIONS.push(session)
    return { success: true, message: `Session '${sessionName}' added with ${accountsCount} accounts`, accountsCount, failedAccounts }
}
function syncSsoSessionByName(ctx) {
    const { name } = ctx.params
    const session = findSsoSession(name)
    if (!session) fail(404, 'SESSION_NOT_FOUND', `Session '${name}' not found`)
    const { accountsCount, failedAccounts } = syncSsoSession(ctx, session)
    session.name = name // the session is stored again under the name in the URL
    return { success: true, message: `Session '${name}' synced with ${accountsCount} accounts`, accountsCount, failedAccounts }
}
function deleteSsoSession(ctx) {
    const { name } = ctx.params
    const session = findSsoSession(name)
    if (!session) fail(404, 'SESSION_NOT_FOUND', `Session '${name}' not found`)
    SSO_SESSIONS.splice(SSO_SESSIONS.indexOf(session), 1) // its mappings stay behind, as in the backend
    return { success: true, message: `Session '${name}' deleted` }
}
function listSsoContextMappings(ctx) {
    const mappings = listed(ctx, SSO_CONTEXT_MAPPINGS).map((m) => ({
        contextName: m.contextName,
        clusterName: CONTEXTS.find((c) => c.name === m.contextName)?.cluster ?? '',
        sessionName: m.sessionName, accountId: m.accountId, ...opt('accountName', ssoAccountName(m.accountId)), roleName: m.roleName,
        updatedAt: jsonTime(m.updatedAt),
    }))
    return { mappings: nullIfEmpty(mappings), count: mappings.length } // null, not [], when there are none
}
/**
 * The connection fields of a changed mapping (handlers/context.go, ConnectionResult). Only the active context
 * is reconnected, which fails when the session of its mapping is gone or not signed in.
 */
function reconnect(contextName, ctx) {
    if (contextName !== state.currentContext) return { connection: 'unchanged' }
    const mapping = SSO_CONTEXT_MAPPINGS.find((m) => m.contextName === contextName)
    const session = mapping && findSsoSession(mapping.sessionName)
    if (!mapping || (session && ssoLoggedIn(session.startUrl, ctx))) return { connection: 'reconnected' }
    const reason = session ? loginRequiredMessage(session.startUrl) : `session not found: ${noSuchFile('open', `${BRIDGE_HOME}/sessions/${sessionFileName(mapping.sessionName)}`)}`
    return {
        connection: 'failed',
        reconnectError: `Bridge SSO Error: Failed to generate token for '${contextName}'. Please check your session expiry. Error: SSO credentials error (session may be expired): ${reason}`,
    }
}
function mapSsoContext(ctx) {
    const { contextName, sessionName, accountId, roleName } = bind(ctx, 'MapContextRequest', [['contextName', 'ContextName'], ['sessionName', 'SessionName'], ['accountId', 'AccountId'], ['roleName', 'RoleName']])
    const session = findSsoSession(sessionName)
    if (!session) fail(404, 'SESSION_NOT_FOUND', `Session '${sessionName}' not found`)
    const mapping = { contextName, sessionName, accountId, roleName, startUrl: session.startUrl, region: session.region, updatedAt: new Date() }
    const existing = SSO_CONTEXT_MAPPINGS.findIndex((m) => m.contextName === contextName)
    if (existing >= 0) SSO_CONTEXT_MAPPINGS[existing] = mapping
    else SSO_CONTEXT_MAPPINGS.push(mapping)
    // The backend stores the mapping first and edits the kubeconfig second, so these failures leave the mapping in place.
    const target = CONTEXTS.find((c) => c.name === contextName)
    const connection = reconnect(contextName, ctx)
    const problem = !target ? `context '${contextName}' not found` : !target.exec ? `user '${target.user}' does not have exec config` : ''
    if (problem) return new Reply(500, { error: 'KUBECONFIG_UPDATE_FAILED', message: problem, ...connection })
    return { success: true, message: `Context '${contextName}' mapped to ${accountId}/${roleName}`, ...connection }
}
function deleteSsoContextMapping(ctx) {
    const { contextName } = ctx.params
    if (contextName === '') fail(400, 'INVALID_REQUEST', 'Context name is required')
    const existing = SSO_CONTEXT_MAPPINGS.findIndex((m) => m.contextName === contextName)
    if (existing >= 0) SSO_CONTEXT_MAPPINGS.splice(existing, 1)
    return { success: true, message: `Mapping for context '${contextName}' deleted`, ...reconnect(contextName, ctx) }
}

// ── Tunnels ──────────────────────────────────────────────────────────────────
// `context` is the Kubernetes context the tunnel was opened against; a tunnel outlives context switches.
const tunnelInfo = (t) => ({
    id: t.id, context: t.context, namespace: t.namespace, resourceType: t.resourceType, resourceName: t.resourceName, ...opt('podName', t.podName),
    targetPort: t.targetPort, localPort: t.localPort, status: t.status, createdAt: jsonTime(t.createdAt), ...opt('errorMsg', t.errorMsg), url: `http://localhost:${t.localPort}`,
})
function findTunnel(ctx) {
    const tunnel = TUNNELS.find((t) => t.id === ctx.params.id)
    if (!tunnel) fail(404, 'NOT_FOUND', `tunnel ${ctx.params.id} not found`)
    return tunnel
}
function listTunnels(ctx) {
    // Oldest first, whatever the active context is.
    const tunnels = [...listed(ctx, TUNNELS)].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)).map(tunnelInfo)
    return { tunnels, count: tunnels.length }
}
const MAX_PORT = 65535
const portHeld = (port) => TUNNELS.some((t) => t.localPort === port && t.status === 'Active') // a dead tunnel no longer holds its port
function createTunnel(ctx) {
    const body = bind(ctx, 'CreateTunnelRequest', [['namespace', 'Namespace'], ['resourceType', 'ResourceType'], ['resourceName', 'ResourceName'], ['targetPort', 'TargetPort']])
    const { namespace, resourceType, resourceName, targetPort } = body
    for (const [field, value] of [['targetPort', targetPort], ['localPort', body.localPort ?? 0]]) {
        if (!Number.isInteger(value)) fail(400, 'INVALID_REQUEST', `json: cannot unmarshal ${typeof value} into Go struct field CreateTunnelRequest.${field} of type int`)
    }
    if (targetPort < 1 || targetPort > MAX_PORT) fail(400, 'INVALID_REQUEST', `invalid tunnel request: target port ${targetPort} is not between 1 and ${MAX_PORT}`)
    let localPort = body.localPort ?? 0
    if (localPort < 0 || localPort > MAX_PORT) fail(400, 'INVALID_REQUEST', `invalid tunnel request: local port ${localPort} is not between 1 and ${MAX_PORT}`)
    let podName = resourceName
    if (String(resourceType).toLowerCase() === 'service') {
        const target = SERVICES.find((s) => s.namespace === namespace && s.name === resourceName)
        if (!target) fail(404, 'NOT_FOUND', `failed to find pod for service: failed to get service: services "${resourceName}" not found`)
        if (!target.selector || Object.keys(target.selector).length === 0) fail(500, 'TUNNEL_ERROR', 'failed to find pod for service: service has no selector')
        // The first running pod behind the service, or the first one of any kind when none is running.
        const backing = PODS.filter((p) => p.namespace === namespace && matchesLabels(target.selector, p.labels))
        if (backing.length === 0) fail(500, 'TUNNEL_ERROR', 'failed to find pod for service: no pods found for service')
        podName = (backing.find((p) => p.phase === 'Running' && p.status !== 'Terminating') ?? backing[0]).name
    }
    if (localPort === 0) {
        // findAvailablePort: the first port from 9000 upwards that no live tunnel holds. The backend also
        // probes the machine for other programs on the port; the mock never opens a port of its own.
        localPort = 9000
        while (portHeld(localPort)) localPort += 1
    } else if (portHeld(localPort)) {
        fail(409, 'PORT_IN_USE', `local port already in use: port ${localPort} is used by another port forward`)
    }
    state.tunnelSequence += 1
    const tunnel = { id: md5(`tunnel:${state.tunnelSequence}`).slice(0, 8), context: state.currentContext, namespace, resourceType, resourceName, podName, targetPort, localPort, status: 'Active', createdAt: new Date(), errorMsg: '' }
    TUNNELS.push(tunnel)
    // As in the backend, the tunnel is reported Active first and dies a moment later if the pod cannot be reached.
    const pod = findPod(namespace, podName)
    if (!pod || pod.phase !== 'Running' || NOT_STARTED.has(pod.status)) {
        setTimeout(() => {
            tunnel.status = 'Dead'
            tunnel.errorMsg = pod ? `unable to forward port because pod is not running. Current status=${pod.phase}` : `error upgrading connection: pods "${podName}" not found`
        }, 400).unref()
    }
    return new Reply(201, tunnelInfo(tunnel))
}
const getTunnel = (ctx) => tunnelInfo(findTunnel(ctx))
function deleteTunnel(ctx) {
    const tunnel = findTunnel(ctx)
    TUNNELS.splice(TUNNELS.indexOf(tunnel), 1)
    return { message: 'Tunnel stopped', id: tunnel.id }
}

// ════════════════════════════════════════════════════════════════════════════
// 10. WebSocket protocol (RFC 6455: just enough for a browser and the Vite proxy)
// ════════════════════════════════════════════════════════════════════════════

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const WS_TEXT = 0x1
const WS_BINARY = 0x2
const WS_CLOSE = 0x8
const WS_PING = 0x9
const WS_PONG = 0xa
// Close codes, as in handlers/websocket.go: a stream that is over closes with 1000, one that ends because the
// active context changed with 4001 and the reason "context switched", one cut by a shutdown with 1001.
const WS_CLOSE_NORMAL = 1000
const WS_CLOSE_GOING_AWAY = 1001
const WS_CLOSE_PROTOCOL_ERROR = 1002
const WS_CLOSE_TOO_BIG = 1009
const WS_CLOSE_CONTEXT_SWITCHED = 4001
const WS_REASON_CONTEXT_SWITCHED = 'context switched'
const WS_REASON_SHUTDOWN = 'server shutting down'
/** wsCloseTimeout: how long the server waits for the client's half of the closing handshake. */
const WS_CLOSE_TIMEOUT_MS = 1000
/** The largest message a client may send: log streams have nothing to say, a terminal can receive a paste. */
const WS_LOG_READ_LIMIT = 64 * 1024
const WS_EXEC_READ_LIMIT = 4 * 1024 * 1024
const openConnections = new Set()

/** One unmasked, unfragmented server frame. */
function wsFrame(opcode, payload) {
    const length = payload.length
    let header
    if (length < 126) {
        header = Buffer.from([0x80 | opcode, length])
    } else if (length < 65536) {
        header = Buffer.alloc(4)
        header[1] = 126
        header.writeUInt16BE(length, 2)
    } else {
        header = Buffer.alloc(10)
        header[1] = 127
        header.writeBigUInt64BE(BigInt(length), 2)
    }
    header[0] = 0x80 | opcode
    return Buffer.concat([header, payload])
}

class WsConnection {
    constructor(socket, readLimit) {
        this.socket = socket
        this.readLimit = readLimit
        this.open = true // data may be sent, and what the client sends is delivered to onMessage
        this.closing = false // this side's close frame is out; the client's answer ends the connection
        this.pending = Buffer.alloc(0)
        this.fragments = null
        this.timers = new Set()
        this.onMessage = () => {}
        openConnections.add(this)
        socket.on('data', (chunk) => this.receive(chunk))
        socket.on('close', () => this.dispose())
        socket.on('error', () => this.dispose())
    }

    sendText(text) {
        this.write(WS_TEXT, Buffer.from(text, 'utf8'))
    }

    sendBinary(text) {
        this.write(WS_BINARY, Buffer.from(text, 'utf8'))
    }

    write(opcode, payload) {
        if (this.open && !this.socket.destroyed) this.socket.write(wsFrame(opcode, payload))
    }

    /** True when the peer reads slower than we write: a stream then skips a tick instead of buffering without bound. */
    get congested() {
        return this.socket.writableLength > 4 * 1024 * 1024
    }

    every(ms, callback) {
        this.timers.add(setInterval(() => this.open && callback(), ms))
    }

    /** Stops whatever the stream was doing. The connection itself is not touched. */
    stop() {
        for (const timer of this.timers) clearTimeout(timer) // also clears intervals
        this.timers.clear()
    }

    /**
     * Ends the stream as the backend does (wsStream.finish): a close frame that says why, up to a second
     * for the client's own close frame, so that it reads everything sent before, then the end of the connection.
     */
    finish(code = WS_CLOSE_NORMAL, reason = '') {
        if (!this.open) return
        this.sendClose(code, reason)
        this.closing = true
        this.timers.add(setTimeout(() => this.hangUp(), WS_CLOSE_TIMEOUT_MS))
    }

    /** Answers a close frame from the client, or a protocol violation: a close frame, then the end of the connection. */
    close(code, reason = '') {
        if (this.open) this.sendClose(code, reason)
        this.hangUp()
    }

    /** `code` undefined sends a close frame without a status, which is how gorilla answers one that carried none. */
    sendClose(code, reason) {
        this.stop()
        const payload = code === undefined ? Buffer.alloc(0) : Buffer.concat([Buffer.from([code >> 8, code & 0xff]), Buffer.from(reason, 'utf8')])
        if (!this.socket.destroyed) this.socket.write(wsFrame(WS_CLOSE, payload))
        this.open = false
    }

    hangUp() {
        this.closing = false
        this.stop()
        if (this.socket.destroyed) return
        this.socket.end()
        setTimeout(() => this.socket.destroy(), 500).unref() // for a peer that never closes its own side
    }

    dispose() {
        this.open = false
        this.closing = false
        this.stop()
        openConnections.delete(this)
    }

    receive(chunk) {
        this.pending = Buffer.concat([this.pending, chunk])
        while (this.open || this.closing) {
            if (this.pending.length < 2) return
            const first = this.pending[0]
            const second = this.pending[1]
            let length = second & 0x7f
            let offset = 2
            if (length === 126) {
                if (this.pending.length < 4) return
                length = this.pending.readUInt16BE(2)
                offset = 4
            } else if (length === 127) {
                if (this.pending.length < 10) return
                const long = this.pending.readBigUInt64BE(2)
                if (long > BigInt(this.readLimit)) return this.close(WS_CLOSE_TOO_BIG)
                length = Number(long)
                offset = 10
            }
            if ((second & 0x80) === 0) return this.close(WS_CLOSE_PROTOCOL_ERROR) // frames from a client must be masked
            if (length > this.readLimit) return this.close(WS_CLOSE_TOO_BIG)
            if (this.pending.length < offset + 4 + length) return
            const mask = this.pending.subarray(offset, offset + 4)
            const payload = Buffer.allocUnsafe(length)
            for (let i = 0; i < length; i += 1) payload[i] = this.pending[offset + 4 + i] ^ mask[i & 3]
            this.pending = this.pending.subarray(offset + 4 + length)
            this.frame((first & 0x80) !== 0, first & 0x0f, payload)
        }
    }

    frame(final, opcode, payload) {
        if (opcode === WS_CLOSE) {
            // Either the answer to this side's close frame, or the client closing first: that close is echoed.
            return this.closing ? this.hangUp() : this.close(payload.length >= 2 ? payload.readUInt16BE(0) : undefined)
        }
        if (this.closing) return undefined // the stream is over: whatever else arrives is not acted on
        if (opcode === WS_PING) return this.write(WS_PONG, payload)
        if (opcode === WS_PONG) return undefined
        if (opcode === WS_TEXT || opcode === WS_BINARY) {
            if (final) return this.onMessage(payload)
            this.fragments = [payload]
            return undefined
        }
        if (opcode !== 0 || this.fragments === null) return this.close(WS_CLOSE_PROTOCOL_ERROR)
        this.fragments.push(payload)
        if (this.fragments.reduce((total, part) => total + part.length, 0) > this.readLimit) return this.close(WS_CLOSE_TOO_BIG)
        if (final) {
            const whole = Buffer.concat(this.fragments)
            this.fragments = null
            this.onMessage(whole)
        }
        return undefined
    }
}

// ════════════════════════════════════════════════════════════════════════════
// 11. WebSocket endpoints: pod logs, aggregated logs, exec
// ════════════════════════════════════════════════════════════════════════════

const LOG_PATHS = ['/', '/api/v2/products?page=3&sort=price', '/api/v2/cart', '/api/v2/checkout', '/api/v2/orders/48213', '/healthz', '/static/js/main.4f2a9c.js', '/favicon.ico']
const LOG_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'
const LOG_MESSAGES = ['request completed', 'cache miss, loading from origin', 'published event to queue', 'retrying upstream call', 'refreshed configuration', 'health check passed', 'connection pool resized', 'slow query detected']
const LOG_STACK = [
    'java.lang.IllegalStateException: Connection pool exhausted after 30000 ms (active=50, idle=0, waiting=217)',
    '\tat com.example.payments.db.PooledDataSource.getConnection(PooledDataSource.java:214)',
    '\tat com.example.payments.ledger.LedgerRepository.append(LedgerRepository.java:88)',
    '\tat com.example.payments.api.ChargeController.create(ChargeController.java:131)',
    'Caused by: java.net.SocketTimeoutException: connect timed out',
    '\t... 42 common frames omitted',
]
const LOG_PANIC = [
    'panic: runtime error: invalid memory address or nil pointer dereference',
    '[signal SIGSEGV: segmentation violation code=0x1 addr=0x18 pc=0x9c4d5f]',
    '',
    'goroutine 1 [running]:',
    'main.(*Server).loadRoutes(0x0, {0xc0001b4000, 0x2a})',
    '\t/src/cmd/gateway/routes.go:118 +0x1f',
    'main.main()',
    '\t/src/cmd/gateway/main.go:47 +0x2a5',
]
/** How a container's log ends when it is no longer running. */
const LOG_ENDINGS = {
    CrashLoopBackOff: LOG_PANIC,
    Completed: ['All tasks finished successfully', 'Done in 12.4s'],
    Error: ['Error: connect ECONNREFUSED 10.100.24.17:5432', '    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1595:16)', 'exited with code 1'],
    OOMKilled: [], // killed mid-line: nothing is written
}

/**
 * The log of one container: call the result to get the next line. The content is seeded by the pod
 * name, so a pod always logs the same things, in a format that suits its image.
 */
function logSource(pod, container) {
    const rand = prng(parseInt(md5(`${pod.namespace}/${pod.name}/${container.name}`).slice(0, 8), 16))
    const pick = (items) => items[Math.floor(rand() * items.length)]
    const subject = `${pod.name} ${container.name} ${container.image}`
    const style = /chatty/.test(subject) ? 'chatty'
        : /nginx|frontend|ingress|envoy|maintenance/.test(subject) ? 'access'
            : /prometheus|loki|grafana|vault|alertmanager|tempo|fluent|otel|opentelemetry|exporter|state-metrics|coredns/.test(subject) ? 'logfmt'
                : /postgres|redis|session-store/.test(subject) ? 'database' : 'json'
    const queue = []
    let sequence = 0

    function produce(date) {
        sequence += 1
        const iso = date.toISOString()
        const millis = Math.floor(rand() * 900) + 3
        if (style === 'chatty') {
            return [`${iso} seq=${pad(sequence, 7)} level=debug msg="processed message" worker=${sequence % 16} queue_depth=${Math.floor(rand() * 5000)} payload=${md5(String(sequence))}`]
        }
        if (style === 'access') {
            const stamp = `${pad(date.getUTCDate())}/${date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}/${date.getUTCFullYear()}:${iso.slice(11, 19)} +0000`
            return [`10.123.${64 + Math.floor(rand() * 6)}.${2 + Math.floor(rand() * 250)} - - [${stamp}] "${pick(['GET', 'GET', 'GET', 'POST', 'PUT'])} ${pick(LOG_PATHS)} HTTP/1.1" ${pick([200, 200, 200, 200, 204, 301, 304, 404, 499, 502])} ${Math.floor(rand() * 48000)} "https://shop.example.com/" "${LOG_AGENT}" ${(millis / 1000).toFixed(3)}`]
        }
        if (style === 'logfmt') {
            return [`ts=${iso} caller=${pick(['compact.go:519', 'head.go:1298', 'manager.go:211', 'scrape.go:1354', 'http.go:194'])} level=${pick(['info', 'info', 'info', 'debug', 'warn'])} component=${pick(['tsdb', 'rule manager', 'scrape manager', 'querier'])} msg="${pick(LOG_MESSAGES)}" duration=${millis}ms`]
        }
        if (style === 'database') {
            return [`${iso.replace('T', ' ').replace('Z', ' UTC')} [${100 + (sequence % 40)}] ${pick([
                'LOG:  checkpoint starting: time',
                'LOG:  checkpoint complete: wrote 1832 buffers (11.2%); 0 WAL file(s) added, 0 removed, 1 recycled; write=26.914 s, sync=0.012 s, total=26.941 s',
                'LOG:  connection received: host=10.123.64.17 port=48212',
                `LOG:  duration: ${millis}.221 ms  statement: SELECT o.id, o.customer_id, o.total_cents FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.created_at > now() - interval '1 hour' ORDER BY o.created_at DESC LIMIT 500`,
                '\u001b[33mWARNING\u001b[0m:  there is already a transaction in progress',
            ])}`]
        }
        if (sequence % 23 === 0) return LOG_STACK.map((line, i) => (i === 0 ? `${iso} ERROR [http-nio-8443-exec-${sequence % 9}] ${line}` : line))
        const entry = {
            ts: iso, level: pick(['info', 'info', 'info', 'info', 'debug', 'warn', 'error']), logger: pick(['http', 'db', 'queue', 'auth']), msg: pick(LOG_MESSAGES),
            method: pick(['GET', 'POST', 'PUT', 'DELETE']), path: pick(LOG_PATHS), status: pick([200, 200, 201, 204, 400, 404, 500]), duration_ms: millis,
            trace_id: md5(`${pod.name}:${sequence}`), customer: pick(['Zoë Müller-Çelik', '山田 太郎', 'Aung Kyaw', "O'Brien & Sons"]),
        }
        // Now and then a single very long line: a serialised request with every header and a large body.
        if (sequence % 17 === 0) entry.request = { headers: Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`x-forwarded-header-${i}`, md5(`${sequence}:${i}`)])), body: 'lorem ipsum dolor sit amet '.repeat(24).trim() }
        return [JSON.stringify(entry)]
    }

    return (date = new Date()) => {
        if (queue.length === 0) queue.push(...produce(date))
        return queue.shift()
    }
}

const HISTORY_LINES = 30
const LOG_INTERVAL_MS = 400
const CHATTY_TICK_MS = 50
const CHATTY_LINES_PER_TICK = 10 // 200 lines a second

/**
 * GET /pods/:namespace/:name/logs?container= : every message is one log line as a text frame.
 * A failure is one "ERROR: ..." text frame, after which the stream is closed (code 1000).
 */
function servePodLogs(ctx, ws) {
    const { namespace, name } = ctx.params
    const refuse = (message) => {
        ws.sendText(`ERROR: ${message}`)
        ws.finish()
    }
    const pod = findPod(namespace, name)
    // Without ?container= the backend reads the pod first, to take its first container.
    if (!pod && ctx.query('container') === '') return refuse(`Failed to get pod: failed to get pod ${namespace}/${name}: pods "${name}" not found`)
    const noLogs = (reason) => refuse(`Failed to get logs: failed to get logs for pod ${namespace}/${name}: ${reason}`)
    if (!pod) return noLogs(`pods "${name}" not found`)
    const containerName = ctx.query('container') || pod.containers[0].name
    const index = pod.containers.findIndex((c) => c.name === containerName)
    if (index < 0) return noLogs(`container ${containerName} is not valid for pod ${name}`)
    if (ctx.empty) return undefined // "empty" scenario: an open stream that never says anything
    const containerState = containerInfo(pod, pod.containers[index], index).state
    if (pod.status === 'Unknown') {
        const host = nodeIp(pod.node)
        return noLogs(`Get "https://${host}:10250/containerLogs/${namespace}/${name}/${containerName}?follow=true&tailLines=100": dial tcp ${host}:10250: i/o timeout`)
    }
    if (containerState === '' || (WAITING_REASONS.has(containerState) && containerState !== 'CrashLoopBackOff')) {
        return noLogs(`container "${containerName}" in pod "${name}" is waiting to start: ${containerState || 'ContainerCreating'}`)
    }

    const nextLine = logSource(pod, pod.containers[index])
    const now = Date.now()
    for (let i = HISTORY_LINES; i > 0; i -= 1) ws.sendText(nextLine(new Date(now - i * 1700)))
    if (containerState !== 'Running') {
        // The container has exited: its log ends and, with nothing left to follow, the stream is closed.
        for (const line of LOG_ENDINGS[containerState] ?? []) ws.sendText(line)
        return ws.finish()
    }
    if (name.includes('chatty')) {
        return ws.every(CHATTY_TICK_MS, () => {
            if (ws.congested) return
            for (let i = 0; i < CHATTY_LINES_PER_TICK; i += 1) ws.sendText(nextLine())
        })
    }
    return ws.every(LOG_INTERVAL_MS, () => ws.sendText(nextLine()))
}

/**
 * A label selector as a list of tests on a pod's labels, or null when the mock cannot parse it. It reads
 * the forms kubectl does: a=b, a==b, a!=b, a, !a, a in (b,c), a notin (b,c). "" selects everything.
 */
function parseSelector(text) {
    const tests = []
    const requirement = /\s*(?:(!)\s*([\w./-]+)|([\w./-]+)\s*(?:(==|=|!=)\s*([\w.-]*)|\s(in|notin)\s*\(([^()]*)\))?)\s*(?:,|$)/y
    let position = 0
    while (position < text.trimEnd().length) {
        requirement.lastIndex = position
        const match = requirement.exec(text)
        if (!match) return null
        const [, negated, absentKey, key, operator, value, setOperator, set] = match
        if (negated) tests.push((labels) => !(absentKey in labels))
        else if (operator) tests.push((labels) => (operator === '!=' ? labels[key] !== value : labels[key] === value))
        else if (setOperator) {
            const values = set.split(',').map((item) => item.trim())
            tests.push((labels) => values.includes(labels[key]) === (setOperator === 'in'))
        } else tests.push((labels) => key in labels)
        position = requirement.lastIndex
    }
    return tests
}

/** The types ListWorkloadPods knows, spelled exactly like this. Any other type makes the name a label selector. */
const LOG_WORKLOAD_KINDS = { deployment: 'Deployment', statefulset: 'StatefulSet', daemonset: 'DaemonSet' }

/**
 * GET /logs/stream?namespace=&type=&name=&selector= : JSON text frames. First
 * {"type":"init","pods":[...],"count":n}, then {"pod","container","message","timestamp"} lines
 * from the running pods. A failure is one plain "ERROR: ..." text frame, then the stream is closed.
 */
function serveAggregatedLogs(ctx, ws) {
    const namespace = ctx.query('namespace') || 'default'
    const type = ctx.query('type')
    const name = ctx.query('name')
    const byWorkload = type !== '' && name !== ''
    const refuse = (message) => {
        ws.sendText(`ERROR: ${message}`)
        ws.finish()
    }
    const notResolved = (reason) => refuse(`Failed to ${byWorkload ? 'resolve' : 'list'} pods: ${reason}`)
    let selects
    const workloadKind = byWorkload ? LOG_WORKLOAD_KINDS[type] : undefined
    if (workloadKind) {
        const workload = findWorkload(workloadKind, namespace, name)
        if (!workload) return notResolved(`${API_RESOURCE[workloadKind]} "${name}" not found`)
        const labels = Object.entries(workload.selector ?? {})
        if (labels.length === 0) return notResolved(`${type} ${namespace}/${name}: the workload has an empty pod selector`)
        selects = (podLabels) => labels.every(([key, value]) => podLabels[key] === value)
    } else {
        const text = byWorkload ? name : ctx.query('selector')
        const tests = parseSelector(text)
        // The API server words this by what it found where; only the first three words are certain.
        if (tests === null) return notResolved(`unable to parse requirement: invalid label selector ${JSON.stringify(text)}`)
        selects = (podLabels) => tests.every((test) => test(podLabels))
    }
    const pods = listed(ctx, PODS).filter((p) => p.namespace === namespace && selects(p.labels ?? {}))
    if (pods.length === 0) return refuse('No pods found')
    ws.sendText(JSON.stringify({ type: 'init', pods: pods.map((p) => p.name), count: pods.length }))

    // Only running pods are followed. Each gets a short history, then one line somewhere every 400 ms.
    const sources = pods.filter((p) => p.phase === 'Running' && CONTAINER_STATES[p.status]?.[0] === 'Running').map((p) => ({ pod: p.name, container: p.containers[0].name, next: logSource(p, p.containers[0]) }))
    if (sources.length === 0) return ws.finish() // nothing to follow: the stream is over as soon as it has said which pods it found
    const rand = prng(parseInt(md5(`${namespace}/${type}/${name}`).slice(0, 8), 16))
    // The kubelet stamps every line to the nanosecond; the backend passes that stamp on as it is.
    const stamp = (date) => `${date.toISOString().slice(0, 23)}${pad(Math.floor(rand() * 1e6), 6)}Z`
    const emit = (source, date) => ws.sendText(JSON.stringify({ pod: source.pod, container: source.container, message: source.next(date), timestamp: stamp(date) }))
    const now = Date.now()
    const perPod = Math.max(2, Math.min(10, Math.floor(120 / sources.length)))
    for (let i = perPod; i > 0; i -= 1) for (const source of sources) emit(source, new Date(now - i * 1700))
    return ws.every(LOG_INTERVAL_MS, () => emit(sources[Math.floor(rand() * sources.length)], new Date()))
}

/**
 * GET /exec?namespace=&pod=&container=&command= : a terminal. Output goes out as binary frames,
 * errors as red text frames. Input is raw keystrokes, except {"type":"resize","rows":n,"cols":n}.
 */
function serveExec(ctx, ws) {
    const namespace = ctx.query('namespace')
    const podName = ctx.query('pod')
    const refuse = (message) => {
        ws.sendText(`\r\n\u001b[31mError: ${message}\u001b[0m\r\n`)
        ws.finish()
    }
    const pod = findPod(namespace, podName)
    // Without ?container= the backend reads the pod first; with it, the missing pod only shows when the command starts.
    if (!pod) return refuse(ctx.query('container') === '' ? `Failed to get pod: failed to get pod ${namespace}/${podName}: pods "${podName}" not found` : `Exec failed: pods "${podName}" not found`)
    const containerName = ctx.query('container') || pod.containers[0].name
    const index = pod.containers.findIndex((c) => c.name === containerName)
    if (index < 0) return refuse(`Exec failed: container ${containerName} is not valid for pod ${podName}`)
    if (pod.status === 'Unknown') return refuse(`Exec failed: error dialing backend: dial tcp ${nodeIp(pod.node)}:10250: i/o timeout`)
    if (pod.phase === 'Succeeded' || pod.phase === 'Failed') return refuse(`Exec failed: cannot exec into a container in a completed pod; current phase is ${pod.phase}`)
    if (containerInfo(pod, pod.containers[index], index).state !== 'Running') return refuse(`Exec failed: unable to upgrade connection: container not found ("${containerName}")`)

    const shell = { line: '', rows: 24, cols: 80, cwd: '/app' }
    const print = (text) => ws.sendBinary(text.replace(/\r?\n/g, '\r\n'))
    const prompt = () => print(`root@${pod.name}:${shell.cwd}# `)
    const environment = [
        `HOSTNAME=${pod.name}`, `POD_NAMESPACE=${pod.namespace}`, `NODE_NAME=${pod.node}`, `CONTAINER_NAME=${containerName}`, `IMAGE=${pod.containers[index].image}`,
        'KUBERNETES_SERVICE_HOST=10.100.0.1', 'KUBERNETES_SERVICE_PORT=443', 'KUBERNETES_PORT=tcp://10.100.0.1:443', 'HOME=/root', 'TERM=xterm', 'LANG=C.UTF-8',
        'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        'JAVA_TOOL_OPTIONS=-XX:+UseContainerSupport -XX:MaxRAMPercentage=75.0 -XX:+ExitOnOutOfMemoryError -Dfile.encoding=UTF-8 -Djava.security.egd=file:/dev/urandom -Dlogging.config=/app/config/logback-production.xml',
    ]
    const files = ['app.jar', 'bin', 'config', 'lib', 'logs', 'tmp']

    /** Runs one command line and returns its output, or null to end the session. */
    function run(line) {
        const [command, ...args] = line.trim().split(/\s+/)
        switch (command) {
            case '': return ''
            case 'exit': case 'logout': return null
            case 'ls': return args.some((a) => a.startsWith('-') && a.includes('l'))
                ? `total ${files.length * 4}\n${files.map((f, i) => `${f.includes('.') ? '-rw-r--r--' : 'drwxr-xr-x'} 1 root root ${String(4096 * (i + 1)).padStart(8)} Dec 25 06:5${i} ${f}`).join('\n')}\n`
                : `${files.join('  ')}\n`
            case 'pwd': return `${shell.cwd}\n`
            case 'cd': shell.cwd = !args[0] || args[0] === '~' ? '/root' : args[0].startsWith('/') ? args[0] : `${shell.cwd.replace(/\/$/, '')}/${args[0]}`; return ''
            case 'whoami': return 'root\n'
            case 'id': return 'uid=0(root) gid=0(root) groups=0(root)\n'
            case 'hostname': return `${pod.name}\n`
            case 'env': case 'printenv': return `${environment.join('\n')}\n`
            case 'echo': return `${args.join(' ').replace(/^(["'])(.*)\1$/, '$2')}\n`
            case 'date': return `${new Date().toUTCString()}\n`
            case 'uname': return args.includes('-a') ? `Linux ${pod.name} 6.1.92 #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux\n` : 'Linux\n'
            case 'stty': return args[0] === 'size' ? `${shell.rows} ${shell.cols}\n` : ''
            case 'clear': return '\u001b[H\u001b[2J'
            case 'seq': return `${Array.from({ length: Math.min(Number(args[0]) || 0, 5000) }, (_, i) => i + 1).join('\n')}\n`
            case 'cat': return args[0] === '/etc/hostname' ? `${pod.name}\n` : `cat: ${args[0] ?? ''}: No such file or directory\n`
            case 'help': return 'Mock shell. Try: ls, ls -l, pwd, cd, whoami, id, hostname, env, echo, date, uname -a, stty size, seq 200, clear, exit\n'
            default: return `bash: ${command}: command not found\n`
        }
    }

    ws.onMessage = (payload) => {
        const text = payload.toString('utf8')
        if (text.startsWith('{')) {
            try {
                const message = JSON.parse(text)
                if (message.type === 'resize') {
                    shell.rows = Number(message.rows) || shell.rows
                    shell.cols = Number(message.cols) || shell.cols
                    return
                }
            } catch {
                // not JSON: ordinary input that happens to start with a brace
            }
        }
        // The terminal is a TTY, so the shell echoes what is typed. Cursor keys and other escape sequences are ignored.
        // eslint-disable-next-line no-control-regex
        for (const char of text.replace(/\u001b\[[0-9;]*[A-Za-z~]|\u001bO./g, '')) {
            if (char === '\r' || char === '\n') {
                print('\n')
                const output = run(shell.line)
                shell.line = ''
                if (output === null) return ws.finish() // the shell has exited: the session is over
                print(output)
                prompt()
            } else if (char === '\u007f' || char === '\b') {
                if (shell.line.length > 0) {
                    shell.line = shell.line.slice(0, -1)
                    print('\b \b')
                }
            } else if (char === '\u0003') {
                shell.line = ''
                print('^C\n')
                prompt()
            } else if (char === '\u0004') {
                if (shell.line === '') {
                    print('exit\n')
                    return ws.finish()
                }
            } else if (char >= ' ') {
                shell.line += char
                print(char)
            }
        }
        return undefined
    }
    return prompt()
}

/**
 * A WebSocket route. `readLimit` is the largest message the client may send. `refusals` words what is
 * sent in-band, after the upgrade, when there are no usable credentials: `expired(reason)` when Bridge
 * has no connection to the cluster, `unauthorized(ctx)` when the cluster rejects the first call. `check`
 * can refuse the request before the upgrade; those two answers have no code, just {"error": "<sentence>"}.
 */
const websocket = (serve, readLimit, refusals, check = () => undefined) => ({ websocket: true, serve, readLimit, refusals, check })
const logError = (message) => `ERROR: ${message}`
const terminalError = (message) => `\r\n\u001b[31mError: ${message}\u001b[0m\r\n`
const podLogsSocket = websocket(servePodLogs, WS_LOG_READ_LIMIT, {
    expired: (reason) => logError(`Client not ready: ${reason}`),
    unauthorized: ({ params, query }) => logError(`${query('container') === '' ? 'Failed to get pod: failed to get pod' : 'Failed to get logs: failed to get logs for pod'} ${params.namespace}/${params.name}: Unauthorized`),
})
// A workload needs both its type and its name. One of them alone, without a selector, is refused: it must
// not fall through to an empty selector, which matches every pod in the namespace.
const aggregatedLogsSocket = websocket(serveAggregatedLogs, WS_LOG_READ_LIMIT, {
    expired: (reason) => logError(`Client not ready: ${reason}`),
    unauthorized: ({ query }) => logError(`Failed to ${query('type') !== '' && query('name') !== '' ? 'resolve' : 'list'} pods: Unauthorized`),
}, ({ query }) => (!(query('type') !== '' && query('name') !== '') && query('selector') === '' ? new Reply(400, { error: "Either 'type' and 'name' or 'selector' query parameter is required" }) : undefined))
const execSocket = websocket(serveExec, WS_EXEC_READ_LIMIT, {
    expired: (reason) => terminalError(`Client not ready: ${reason}`),
    unauthorized: ({ query }) => terminalError(query('container') === '' ? `Failed to get pod: failed to get pod ${query('namespace')}/${query('pod')}: Unauthorized` : 'Exec failed: unable to upgrade connection: Unauthorized'),
}, ({ query }) => (query('namespace') === '' || query('pod') === '' ? new Reply(400, { error: 'namespace and pod are required' }) : undefined))

// ════════════════════════════════════════════════════════════════════════════
// 12. Routes: the list of backend/internal/api/router.go, under /api/v1
// ════════════════════════════════════════════════════════════════════════════
// The fourth column says where a route gets its cluster connection, which decides how it words its failure
// once the credentials have expired (always 503 CLIENT_NOT_READY, see credentialsExpired):
//   client     the handler asks for the clientset itself       "<reason>"
//   service    the call goes through k8s.Service               "client not ready: <reason>"
//   helm       Helm's own reachability check                   "Kubernetes cluster unreachable: <reason>"
//   discovery  the CRD handler's discovery client              "Failed to create discovery client: <reason>"
//   dynamic    the CRD handler's dynamic client                "Failed to create dynamic client: <reason>"
//   none       the route does not talk to the cluster and keeps working
// The fifth column is the route's request body limit when it is not DEFAULT_BODY_LIMIT (router.go, BodyLimits).

const ROUTES = [
    ['GET', '/system/info', getSystemInfo, 'none'],
    ['POST', '/system/open-external', openExternal, 'none'],
    ['POST', '/system/save-file', saveFile, 'none', MAX_SAVE_FILE_BODY],
    ['POST', '/system/appearance', setAppearance, 'none'],
    ['GET', '/contexts', listContexts, 'none'],
    ['GET', '/contexts/current', getCurrentContext, 'none'],
    ['POST', '/contexts/switch', switchContext, 'none'],
    ['POST', '/contexts/reload', reloadContext, 'none'],
    ['POST', '/contexts/unlock', unlockContext, 'none'],
    ['POST', '/contexts/lock', lockContext, 'none'],
    ['PUT', '/contexts/protection', setContextProtection, 'none'],
    ['GET', '/namespaces', listNamespaces, 'client'],
    ['GET', '/pods', listPods, 'service'],
    ['GET', '/pods/:namespace/:name', getPod, 'service'],
    ['GET', '/pods/:namespace/:name/logs', podLogsSocket, 'service'],
    ['GET', '/logs/stream', aggregatedLogsSocket, 'client'],
    ['GET', '/exec', execSocket, 'client'],
    ['GET', '/nodes', listNodes, 'service'],
    ['GET', '/deployments', listDeployments, 'client'],
    ['GET', '/statefulsets', listStatefulSets, 'client'],
    ['GET', '/daemonsets', listDaemonSets, 'client'],
    ['GET', '/cronjobs', listCronJobs, 'client'],
    ['POST', '/workloads/:kind/:namespace/:name/restart', restartWorkload, 'client'],
    ['POST', '/workloads/:kind/:namespace/:name/scale', scaleWorkload, 'client'],
    ['POST', '/cronjobs/:namespace/:name/suspend', suspendCronJob, 'client'],
    ['GET', '/services', listServices, 'client'],
    ['GET', '/ingresses', listIngresses, 'client'],
    ['GET', '/networkpolicies', listNetworkPolicies, 'client'],
    ['GET', '/pvcs', listPVCs, 'client'],
    ['GET', '/pvs', listPVs, 'client'],
    ['GET', '/storageclasses', listStorageClasses, 'client'],
    ['GET', '/serviceaccounts', listServiceAccounts, 'client'],
    ['GET', '/roles', listRoles, 'client'],
    ['GET', '/rolebindings', listRoleBindings, 'client'],
    ['GET', '/clusterroles', listClusterRoles, 'client'],
    ['GET', '/clusterrolebindings', listClusterRoleBindings, 'client'],
    ['GET', '/hpa', listHPAs, 'client'],
    ['GET', '/events', listEvents, 'client'],
    ['POST', '/tunnels', createTunnel, 'service'],
    ['GET', '/tunnels', listTunnels, 'none'],
    ['GET', '/tunnels/:id', getTunnel, 'none'],
    ['DELETE', '/tunnels/:id', deleteTunnel, 'none'],
    ['GET', '/helm/releases', listHelmReleases, 'helm'],
    ['GET', '/helm/releases/:namespace/:name', getHelmRelease, 'helm'],
    ['GET', '/helm/releases/:namespace/:name/values', getHelmValues, 'helm'],
    ['GET', '/helm/releases/:namespace/:name/history', getHelmHistory, 'helm'],
    ['GET', '/configmaps', listConfigMaps, 'service'],
    ['GET', '/configmaps/:namespace/:name', getConfigMap, 'service'],
    ['GET', '/secrets', listSecrets, 'service'],
    ['GET', '/secrets/:namespace/:name', getSecret, 'service'],
    ['GET', '/secrets/:namespace/:name/reveal', revealSecret, 'service'],
    ['GET', '/yaml/:resourceType/:namespace/:name', getYaml, 'client'],
    ['PUT', '/yaml/:resourceType/:namespace/:name', applyYaml, 'client', MAX_YAML_BODY],
    ['POST', '/access/generate', createAccess, 'client'], // legacy alias of POST /bridge/access
    ['POST', '/bridge/access', createAccess, 'client'],
    ['GET', '/bridge/access', listAccess, 'client'],
    ['GET', '/bridge/access/:namespace/:name/kubeconfig', getAccessKubeconfig, 'client'],
    ['DELETE', '/bridge/access/:namespace/:name', revokeAccess, 'client'],
    ['GET', '/bridge/topology', getTopology, 'client'],
    ['GET', '/dashboard/stats', getDashboardStats, 'client'],
    ['GET', '/resourcequotas/:namespace', getResourceQuotas, 'client'],
    ['GET', '/crds', listCRDs, 'discovery'],
    ['GET', '/custom/:group/:version/:resource', listCustomResources, 'dynamic'],
    ['GET', '/aws/profiles', listAwsProfiles, 'none'],
    ['POST', '/aws/sso-login', legacyProfileLogin, 'none'],
    ['GET', '/aws/sso/sessions', listLegacySsoSessions, 'none'],
    ['POST', '/aws/sso/sync', legacySsoSync, 'none'],
    ['POST', '/aws/sso/login', legacySessionLogin, 'none'],
    ['GET', '/system/context/aws-mappings', listLegacyContextMappings, 'none'],
    ['POST', '/system/context/aws-profile', setLegacyContextProfile, 'none'],
    ['POST', '/aws/sso/device/start', startDeviceAuth, 'none'],
    ['POST', '/aws/sso/device/complete', completeDeviceAuth, 'none'],
    ['GET', '/aws/sso/device/status', checkAuthStatus, 'none'],
    ['GET', '/aws/sso/bridge/sessions', listSsoSessions, 'none'],
    ['POST', '/aws/sso/bridge/sessions', addSsoSession, 'none'],
    ['POST', '/aws/sso/bridge/sessions/:name/sync', syncSsoSessionByName, 'none'],
    ['DELETE', '/aws/sso/bridge/sessions/:name', deleteSsoSession, 'none'],
    ['GET', '/aws/sso/bridge/context-mappings', listSsoContextMappings, 'none'],
    ['POST', '/aws/sso/bridge/context-mapping', mapSsoContext, 'none'],
    ['DELETE', '/aws/sso/bridge/context-mapping/*contextName', deleteSsoContextMapping, 'none'], // the name may contain slashes
].map(([method, pattern, handler, needs, bodyLimit = DEFAULT_BODY_LIMIT]) => ({ method, pattern, segments: pattern.split('/').slice(1), handler, needs, bodyLimit }))

/** Matches literal segments, ":name" (one non-empty segment) and a trailing "*name" (the rest, slashes included, possibly empty). */
function matchSegments(segments, parts) {
    const params = {}
    for (let i = 0; i < segments.length; i += 1) {
        const segment = segments[i]
        if (segment.startsWith('*')) {
            params[segment.slice(1)] = parts.slice(i).join('/')
            return params
        }
        if (i >= parts.length) return null
        if (segment.startsWith(':')) {
            if (parts[i] === '') return null
            params[segment.slice(1)] = parts[i]
        } else if (segment !== parts[i]) return null
    }
    return parts.length === segments.length ? params : null
}
/** `path` is the decoded request path below /api/v1: gin routes on the decoded path too, so "%2F" separates segments. */
function matchRoute(method, path) {
    const parts = path.split('/').slice(1)
    for (const route of ROUTES) {
        if (route.method !== method) continue
        const params = matchSegments(route.segments, parts)
        if (params) return { route, params }
    }
    return null
}

// ════════════════════════════════════════════════════════════════════════════
// 13. Server: scenarios, dispatch, upgrades, start and stop
// ════════════════════════════════════════════════════════════════════════════

/** The x-mock-scenario header, when present, replaces the runtime setting for that one request. */
function scenariosFor(req) {
    const header = req.headers['x-mock-scenario']
    const names = header === undefined ? state.scenarios : parseScenarios(header)
    return new Set(names.filter((name) => SCENARIOS.includes(name)))
}

/**
 * The error of ClientManager when the EKS token of the active context can no longer be renewed
 * (k8s/manager.go, refreshOnce). Every cluster call fails with it until the user signs in again.
 */
const credentialsReason = () =>
    `Bridge SSO Error: Failed to refresh the EKS token for '${state.currentContext}'. Your AWS SSO session may have expired; sign in again. Error: SSO credentials error (session may be expired): token expired, please login again`

/**
 * What a route answers when the cluster credentials have expired: 503 CLIENT_NOT_READY everywhere
 * (handlers/errors.go, classifyK8sError). Only the wording differs, by the way the route reaches the cluster.
 */
function credentialsExpired(needs) {
    const reason = credentialsReason()
    const prefix = { service: 'client not ready: ', helm: 'Kubernetes cluster unreachable: ', discovery: 'Failed to create discovery client: ', dynamic: 'Failed to create dynamic client: ' }[needs] ?? ''
    return new ApiError(503, 'CLIENT_NOT_READY', prefix + reason)
}

/** What k8s.Service puts in front of an API server error, for the routes that go through it. */
const SERVICE_ACTIONS = {
    '/pods': (ctx) => (['', 'all'].includes(ctx.query('namespace')) ? 'failed to list pods in all namespaces' : `failed to list pods in namespace ${ctx.query('namespace')}`),
    '/pods/:namespace/:name': ({ params }) => `failed to get pod ${params.namespace}/${params.name}`,
    '/nodes': () => 'failed to list nodes',
    '/configmaps': (ctx) => (['', 'all'].includes(ctx.query('namespace')) ? 'failed to list configmaps in all namespaces' : `failed to list configmaps in namespace ${ctx.query('namespace')}`),
    '/configmaps/:namespace/:name': ({ params }) => `failed to get configmap ${params.namespace}/${params.name}`,
    '/secrets': (ctx) => (['', 'all'].includes(ctx.query('namespace')) ? 'failed to list secrets in all namespaces' : `failed to list secrets in namespace ${ctx.query('namespace')}`),
    '/secrets/:namespace/:name': ({ params }) => `failed to list secrets in namespace ${params.namespace}`,
    '/secrets/:namespace/:name/reveal': ({ params }) => `failed to get secret ${params.namespace}/${params.name}`,
}
/**
 * What a route answers when the cluster itself rejects the credentials: 401 CLUSTER_UNAUTHORIZED with the
 * API server's own word for it. (UNAUTHENTICATED is a different thing: a missing Bridge session.)
 */
function clusterUnauthorized(route, ctx) {
    const message = SERVICE_ACTIONS[route.pattern] ? `${SERVICE_ACTIONS[route.pattern](ctx)}: Unauthorized`
        : {
            helm: 'Kubernetes cluster unreachable: the server has asked for the client to provide credentials',
            discovery: 'Failed to discover API resources: the server has asked for the client to provide credentials',
            dynamic: 'Failed to list resources: Unauthorized',
        }[route.needs] ?? 'Unauthorized'
    return new ApiError(401, 'CLUSTER_UNAUTHORIZED', message)
}

/**
 * The failure a scenario forces on this request, if any.
 *   error         every GET: 500 KUBERNETES_ERROR
 *   unauthorized  every GET: 401 CLUSTER_UNAUTHORIZED
 *   expired       cluster routes only, any method: 503 CLIENT_NOT_READY
 */
function scenarioFailure(scenarios, method, route, ctx) {
    if (method === 'GET' && scenarios.has('error')) {
        return new ApiError(500, 'KUBERNETES_ERROR', `Get "${currentContext().server}/api/v1/namespaces": dial tcp 10.123.0.10:443: i/o timeout (mock scenario "error")`)
    }
    if (method === 'GET' && scenarios.has('unauthorized')) return clusterUnauthorized(route, ctx)
    if (scenarios.has('expired') && route.needs !== 'none') return credentialsExpired(route.needs)
    return null
}

// ── middleware.ContextGuard ──────────────────────────────────────────────────
// A client says which Kubernetes context a request is meant for: the X-Bridge-Context header, written
// with encodeURIComponent, or the "context" query parameter of a WebSocket URL, where a browser cannot
// set headers. A request meant for another context than the active one is refused with 409, so that a
// view still showing cluster A can never read or change cluster B. A request that names no context passes.

/**
 * The requests that work whatever context the client believes is active: those it uses to find out and
 * to change it, Bridge's own /system routes, and listing or stopping port forwards, which stay on the
 * cluster they were opened for. Opening one (POST /tunnels) is checked.
 */
function contextGuardExempt(method, path) {
    if (path.startsWith(`${API}/system/`)) return true
    if (method === 'GET' && (path === `${API}/contexts` || path === `${API}/contexts/current`)) return true
    if (method === 'POST' && path === `${API}/contexts/switch`) return true
    if (method === 'GET' && path === `${API}/tunnels`) return true
    return (method === 'GET' || method === 'DELETE') && path.startsWith(`${API}/tunnels/`)
}
/** Go's url.PathUnescape: null for a "%" that is not followed by two hex digits. */
function pathUnescape(raw) {
    if (/%(?![0-9A-Fa-f]{2})/.test(raw)) return null
    try {
        return decodeURIComponent(raw)
    } catch {
        return raw.replace(/%[0-9A-Fa-f]{2}/g, '\uFFFD') // escapes that are not UTF-8: Go decodes them anyway, and no context has such a name
    }
}
/** The guard's answer to a request, as a Reply, or null when the request may pass. It runs before routing. */
function contextGuard(req, url, path, isWebSocket) {
    if (!path.startsWith('/api/') || contextGuardExempt(req.method, path)) return null
    const header = req.headers['x-bridge-context'] ?? ''
    let expected
    if (header !== '') {
        expected = pathUnescape(header)
        if (expected === null) return new Reply(400, { error: 'INVALID_CONTEXT', message: 'The X-Bridge-Context header is not valid percent-encoding.' })
    } else if (isWebSocket) {
        expected = url.searchParams.getAll('context')[0] || undefined
    }
    if (expected === undefined || expected === state.currentContext) return null
    return new Reply(409, {
        error: 'CONTEXT_MISMATCH',
        message: `The active Kubernetes context changed to "${state.currentContext}". Reload the data and retry.`,
        currentContext: state.currentContext,
    })
}

/**
 * ChangesCluster in internal/api/protection.go: everything that is not a GET, except what never reaches the
 * cluster ("none" in ROUTES) and opening a port forward, plus the shell, which is a GET.
 */
const changesCluster = ({ method, pattern, needs }) => (method === 'GET' ? pattern === '/exec' : needs !== 'none' && pattern !== '/tunnels')
/** The answer to a change while the active context is protected and not unlocked, or null. It runs after routing. */
function protectionGuard(route, scenarios) {
    const contextName = state.currentContext
    const info = protectionInfo(contextName, scenarios.has('protection-damaged'))
    if (!changesCluster(route) || !info.protected || info.unlockedUntil) return null
    return new Reply(403, {
        error: 'CONTEXT_PROTECTED',
        message: `"${contextName}" is protected, so nothing was changed. Unlock it for a limited time, then try again.`,
        contextName,
    })
}

const requestContext = (url, params, rawBody, scenarios) => ({
    params,
    rawBody,
    empty: scenarios.has('empty'),
    expired: scenarios.has('expired'),
    desktop: scenarios.has('desktop'),
    restricted: scenarios.has('restricted'),
    noMetrics: scenarios.has('no-metrics'),
    protectionDamaged: scenarios.has('protection-damaged'),
    /** gin's c.Query: "" when the parameter is absent. */
    query: (name) => url.searchParams.get(name) ?? '',
    /** gin's c.DefaultQuery: the fallback only when the parameter is absent, not when it is empty. */
    defaultQuery: (name, fallback) => url.searchParams.get(name) ?? fallback,
})

function parseUrl(req) {
    try {
        const url = new URL(`http://mock${req.url}`)
        return { url, path: decodeURIComponent(url.pathname) }
    } catch {
        return null // Go's HTTP server answers 400 to a malformed escape before gin sees the request
    }
}

const describeScenarios = () => ({ scenario: state.scenarios.join(',') || 'normal', active: state.scenarios.length > 0 ? state.scenarios : ['normal'], available: SCENARIOS })
async function scenarioEndpoint(req, res, path) {
    if (req.method === 'POST') {
        let requested
        try {
            requested = JSON.parse((await readBody(req)) || '{}').scenario
        } catch {
            requested = undefined
        }
        const names = parseScenarios(Array.isArray(requested) ? requested.join(',') : requested)
        const unknown = names.filter((name) => !SCENARIOS.includes(name))
        if (typeof requested !== 'string' && !Array.isArray(requested)) return sendJson(req, res, path, 400, { error: 'INVALID_REQUEST', message: 'Send JSON such as {"scenario":"slow,flaky"}', available: SCENARIOS })
        if (unknown.length > 0) return sendJson(req, res, path, 400, { error: 'UNKNOWN_SCENARIO', message: `Unknown scenario: ${unknown.join(', ')}`, available: SCENARIOS })
        state.scenarios = [...new Set(names)]
    } else if (req.method !== 'GET') {
        return sendJson(req, res, path, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST' })
    }
    return sendJson(req, res, path, 200, describeScenarios())
}

const HELP = `Bridge mock API. Routes are served under ${API}; the Vite dev server proxies /api here.\nScenario control: GET or POST /__mock/scenario. See the comment at the top of frontend/scripts/mock-api.mjs.\n`
/** server/static.go: paths under /api and /ws never fall through to the web application. */
const isApiPath = (path) => path === '/api' || path === '/ws' || path.startsWith('/api/') || path.startsWith('/ws/')
const NO_SUCH_ENDPOINT = { error: 'NOT_FOUND', message: 'No such API endpoint.' }
function sendText(res, status, text) {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(text) })
    res.end(text)
    return status
}

/** Handles one HTTP request and returns the status that was sent. */
async function dispatch(req, res) {
    const parsed = parseUrl(req)
    if (!parsed) return sendText(res, 400, '400 Bad Request')
    const { url, path } = parsed
    if (path === '/health' && req.method === 'GET') return sendJson(req, res, path, 200, { status: 'ok' })
    if (path === '/__mock/scenario') return scenarioEndpoint(req, res, path)
    if (path === '/' && req.method === 'GET') return sendText(res, 200, HELP)
    // The real binary serves the embedded web application for every other path. The mock has none to
    // serve, and answers like a Bridge server that was built without one (server/static.go).
    if (!isApiPath(path)) return sendJson(req, res, path, 404, { error: 'NOT_FOUND', message: 'This Bridge server has no web interface; only the API is available.' })

    state.apiRequests += 1
    const requestNumber = state.apiRequests
    const scenarios = scenariosFor(req)
    if (scenarios.has('slow')) await sleep(SLOW_MS)
    if (scenarios.has('flaky') && requestNumber % 3 === 0) return sendJson(req, res, path, 503, undefined)

    // Middleware first, as in the backend: the context guard answers before a route is even looked up.
    const blocked = contextGuard(req, url, path, false)
    if (blocked) return sendJson(req, res, path, blocked.status, blocked.body)

    // An unknown path and a known path with the wrong method get the same 404.
    const match = path.startsWith(`${API}/`) ? matchRoute(req.method, path.slice(API.length)) : null
    if (!match) return sendJson(req, res, path, 404, NO_SUCH_ENDPOINT)
    const { route, params } = match
    const refusedChange = protectionGuard(route, scenarios)
    if (refusedChange) return sendJson(req, res, path, refusedChange.status, refusedChange.body)
    try {
        const ctx = requestContext(url, params, req.method === 'GET' ? '' : await readBody(req, route.bodyLimit), scenarios)
        ctx.disconnected = () => res.destroyed // the client closed the connection before it was answered
        const failure = scenarioFailure(scenarios, req.method, route, ctx)
        if (failure) throw failure
        if (route.handler.websocket) {
            // A WebSocket route asked for over plain HTTP: the upgrade fails, as it does in gorilla.
            const refused = route.handler.check(ctx)
            return refused ? sendJson(req, res, path, refused.status, refused.body) : sendText(res, 400, 'Bad Request\n')
        }
        const result = await route.handler(ctx)
        return result instanceof Reply ? sendJson(req, res, path, result.status, result.body) : sendJson(req, res, path, 200, result)
    } catch (error) {
        if (!(error instanceof ApiError)) throw error
        return sendJson(req, res, path, error.status, { error: error.code, message: error.message })
    }
}

function logRequest(req, status, startedAt) {
    if (!QUIET) console.log(`${req.method} ${req.url} ${status} ${Math.round(performance.now() - startedAt)}ms`)
}

async function handleRequest(req, res) {
    const startedAt = performance.now()
    let status
    try {
        status = await dispatch(req, res)
    } catch (error) {
        console.error('mock-api: unexpected error', error)
        status = res.headersSent ? res.statusCode : sendJson(req, res, '', 500, { error: 'MOCK_INTERNAL_ERROR', message: String(error?.message ?? error) })
    }
    logRequest(req, status, startedAt)
}

/** Answers an upgrade request with a plain HTTP response instead of switching protocols. */
function rejectUpgrade(socket, status, body) {
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)
    const type = typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8'
    socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: ${type}\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`)
    return status
}

/** Handles one upgrade request and returns the status that was sent (101 when the WebSocket opened). */
async function upgrade(req, socket, head) {
    const parsed = parseUrl(req)
    if (!parsed) return rejectUpgrade(socket, 400, 'Bad Request\n')
    const { url, path } = parsed
    state.apiRequests += 1
    const requestNumber = state.apiRequests
    const scenarios = scenariosFor(req)
    if (scenarios.has('slow')) await sleep(SLOW_MS)
    if (scenarios.has('flaky') && requestNumber % 3 === 0) return rejectUpgrade(socket, 503, undefined)

    // The context guard answers an upgrade like any other request: with a plain 409, before any stream exists.
    const isWebSocket = String(req.headers.upgrade ?? '').toLowerCase().split(',').some((token) => token.trim() === 'websocket')
    const blocked = contextGuard(req, url, path, isWebSocket)
    if (blocked) return rejectUpgrade(socket, blocked.status, blocked.body)

    const match = path.startsWith(`${API}/`) ? matchRoute(req.method, path.slice(API.length)) : null
    if (!match) return rejectUpgrade(socket, 404, NO_SUCH_ENDPOINT)
    const { route, params } = match
    const refusedChange = protectionGuard(route, scenarios)
    if (refusedChange) return rejectUpgrade(socket, refusedChange.status, refusedChange.body)
    const key = req.headers['sec-websocket-key']
    if (!route.handler.websocket || !key || !isWebSocket) return rejectUpgrade(socket, 400, 'Bad Request\n')
    const ctx = requestContext(url, params, '', scenarios)
    if (scenarios.has('error')) return rejectUpgrade(socket, 500, { error: 'KUBERNETES_ERROR', message: scenarioFailure(scenarios, 'GET', route, ctx).message })
    const refused = route.handler.check(ctx)
    if (refused) return rejectUpgrade(socket, refused.status, refused.body)

    const accept = createHash('sha1').update(key + WS_GUID).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.setNoDelay(true)
    const ws = new WsConnection(socket, route.handler.readLimit)
    if (head.length > 0) ws.receive(head)
    // Without usable credentials the backend still upgrades. It then says what is wrong in-band and closes the stream.
    const refusal = scenarios.has('expired') ? route.handler.refusals.expired(credentialsReason())
        : scenarios.has('unauthorized') ? route.handler.refusals.unauthorized(ctx) : null
    if (refusal === null) route.handler.serve(ctx, ws)
    else {
        ws.sendText(refusal)
        ws.finish()
    }
    return 101
}

async function handleUpgrade(req, socket, head) {
    const startedAt = performance.now()
    socket.on('error', () => {})
    let status = 500
    try {
        status = await upgrade(req, socket, head)
    } catch (error) {
        console.error('mock-api: unexpected error', error)
        socket.destroy()
    }
    logRequest(req, status, startedAt)
}

const server = http.createServer(handleRequest)
server.on('upgrade', handleUpgrade)
server.on('error', (error) => {
    console.error(error.code === 'EADDRINUSE' ? `mock-api: port ${PORT} is already in use. Stop the other process or set PORT.` : `mock-api: ${error.message}`)
    process.exit(1)
})
server.listen(PORT, HOST, () => {
    const ignored = parseScenarios(process.env.MOCK_SCENARIO).filter((name) => !SCENARIOS.includes(name))
    if (ignored.length > 0) console.warn(`mock-api: ignoring unknown scenario(s) in MOCK_SCENARIO: ${ignored.join(', ')}`)
    console.log(`mock-api: listening on http://${HOST}:${PORT} (${ROUTES.length} routes, ${PODS.length} pods, scenario: ${describeScenarios().scenario})`)
})

let stopping = false
function shutdown(signal) {
    if (stopping) return
    stopping = true
    console.log(`mock-api: ${signal} received, shutting down`)
    // Open streams are told why they end (close code 1001), as Server.Shutdown does.
    for (const connection of [...openConnections]) connection.finish(WS_CLOSE_GOING_AWAY, WS_REASON_SHUTDOWN)
    server.close(() => process.exit(0))
    server.closeAllConnections()
    setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
