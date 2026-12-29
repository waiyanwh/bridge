package k8s

import (
	"context"
	"log"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// ResourceReference is an object that refers to a ConfigMap or Secret.
type ResourceReference struct {
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
}

// References is the answer to "what uses this ConfigMap or Secret?".
type References struct {
	Found []ResourceReference
	// Unchecked lists the kinds that could not be listed, for example because
	// the user may not. Something of these kinds may still use the object, so
	// an empty Found is only proof when Unchecked is empty too.
	Unchecked []string
}

// FindConfigMapReferences looks for the pods and workloads of the namespace
// that refer to the ConfigMap.
func FindConfigMapReferences(ctx context.Context, clientset kubernetes.Interface, namespace, name string) References {
	finder := newReferenceFinder(ctx, clientset, namespace)
	finder.podSpecs(func(spec *corev1.PodSpec) bool { return podSpecUsesConfigMap(spec, name) })
	return finder.References
}

// FindSecretReferences looks for the pods, workloads, ServiceAccounts and
// Ingresses of the namespace that refer to the Secret.
func FindSecretReferences(ctx context.Context, clientset kubernetes.Interface, namespace, name string) References {
	finder := newReferenceFinder(ctx, clientset, namespace)
	finder.podSpecs(func(spec *corev1.PodSpec) bool { return podSpecUsesSecret(spec, name) })

	accounts, err := clientset.CoreV1().ServiceAccounts(namespace).List(ctx, metav1.ListOptions{})
	if finder.listed("ServiceAccount", err) {
		for i := range accounts.Items {
			finder.add("ServiceAccount", &accounts.Items[i], serviceAccountUsesSecret(&accounts.Items[i], name))
		}
	}

	ingresses, err := clientset.NetworkingV1().Ingresses(namespace).List(ctx, metav1.ListOptions{})
	if finder.listed("Ingress", err) {
		for i := range ingresses.Items {
			finder.add("Ingress", &ingresses.Items[i], ingressUsesSecret(&ingresses.Items[i], name))
		}
	}
	return finder.References
}

type referenceFinder struct {
	References
	ctx       context.Context
	clientset kubernetes.Interface
	namespace string
}

func newReferenceFinder(ctx context.Context, clientset kubernetes.Interface, namespace string) *referenceFinder {
	return &referenceFinder{
		// Not nil: both are arrays in the API.
		References: References{Found: []ResourceReference{}, Unchecked: []string{}},
		ctx:        ctx,
		clientset:  clientset,
		namespace:  namespace,
	}
}

// listed reports whether a kind could be listed, and remembers it if not.
func (f *referenceFinder) listed(kind string, err error) bool {
	if err == nil {
		return true
	}
	log.Printf("[References] Could not list objects of kind %s in %s: %v", kind, f.namespace, err)
	f.Unchecked = append(f.Unchecked, kind)
	return false
}

func (f *referenceFinder) add(kind string, object metav1.Object, uses bool) {
	if uses {
		f.Found = append(f.Found, ResourceReference{Kind: kind, Name: object.GetName(), Namespace: object.GetNamespace()})
	}
}

// podSpecs checks every kind that carries a pod specification. The list calls
// return a nil list with an error, so each result is used only after listed.
func (f *referenceFinder) podSpecs(uses func(*corev1.PodSpec) bool) {
	opts := metav1.ListOptions{}

	pods, err := f.clientset.CoreV1().Pods(f.namespace).List(f.ctx, opts)
	if f.listed("Pod", err) {
		for i := range pods.Items {
			f.add("Pod", &pods.Items[i], uses(&pods.Items[i].Spec))
		}
	}
	deployments, err := f.clientset.AppsV1().Deployments(f.namespace).List(f.ctx, opts)
	if f.listed("Deployment", err) {
		for i := range deployments.Items {
			f.add("Deployment", &deployments.Items[i], uses(&deployments.Items[i].Spec.Template.Spec))
		}
	}
	statefulSets, err := f.clientset.AppsV1().StatefulSets(f.namespace).List(f.ctx, opts)
	if f.listed("StatefulSet", err) {
		for i := range statefulSets.Items {
			f.add("StatefulSet", &statefulSets.Items[i], uses(&statefulSets.Items[i].Spec.Template.Spec))
		}
	}
	daemonSets, err := f.clientset.AppsV1().DaemonSets(f.namespace).List(f.ctx, opts)
	if f.listed("DaemonSet", err) {
		for i := range daemonSets.Items {
			f.add("DaemonSet", &daemonSets.Items[i], uses(&daemonSets.Items[i].Spec.Template.Spec))
		}
	}
	cronJobs, err := f.clientset.BatchV1().CronJobs(f.namespace).List(f.ctx, opts)
	if f.listed("CronJob", err) {
		for i := range cronJobs.Items {
			f.add("CronJob", &cronJobs.Items[i], uses(&cronJobs.Items[i].Spec.JobTemplate.Spec.Template.Spec))
		}
	}
}

// containerEnv is where a container of any type can refer to a ConfigMap or
// Secret; everything else goes through volumes.
type containerEnv struct {
	env     []corev1.EnvVar
	envFrom []corev1.EnvFromSource
}

func containerEnvs(spec *corev1.PodSpec) []containerEnv {
	envs := make([]containerEnv, 0, len(spec.InitContainers)+len(spec.Containers)+len(spec.EphemeralContainers))
	for _, c := range spec.InitContainers {
		envs = append(envs, containerEnv{c.Env, c.EnvFrom})
	}
	for _, c := range spec.Containers {
		envs = append(envs, containerEnv{c.Env, c.EnvFrom})
	}
	for _, c := range spec.EphemeralContainers {
		envs = append(envs, containerEnv{c.Env, c.EnvFrom})
	}
	return envs
}

func podSpecUsesConfigMap(spec *corev1.PodSpec, name string) bool {
	for _, volume := range spec.Volumes {
		if volume.ConfigMap != nil && volume.ConfigMap.Name == name {
			return true
		}
		if volume.Projected != nil {
			for _, source := range volume.Projected.Sources {
				if source.ConfigMap != nil && source.ConfigMap.Name == name {
					return true
				}
			}
		}
	}
	for _, container := range containerEnvs(spec) {
		for _, env := range container.env {
			if env.ValueFrom != nil && env.ValueFrom.ConfigMapKeyRef != nil && env.ValueFrom.ConfigMapKeyRef.Name == name {
				return true
			}
		}
		for _, source := range container.envFrom {
			if source.ConfigMapRef != nil && source.ConfigMapRef.Name == name {
				return true
			}
		}
	}
	return false
}

func podSpecUsesSecret(spec *corev1.PodSpec, name string) bool {
	for _, volume := range spec.Volumes {
		if volumeUsesSecret(&volume.VolumeSource, name) {
			return true
		}
	}
	for _, ref := range spec.ImagePullSecrets {
		if ref.Name == name {
			return true
		}
	}
	for _, container := range containerEnvs(spec) {
		for _, env := range container.env {
			if env.ValueFrom != nil && env.ValueFrom.SecretKeyRef != nil && env.ValueFrom.SecretKeyRef.Name == name {
				return true
			}
		}
		for _, source := range container.envFrom {
			if source.SecretRef != nil && source.SecretRef.Name == name {
				return true
			}
		}
	}
	return false
}

// volumeUsesSecret covers mounted Secrets and the storage drivers that read
// their credentials from one.
func volumeUsesSecret(volume *corev1.VolumeSource, name string) bool {
	if volume.Secret != nil && volume.Secret.SecretName == name {
		return true
	}
	if volume.Projected != nil {
		for _, source := range volume.Projected.Sources {
			if source.Secret != nil && source.Secret.Name == name {
				return true
			}
		}
	}
	if volume.AzureFile != nil && volume.AzureFile.SecretName == name {
		return true
	}

	var ref *corev1.LocalObjectReference
	switch {
	case volume.CSI != nil:
		ref = volume.CSI.NodePublishSecretRef
	case volume.FlexVolume != nil:
		ref = volume.FlexVolume.SecretRef
	case volume.CephFS != nil:
		ref = volume.CephFS.SecretRef
	case volume.RBD != nil:
		ref = volume.RBD.SecretRef
	case volume.ISCSI != nil:
		ref = volume.ISCSI.SecretRef
	case volume.ScaleIO != nil:
		ref = volume.ScaleIO.SecretRef
	case volume.StorageOS != nil:
		ref = volume.StorageOS.SecretRef
	case volume.Cinder != nil:
		ref = volume.Cinder.SecretRef
	}
	return ref != nil && ref.Name == name
}

func serviceAccountUsesSecret(account *corev1.ServiceAccount, name string) bool {
	for _, ref := range account.Secrets {
		if ref.Name == name {
			return true
		}
	}
	for _, ref := range account.ImagePullSecrets {
		if ref.Name == name {
			return true
		}
	}
	return false
}

func ingressUsesSecret(ingress *networkingv1.Ingress, name string) bool {
	for _, tls := range ingress.Spec.TLS {
		if tls.SecretName == name {
			return true
		}
	}
	return false
}
