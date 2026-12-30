package k8s

import (
	"context"
	"errors"
	"reflect"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func shopMeta(name string) metav1.ObjectMeta {
	return metav1.ObjectMeta{Name: name, Namespace: "shop"}
}

func names(references []ResourceReference) []string {
	result := []string{}
	for _, reference := range references {
		result = append(result, reference.Kind+"/"+reference.Name)
	}
	return result
}

func TestPodSpecReferences(t *testing.T) {
	ref := corev1.LocalObjectReference{Name: "target"}
	configEnv := []corev1.EnvVar{{ValueFrom: &corev1.EnvVarSource{ConfigMapKeyRef: &corev1.ConfigMapKeySelector{LocalObjectReference: ref}}}}
	secretEnv := []corev1.EnvVar{{ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: ref}}}}
	configFrom := []corev1.EnvFromSource{{ConfigMapRef: &corev1.ConfigMapEnvSource{LocalObjectReference: ref}}}
	secretFrom := []corev1.EnvFromSource{{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: ref}}}
	volume := func(source corev1.VolumeSource) corev1.PodSpec {
		return corev1.PodSpec{Volumes: []corev1.Volume{{VolumeSource: source}}}
	}
	projected := func(source corev1.VolumeProjection) corev1.PodSpec {
		return volume(corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{source}}})
	}
	ephemeral := func(c corev1.EphemeralContainerCommon) corev1.PodSpec {
		return corev1.PodSpec{EphemeralContainers: []corev1.EphemeralContainer{{EphemeralContainerCommon: c}}}
	}

	for _, tt := range []struct {
		name              string
		spec              corev1.PodSpec
		configMap, secret bool
	}{
		{name: "nothing"},
		{name: "config map volume", spec: volume(corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: ref}}), configMap: true},
		{name: "projected config map", spec: projected(corev1.VolumeProjection{ConfigMap: &corev1.ConfigMapProjection{LocalObjectReference: ref}}), configMap: true},
		{name: "config map env", spec: corev1.PodSpec{Containers: []corev1.Container{{Env: configEnv}}}, configMap: true},
		{name: "config map envFrom in an init container", spec: corev1.PodSpec{InitContainers: []corev1.Container{{EnvFrom: configFrom}}}, configMap: true},
		{name: "config map in an ephemeral container", spec: ephemeral(corev1.EphemeralContainerCommon{EnvFrom: configFrom}), configMap: true},
		{name: "secret volume", spec: volume(corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{SecretName: "target"}}), secret: true},
		{name: "projected secret", spec: projected(corev1.VolumeProjection{Secret: &corev1.SecretProjection{LocalObjectReference: ref}}), secret: true},
		{name: "csi secret", spec: volume(corev1.VolumeSource{CSI: &corev1.CSIVolumeSource{NodePublishSecretRef: &ref}}), secret: true},
		{name: "secret env in an init container", spec: corev1.PodSpec{InitContainers: []corev1.Container{{Env: secretEnv}}}, secret: true},
		{name: "secret envFrom", spec: corev1.PodSpec{Containers: []corev1.Container{{EnvFrom: secretFrom}}}, secret: true},
		{name: "secret in an ephemeral container", spec: ephemeral(corev1.EphemeralContainerCommon{Env: secretEnv}), secret: true},
		{name: "image pull secret", spec: corev1.PodSpec{ImagePullSecrets: []corev1.LocalObjectReference{ref}}, secret: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := podSpecUsesConfigMap(&tt.spec, "target"); got != tt.configMap {
				t.Errorf("uses the ConfigMap = %v, want %v", got, tt.configMap)
			}
			if got := podSpecUsesSecret(&tt.spec, "target"); got != tt.secret {
				t.Errorf("uses the Secret = %v, want %v", got, tt.secret)
			}
			if podSpecUsesConfigMap(&tt.spec, "other") || podSpecUsesSecret(&tt.spec, "other") {
				t.Error("an object with another name was matched")
			}
		})
	}
}

func TestFindReferencesCoversEveryKind(t *testing.T) {
	template := corev1.PodTemplateSpec{Spec: corev1.PodSpec{Containers: []corev1.Container{{EnvFrom: []corev1.EnvFromSource{
		{ConfigMapRef: &corev1.ConfigMapEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "target"}}},
		{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "target"}}},
	}}}}}
	elsewhere := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "other", Namespace: "elsewhere"}, Spec: template.Spec}
	objects := []runtime.Object{
		elsewhere,
		&corev1.Pod{ObjectMeta: shopMeta("a"), Spec: template.Spec},
		&appsv1.Deployment{ObjectMeta: shopMeta("a"), Spec: appsv1.DeploymentSpec{Template: template}},
		&appsv1.StatefulSet{ObjectMeta: shopMeta("a"), Spec: appsv1.StatefulSetSpec{Template: template}},
		&appsv1.DaemonSet{ObjectMeta: shopMeta("a"), Spec: appsv1.DaemonSetSpec{Template: template}},
		&batchv1.CronJob{ObjectMeta: shopMeta("a"), Spec: batchv1.CronJobSpec{JobTemplate: batchv1.JobTemplateSpec{Spec: batchv1.JobSpec{Template: template}}}},
		&corev1.ServiceAccount{ObjectMeta: shopMeta("a"), ImagePullSecrets: []corev1.LocalObjectReference{{Name: "target"}}},
		&corev1.ServiceAccount{ObjectMeta: shopMeta("b"), Secrets: []corev1.ObjectReference{{Name: "target"}}},
		&corev1.ServiceAccount{ObjectMeta: shopMeta("c")},
		&networkingv1.Ingress{ObjectMeta: shopMeta("a"), Spec: networkingv1.IngressSpec{TLS: []networkingv1.IngressTLS{{SecretName: "target"}}}},
	}
	clientset := fake.NewSimpleClientset(objects...)
	workloads := []string{"Pod/a", "Deployment/a", "StatefulSet/a", "DaemonSet/a", "CronJob/a"}

	got := FindConfigMapReferences(context.Background(), clientset, "shop", "target")
	if !reflect.DeepEqual(names(got.Found), workloads) || len(got.Unchecked) != 0 {
		t.Errorf("ConfigMap: got %v, unchecked %v", names(got.Found), got.Unchecked)
	}
	got = FindSecretReferences(context.Background(), clientset, "shop", "target")
	if want := append(workloads, "ServiceAccount/a", "ServiceAccount/b", "Ingress/a"); !reflect.DeepEqual(names(got.Found), want) || len(got.Unchecked) != 0 {
		t.Errorf("Secret: got %v, unchecked %v, want %v", names(got.Found), got.Unchecked, want)
	}
	got = FindSecretReferences(context.Background(), clientset, "shop", "unused")
	if got.Found == nil || len(got.Found) != 0 || got.Unchecked == nil {
		t.Errorf("unused: got %+v, want empty lists that are not nil", got)
	}
}

// Before the fix a kind that could not be listed looked like one without references.
func TestFindReferencesReportsWhatItCouldNotCheck(t *testing.T) {
	clientset := fake.NewSimpleClientset(&networkingv1.Ingress{ObjectMeta: shopMeta("web"), Spec: networkingv1.IngressSpec{TLS: []networkingv1.IngressTLS{{SecretName: "tls"}}}})
	for _, resource := range []string{"deployments", "cronjobs"} {
		clientset.PrependReactor("list", resource, func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: resource}, "", errors.New("fake: not allowed"))
		})
	}
	got := FindSecretReferences(context.Background(), clientset, "shop", "tls")
	if want := []string{"Deployment", "CronJob"}; !reflect.DeepEqual(got.Unchecked, want) {
		t.Errorf("unchecked = %v, want %v", got.Unchecked, want)
	}
	if want := []string{"Ingress/web"}; !reflect.DeepEqual(names(got.Found), want) {
		t.Errorf("found = %v, want %v", names(got.Found), want)
	}
}
