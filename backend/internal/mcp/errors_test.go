package mcp

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"testing"

	"github.com/waiyan/bridge/internal/aws"
	"github.com/waiyan/bridge/internal/k8s"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

type codedError struct{ text string }

func (e codedError) Error() string     { return e.text }
func (e codedError) ErrorCode() string { return "ForbiddenException" }

func TestDescribeError(t *testing.T) {
	const leak = "k8s-aws-v1.aGVsbG8 Bearer abc.def eyJhbGciOiJSUzI1NiJ9.eyJzdWIi.sig ASIAABCDEFGHIJKLMNOP X-Amz-Signature=0123abcd"
	pods := schema.GroupResource{Resource: "pods"}
	notReady := func(cause error) error { return fmt.Errorf("client: %w: %w", k8s.ErrClientNotReady, cause) }
	get := func(cause error) error { return &url.Error{Op: "Get", URL: "https://host/?" + leak, Err: cause} }
	for _, test := range []struct {
		err           error
		outcome, text string
	}{
		{notReady(aws.ErrSignInRequired), outcomeUnauthorized, "The sign-in for this context has expired; sign in again in Bridge"},
		{apierrors.NewUnauthorized(leak), outcomeUnauthorized, "sign in again in Bridge"},
		{notReady(fmt.Errorf("%w: %s", aws.ErrRenewalFailed, leak)), outcomeFailed, "Try again in a moment"},
		{fmt.Errorf("list: %w", apierrors.NewForbidden(pods, "", errors.New("User \"dev\" cannot list "+leak))), outcomeForbidden, `User "dev" cannot list`},
		{apierrors.NewNotFound(pods, "web-1"), outcomeNotFound, `pods "web-1" not found`},
		{apierrors.NewBadRequest("previous terminated container \"web\" not found"), outcomeFailed, "previous terminated container"},
		{apierrors.NewTimeoutError("slow", 1), outcomeTimeout, "did not answer in time"},
		{get(context.DeadlineExceeded), outcomeTimeout, "did not answer in time"},
		{get(context.Canceled), outcomeCancelled, "cancelled"},
		{get(&net.OpError{Op: "dial", Err: errors.New(leak)}), outcomeUnreachable, "could not be reached"},
		{get(errors.New("getting credentials: exec: executable aws not found")), outcomeUnauthorized, "PATH"},
		{notReady(codedError{leak}), outcomeFailed, "AWS refused to give Bridge credentials for this context (ForbiddenException)"},
		{notReady(errors.New(leak)), outcomeFailed, "could not sign in"},
		{k8s.ErrUnknownContext, outcomeContextRefused, "list_contexts"},
		{fmt.Errorf("%w: %s", k8s.ErrKubeconfig, leak), outcomeFailed, "KUBECONFIG"},
		{get(errNotReadOnly), outcomeRefusedNotReading, "Nothing was sent"},
		{errors.New("odd " + leak), outcomeFailed, "odd [redacted]"},
		{errors.New(strings.Repeat("é", 5000)), outcomeFailed, "é..."},
	} {
		outcome, text := describeError(test.err)
		if outcome != test.outcome || !strings.Contains(text, test.text) || len(text) > maxErrorText+200 {
			t.Errorf("%.80v: %s, %q", test.err, outcome, text)
		}
		for _, secret := range []string{"aGVsbG8", "abc.def", "eyJzdWIi", "ASIAABC", "0123abcd"} {
			if strings.Contains(text, secret) {
				t.Errorf("%q is in %q", secret, text)
			}
		}
	}
}
