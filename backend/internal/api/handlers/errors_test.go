package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/aws"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// answer runs respond and returns the status and the error body it wrote.
func answer(t *testing.T, respond func(*gin.Context)) (int, ErrorResponse) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPut, "/", nil)
	respond(c)
	var body ErrorResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q: %v", recorder.Body, err)
	}
	return recorder.Code, body
}

func TestRespondK8sErrorKeepsTheStatusOfTheCluster(t *testing.T) {
	pods := schema.GroupResource{Resource: "pods"}
	for _, test := range []struct {
		err    error
		status int
		code   string
	}{
		{apierrors.NewNotFound(pods, "web"), 404, "NOT_FOUND"},
		{apierrors.NewForbidden(pods, "web", errors.New("fake")), 403, "FORBIDDEN"},
		{apierrors.NewUnauthorized("fake"), 401, "CLUSTER_UNAUTHORIZED"},
		{apierrors.NewAlreadyExists(pods, "web"), 409, "ALREADY_EXISTS"},
		{apierrors.NewConflict(pods, "web", errors.New("fake")), 409, "CONFLICT"},
		{apierrors.NewInvalid(schema.GroupKind{Kind: "Pod"}, "web", nil), 422, "INVALID"},
		{apierrors.NewBadRequest("fake"), 400, "BAD_REQUEST"},
		{apierrors.NewMethodNotSupported(pods, "update"), 405, "METHOD_NOT_SUPPORTED"},
		{apierrors.NewGone("fake"), 410, "GONE"},
		{apierrors.NewResourceExpired("fake"), 410, "GONE"},
		{apierrors.NewRequestEntityTooLargeError("fake"), 413, "PAYLOAD_TOO_LARGE"},
		{apierrors.NewTooManyRequests("fake", 1), 429, "TOO_MANY_REQUESTS"},
		{apierrors.NewServiceUnavailable("fake"), 503, "SERVICE_UNAVAILABLE"},
		{apierrors.NewTimeoutError("fake", 1), 504, "TIMEOUT"},
		{apierrors.NewServerTimeout(pods, "list", 1), 504, "TIMEOUT"},
		{apierrors.NewInternalError(errors.New("fake")), 500, "FALLBACK"},
		{errors.New("fake"), 500, "FALLBACK"},
	} {
		wrapped := fmt.Errorf("failed to update resource: %w", test.err)
		status, body := answer(t, func(c *gin.Context) { respondK8sError(c, "FALLBACK", wrapped) })
		if status != test.status || body.Error != test.code || body.Message != wrapped.Error() {
			t.Errorf("%v: %d %+v, want %d %s", test.err, status, body, test.status, test.code)
		}
	}
}

func TestRespondDeviceAuthError(t *testing.T) {
	for _, test := range []struct {
		err    error
		status int
		code   string
	}{
		{aws.ErrDeviceAuthorizationNotFound, 404, "AUTHORIZATION_NOT_FOUND"},
		{fmt.Errorf("%w: permission denied", aws.ErrTokenNotStored), 500, "TOKEN_STORE_FAILED"},
		{errors.New("access denied"), 401, "TOKEN_CREATION_FAILED"},
	} {
		status, body := answer(t, func(c *gin.Context) { respondDeviceAuthError(c, test.err) })
		if status != test.status || body.Error != test.code || body.Message == "" {
			t.Errorf("%v: %d %+v, want %d %s", test.err, status, body, test.status, test.code)
		}
		if test.status == 500 && !strings.Contains(body.Message, "data directory") {
			t.Errorf("the message does not name the problem: %s", body.Message)
		}
	}
}
