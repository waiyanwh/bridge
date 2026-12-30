package mcp

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/waiyan/bridge/internal/k8s"
)

// tool is something an agent can call.
type tool struct {
	name        string
	description string
	annotations toolAnnotations
	schema      inputSchema
	// run returns what render turns into the result, or a renderer. reader is of
	// the context of the call, nil for a tool without a "context" argument.
	run func(ctx context.Context, reader Reader, args arguments) (any, error)
}

// renderer renders a result that needs its own way of getting shorter.
type renderer func(limit int) (string, error)

// readOnly is what every tool must be, see checkTools.
var readOnly = toolAnnotations{ReadOnlyHint: true, DestructiveHint: false, IdempotentHint: true, OpenWorldHint: false}

// changingVerbs may not be a word of a tool's name. A tool that needs one of
// them does not belong here.
var changingVerbs = []string{
	"apply", "attach", "cordon", "create", "delete", "drain", "edit", "evict", "exec", "forward", "grant", "install",
	"patch", "port", "proxy", "put", "remove", "replace", "restart", "reveal", "revoke", "rollback", "run", "scale",
	"set", "suspend", "switch", "taint", "token", "trigger", "uninstall", "update", "upgrade", "use", "write",
}

// checkTools refuses a list with a tool that is not marked read-only, or whose
// name says that it is not.
func checkTools(tools []tool) error {
	seen := map[string]bool{}
	for _, t := range tools {
		if t.annotations != readOnly {
			return fmt.Errorf("tool %q is not marked read-only", t.name)
		}
		for _, word := range strings.Split(t.name, "_") {
			if slices.Contains(changingVerbs, word) {
				return fmt.Errorf("tool %q has the verb %q in its name", t.name, word)
			}
		}
		if seen[t.name] {
			return fmt.Errorf("there are two tools %q", t.name)
		}
		seen[t.name] = true
	}
	return nil
}

func pointer[T any](v T) *T { return &v }

// Arguments that several tools have.
func contextArgument() property {
	return property{Type: typeString, Description: "Name of the kubeconfig context to read from, as list_contexts returns it.", check: checkContext}
}

func namespaceArgument() property {
	return property{Type: typeString, Description: "Namespace of the object.", check: checkNamespace}
}

func namespaceFilter() property {
	return property{Type: typeString, Description: "Only this namespace. Leave it out for all namespaces.", check: checkNamespace}
}

func nameArgument(what string) property {
	return property{Type: typeString, Description: "Name of the " + what + ".", check: checkName}
}

// clusterTool is a tool that reads from the cluster of its "context" argument.
// required names the arguments that are required besides that one.
func clusterTool(name, description string, properties map[string]property, required []string, run func(context.Context, Reader, arguments) (any, error)) tool {
	all := map[string]property{"context": contextArgument()}
	for name, p := range properties {
		all[name] = p
	}
	return tool{
		name:        name,
		description: description,
		annotations: readOnly,
		schema:      inputSchema{Type: "object", Properties: all, Required: append([]string{"context"}, required...)},
		run:         run,
	}
}

// listing is the result of a tool that lists one thing. count is the number of
// items there are, also when the list had to be cut.
func listing[T any](name string, items []T, namespace string) map[string]any {
	if items == nil {
		items = []T{}
	}
	return map[string]any{name: items, "count": len(items), "namespace": displayNamespace(namespace)}
}

func displayNamespace(namespace string) string {
	if namespace == "" {
		return "all"
	}
	return namespace
}

// listTool lists one thing of a namespace or of all of them.
func listTool[T any](name, description, key string, list func(reader Reader, ctx context.Context, namespace string) ([]T, error)) tool {
	return clusterTool(name, description, map[string]property{"namespace": namespaceFilter()}, nil,
		func(ctx context.Context, reader Reader, args arguments) (any, error) {
			namespace := args.str("namespace")
			items, err := list(reader, ctx, namespace)
			if err != nil {
				return nil, err
			}
			return listing(key, items, namespace), nil
		})
}

const (
	defaultTailLines = 200
	maxTailLines     = 2000
)

// clusterTools are the tools that read from a cluster.
func clusterTools() []tool {
	return []tool{
		clusterTool("cluster_overview", "Sum up the health of a cluster: ready nodes, number of namespaces, CPU and memory usage.", nil, nil,
			func(ctx context.Context, reader Reader, _ arguments) (any, error) { return reader.Overview(ctx) }),

		clusterTool("list_namespaces", "List the names of the namespaces of a cluster.", nil, nil,
			func(ctx context.Context, reader Reader, _ arguments) (any, error) {
				names, err := reader.Namespaces(ctx)
				if err != nil {
					return nil, err
				}
				return map[string]any{"namespaces": names, "count": len(names)}, nil
			}),

		clusterTool("list_pods", "List pods with their status, restarts, age, IP and node.",
			map[string]property{
				"namespace":      namespaceFilter(),
				"label_selector": {Type: typeString, Description: `Only pods with these labels, for example "app=web,tier!=cache".`, check: checkLabelSelector},
			}, nil,
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				pods, err := reader.Pods(ctx, args.str("namespace"), args.str("label_selector"))
				if err != nil {
					return nil, err
				}
				return listing("pods", pods, args.str("namespace")), nil
			}),

		clusterTool("get_pod", "Get a pod with the state of its containers, labels and scheduling rules; use get_resource_yaml for its full spec and last termination states.",
			map[string]property{"namespace": namespaceArgument(), "name": nameArgument("pod")}, []string{"namespace", "name"},
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				return reader.Pod(ctx, args.str("namespace"), args.str("name"))
			}),

		clusterTool("get_pod_logs", "Get the last lines of the log of a container; set previous to read the log of the container that crashed before the current one.",
			map[string]property{
				"namespace":     namespaceArgument(),
				"name":          nameArgument("pod"),
				"container":     {Type: typeString, Description: "Container to read. Defaults to the first one of the pod.", check: checkName},
				"tail_lines":    {Type: typeInteger, Description: "Number of lines to return, counted from the end.", Default: int64(defaultTailLines), Minimum: pointer(int64(1)), Maximum: pointer(int64(maxTailLines))},
				"since_seconds": {Type: typeInteger, Description: "Only lines written in the last so many seconds.", Minimum: pointer(int64(1)), Maximum: pointer(int64(31536000))},
				"previous":      {Type: typeBoolean, Description: "Read the log of the previous instance of the container."},
			}, []string{"namespace", "name"}, podLogs),

		clusterTool("list_events", "List events, the newest first; filter by the object they are about or by warnings.",
			map[string]property{
				"namespace":     namespaceFilter(),
				"object_kind":   {Type: typeString, Description: `Only events about this kind of object, for example "Pod" or "Deployment".`, check: checkKind},
				"object_name":   {Type: typeString, Description: "Only events about the object with this name.", check: checkName},
				"warnings_only": {Type: typeBoolean, Description: "Only events of type Warning."},
			}, nil,
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				events, err := reader.Events(ctx, args.str("namespace"), k8s.EventFilter{
					ObjectKind: args.str("object_kind"), ObjectName: args.str("object_name"), WarningsOnly: args.flag("warnings_only"),
				})
				if err != nil {
					return nil, err
				}
				return listing("events", events, args.str("namespace")), nil
			}),

		clusterTool("list_workloads", "List deployments, stateful sets, daemon sets, jobs and cron jobs with their replicas, images and state.",
			map[string]property{
				"namespace": namespaceFilter(),
				"kind":      {Type: typeString, Description: "Only this kind of workload. Leave it out for all of them.", Enum: k8s.WorkloadKinds()},
			}, nil,
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				if kind := args.str("kind"); kind != "" {
					return reader.Workloads(ctx, args.str("namespace"), kind)
				}
				return reader.Workloads(ctx, args.str("namespace"))
			}),

		clusterTool("get_workload", "Get a workload with its conditions and its pods, or the jobs a cron job started.",
			map[string]property{
				"kind":      {Type: typeString, Description: "Kind of the workload.", Enum: k8s.WorkloadKinds()},
				"namespace": namespaceArgument(),
				"name":      nameArgument("workload"),
			}, []string{"kind", "namespace", "name"},
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				return reader.Workload(ctx, args.str("namespace"), args.str("kind"), args.str("name"))
			}),

		clusterTool("list_services", "List services with their type, ports, selector and number of ready endpoints.",
			map[string]property{"namespace": namespaceFilter()}, nil,
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				list, err := reader.Services(ctx, args.str("namespace"))
				if err != nil {
					return nil, err
				}
				result := listing("services", list.Services, args.str("namespace"))
				result["endpointsAvailable"] = list.EndpointsAvailable
				return result, nil
			}),

		listTool("list_ingresses", "List ingresses with their hosts, paths, backends and addresses.", "ingresses",
			func(reader Reader, ctx context.Context, namespace string) ([]k8s.IngressInfo, error) {
				return reader.Ingresses(ctx, namespace)
			}),

		listTool("list_network_policies", "List network policies with the pods they select and what they allow.", "networkPolicies",
			func(reader Reader, ctx context.Context, namespace string) ([]k8s.NetworkPolicyInfo, error) {
				return reader.NetworkPolicies(ctx, namespace)
			}),

		clusterTool("list_nodes", "List nodes with their conditions, taints, capacity, usage and number of pods.", nil, nil,
			func(ctx context.Context, reader Reader, _ arguments) (any, error) {
				list, err := reader.Nodes(ctx)
				if err != nil {
					return nil, err
				}
				return map[string]any{
					"nodes": list.Nodes, "count": len(list.Nodes),
					"podCountsAvailable": list.PodCountsAvailable, "metricsAvailable": list.MetricsAvailable,
				}, nil
			}),

		clusterTool("get_node", "Get a node with its conditions, taints, capacity and usage, and the pods that run on it.",
			map[string]property{"name": nameArgument("node")}, []string{"name"},
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				return reader.Node(ctx, args.str("name"))
			}),

		listTool("list_autoscalers", "List horizontal pod autoscalers with their targets, current metrics, limits and conditions.", "hpas",
			func(reader Reader, ctx context.Context, namespace string) ([]k8s.HPAInfo, error) {
				return reader.Autoscalers(ctx, namespace)
			}),

		clusterTool("list_storage", "List persistent volume claims, the persistent volumes bound to them, and storage classes.",
			map[string]property{"namespace": namespaceFilter()}, nil,
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				return reader.Storage(ctx, args.str("namespace"))
			}),

		listTool("list_config_maps", "List config maps with the names of their keys, without the values.", "configMaps",
			func(reader Reader, ctx context.Context, namespace string) ([]k8s.ConfigMapInfo, error) {
				return reader.ConfigMaps(ctx, namespace)
			}),

		clusterTool("get_config_map", "Get a config map with its values.",
			map[string]property{"namespace": namespaceArgument(), "name": nameArgument("config map")}, []string{"namespace", "name"}, configMap),

		listTool("list_secrets", "List secrets with their type and the names and sizes of their keys; the values cannot be read with this server.", "secrets",
			func(reader Reader, ctx context.Context, namespace string) ([]k8s.SecretKeysInfo, error) {
				return reader.SecretKeys(ctx, namespace)
			}),

		clusterTool("get_resource_yaml", "Get the full spec and status of an object as YAML; secrets cannot be read.",
			map[string]property{
				"kind":      {Type: typeString, Description: "Kind of the object: " + strings.Join(k8s.ReadableKinds(), ", ") + ".", check: checkKind},
				"namespace": {Type: typeString, Description: "Namespace of the object. Required unless the kind is cluster-wide, like node.", check: checkNamespace},
				"name":      nameArgument("object"),
			}, []string{"kind", "name"}, resourceYAML),

		listTool("list_helm_releases", "List the current revision of Helm releases with their status, chart and version; values are left out because they may contain secrets.", "releases",
			func(reader Reader, ctx context.Context, namespace string) ([]k8s.HelmReleaseInfo, error) {
				return reader.HelmReleases(ctx, namespace)
			}),

		clusterTool("get_helm_release_history", "Get the revisions of a Helm release with their time, status and chart version, the newest first.",
			map[string]property{"namespace": namespaceArgument(), "name": nameArgument("release")}, []string{"namespace", "name"},
			func(ctx context.Context, reader Reader, args arguments) (any, error) {
				history, err := reader.HelmRevisions(ctx, args.str("namespace"), args.str("name"))
				if err != nil {
					return nil, err
				}
				return map[string]any{"name": args.str("name"), "namespace": args.str("namespace"), "history": history}, nil
			}),
	}
}

func podLogs(ctx context.Context, reader Reader, args arguments) (any, error) {
	container, log, err := reader.PodLogs(ctx, args.str("namespace"), args.str("name"), LogOptions{
		Container:    args.str("container"),
		TailLines:    args.num("tail_lines"),
		SinceSeconds: args.num("since_seconds"),
		Previous:     args.flag("previous"),
	})
	if err != nil {
		return nil, err
	}
	defer log.Close()
	text, cut, err := readTail(log, maxLogBytes)
	if err != nil {
		return nil, err
	}
	return renderer(func(limit int) (string, error) {
		return renderText(text, true, limit, func(text string, truncated bool) any {
			result := map[string]any{
				"pod": args.str("name"), "namespace": args.str("namespace"), "container": container,
				"lines": countLines(text), "log": text,
			}
			if cut || truncated {
				result["truncated"] = true
				result["note"] = "The log was too large; only its end is shown. Use fewer tail_lines or since_seconds."
			}
			return result
		})
	}), nil
}

func countLines(text string) int {
	lines := strings.Count(text, "\n")
	if text != "" && !strings.HasSuffix(text, "\n") {
		lines++
	}
	return lines
}

func configMap(ctx context.Context, reader Reader, args arguments) (any, error) {
	info, err := reader.ConfigMap(ctx, args.str("namespace"), args.str("name"))
	if err != nil {
		return nil, err
	}
	return renderer(func(limit int) (string, error) {
		// Escaping can make values longer, so this may take several rounds.
		for size := limit; ; size /= 2 {
			short, cut := *info, map[string]int(nil)
			short.Data, cut = shortenValues(info.Data, size)
			var result any = short
			if len(cut) > 0 {
				result = struct {
					k8s.ConfigMapInfo
					Truncated bool `json:"truncated"`
					// Total is the full length of each value that was cut.
					Total map[string]int `json:"total"`
				}{short, true, cut}
			}
			text, err := encode(result)
			if err != nil {
				return "", err
			}
			if len(text) <= limit {
				return string(text), nil
			}
			if size == 0 {
				return "", errTooLarge
			}
		}
	}), nil
}

func resourceYAML(ctx context.Context, reader Reader, args arguments) (any, error) {
	kind, namespace, name := strings.ToLower(args.str("kind")), args.str("namespace"), args.str("name")
	if kind == "secret" || kind == "secrets" {
		return nil, argumentErrorf("Secrets cannot be read as YAML, because that would show every value. Use list_secrets for the names and sizes of their keys.")
	}
	_, namespaced, ok := k8s.ReadableResource(kind, namespace, name)
	if !ok {
		return nil, argumentErrorf("This kind cannot be read. The kinds are: %s.", strings.Join(k8s.ReadableKinds(), ", "))
	}
	if namespaced && namespace == "" {
		return nil, argumentErrorf("The argument \"namespace\" is required for the kind %s.", kind)
	}
	if !namespaced {
		namespace = ""
	}
	manifest, err := reader.ResourceYAML(ctx, kind, namespace, name)
	if err != nil {
		return nil, err
	}
	return renderer(func(limit int) (string, error) {
		return renderText(manifest, false, limit, func(text string, truncated bool) any {
			result := map[string]any{"kind": kind, "name": name, "yaml": text}
			if namespace != "" {
				result["namespace"] = namespace
			}
			if truncated {
				result["truncated"] = true
				result["total"] = map[string]int{"yaml": len(manifest)}
			}
			return result
		})
	}), nil
}
