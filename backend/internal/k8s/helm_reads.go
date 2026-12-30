package k8s

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"

	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage/driver"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes"
	typedcorev1 "k8s.io/client-go/kubernetes/typed/core/v1"
)

// Helm keeps a release in a Secret: chart, values, rendered manifest (Secrets
// included) and notes. The types below hold none of those. The description of a
// revision is left out as well: Helm puts the error of a failed upgrade there,
// and that can quote the manifest.

// HelmReleaseInfo represents the latest revision of a Helm release
type HelmReleaseInfo struct {
	Name         string `json:"name"`
	Namespace    string `json:"namespace"`
	Revision     int    `json:"revision"`
	Status       string `json:"status"`
	Chart        string `json:"chart"`
	ChartVersion string `json:"chartVersion"`
	AppVersion   string `json:"appVersion"`
	Updated      string `json:"updated"`
}

// HelmRevisionInfo represents a revision in release history
type HelmRevisionInfo struct {
	Revision   int    `json:"revision"`
	Updated    string `json:"updated"`
	Status     string `json:"status"`
	Chart      string `json:"chart"`
	AppVersion string `json:"appVersion"`
}

// releaseSecrets lets Helm's storage driver list Secrets and nothing else: the
// embedded interface is nil, so there is no client behind any other method.
type releaseSecrets struct {
	typedcorev1.SecretInterface
	// ctx replaces the context.Background() the driver uses.
	ctx  context.Context
	list func(ctx context.Context, opts metav1.ListOptions) (*corev1.SecretList, error)
}

func (s releaseSecrets) List(_ context.Context, opts metav1.ListOptions) (*corev1.SecretList, error) {
	return s.list(s.ctx, opts)
}

func helmStorage(ctx context.Context, clientset kubernetes.Interface, namespace, extraSelector string) *driver.Secrets {
	return driver.NewSecrets(releaseSecrets{ctx: ctx, list: func(ctx context.Context, opts metav1.ListOptions) (*corev1.SecretList, error) {
		opts.LabelSelector += extraSelector
		return clientset.CoreV1().Secrets(namespace).List(ctx, opts)
	}})
}

// ListHelmReleases lists the latest revision of every release of a namespace, or
// of all namespaces with "".
func ListHelmReleases(ctx context.Context, clientset kubernetes.Interface, namespace string) ([]HelmReleaseInfo, error) {
	// The latest revision is never superseded, and the others are large.
	releases, err := helmStorage(ctx, clientset, namespace, ",status!="+release.StatusSuperseded.String()).
		List(func(*release.Release) bool { return true })
	if err != nil {
		return nil, err
	}
	latest := map[[2]string]*release.Release{}
	for _, r := range releases {
		key := [2]string{r.Namespace, r.Name}
		if known := latest[key]; known == nil || known.Version < r.Version {
			latest[key] = r
		}
	}

	result := make([]HelmReleaseInfo, 0, len(latest))
	for _, r := range latest {
		info := HelmReleaseInfo{Name: r.Name, Namespace: r.Namespace, Revision: r.Version}
		info.Status, info.Updated = helmReleaseStatus(r)
		if r.Chart != nil && r.Chart.Metadata != nil {
			info.Chart, info.ChartVersion, info.AppVersion = r.Chart.Metadata.Name, r.Chart.Metadata.Version, r.Chart.Metadata.AppVersion
		}
		result = append(result, info)
	}
	slices.SortFunc(result, func(a, b HelmReleaseInfo) int {
		return cmp.Or(cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Name, b.Name))
	})
	return result, nil
}

// ListHelmRevisions lists the revisions of a release, the newest first.
func ListHelmRevisions(ctx context.Context, clientset kubernetes.Interface, namespace, name string) ([]HelmRevisionInfo, error) {
	releases, err := helmStorage(ctx, clientset, namespace, "").Query(map[string]string{"owner": "helm", "name": name})
	if errors.Is(err, driver.ErrReleaseNotFound) {
		return nil, apierrors.NewNotFound(schema.GroupResource{Resource: "helm releases"}, name)
	}
	if err != nil {
		return nil, err
	}
	result := convertAll(releases, func(item **release.Release) HelmRevisionInfo {
		r := *item
		info := HelmRevisionInfo{Revision: r.Version}
		info.Status, info.Updated = helmReleaseStatus(r)
		if r.Chart != nil && r.Chart.Metadata != nil {
			info.Chart, info.AppVersion = fmt.Sprintf("%s-%s", r.Chart.Metadata.Name, r.Chart.Metadata.Version), r.Chart.Metadata.AppVersion
		}
		return info
	})
	slices.SortFunc(result, func(a, b HelmRevisionInfo) int { return cmp.Compare(b.Revision, a.Revision) })
	return result, nil
}

func helmReleaseStatus(r *release.Release) (status, updated string) {
	if r.Info == nil {
		return release.StatusUnknown.String(), ""
	}
	return r.Info.Status.String(), r.Info.LastDeployed.Format("2006-01-02 15:04:05")
}
