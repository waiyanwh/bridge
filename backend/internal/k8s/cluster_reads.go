package k8s

import (
	"context"
	"fmt"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
	storagev1 "k8s.io/api/storage/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes"
)

// fieldSelector requires the given values; empty ones are left out.
func fieldSelector(values map[string]string) string {
	var terms []fields.Selector
	for _, field := range sortedKeys(values) {
		if values[field] != "" {
			terms = append(terms, fields.OneTermEqualSelector(field, values[field]))
		}
	}
	return fields.AndSelectors(terms...).String()
}

// ListNamespaceNames lists the names of the namespaces.
func ListNamespaceNames(ctx context.Context, clientset kubernetes.Interface) ([]string, error) {
	list, err := clientset.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	return convertAll(list.Items, func(ns *corev1.Namespace) string { return ns.Name }), nil
}

// ClusterHealth counts the nodes that are ready.
type ClusterHealth struct {
	Status     string `json:"status"` // "Healthy", "Degraded", or "Unknown" when nodes could not be listed
	TotalNodes int    `json:"totalNodes"`
	ReadyNodes int    `json:"readyNodes"`
	NotReady   int    `json:"notReady"`
}

// ClusterUsage is the usage of a resource by the nodes that report it.
type ClusterUsage struct {
	Usage      string `json:"usage"`
	Capacity   string `json:"capacity"`
	Percentage int    `json:"percentage"`
}

// ClusterOverview sums up a cluster. A count of a kind named in Unavailable is 0
// because it is not known.
type ClusterOverview struct {
	ClusterHealth  ClusterHealth `json:"clusterHealth"`
	NamespaceCount int           `json:"namespaceCount"`
	// CPU and Memory cover the nodes that report metrics, NodesWithMetrics.
	CPU              *ClusterUsage `json:"cpu,omitempty"`
	Memory           *ClusterUsage `json:"memory,omitempty"`
	NodesWithMetrics int           `json:"nodesWithMetrics"`

	Availability
}

// GetClusterOverview reads and sums up the state of the cluster.
func GetClusterOverview(ctx context.Context, clientset kubernetes.Interface) (*ClusterOverview, error) {
	resources, err := ListOverviewResources(ctx, clientset)
	if err != nil {
		return nil, err
	}
	return summarizeCluster(resources), nil
}

func summarizeCluster(resources *OverviewResources) *ClusterOverview {
	// The overview says nothing about access grants, so neither does this.
	withoutGrants := func(kinds []string) []string {
		return slices.DeleteFunc(slices.Clone(kinds), func(kind string) bool { return kind == OverviewAccessGrants })
	}
	overview := &ClusterOverview{
		ClusterHealth:  ClusterHealth{Status: "Healthy", TotalNodes: len(resources.Nodes)},
		NamespaceCount: len(resources.Namespaces),
		Availability: Availability{
			Unavailable: withoutGrants(resources.Unavailable),
			Forbidden:   withoutGrants(resources.Forbidden),
		},
	}

	var cpuUsage, cpuCapacity, memoryUsage, memoryCapacity int64
	health := &overview.ClusterHealth
	for i := range resources.Nodes {
		node := &resources.Nodes[i]
		if nodeToNodeInfo(node).Status == "Ready" {
			health.ReadyNodes++
		} else {
			health.NotReady++
		}
		if measured, ok := resources.NodeUsage[node.Name]; ok {
			overview.NodesWithMetrics++
			cpuUsage += measured.Cpu().MilliValue()
			memoryUsage += measured.Memory().Value()
			cpuCapacity += node.Status.Capacity.Cpu().MilliValue()
			memoryCapacity += node.Status.Capacity.Memory().Value()
		}
	}
	switch {
	case slices.Contains(resources.Unavailable, OverviewNodes):
		health.Status = "Unknown"
	case health.NotReady > 0:
		health.Status = "Degraded"
	}
	if cpuCapacity > 0 {
		overview.CPU = &ClusterUsage{
			Usage:      fmt.Sprintf("%dm", cpuUsage),
			Capacity:   fmt.Sprintf("%dm", cpuCapacity),
			Percentage: int(cpuUsage * 100 / cpuCapacity),
		}
	}
	if memoryCapacity > 0 {
		const gib = 1 << 30
		overview.Memory = &ClusterUsage{
			Usage:      fmt.Sprintf("%.1fGi", float64(memoryUsage)/gib),
			Capacity:   fmt.Sprintf("%.1fGi", float64(memoryCapacity)/gib),
			Percentage: int(memoryUsage * 100 / memoryCapacity),
		}
	}
	return overview
}

// NodeDetail is a node with the pods on it.
type NodeDetail struct {
	Node NodeInfo `json:"node"`
	// Pods is absent when they could not be listed.
	Pods []PodInfo `json:"pods,omitzero"`

	Availability
}

// GetNode returns one node, its usage as far as it is known, and its pods.
func GetNode(ctx context.Context, clientset kubernetes.Interface, name string) (*NodeDetail, error) {
	return getNode(ctx, clientset, nodeUsageFrom(clientset), name)
}

func getNode(ctx context.Context, clientset kubernetes.Interface, readUsage nodeUsageReader, name string) (*NodeDetail, error) {
	node, err := clientset.CoreV1().Nodes().Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	detail := &NodeDetail{Node: nodeToNodeInfo(node)}

	var usage NodeUsage
	pods := []lookup{{"pods", func(ctx context.Context) error {
		list, err := clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{
			FieldSelector: fieldSelector(map[string]string{"spec.nodeName": name}),
		})
		if err != nil {
			return err
		}
		onNode := slices.DeleteFunc(list.Items, func(pod corev1.Pod) bool { return pod.Spec.NodeName != name })
		count := 0
		for i := range onNode {
			if !isPodFinished(&onNode[i]) {
				count++
			}
		}
		detail.Node.PodCount = &count
		detail.Pods = convertAll(onNode, podToPodInfo)
		return nil
	}}}
	errs := runLookups(ctx, append(pods, lookup{"metrics", func(ctx context.Context) (err error) {
		usage, err = readUsage(ctx)
		return err
	}})...)
	if measured, ok := usage[name]; ok {
		detail.Node.setUsage(measured)
	}
	detail.Availability = availabilityOf(pods, errs[:1])
	return detail, ctx.Err()
}

// SecretKeysInfo describes a Secret and the sizes of its values, never a value.
type SecretKeysInfo struct {
	SecretInfo
	// KeySizes is the size in bytes of the value of each key.
	KeySizes map[string]int `json:"keySizes"`
}

// ListSecretKeys lists the Secrets of a namespace, or of all namespaces with "".
func ListSecretKeys(ctx context.Context, clientset kubernetes.Interface, namespace string) ([]SecretKeysInfo, error) {
	list, err := clientset.CoreV1().Secrets(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	return convertAll(list.Items, func(secret *corev1.Secret) SecretKeysInfo {
		sizes := make(map[string]int, len(secret.Data))
		for key, value := range secret.Data {
			sizes[key] = len(value)
		}
		return SecretKeysInfo{
			SecretInfo: SecretInfo{
				Name:      secret.Name,
				Namespace: secret.Namespace,
				Type:      string(secret.Type),
				Keys:      sortedKeys(secret.Data),
				Age:       formatAge(secret.CreationTimestamp.Time),
			},
			KeySizes: sizes,
		}
	}), nil
}

// PVCInfo represents a PersistentVolumeClaim
type PVCInfo struct {
	Name         string   `json:"name"`
	Namespace    string   `json:"namespace"`
	Status       string   `json:"status"`
	Capacity     string   `json:"capacity"`
	AccessModes  []string `json:"accessModes"`
	StorageClass string   `json:"storageClass"`
	VolumeName   string   `json:"volumeName"`
	Age          string   `json:"age"`
}

// PVInfo represents a PersistentVolume
type PVInfo struct {
	Name          string   `json:"name"`
	Capacity      string   `json:"capacity"`
	AccessModes   []string `json:"accessModes"`
	ReclaimPolicy string   `json:"reclaimPolicy"`
	Status        string   `json:"status"`
	Claim         string   `json:"claim"`
	StorageClass  string   `json:"storageClass"`
	Age           string   `json:"age"`
}

// StorageClassInfo represents a StorageClass
type StorageClassInfo struct {
	Name           string `json:"name"`
	Provisioner    string `json:"provisioner"`
	ReclaimPolicy  string `json:"reclaimPolicy"`
	VolumeBinding  string `json:"volumeBinding"`
	AllowExpansion bool   `json:"allowExpansion"`
	IsDefault      bool   `json:"isDefault"`
	Age            string `json:"age"`
}

// StorageList is the storage of a namespace or of the cluster. A kind that could
// not be listed is absent and named in Availability.
type StorageList struct {
	PVCs           []PVCInfo          `json:"pvcs,omitzero"`
	PVs            []PVInfo           `json:"pvs,omitzero"`
	StorageClasses []StorageClassInfo `json:"storageClasses,omitzero"`

	Availability
}

// ListStorage lists the volume claims of a namespace, or of all with "", the
// volumes bound to them, and the storage classes. It fails when none of the
// three could be listed.
func ListStorage(ctx context.Context, clientset kubernetes.Interface, namespace string) (*StorageList, error) {
	list, all := &StorageList{}, metav1.ListOptions{}
	var err error
	list.Availability, err = runAvailable(ctx, []lookup{
		{"pvcs", func(ctx context.Context) error {
			claims, err := clientset.CoreV1().PersistentVolumeClaims(namespace).List(ctx, all)
			if err == nil {
				list.PVCs = convertAll(claims.Items, pvcToInfo)
			}
			return err
		}},
		{"pvs", func(ctx context.Context) error {
			volumes, err := clientset.CoreV1().PersistentVolumes().List(ctx, all)
			if err != nil {
				return err
			}
			items := volumes.Items
			if namespace != "" {
				items = slices.DeleteFunc(items, func(pv corev1.PersistentVolume) bool {
					return pv.Spec.ClaimRef == nil || pv.Spec.ClaimRef.Namespace != namespace
				})
			}
			list.PVs = convertAll(items, pvToInfo)
			return nil
		}},
		{"storageClasses", func(ctx context.Context) error {
			classes, err := clientset.StorageV1().StorageClasses().List(ctx, all)
			if err == nil {
				list.StorageClasses = convertAll(classes.Items, storageClassToInfo)
			}
			return err
		}},
	})
	return list, err
}

func accessModes(modes []corev1.PersistentVolumeAccessMode) []string {
	short := map[corev1.PersistentVolumeAccessMode]string{
		corev1.ReadWriteOnce: "RWO", corev1.ReadOnlyMany: "ROX", corev1.ReadWriteMany: "RWX", corev1.ReadWriteOncePod: "RWOP",
	}
	return convertAll(modes, func(mode *corev1.PersistentVolumeAccessMode) string {
		if name, ok := short[*mode]; ok {
			return name
		}
		return string(*mode)
	})
}

func storageSize(resources corev1.ResourceList) string {
	if size, ok := resources[corev1.ResourceStorage]; ok {
		return size.String()
	}
	return ""
}

func pvcToInfo(pvc *corev1.PersistentVolumeClaim) PVCInfo {
	capacity := storageSize(pvc.Status.Capacity)
	if capacity == "" {
		capacity = storageSize(pvc.Spec.Resources.Requests)
	}
	return PVCInfo{
		Name:         pvc.Name,
		Namespace:    pvc.Namespace,
		Status:       string(pvc.Status.Phase),
		Capacity:     capacity,
		AccessModes:  accessModes(pvc.Spec.AccessModes),
		StorageClass: deref(pvc.Spec.StorageClassName),
		VolumeName:   pvc.Spec.VolumeName,
		Age:          formatAge(pvc.CreationTimestamp.Time),
	}
}

func pvToInfo(pv *corev1.PersistentVolume) PVInfo {
	claim := ""
	if ref := pv.Spec.ClaimRef; ref != nil {
		claim = ref.Namespace + "/" + ref.Name
	}
	return PVInfo{
		Name:          pv.Name,
		Capacity:      storageSize(pv.Spec.Capacity),
		AccessModes:   accessModes(pv.Spec.AccessModes),
		ReclaimPolicy: string(pv.Spec.PersistentVolumeReclaimPolicy),
		Status:        string(pv.Status.Phase),
		Claim:         claim,
		StorageClass:  pv.Spec.StorageClassName,
		Age:           formatAge(pv.CreationTimestamp.Time),
	}
}

func storageClassToInfo(sc *storagev1.StorageClass) StorageClassInfo {
	return StorageClassInfo{
		Name:           sc.Name,
		Provisioner:    sc.Provisioner,
		ReclaimPolicy:  string(deref(sc.ReclaimPolicy)),
		VolumeBinding:  string(deref(sc.VolumeBindingMode)),
		AllowExpansion: deref(sc.AllowVolumeExpansion),
		IsDefault:      strings.EqualFold(sc.Annotations["storageclass.kubernetes.io/is-default-class"], "true"),
		Age:            formatAge(sc.CreationTimestamp.Time),
	}
}

// readableKind is a kind ReadableResource knows.
type readableKind struct {
	gvr        schema.GroupVersionResource
	namespaced bool
}

// readableKinds are the built-in kinds that may be read as YAML. Secret is not
// one of them on purpose.
var readableKinds = map[string]readableKind{
	"pod":                     {corev1.SchemeGroupVersion.WithResource("pods"), true},
	"service":                 {corev1.SchemeGroupVersion.WithResource("services"), true},
	"configmap":               {corev1.SchemeGroupVersion.WithResource("configmaps"), true},
	"serviceaccount":          {corev1.SchemeGroupVersion.WithResource("serviceaccounts"), true},
	"persistentvolumeclaim":   {corev1.SchemeGroupVersion.WithResource("persistentvolumeclaims"), true},
	"persistentvolume":        {corev1.SchemeGroupVersion.WithResource("persistentvolumes"), false},
	"node":                    {corev1.SchemeGroupVersion.WithResource("nodes"), false},
	"namespace":               {corev1.SchemeGroupVersion.WithResource("namespaces"), false},
	"resourcequota":           {corev1.SchemeGroupVersion.WithResource("resourcequotas"), true},
	"limitrange":              {corev1.SchemeGroupVersion.WithResource("limitranges"), true},
	"deployment":              {schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}, true},
	"statefulset":             {schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "statefulsets"}, true},
	"daemonset":               {schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "daemonsets"}, true},
	"replicaset":              {schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "replicasets"}, true},
	"job":                     {schema.GroupVersionResource{Group: "batch", Version: "v1", Resource: "jobs"}, true},
	"cronjob":                 {schema.GroupVersionResource{Group: "batch", Version: "v1", Resource: "cronjobs"}, true},
	"horizontalpodautoscaler": {schema.GroupVersionResource{Group: "autoscaling", Version: "v2", Resource: "horizontalpodautoscalers"}, true},
	"poddisruptionbudget":     {schema.GroupVersionResource{Group: "policy", Version: "v1", Resource: "poddisruptionbudgets"}, true},
	"ingress":                 {schema.GroupVersionResource{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"}, true},
	"networkpolicy":           {schema.GroupVersionResource{Group: "networking.k8s.io", Version: "v1", Resource: "networkpolicies"}, true},
	"storageclass":            {schema.GroupVersionResource{Group: "storage.k8s.io", Version: "v1", Resource: "storageclasses"}, false},
	"role":                    {schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "roles"}, true},
	"rolebinding":             {schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "rolebindings"}, true},
	"clusterrole":             {schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterroles"}, false},
	"clusterrolebinding":      {schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterrolebindings"}, false},
}

// ReadableKinds lists the kinds ReadableResource knows, sorted.
func ReadableKinds() []string {
	return sortedKeys(readableKinds)
}

// ReadableResource returns the reference of an object for GetResourceYAML, and
// whether its kind is namespaced. ok is false for a kind that may not be read.
func ReadableResource(kind, namespace, name string) (ref ResourceRef, namespaced, ok bool) {
	known, ok := readableKinds[kind]
	if !ok {
		return ResourceRef{}, false, false
	}
	if !known.namespaced {
		namespace = ""
	}
	return ResourceRef{GVR: known.gvr, Namespace: namespace, Name: name}, known.namespaced, true
}
