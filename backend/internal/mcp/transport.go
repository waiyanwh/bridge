package mcp

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
)

// errNotReadOnly is wrapped by the error for a request readOnlyTransport refused.
var errNotReadOnly = errors.New("refused by Bridge: this connection is read-only")

// connectingSubresources open a channel into a pod, or forward the request to
// it. The API server accepts them as GET requests too, so that the method alone
// does not tell a read.
var connectingSubresources = []string{"exec", "attach", "portforward", "proxy"}

// readOnlyTransport is the last line of defence under every connection of the
// server: whatever the code above it does, a request that could change the
// cluster, reach into a workload, or fetch the value of one Secret never leaves
// the process.
//
// There are no exceptions. Some reads of the Kubernetes API are POST requests
// (SelfSubjectAccessReview, SelfSubjectRulesReview), but no tool needs them. One
// that does must be allowed here by its exact path.
type readOnlyTransport struct {
	next http.RoundTripper
}

// ReadOnlyTransport wraps a transport, see readOnlyTransport.
func ReadOnlyTransport(next http.RoundTripper) http.RoundTripper {
	return readOnlyTransport{next}
}

func (t readOnlyTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if reason := refusal(request); reason != "" {
		if request.Body != nil {
			_ = request.Body.Close() // as RoundTripper requires
		}
		return nil, fmt.Errorf("%w (%s)", errNotReadOnly, reason)
	}
	return t.next.RoundTrip(request)
}

// refusal says why a request may not be sent, "" when it may.
func refusal(request *http.Request) string {
	// An empty method means GET.
	if m := request.Method; m != "" && m != http.MethodGet && m != http.MethodHead {
		return m + " request"
	}
	if request.Header.Get("Upgrade") != "" {
		return "connection upgrade"
	}

	// Path is decoded, so an escaped name cannot hide a segment.
	segments := strings.FieldsFunc(request.URL.Path, func(r rune) bool { return r == '/' })
	for i, segment := range segments {
		switch segment {
		case "pods", "services", "nodes":
			if i+2 < len(segments) && slices.Contains(connectingSubresources, segments[i+2]) {
				return segments[i+2] + " request"
			}
		case "namespaces":
			// .../namespaces/<namespace>/secrets/<name>
			if i+3 < len(segments) && segments[i+2] == "secrets" {
				return "request for a Secret"
			}
		}
	}
	return ""
}
