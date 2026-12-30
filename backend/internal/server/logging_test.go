package server

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/api/handlers"
	"github.com/waiyan/bridge/internal/api/middleware"
)

// Before the fix the 500 was written into the ETag middleware's buffer, which
// nobody sent: a panic in a GET handler reached the client as 200 with an
// empty body.
func TestPanicInAHandlerIsA500(t *testing.T) {
	log.SetOutput(io.Discard) // the stack trace
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	gin.SetMode(gin.TestMode)
	engine := gin.New()
	engine.Use(requestLogger(), recovery())
	group := engine.Group("/api/v1", middleware.ETag("/api/v1/no-store"))
	explode := func(c *gin.Context) { panic("fake bug") }
	group.GET("/plain", explode)
	group.POST("/plain", explode)
	group.GET("/no-store", explode)
	group.GET("/partial", func(c *gin.Context) {
		c.Writer.WriteString(`{"half":`)
		panic("fake bug")
	})

	for _, request := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/plain"},
		{http.MethodPost, "/api/v1/plain"},
		{http.MethodGet, "/api/v1/no-store"},
		{http.MethodGet, "/api/v1/partial"},
	} {
		recorder := httptest.NewRecorder()
		engine.ServeHTTP(recorder, httptest.NewRequest(request.method, request.path, nil))

		var body handlers.ErrorResponse
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Errorf("%s %s: body %q is not JSON: %v", request.method, request.path, recorder.Body, err)
		}
		if recorder.Code != http.StatusInternalServerError || body.Error != "INTERNAL_ERROR" || body.Message == "" {
			t.Errorf("%s %s: got %d %s, want 500 INTERNAL_ERROR", request.method, request.path, recorder.Code, recorder.Body)
		}
	}
}
