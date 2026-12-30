package middleware

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
)

// CodeContextProtected is the error code of a change that was refused because
// its context is protected and not unlocked.
const CodeContextProtected = "CONTEXT_PROTECTED"

// ProtectionGuard refuses requests that can change the cluster while their
// context is locked (see the protection package). changes decides that by the
// route's method and pattern; reads always pass.
//
// It must run after ContextGuard, which has compared the context a request
// states with the active one. A change that does not state a context is for the
// active one, and is pinned to it here: if the active context changes before
// the handler looks up its client, the change is refused with
// CONTEXT_MISMATCH instead of reaching a cluster that was not checked.
func ProtectionGuard(current func() string, locked func(contextName string) bool, changes func(method, pattern string) bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Without a pattern no route matched, and there is nothing to run.
		if !isAPIPath(c.Request.URL.Path) || c.FullPath() == "" || !changes(c.Request.Method, c.FullPath()) {
			c.Next()
			return
		}

		ctx := c.Request.Context()
		contextName, stated := k8s.ExpectedContext(ctx)
		if !stated {
			contextName = current()
			c.Request = c.Request.WithContext(k8s.WithExpectedContext(ctx, contextName))
		}

		if locked(contextName) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"error":       CodeContextProtected,
				"message":     "\"" + contextName + "\" is protected, so nothing was changed. Unlock it for a limited time, then try again.",
				"contextName": contextName,
			})
			return
		}
		c.Next()
	}
}
