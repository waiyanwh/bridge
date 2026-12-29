package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/streams"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// The guard accepted the handshake for alpha, but by the time the stream looks
// up its client another context is active. The stream must end like any stream
// whose context was switched away from.
func TestStreamIsClosedWhenTheContextChangedAfterTheGuard(t *testing.T) {
	config := &rest.Config{Host: "https://cluster.invalid"}
	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		t.Fatal(err)
	}
	service := k8s.NewServiceLegacy(clientset, config) // connected to "default"

	gin.SetMode(gin.TestMode)
	engine := gin.New()
	engine.Use(middleware.ContextGuard(func() string { return "alpha" }))
	engine.GET("/api/v1/pods/:namespace/:name/logs", NewLogsHandler(service, StreamOptions{}).StreamLogs)
	engine.GET("/api/v1/exec", NewExecHandler(service, StreamOptions{}).Exec)
	server := httptest.NewServer(engine) // loopback only
	defer server.Close()

	for _, path := range []string{"/api/v1/pods/shop/web-1/logs?context=alpha", "/api/v1/exec?namespace=shop&pod=web-1&context=alpha"} {
		for _, viaHeader := range []bool{false, true} {
			target, header := path, http.Header{}
			if viaHeader { // no query parameter for the handler to compare
				target = strings.Replace(strings.Replace(path, "?context=alpha", "", 1), "&context=alpha", "", 1)
				header.Set(middleware.ContextHeader, "alpha")
			}
			conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+target, header)
			if err != nil {
				t.Fatalf("%s: %v", target, err)
			}
			_, message, err := conn.ReadMessage()
			var closed *websocket.CloseError
			if e, ok := err.(*websocket.CloseError); ok {
				closed = e
			}
			if closed == nil || closed.Code != CloseCodeContextSwitched || closed.Text != streams.ReasonContextSwitched {
				t.Errorf("%s: got message %q, error %v; want close code %d", target, message, err, CloseCodeContextSwitched)
			}
			conn.Close()
		}
	}
}
