package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func etagEngine() *gin.Engine {
	engine := gin.New()
	group := engine.Group("/api/v1", ETag("/api/v1/secrets/:name/reveal"))
	group.GET("/pods", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"pods": 1}) })
	group.GET("/gone", func(c *gin.Context) { c.JSON(http.StatusNotFound, gin.H{"error": "NOT_FOUND"}) })
	group.GET("/aborted", func(c *gin.Context) { c.AbortWithStatus(499) })
	group.GET("/secrets/:name", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"keys": []string{"a"}}) })
	group.GET("/secrets/:name/reveal", func(c *gin.Context) {
		if c.Param("name") == "missing" {
			c.JSON(http.StatusNotFound, gin.H{"error": "NOT_FOUND"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"data": "fake"})
	})
	return engine
}

func get(engine *gin.Engine, target, ifNoneMatch string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, target, nil)
	if ifNoneMatch != "" {
		request.Header.Set("If-None-Match", ifNoneMatch)
	}
	recorder := httptest.NewRecorder()
	engine.ServeHTTP(recorder, request)
	return recorder
}

func TestETag(t *testing.T) {
	engine := etagEngine()

	first := get(engine, "/api/v1/pods", "")
	etag := first.Header().Get("ETag")
	if first.Code != http.StatusOK || first.Body.String() != `{"pods":1}` || etag == "" {
		t.Fatalf("got %d %q with ETag %q", first.Code, first.Body, etag)
	}
	if got := first.Header().Get("Cache-Control"); got != "private, must-revalidate" {
		t.Fatalf("Cache-Control = %q", got)
	}

	second := get(engine, "/api/v1/pods", etag)
	if second.Code != http.StatusNotModified || second.Body.Len() != 0 || second.Header().Get("ETag") != etag {
		t.Fatalf("revalidation: got %d %q", second.Code, second.Body)
	}

	if failed := get(engine, "/api/v1/gone", ""); failed.Code != http.StatusNotFound || failed.Body.Len() == 0 || failed.Header().Get("ETag") != "" {
		t.Fatalf("error response: got %d %q with headers %v", failed.Code, failed.Body, failed.Header())
	}
	// AbortWithStatus sends the header at once; it used to go out as 200.
	if aborted := get(engine, "/api/v1/aborted", ""); aborted.Code != 499 {
		t.Fatalf("aborted response: got %d, want 499", aborted.Code)
	}
}

func TestETagNeverLetsSecretValuesBeStored(t *testing.T) {
	engine := etagEngine()
	for _, target := range []string{"/api/v1/secrets/db/reveal", "/api/v1/secrets/missing/reveal"} {
		recorder := get(engine, target, "")
		if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s: Cache-Control = %q, want no-store", target, got)
		}
		if got := recorder.Header().Get("ETag"); got != "" {
			t.Errorf("%s: ETag = %q, want none", target, got)
		}
		if recorder.Body.Len() == 0 {
			t.Errorf("%s: empty body", target)
		}
	}
	if got := get(engine, "/api/v1/secrets/db", "").Header().Get("ETag"); got == "" {
		t.Error("the metadata route lost its ETag")
	}
}
