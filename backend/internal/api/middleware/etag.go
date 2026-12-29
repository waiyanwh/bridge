package middleware

import (
	"bytes"
	"crypto/md5"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

// etagResponseWriter holds the response back to calculate its ETag. Nothing
// reaches the client until ETag writes it out.
type etagResponseWriter struct {
	gin.ResponseWriter
	body       *bytes.Buffer
	statusCode int
}

func (w *etagResponseWriter) Write(b []byte) (int, error) {
	return w.body.Write(b)
}

func (w *etagResponseWriter) WriteString(s string) (int, error) {
	return w.body.WriteString(s)
}

func (w *etagResponseWriter) WriteHeader(statusCode int) {
	w.statusCode = statusCode
}

// WriteHeaderNow must not reach the real writer: it would send the default
// status instead of the one that is being held back.
func (w *etagResponseWriter) WriteHeaderNow() {}

// ETag middleware implements HTTP ETag caching to reduce bandwidth.
// It calculates an MD5 hash of the response body and returns 304 Not Modified
// if the client's If-None-Match header matches the calculated ETag.
//
// noStore lists the routes whose responses carry credentials or secret values,
// as patterns registered with gin (for example
// "/api/v1/secrets/:namespace/:name/reveal"). For these, whatever the method,
// it sets "Cache-Control: no-store" instead, so that a browser never keeps a
// copy on disk, and neither buffers the response nor gives it an ETag.
//
// This middleware should NOT be applied to:
// - WebSocket endpoints (they don't return regular HTTP responses)
// - Non-GET requests (ETags are primarily for cacheable GET responses)
func ETag(noStore ...string) gin.HandlerFunc {
	noStoreRoutes := make(map[string]struct{}, len(noStore))
	for _, route := range noStore {
		noStoreRoutes[route] = struct{}{}
	}

	return func(c *gin.Context) {
		if _, ok := noStoreRoutes[c.FullPath()]; ok {
			c.Header("Cache-Control", "no-store")
			c.Next()
			return
		}

		// Only apply to GET requests
		if c.Request.Method != http.MethodGet {
			c.Next()
			return
		}

		// Skip WebSocket upgrade requests
		if strings.ToLower(c.GetHeader("Upgrade")) == "websocket" {
			c.Next()
			return
		}

		// Skip known WebSocket/streaming endpoints by path
		path := c.Request.URL.Path
		if strings.Contains(path, "/logs") ||
			strings.Contains(path, "/exec") ||
			strings.Contains(path, "/stream") {
			c.Next()
			return
		}

		// Process the request with a writer that captures the response
		original := c.Writer
		blw := &etagResponseWriter{
			ResponseWriter: original,
			body:           bytes.NewBufferString(""),
			statusCode:     http.StatusOK,
		}
		func() {
			// Also when the handler panics: whoever recovers must write its
			// error response to the client, not into a buffer nobody sends.
			defer func() { c.Writer = original }()
			c.Writer = blw
			c.Next()
		}()

		// Skip ETag for error responses or empty bodies
		if blw.statusCode >= 400 || blw.body.Len() == 0 {
			// Write original response
			original.WriteHeader(blw.statusCode)
			original.Write(blw.body.Bytes())
			return
		}

		// Calculate ETag from response body
		hash := md5.Sum(blw.body.Bytes())
		etag := fmt.Sprintf("\"%x\"", hash)
		c.Header("ETag", etag)
		c.Header("Cache-Control", "private, must-revalidate")

		// Check If-None-Match header from client
		if c.GetHeader("If-None-Match") == etag {
			// Data hasn't changed - return 304 Not Modified with no body
			c.AbortWithStatus(http.StatusNotModified)
			return
		}

		// Data has changed - write the response
		original.WriteHeader(blw.statusCode)
		original.Write(blw.body.Bytes())
	}
}
