package mcp

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

type closeRecorder struct {
	io.Reader
	closed bool
}

func (c *closeRecorder) Close() error { c.closed = true; return nil }

func TestReadOnlyTransport(t *testing.T) {
	var arrived atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { arrived.Add(1) }))
	defer server.Close()
	client := &http.Client{Transport: ReadOnlyTransport(http.DefaultTransport)}
	do := func(method, path string, header http.Header) (error, *closeRecorder) {
		body := &closeRecorder{Reader: strings.NewReader("{}")}
		request, err := http.NewRequest(method, server.URL+path, body)
		if err != nil {
			t.Fatal(err)
		}
		if header != nil {
			request.Header = header
		}
		response, err := client.Do(request)
		if err == nil {
			response.Body.Close()
		}
		return err, body
	}

	for _, path := range []string{
		"/version", "/api/v1/pods", "/api/v1/namespaces/shop/pods/web-1", "/api/v1/namespaces/shop/pods/web-1/log?tailLines=5",
		"/apis/apps/v1/namespaces/shop/deployments/exec", "/api/v1/namespaces/shop/configmaps/proxy", "/api/v1/namespaces/secrets",
		"/api/v1/namespaces/shop/secrets?labelSelector=owner%3Dhelm", "/api/v1/secrets", "/k8s/clusters/c-1/api/v1/nodes/a",
		"/api/v1/namespaces/secrets/pods/web-1", "/apis/metrics.k8s.io/v1beta1/nodes",
	} {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			if err, _ := do(method, path, nil); err != nil {
				t.Errorf("%s %s: %v", method, path, err)
			}
		}
	}

	before := arrived.Load()
	refused := func(method, path string, header http.Header) {
		t.Helper()
		err, body := do(method, path, header)
		if !errors.Is(err, errNotReadOnly) {
			t.Errorf("%s %s: err = %v", method, path, err)
		}
		if !body.closed {
			t.Errorf("%s %s: the body was not closed", method, path)
		}
	}
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodOptions, http.MethodConnect, "get", "ANYTHING"} {
		refused(method, "/api/v1/namespaces/shop/pods/web-1", nil)
	}
	// No POST is an exception, not even the ones that only ask.
	refused(http.MethodPost, "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews", nil)
	refused(http.MethodPost, "/apis/authorization.k8s.io/v1/selfsubjectrulesreviews", nil)
	// These do more than read although they are GET requests.
	for _, path := range []string{
		"/api/v1/namespaces/shop/pods/web-1/exec?command=sh", "/api/v1/namespaces/shop/pods/web-1/attach", "/api/v1/namespaces/shop/pods/web-1/portforward",
		"/api/v1/namespaces/shop/pods/web-1/proxy/shutdown", "/api/v1/namespaces/shop/services/web:80/proxy/", "/api/v1/nodes/a/proxy/run",
		"/k8s/clusters/c-1/api/v1/namespaces/shop/pods/web-1/exec", "/api/v1/namespaces/shop/pods/web-1/%65xec",
		"/api/v1/namespaces/shop/secrets/db", "/api/v1/namespaces/shop//secrets/db", "/k8s/clusters/c-1/api/v1/namespaces/shop/secrets/db",
	} {
		refused(http.MethodGet, path, nil)
	}
	refused(http.MethodGet, "/api/v1/pods", http.Header{"Connection": {"Upgrade"}, "Upgrade": {"websocket"}})
	if arrived.Load() != before {
		t.Errorf("%d refused requests reached the server", arrived.Load()-before)
	}
}
