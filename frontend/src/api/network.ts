import type { LabelSelectorRequirement } from '@/types'
import { request } from './client'

/** Every label and every expression has to match. With neither, the selector matches everything. */
export interface LabelSelectorInfo {
    matchLabels?: Record<string, string>
    matchExpressions?: LabelSelectorRequirement[]
}

export interface ServicePortInfo {
    name?: string
    port: number
    /** A port number or the name of a container port. */
    targetPort: string
    /** The port opened on every node, for NodePort and LoadBalancer services. */
    nodePort?: number
    protocol: string
    appProtocol?: string
}

export interface ServiceInfo {
    name: string
    namespace: string
    type: string
    clusterIP: string
    /** One text per port: `80/TCP`, or `80:31080/TCP` with a node port. */
    ports: string[]
    age: string
    /** The same ports as `ports`, in the same order. */
    portDetails: ServicePortInfo[]
    /** Absent when the service selects no pods itself. */
    selector?: Record<string, string>
    externalIPs?: string[]
    /** IPs and host names a load balancer published. */
    externalAddresses?: string[]
    externalName?: string
    sessionAffinity?: string
    ipFamilies?: string[]
    externalTrafficPolicy?: string
    headless: boolean
    /** Absent when the counts are unknown (`endpointsAvailable` is false) and for ExternalName services. */
    endpoints?: { ready: number; notReady: number }
}

/** A service or, for controllers that support it, another resource. */
export interface IngressBackend {
    service?: { name: string; port: string }
    resource?: { apiGroup?: string; kind: string; name: string }
}

export interface IngressPath {
    path: string
    pathType?: string
    backend: IngressBackend
}

export interface IngressRule {
    /** Empty: the rule matches every host. */
    host: string
    paths: IngressPath[]
}

export interface IngressTLS {
    hosts: string[]
    /** Name of the secret with the certificate, or `''`. */
    secretName: string
}

export interface IngressInfo {
    name: string
    namespace: string
    hosts: string[]
    /** The first of `addresses`. */
    address: string
    class: string
    age: string
    addresses: string[]
    rules: IngressRule[]
    tls: IngressTLS[]
    defaultBackend?: IngressBackend
}

/** An IP block or a set of pods. An absent selector and an empty one (`{}`, matches all) differ. */
export interface NetworkPolicyPeer {
    podSelector?: LabelSelectorInfo
    namespaceSelector?: LabelSelectorInfo
    ipBlock?: { cidr: string; except?: string[] }
}

export interface NetworkPolicyPort {
    protocol: string
    /** A number or the name of a container port. Absent: every port. */
    port?: string
    /** Last port of a range that starts at `port`. */
    endPort?: number
}

/** Allows traffic with any of the peers on any of the ports. No peers: any peer. No ports: any port. */
export interface NetworkPolicyRule {
    peers: NetworkPolicyPeer[]
    ports: NetworkPolicyPort[]
}

export interface NetworkPolicyInfo {
    name: string
    namespace: string
    /** The labels of the selector as text, without its expressions. `podSelectorDetail` is complete. */
    podSelector: string
    policyTypes: string[]
    age: string
    podSelectorDetail: LabelSelectorInfo
    /** What is allowed. Empty denies all of a direction that `policyTypes` names. */
    ingressRules: NetworkPolicyRule[]
    egressRules: NetworkPolicyRule[]
}

export interface ServicesResponse {
    services: ServiceInfo[]
    namespace: string
    count: number
    /** False when endpoint readiness could not be read, for example for lack of permission. */
    endpointsAvailable: boolean
}

export interface IngressesResponse {
    ingresses: IngressInfo[]
    namespace: string
    count: number
}

export interface NetworkPoliciesResponse {
    networkPolicies: NetworkPolicyInfo[]
    namespace: string
    count: number
}

export function fetchServices(namespace: string = 'default', signal?: AbortSignal): Promise<ServicesResponse> {
    return request('/services', { query: { namespace }, signal, fallback: "Couldn't load services." })
}

export function fetchIngresses(namespace: string = 'default', signal?: AbortSignal): Promise<IngressesResponse> {
    return request('/ingresses', { query: { namespace }, signal, fallback: "Couldn't load ingresses." })
}

export function fetchNetworkPolicies(namespace: string = 'default', signal?: AbortSignal): Promise<NetworkPoliciesResponse> {
    return request('/networkpolicies', { query: { namespace }, signal, fallback: "Couldn't load network policies." })
}
