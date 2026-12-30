package server

import (
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"runtime/debug"
	"strings"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/api/handlers"
)

// requestLogger logs one line per request: status, method, path and latency.
// The query string is never logged: it can carry the session token
// (/auth?token=...) and names the user typed.
func requestLogger() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		// Read before the handlers run; they may rewrite the URL.
		method, path := c.Request.Method, c.Request.URL.Path

		c.Next()

		log.Printf("[HTTP] %3d %-7s %q %s", c.Writer.Status(), method, path, time.Since(start).Round(time.Microsecond))
	}
}

// recovery turns a panic in a handler into a 500 response and a log entry
// with the stack. Unlike gin's own recovery it never dumps the request, whose
// headers carry the session cookie.
func recovery() gin.HandlerFunc {
	return func(c *gin.Context) {
		defer func() {
			recovered := recover()
			if recovered == nil {
				return
			}

			// A client that went away mid-response is not a bug worth a stack trace.
			if err, ok := recovered.(error); ok && isBrokenConnection(err) {
				log.Printf("[HTTP] connection lost during %s %q: %v", c.Request.Method, c.Request.URL.Path, err)
				c.Abort()
				return
			}

			log.Printf("[HTTP] panic in %s %q: %v\n%s", c.Request.Method, c.Request.URL.Path, recovered, debug.Stack())
			if c.Writer.Written() {
				c.Abort()
				return
			}
			c.AbortWithStatusJSON(http.StatusInternalServerError, handlers.ErrorResponse{
				Error:   "INTERNAL_ERROR",
				Message: "Bridge hit an unexpected error handling this request.",
			})
		}()
		c.Next()
	}
}

func isBrokenConnection(err error) bool {
	if errors.Is(err, syscall.EPIPE) || errors.Is(err, syscall.ECONNRESET) || errors.Is(err, http.ErrAbortHandler) {
		return true
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		var sysErr *os.SyscallError
		if errors.As(opErr.Err, &sysErr) {
			message := strings.ToLower(sysErr.Error())
			return strings.Contains(message, "broken pipe") || strings.Contains(message, "connection reset by peer")
		}
	}
	return false
}
