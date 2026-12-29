package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/k8s"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

// Error codes used when a failure reported by the Kubernetes API (or by the
// connection to it) is passed on with its own HTTP status.
const (
	CodeClientNotReady      = "CLIENT_NOT_READY"
	CodeNotFound            = "NOT_FOUND"
	CodeForbidden           = "FORBIDDEN"
	CodeClusterUnauthorized = "CLUSTER_UNAUTHORIZED"
	CodeAlreadyExists       = "ALREADY_EXISTS"
	CodeConflict            = "CONFLICT"
	CodeInvalid             = "INVALID"
	CodeBadRequest          = "BAD_REQUEST"
	CodeMethodNotSupported  = "METHOD_NOT_SUPPORTED"
	CodeGone                = "GONE"
	CodeTooManyRequests     = "TOO_MANY_REQUESTS"
	CodeServiceUnavailable  = "SERVICE_UNAVAILABLE"
	CodeTimeout             = "TIMEOUT"
)

// statusClientClosedRequest is logged for requests whose client went away
// before the cluster answered. Nobody receives the response.
const statusClientClosedRequest = 499

// classifyK8sError maps an error from a Kubernetes call to the HTTP status and
// error code the API reports for it. ok is false for errors that have no
// specific mapping; the caller then keeps its own status and code.
//
// The error may be wrapped (fmt.Errorf with %w); the Kubernetes status is
// found through the chain.
func classifyK8sError(err error) (status int, code string, ok bool) {
	switch {
	case err == nil:
		return 0, "", false
	case errors.Is(err, k8s.ErrClientNotReady):
		return http.StatusServiceUnavailable, CodeClientNotReady, true
	case apierrors.IsNotFound(err):
		return http.StatusNotFound, CodeNotFound, true
	case apierrors.IsForbidden(err):
		return http.StatusForbidden, CodeForbidden, true
	case apierrors.IsUnauthorized(err):
		// Not UNAUTHENTICATED: that code means the Bridge session itself is
		// missing, this one that the cluster rejected the credentials.
		return http.StatusUnauthorized, CodeClusterUnauthorized, true
	case apierrors.IsAlreadyExists(err):
		return http.StatusConflict, CodeAlreadyExists, true
	case apierrors.IsConflict(err):
		return http.StatusConflict, CodeConflict, true
	case apierrors.IsInvalid(err):
		return http.StatusUnprocessableEntity, CodeInvalid, true
	case apierrors.IsBadRequest(err):
		return http.StatusBadRequest, CodeBadRequest, true
	case apierrors.IsMethodNotSupported(err):
		return http.StatusMethodNotAllowed, CodeMethodNotSupported, true
	case apierrors.IsGone(err), apierrors.IsResourceExpired(err):
		return http.StatusGone, CodeGone, true
	case apierrors.IsRequestEntityTooLargeError(err):
		return http.StatusRequestEntityTooLarge, middleware.CodePayloadTooLarge, true
	case apierrors.IsTooManyRequests(err):
		return http.StatusTooManyRequests, CodeTooManyRequests, true
	case apierrors.IsServiceUnavailable(err):
		return http.StatusServiceUnavailable, CodeServiceUnavailable, true
	case apierrors.IsTimeout(err), apierrors.IsServerTimeout(err):
		return http.StatusGatewayTimeout, CodeTimeout, true
	}
	return 0, "", false
}

// respondK8sError writes the error envelope for a failed Kubernetes call.
//
// Answers from the API server that classifyK8sError knows, such as not found,
// forbidden, conflict or bad request, keep their meaning (404, 403, 409, 400)
// instead of all becoming a 500; a missing connection is a 503. Any other error
// is a 500 with fallbackCode. The message is the error text.
//
// When the active context changed under the request (k8s.ErrContextChanged)
// the answer is the same 409 CONTEXT_MISMATCH the context guard gives.
func respondK8sError(c *gin.Context, fallbackCode string, err error) {
	respondK8sErrorWithMessage(c, fallbackCode, err.Error(), err)
}

// respondK8sErrorWithMessage is respondK8sError with a caller-supplied message.
func respondK8sErrorWithMessage(c *gin.Context, fallbackCode, message string, err error) {
	if c.Request.Context().Err() != nil && (errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)) {
		// The client disconnected or gave up; the call was cancelled with it.
		c.AbortWithStatus(statusClientClosedRequest)
		return
	}

	var changed *k8s.ContextChangedError
	if errors.As(err, &changed) {
		c.JSON(http.StatusConflict, middleware.ContextMismatchBody(changed.Current))
		return
	}

	status, code, ok := classifyK8sError(err)
	if !ok {
		status, code = http.StatusInternalServerError, fallbackCode
	}
	c.JSON(status, ErrorResponse{
		Error:   code,
		Message: message,
	})
}

// respondBodyTooLarge answers 413 when err comes from reading past a request
// body limit, and reports whether it did.
func respondBodyTooLarge(c *gin.Context, err error) bool {
	var tooLarge *http.MaxBytesError
	if !errors.As(err, &tooLarge) {
		return false
	}
	c.JSON(http.StatusRequestEntityTooLarge, ErrorResponse{
		Error:   middleware.CodePayloadTooLarge,
		Message: fmt.Sprintf("The request body is larger than the %d byte limit for this endpoint.", tooLarge.Limit),
	})
	return true
}
