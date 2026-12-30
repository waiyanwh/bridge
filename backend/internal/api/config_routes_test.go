package api

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/waiyan/bridge/internal/api/handlers"
)

// Before the fix "" and "all" listed the namespace "default", and a namespace
// called "all".
func TestConfigListsSpanNamespaces(t *testing.T) {
	for _, resource := range []string{"configmaps", "secrets"} {
		for _, tt := range []struct{ query, wantPath, wantNamespace string }{
			{"?namespace=all", "/api/v1/" + resource, "all"},
			{"?namespace=", "/api/v1/" + resource, "all"},
			{"?namespace=shop", "/api/v1/namespaces/shop/" + resource, "shop"},
			{"", "/api/v1/namespaces/default/" + resource, "default"},
		} {
			cluster := &fakeCluster{answer: func(*http.Request) (int, string) {
				return http.StatusOK, `{"items":[
					{"metadata":{"name":"a","namespace":"shop"},"data":{"b":"ZmFrZQ==","a":"ZmFrZQ=="}},
					{"metadata":{"name":"a","namespace":"web"}}]}`
			}}
			recorder := send(newRouter(t, cluster), http.MethodGet, "/api/v1/"+resource+tt.query, "", nil)
			if want := []string{"GET " + tt.wantPath}; !reflect.DeepEqual(cluster.requests, want) {
				t.Errorf("%s%s: requested %v, want %v", resource, tt.query, cluster.requests, want)
			}
			var body struct {
				Namespace string
				Count     int
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil || body.Namespace != tt.wantNamespace || body.Count != 2 {
				t.Errorf("%s%s: got %s", resource, tt.query, recorder.Body)
			}
			if text := recorder.Body.String(); strings.Contains(text, "ZmFrZQ") || strings.Contains(text, "fake") {
				t.Errorf("%s%s: the list contains a value: %s", resource, tt.query, text)
			} else if !strings.Contains(text, `"keys":["a","b"]`) {
				t.Errorf("%s%s: the keys are missing or not sorted: %s", resource, tt.query, text)
			}
		}
	}
}

func TestConfigMapBinaryDataIsDescribedNotSent(t *testing.T) {
	const object = `{"metadata":{"name":"files","namespace":"shop"},"data":{"note":"hi"},"binaryData":{"z.bin":"AAEC","a.bin":"/w=="}}`
	const want = `"binaryData":[{"key":"a.bin","size":1},{"key":"z.bin","size":3}]`
	engine := newRouter(t, &fakeCluster{answer: func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/configmaps") {
			return http.StatusOK, `{"kind":"ConfigMapList","apiVersion":"v1","items":[` + object + `]}`
		}
		if strings.HasSuffix(r.URL.Path, "/configmaps/files") {
			return http.StatusOK, object
		}
		return http.StatusForbidden, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`
	}})
	for _, target := range []string{"/api/v1/configmaps?namespace=shop", "/api/v1/configmaps/shop/files"} {
		body := send(engine, http.MethodGet, target, "", nil).Body.String()
		if !strings.Contains(body, want) || strings.Contains(body, "AAEC") {
			t.Errorf("%s: got %s, want %s and no content", target, body, want)
		}
	}
	// The kinds this user may not list are named.
	body := send(engine, http.MethodGet, "/api/v1/configmaps/shop/files", "", nil).Body.String()
	if !strings.Contains(body, `"referencedBy":[],"unchecked":["Pod","Deployment","StatefulSet","DaemonSet","CronJob"]`) {
		t.Errorf("got %s", body)
	}
}

func TestRevealSecretKeepsBinaryValuesIntact(t *testing.T) {
	binary := []byte{0xff, 0x00, 0xfe, 'x'}
	engine := newRouter(t, &fakeCluster{answer: func(*http.Request) (int, string) {
		text := base64.StdEncoding.EncodeToString([]byte("placeholder é"))
		return http.StatusOK, `{"metadata":{"name":"db","namespace":"shop"},"data":{"text":"` + text + `","empty":"","file":"` + base64.StdEncoding.EncodeToString(binary) + `"}}`
	}})
	recorder := send(engine, http.MethodGet, "/api/v1/secrets/shop/db/reveal", "", nil)
	if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
	var got handlers.SecretReveal
	if err := json.Unmarshal(recorder.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Data["text"] != "placeholder é" || got.Data["empty"] != "" {
		t.Errorf("text values changed: %v", got.Data)
	}
	decoded, err := base64.StdEncoding.DecodeString(got.Data["file"])
	if err != nil || !reflect.DeepEqual(decoded, binary) {
		t.Errorf("binary value = %v (%v), want %v", decoded, err, binary)
	}
	if want := (map[string]handlers.BinarySecretValue{"file": {Encoding: "base64", Size: 4}}); !reflect.DeepEqual(got.Binary, want) {
		t.Errorf("binary = %v, want %v", got.Binary, want)
	}
}

func TestResourceQuotasIsAListWhenThereAreNone(t *testing.T) {
	engine := newRouter(t, &fakeCluster{answer: func(*http.Request) (int, string) {
		return http.StatusOK, `{"kind":"ResourceQuotaList","apiVersion":"v1","items":[]}`
	}})
	if got := send(engine, http.MethodGet, "/api/v1/resourcequotas/shop", "", nil).Body.String(); got != `{"quotas":[]}` {
		t.Errorf("got %s", got)
	}
}

func TestAWSTokensHaveNoRoutes(t *testing.T) {
	for _, route := range newRouter(t, &fakeCluster{}).Routes() {
		if strings.Contains(route.Path, "/aws/sso/debug") || strings.Contains(route.Path, "eks-token") {
			t.Errorf("%s %s hands out credentials", route.Method, route.Path)
		}
	}
}

func TestCompletingAnUnknownSignInIsNotFound(t *testing.T) {
	recorder := send(newRouter(t, &fakeCluster{}), http.MethodPost, "/api/v1/aws/sso/device/complete", `{"authorizationId":"not-a-real-id"}`, nil)
	if code, message, _ := errorOf(t, recorder); recorder.Code != http.StatusNotFound || code != "AUTHORIZATION_NOT_FOUND" || message == "" {
		t.Errorf("got %d %s", recorder.Code, recorder.Body)
	}
}
