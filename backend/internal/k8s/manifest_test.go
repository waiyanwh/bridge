package k8s

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	k8stesting "k8s.io/client-go/testing"
)

var (
	configMapGVR = schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}
	namespaceGVR = schema.GroupVersionResource{Version: "v1", Resource: "namespaces"}
)

func testConfigMap() *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "v1",
		"kind":       "ConfigMap",
		"metadata": map[string]interface{}{
			"name":              "settings",
			"namespace":         testNamespace,
			"resourceVersion":   "41",
			"uid":               "0000-fake-uid",
			"creationTimestamp": "2024-01-01T00:00:00Z",
			"generation":        int64(3),
			"managedFields":     []interface{}{map[string]interface{}{"manager": "kubectl"}},
			"labels":            map[string]interface{}{"app": "web"},
		},
		"data": map[string]interface{}{"mode": "blue"},
	}}
}

func newDynamicClient(objects ...runtime.Object) *dynamicfake.FakeDynamicClient {
	return dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		configMapGVR: "ConfigMapList",
		namespaceGVR: "NamespaceList",
	}, objects...)
}

func TestGetResourceYAML(t *testing.T) {
	client := newDynamicClient(testConfigMap())
	ref := ResourceRef{GVR: configMapGVR, Namespace: testNamespace, Name: "settings"}

	text, err := GetResourceYAML(context.Background(), client, ref)
	if err != nil {
		t.Fatalf("GetResourceYAML: %v", err)
	}
	for _, want := range []string{"kind: ConfigMap", "name: settings", "mode: blue", "app: web", `resourceVersion: "41"`} {
		if !strings.Contains(text, want) {
			t.Errorf("YAML lacks %q:\n%s", want, text)
		}
	}
	for _, noise := range []string{"managedFields", "uid", "creationTimestamp", "generation"} {
		if strings.Contains(text, noise) {
			t.Errorf("YAML still contains %q:\n%s", noise, text)
		}
	}

	// The API error is passed through unwrapped enough to be classified.
	_, err = GetResourceYAML(context.Background(), client, ResourceRef{GVR: configMapGVR, Namespace: testNamespace, Name: "missing"})
	if !apierrors.IsNotFound(err) {
		t.Fatalf("error = %v, want NotFound", err)
	}
}

func TestApplyResourceYAML(t *testing.T) {
	ctx := context.Background()
	ref := ResourceRef{GVR: configMapGVR, Namespace: testNamespace, Name: "settings"}

	t.Run("replaces the object that was opened", func(t *testing.T) {
		client := newDynamicClient(testConfigMap())
		var sent *unstructured.Unstructured
		client.PrependReactor("update", "configmaps", func(action k8stesting.Action) (bool, runtime.Object, error) {
			sent = action.(k8stesting.UpdateAction).GetObject().(*unstructured.Unstructured).DeepCopy()
			return false, nil, nil
		})

		// The document names no object. The edit must land on the one in
		// ref, with the resourceVersion the document was opened with, not
		// the latest one. A trailing separator is no second document.
		manifest := "---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  resourceVersion: \"40\"\ndata:\n  mode: green\n---\n# the end\n\n"
		updated, err := ApplyResourceYAML(ctx, client, ref, manifest)
		if err != nil {
			t.Fatalf("ApplyResourceYAML: %v", err)
		}
		if sent == nil {
			t.Fatal("no update was sent")
		}
		if sent.GetName() != "settings" || sent.GetNamespace() != testNamespace || sent.GetResourceVersion() != "40" {
			t.Fatalf("update sent for %s/%s at resourceVersion %q", sent.GetNamespace(), sent.GetName(), sent.GetResourceVersion())
		}
		mode, _, _ := unstructured.NestedString(updated.Object, "data", "mode")
		if mode != "green" {
			t.Fatalf("data.mode = %q after apply", mode)
		}
	})

	// Before the fix the latest resourceVersion was filled in, so the update
	// silently replaced whatever had changed since the document was opened.
	for name, manifest := range map[string]string{
		"no metadata":           "apiVersion: v1\nkind: ConfigMap\ndata:\n  mode: red\n",
		"metadata is not a map": "kind: ConfigMap\nmetadata: text\n",
		"line deleted":          "kind: ConfigMap\nmetadata:\n  name: settings\n",
		"empty value":           "kind: ConfigMap\nmetadata:\n  resourceVersion: \"\"\n",
		"null value":            "kind: ConfigMap\nmetadata:\n  resourceVersion:\n",
	} {
		t.Run("missing resourceVersion: "+name, func(t *testing.T) {
			client := newDynamicClient(testConfigMap())
			if _, err := ApplyResourceYAML(ctx, client, ref, manifest); !errors.Is(err, ErrMissingResourceVersion) {
				t.Fatalf("error = %v, want ErrMissingResourceVersion", err)
			}
			if len(client.Actions()) != 0 {
				t.Fatalf("the cluster was contacted: %v", client.Actions())
			}
		})
	}

	t.Run("cluster-scoped resource gets no namespace", func(t *testing.T) {
		namespace := &unstructured.Unstructured{Object: map[string]interface{}{
			"apiVersion": "v1", "kind": "Namespace",
			"metadata": map[string]interface{}{"name": "team-a", "resourceVersion": "7"},
		}}
		client := newDynamicClient(namespace)
		updated, err := ApplyResourceYAML(ctx, client, ResourceRef{GVR: namespaceGVR, Name: "team-a"},
			"apiVersion: v1\nkind: Namespace\nmetadata:\n  resourceVersion: \"7\"\n  labels:\n    tier: dev\n")
		if err != nil {
			t.Fatalf("ApplyResourceYAML: %v", err)
		}
		if updated.GetNamespace() != "" || updated.GetLabels()["tier"] != "dev" {
			t.Fatalf("updated = %v", updated.Object)
		}
	})

	// Before the fix an empty document left a nil map behind, and writing
	// the metadata into it panicked the request.
	for name, manifest := range map[string]string{
		"empty":           "",
		"only whitespace": "  \n\n",
		"only a comment":  "# nothing here\n",
		"null":            "null\n",
		"a list":          "- one\n- two\n",
		"a scalar":        "just text\n",
		"broken yaml":     "kind: [unclosed\n",
		"numeric version": "kind: ConfigMap\nmetadata:\n  resourceVersion: 41\n",
		"no kind":         "metadata:\n  resourceVersion: \"41\"\n",
	} {
		t.Run("invalid document: "+name, func(t *testing.T) {
			client := newDynamicClient(testConfigMap())
			updates := 0
			client.PrependReactor("update", "configmaps", func(k8stesting.Action) (bool, runtime.Object, error) {
				updates++
				return false, nil, nil
			})

			_, err := ApplyResourceYAML(ctx, client, ref, manifest)
			if !errors.Is(err, ErrInvalidManifest) {
				t.Fatalf("error = %v, want ErrInvalidManifest", err)
			}
			if updates != 0 {
				t.Fatal("an invalid document reached the cluster")
			}
		})
	}

	// Before the fix all of these were applied, without the part that was
	// changed or left out, and reported as a success.
	const head = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  resourceVersion: \"41\"\n"
	for name, test := range map[string]struct{ manifest, message string }{
		"duplicate key":         {head + "data:\n  mode: green\n  mode: red\n", `"mode" already set`},
		"second document":       {head + "---\nkind: Secret\n", "more than one YAML document"},
		"broken second":         {head + "---\nkind: [unclosed\n", "more than one YAML document"},
		"after an end marker":   {head + "...\n---\nkind: Secret\n", "more than one YAML document"},
		"old Mac line breaks":   {strings.ReplaceAll(head+"---\nkind: Secret\n", "\n", "\r"), "more than one YAML document"},
		"renamed":               {head + "  name: other\n", "metadata.name was changed"},
		"renamed to a number":   {head + "  name: 7\n", "metadata.name was changed"},
		"moved":                 {head + "  name: settings\n  namespace: kube-system\n", "metadata.namespace was changed"},
		"another kind":          {strings.Replace(head, "ConfigMap", "Pod", 1), "kind was changed from ConfigMap to Pod"},
		"another API group":     {strings.Replace(head, "v1", "apps/v1", 1), "apiVersion was changed"},
		"malformed API version": {strings.Replace(head, "v1", "a/b/c", 1), `apiVersion "a/b/c" is not valid`},
	} {
		t.Run("refused: "+name, func(t *testing.T) {
			client := newDynamicClient(testConfigMap())
			_, err := ApplyResourceYAML(ctx, client, ref, test.manifest)
			if !errors.Is(err, ErrInvalidManifest) || !strings.Contains(err.Error(), test.message) {
				t.Fatalf("error = %v, want ErrInvalidManifest with %q", err, test.message)
			}
			for _, action := range client.Actions() {
				if action.GetVerb() != "get" {
					t.Fatalf("the cluster was asked to %s", action.GetVerb())
				}
			}
		})
	}

	t.Run("a namespace on a cluster-scoped object is refused", func(t *testing.T) {
		client := newDynamicClient()
		_, err := ApplyResourceYAML(ctx, client, ResourceRef{GVR: namespaceGVR, Name: "team-a"},
			"kind: Namespace\nmetadata:\n  resourceVersion: \"7\"\n  namespace: other\n")
		if !errors.Is(err, ErrInvalidManifest) {
			t.Fatalf("error = %v, want ErrInvalidManifest", err)
		}
	})

	t.Run("what was opened is applied without a change", func(t *testing.T) {
		const big = int64(9007199254740993) // 2^53 + 1 is no float64
		object := testConfigMap()
		object.SetResourceVersion("9007199254740993")
		object.Object["spec"] = map[string]interface{}{
			"big": big, "max": int64(9223372036854775807), "ratio": 0.25, "list": []interface{}{-big},
			"text": "9007199254740993", "block": "a: 1\n---\nb: 2\n",
		}
		client := newDynamicClient(object)
		text, err := GetResourceYAML(ctx, client, ref)
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{"big: 9007199254740993\n", `resourceVersion: "9007199254740993"`} {
			if !strings.Contains(text, want) {
				t.Errorf("YAML lacks %q:\n%s", want, text)
			}
		}
		updated, err := ApplyResourceYAML(ctx, client, ref, text)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(updated.Object["spec"], object.Object["spec"]) || updated.GetResourceVersion() != "9007199254740993" {
			t.Fatalf("applied %#v, want %#v", updated.Object["spec"], object.Object["spec"])
		}
	})

	t.Run("API errors keep their kind through the wrapping", func(t *testing.T) {
		const minimal = "kind: ConfigMap\nmetadata:\n  resourceVersion: \"41\"\n"
		client := newDynamicClient()
		_, err := ApplyResourceYAML(ctx, client, ref, minimal)
		if !apierrors.IsNotFound(err) || errors.Is(err, ErrInvalidManifest) {
			t.Fatalf("error = %v, want NotFound", err)
		}

		client = newDynamicClient(testConfigMap())
		client.PrependReactor("update", "configmaps", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, apierrors.NewInvalid(schema.GroupKind{Kind: "ConfigMap"}, "settings", nil)
		})
		_, err = ApplyResourceYAML(ctx, client, ref, minimal)
		if !apierrors.IsInvalid(err) {
			t.Fatalf("error = %v, want Invalid", err)
		}

		client = newDynamicClient(testConfigMap())
		client.PrependReactor("update", "configmaps", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, apierrors.NewConflict(schema.GroupResource{Resource: "configmaps"}, "settings", errors.New("fake: changed meanwhile"))
		})
		_, err = ApplyResourceYAML(ctx, client, ref, minimal)
		if !apierrors.IsConflict(err) {
			t.Fatalf("error = %v, want Conflict", err)
		}
	})
}

// metav1 is used by the dynamic fake's list kinds only indirectly; keep the
// import honest.
var _ = metav1.ListOptions{}
