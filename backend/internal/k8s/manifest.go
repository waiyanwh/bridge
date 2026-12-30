package k8s

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"sigs.k8s.io/yaml"
	goyaml "sigs.k8s.io/yaml/goyaml.v2"
)

// ErrInvalidManifest marks a YAML document that cannot be applied because of
// its content, as opposed to an error from the cluster.
var ErrInvalidManifest = errors.New("invalid manifest")

// ErrMissingResourceVersion marks a YAML document without the
// metadata.resourceVersion it was opened with. Without it nobody can tell
// whether the object changed in the meantime.
var ErrMissingResourceVersion = errors.New("metadata.resourceVersion is missing")

// ResourceRef identifies one object for the generic YAML view and edit.
type ResourceRef struct {
	GVR schema.GroupVersionResource
	// Namespace is empty for cluster-scoped resources.
	Namespace string
	Name      string
}

// DynamicClient returns a dynamic client for the active context.
//
// It is built from the current connection on every call. Do not keep it
// beyond one request: a client kept across a context switch goes on talking
// to the previous cluster.
func (s *Service) DynamicClient(ctx context.Context) (dynamic.Interface, error) {
	config, err := s.GetConfig(ctx)
	if err != nil {
		return nil, err
	}
	return dynamic.NewForConfig(config)
}

func (ref ResourceRef) resource(client dynamic.Interface) dynamic.ResourceInterface {
	if ref.Namespace != "" {
		return client.Resource(ref.GVR).Namespace(ref.Namespace)
	}
	return client.Resource(ref.GVR)
}

// GetResourceYAML returns an object as YAML, without the server-managed
// metadata that only gets in the way of reading and editing it. The
// resourceVersion stays: ApplyResourceYAML needs it to detect that somebody
// else changed the object after it was opened.
func GetResourceYAML(ctx context.Context, client dynamic.Interface, ref ResourceRef) (string, error) {
	resource, err := ref.resource(client).Get(ctx, ref.Name, metav1.GetOptions{})
	if err != nil {
		return "", err
	}

	// Remove managedFields and other noisy metadata
	unstructured.RemoveNestedField(resource.Object, "metadata", "managedFields")
	unstructured.RemoveNestedField(resource.Object, "metadata", "uid")
	unstructured.RemoveNestedField(resource.Object, "metadata", "creationTimestamp")
	unstructured.RemoveNestedField(resource.Object, "metadata", "generation")

	yamlBytes, err := yaml.Marshal(resource.Object)
	if err != nil {
		return "", fmt.Errorf("failed to convert resource to YAML: %w", err)
	}
	return string(yamlBytes), nil
}

// ApplyResourceYAML replaces the object named by ref with the given YAML
// document. The name and namespace that are sent always come from ref, so an
// edit can never land on a different object than the one that was opened. A
// document that names another object, or is of another kind, is refused: the
// change would otherwise be dropped without a word.
//
// The document must carry the resourceVersion GetResourceYAML returned. When the
// object was changed since then, the API server refuses the update and the
// error is its Conflict; nothing is overwritten.
//
// Errors that wrap ErrInvalidManifest or ErrMissingResourceVersion are
// problems with the document itself.
func ApplyResourceYAML(ctx context.Context, client dynamic.Interface, ref ResourceRef, manifest string) (*unstructured.Unstructured, error) {
	obj, err := parseManifest(manifest)
	if err != nil {
		return nil, err
	}

	// Never look up the current resourceVersion instead: updating with it would
	// silently overwrite whatever changed since the document was opened.
	metadata, _ := obj.Object["metadata"].(map[string]interface{})
	switch version := metadata["resourceVersion"].(type) {
	case nil:
		return nil, ErrMissingResourceVersion
	case string:
		if version == "" {
			return nil, ErrMissingResourceVersion
		}
	default:
		// Unquoted, it is read as a number, which may not be exact.
		return nil, fmt.Errorf("%w: metadata.resourceVersion must be a quoted string", ErrInvalidManifest)
	}

	if err := checkSameName(metadata, ref); err != nil {
		return nil, err
	}
	// Only the live object knows the kind that belongs to ref.GVR: for custom
	// resources it cannot be derived from the resource name.
	current, err := ref.resource(client).Get(ctx, ref.Name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to update resource: %w", err)
	}
	if err := checkSameKind(obj, ref.GVR.Group, current.GetKind()); err != nil {
		return nil, err
	}

	metadata["name"] = ref.Name
	if ref.Namespace != "" {
		metadata["namespace"] = ref.Namespace
	}

	updated, err := ref.resource(client).Update(ctx, obj, metav1.UpdateOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to update resource: %w", err)
	}
	return updated, nil
}

// parseManifest reads the one YAML document in manifest. Whatever would be
// changed or left out on the way to the cluster is an error: a key that is
// there twice, and a second document. Integers keep all 64 bits.
func parseManifest(manifest string) (*unstructured.Unstructured, error) {
	data, err := yaml.YAMLToJSONStrict([]byte(manifest))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidManifest, err)
	}
	if err := checkSingleDocument(manifest); err != nil {
		return nil, err
	}
	if text := string(data); text == "null" || text == "{}" {
		return nil, fmt.Errorf("%w: the document is empty", ErrInvalidManifest)
	} else if !strings.HasPrefix(text, "{") {
		return nil, fmt.Errorf("%w: the document must be an object with fields such as kind and metadata", ErrInvalidManifest)
	}

	obj := &unstructured.Unstructured{}
	if err := obj.UnmarshalJSON(data); err != nil {
		if runtime.IsMissingKind(err) {
			// It is also reported for an apiVersion that cannot be read, and
			// its text repeats the whole document.
			if obj.GetKind() != "" {
				return nil, fmt.Errorf("%w: apiVersion \"%s\" is not valid", ErrInvalidManifest, obj.GetAPIVersion())
			}
			return nil, fmt.Errorf("%w: kind is missing", ErrInvalidManifest)
		}
		return nil, fmt.Errorf("%w: %v", ErrInvalidManifest, err)
	}
	return obj, nil
}

// checkSingleDocument refuses content after the first YAML document, which the
// conversion to JSON ignores. A document without content, such as the one after
// a trailing "---", is fine.
func checkSingleDocument(manifest string) error {
	decoder := goyaml.NewDecoder(strings.NewReader(manifest))
	for first := true; ; first = false {
		var document interface{}
		err := decoder.Decode(&document)
		if errors.Is(err, io.EOF) {
			return nil
		}
		// Text that cannot be read is content as well.
		if !first && (err != nil || document != nil) {
			return fmt.Errorf("%w: there is more than one YAML document, separated by \"---\"; this editor changes one object, so keep only that one", ErrInvalidManifest)
		}
		if err != nil {
			return fmt.Errorf("%w: %v", ErrInvalidManifest, err)
		}
	}
}

// checkSameName refuses metadata that names another object than ref. A name or
// namespace that is absent is filled in from ref.
func checkSameName(metadata map[string]interface{}, ref ResourceRef) error {
	for _, field := range []struct{ key, want string }{{"name", ref.Name}, {"namespace", ref.Namespace}} {
		if got := metadata[field.key]; got != nil && got != "" && got != field.want {
			return fmt.Errorf("%w: metadata.%s was changed to \"%v\". This editor changes one object in place; renaming it or moving it to another namespace is not supported", ErrInvalidManifest, field.key, got)
		}
	}
	return nil
}

// checkSameKind refuses an object of another kind or API group than the one
// that was opened. The version is left to the API server, which checks it.
func checkSameKind(obj *unstructured.Unstructured, group, kind string) error {
	if apiVersion := obj.GetAPIVersion(); apiVersion != "" && obj.GroupVersionKind().Group != group {
		return fmt.Errorf("%w: apiVersion was changed to \"%s\". This editor changes one object in place; changing its API group is not supported", ErrInvalidManifest, apiVersion)
	}
	if kind != "" && obj.GetKind() != kind {
		return fmt.Errorf("%w: kind was changed from %s to %s. This editor changes one object in place; changing its kind is not supported", ErrInvalidManifest, kind, obj.GetKind())
	}
	return nil
}
