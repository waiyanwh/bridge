package mcp

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strings"

	"github.com/waiyan/bridge/internal/aws"
	"github.com/waiyan/bridge/internal/k8s"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

// Outcomes of a tool call, as the audit log names them.
const (
	outcomeOK                = "ok"
	outcomeUnknownTool       = "unknown_tool"
	outcomeInvalidArguments  = "invalid_arguments"
	outcomeContextRefused    = "context_unavailable"
	outcomeCancelled         = "cancelled"
	outcomeTimeout           = "timeout"
	outcomeUnauthorized      = "unauthorized"
	outcomeForbidden         = "forbidden"
	outcomeNotFound          = "not_found"
	outcomeUnreachable       = "unreachable"
	outcomeRefusedNotReading = "refused_not_read_only"
	outcomeFailed            = "failed"
)

// argumentError is a problem with the arguments of a call that the agent can
// fix. Its text is shown as it is.
type argumentError struct{ message string }

func (e *argumentError) Error() string { return e.message }

func argumentErrorf(format string, args ...any) error {
	return &argumentError{fmt.Sprintf(format, args...)}
}

const signInAgain = "The sign-in for this context has expired; sign in again in Bridge. " +
	"If Bridge has no AWS role mapped to this context, renew the credentials its kubeconfig entry uses instead."

// describeError turns the failure of a call into the outcome for the audit log
// and a text for the agent. The text tells what to do next where it can, and
// never quotes an error of the AWS SDK, the network or the kubeconfig loader,
// which may contain more than they should.
func describeError(err error) (outcome, text string) {
	var argument *argumentError
	var awsError interface{ ErrorCode() string }
	var status apierrors.APIStatus
	var netError net.Error
	var urlError *url.Error
	var certificate *tls.CertificateVerificationError

	switch {
	case errors.As(err, &argument):
		return outcomeInvalidArguments, argument.message
	case errors.Is(err, k8s.ErrUnknownContext):
		return outcomeContextRefused, "This context is not available here. Use list_contexts to see the ones that are."
	case errors.Is(err, k8s.ErrKubeconfig):
		return outcomeFailed, "Bridge could not read the kubeconfig. Check that ~/.kube/config exists, or that KUBECONFIG is set for this MCP server."
	case errors.Is(err, errNotReadOnly):
		return outcomeRefusedNotReading, "Bridge refused this request because it is not a plain read. Nothing was sent to the cluster."

	// Before the context errors, which a failed sign-in may wrap.
	case errors.Is(err, aws.ErrSignInRequired), apierrors.IsUnauthorized(err):
		return outcomeUnauthorized, signInAgain
	case errors.Is(err, context.Canceled):
		return outcomeCancelled, "The call was cancelled."
	case errors.Is(err, aws.ErrRenewalFailed):
		return outcomeFailed, "The AWS sign-in for this context could not be renewed just now. Try again in a moment."
	case errors.Is(err, context.DeadlineExceeded), apierrors.IsTimeout(err), apierrors.IsServerTimeout(err),
		errors.As(err, &netError) && netError.Timeout():
		return outcomeTimeout, "The cluster did not answer in time. Check the network or VPN connection, or ask for less, for example for one namespace."

	case errors.As(err, &status):
		// Written by the API server for its users, who may see it.
		message := redact(status.Status().Message)
		switch {
		case apierrors.IsForbidden(err):
			return outcomeForbidden, "The identity Bridge uses for this context is not allowed to do this: " + message
		case apierrors.IsNotFound(err):
			return outcomeNotFound, "Not found: " + message
		}
		return outcomeFailed, "The cluster answered with an error: " + message
	case errors.As(err, &awsError):
		return outcomeFailed, "AWS refused to give Bridge credentials for this context (" + redact(awsError.ErrorCode()) + "). Check the role mapped to it in Bridge."
	case errors.As(err, &urlError) && strings.Contains(err.Error(), "getting credentials"):
		return outcomeUnauthorized, "The command that the kubeconfig uses to sign in to this context failed. Its output is in the log of this MCP server. " +
			"The command must be on the PATH this server was started with."
	case errors.As(err, &certificate):
		return outcomeUnreachable, "The certificate of the cluster was not accepted. Check the cluster entry in the kubeconfig, or whether a proxy intercepts the connection."
	case errors.As(err, &urlError), errors.As(err, &netError):
		return outcomeUnreachable, "The cluster, or AWS to sign in to it, could not be reached. Check the network or VPN connection."
	case errors.Is(err, k8s.ErrClientNotReady):
		return outcomeFailed, "Bridge could not sign in to the cluster of this context. Open the context in the Bridge app to see why."
	}
	return outcomeFailed, "The request failed: " + redact(err.Error())
}

// credentialPatterns match credentials by their shape: bearer tokens, tokens for
// EKS, JSON web tokens, AWS access keys and the parameters of a signed URL.
var credentialPatterns = regexp.MustCompile(`(?i)bearer\s+\S+` +
	`|k8s-aws-v1\.[\w-]+` +
	`|eyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?` +
	`|\b(?:AKIA|ASIA)[A-Z0-9]{12,}` +
	`|X-Amz-(?:Signature|Credential|Security-Token)=[^&\s"]+`)

const maxErrorText = 1000

// redact makes the text of an error fit to be shown. No error is known to
// contain a credential; this is for those that nobody thought of.
func redact(text string) string {
	text = credentialPatterns.ReplaceAllString(text, "[redacted]")
	if len(text) > maxErrorText {
		text = strings.ToValidUTF8(text[:maxErrorText], "") + "..."
	}
	return text
}
