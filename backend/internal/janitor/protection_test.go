package janitor

import (
	"bytes"
	"context"
	"io"
	"log"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/waiyan/bridge/internal/k8s"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
)

func always() bool { return true }

func never(string) bool { return false }

// recordingCluster answers every request inside the process with an expired
// grant, and records what it was asked.
type recordingCluster struct{ requests []string }

func (c *recordingCluster) RoundTrip(r *http.Request) (*http.Response, error) {
	c.requests = append(c.requests, r.Method+" "+r.URL.Path)
	const grant = `{"metadata":{"name":"old-sa","namespace":"shop","labels":{"` + LabelManagedBy + `":"` + ManagedByBridge + `"},"annotations":{"` + AnnotationExpiresAt + `":"2020-01-01T00:00:00Z"}}}`
	body := grant
	if strings.HasSuffix(r.URL.Path, "/serviceaccounts") {
		body = `{"kind":"ServiceAccountList","apiVersion":"v1","items":[` + grant + `]}`
	}
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": {"application/json"}},
		Body:       io.NopCloser(strings.NewReader(body)),
		Request:    r,
	}, nil
}

func (c *recordingCluster) deletes() (n int) {
	for _, request := range c.requests {
		if strings.HasPrefix(request, http.MethodDelete) {
			n++
		}
	}
	return n
}

func TestCleanupSkipsALockedContext(t *testing.T) {
	var logged bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logged)
	defer log.SetOutput(previous)

	cluster := &recordingCluster{}
	config := &rest.Config{Host: "https://cluster.invalid", Transport: cluster}
	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		t.Fatal(err)
	}
	locked := true
	var asked string
	j := New(k8s.NewServiceLegacy(clientset, config), time.Hour, func(contextName string) bool {
		asked = contextName
		return locked
	})
	skips := func() int { return strings.Count(logged.String(), "skipping cleanup") }

	j.cleanup()
	j.cleanup()
	if len(cluster.requests) != 0 {
		t.Errorf("a locked context was contacted: %v", cluster.requests)
	}
	if asked != "default" || skips() != 1 {
		t.Errorf("asked about %q, logged %d skips; want \"default\" and 1:\n%s", asked, skips(), &logged)
	}

	locked = false
	j.cleanup()
	if cluster.deletes() == 0 {
		t.Errorf("nothing was cleaned up after the unlock: %v", cluster.requests)
	}

	locked = true
	before := cluster.deletes()
	j.cleanup()
	j.cleanup()
	if cluster.deletes() != before || skips() != 2 {
		t.Errorf("locked again: %d deletes, %d skips logged; want %d and 2", cluster.deletes(), skips(), before)
	}
}

func TestCleanupStopsWhenTheContextIsLockedMeanwhile(t *testing.T) {
	expired := now.Add(-time.Hour).Format(time.RFC3339)
	clientset := fake.NewSimpleClientset(append(grant("team-a", "first", expired, false), grant("team-a", "second", expired, false)...)...)

	asked := 0
	cleaned, err := CleanupExpired(context.Background(), clientset, now, func() bool {
		asked++
		return asked == 1
	})
	if cleaned != 1 || err != nil {
		t.Errorf("got %d, %v; want one grant removed", cleaned, err)
	}
	if !grantGone(t, clientset, "team-a", "first") || !grantExists(t, clientset, "team-a", "second") {
		t.Error("the grant after the lock was not left alone")
	}
}
