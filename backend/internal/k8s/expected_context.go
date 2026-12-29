package k8s

import (
	"context"
	"errors"
	"fmt"
)

// ErrContextChanged reports that the active context is not the one an
// operation was started for, so no client was handed out. Match it with
// errors.Is; the error itself is a *ContextChangedError.
var ErrContextChanged = errors.New("the active Kubernetes context changed")

// ContextChangedError is an ErrContextChanged that names both contexts.
type ContextChangedError struct {
	// Expected is the context the operation was started for.
	Expected string
	// Current is the context that is active instead.
	Current string
}

func (e *ContextChangedError) Error() string {
	return fmt.Sprintf("the active Kubernetes context changed from %q to %q", e.Expected, e.Current)
}

func (e *ContextChangedError) Unwrap() error {
	return ErrContextChanged
}

type expectedContextKey struct{}

// WithExpectedContext pins ctx to a Kubernetes context. Every client lookup
// that receives the returned ctx fails with ErrContextChanged unless the
// connection it is about to hand out belongs to that context.
//
// The HTTP context guard uses it, so that checking which context a request was
// made for and using the client cannot disagree: a lookup can take long (it
// may wait for a new token) and the active context can change meanwhile.
func WithExpectedContext(ctx context.Context, contextName string) context.Context {
	return context.WithValue(ctx, expectedContextKey{}, contextName)
}

// ExpectedContext returns the context set by WithExpectedContext.
func ExpectedContext(ctx context.Context) (contextName string, ok bool) {
	contextName, ok = ctx.Value(expectedContextKey{}).(string)
	return contextName, ok && contextName != ""
}
