// Package streams tracks long-lived connections (pod log streams, aggregated
// log streams and exec sessions) so they can be closed when the Kubernetes
// context they belong to stops being the active one, or when the server shuts
// down.
package streams

import (
	"context"
	"sync"
	"time"
)

// Reasons passed to CancelAll. They are sent to the client as the WebSocket
// close reason, so keep them short.
const (
	ReasonContextSwitched = "context switched"
	ReasonShutdown        = "server shutting down"
)

// CancelFunc stops one stream. reason says why, in a few words.
type CancelFunc func(reason string)

type entry struct {
	cancel    CancelFunc
	cancelled bool
}

// Registry is a concurrency-safe set of active streams.
type Registry struct {
	mu      sync.Mutex
	next    uint64
	entries map[uint64]*entry
}

// NewRegistry creates an empty registry.
func NewRegistry() *Registry {
	return &Registry{entries: make(map[uint64]*entry)}
}

// Register adds a stream. cancel is called at most once, by the first
// CancelAll that runs while the stream is registered; it must not block.
//
// The returned function removes the stream and must be called when the stream
// ends. It is safe to call more than once and from any goroutine.
func (r *Registry) Register(cancel CancelFunc) (unregister func()) {
	r.mu.Lock()
	r.next++
	id := r.next
	r.entries[id] = &entry{cancel: cancel}
	r.mu.Unlock()

	return func() {
		r.mu.Lock()
		delete(r.entries, id)
		r.mu.Unlock()
	}
}

// CancelAll cancels every registered stream that has not been cancelled yet
// and returns how many it cancelled. Streams stay registered (and counted by
// Len) until they unregister themselves, which they do once they have actually
// stopped.
func (r *Registry) CancelAll(reason string) int {
	r.mu.Lock()
	pending := make([]CancelFunc, 0, len(r.entries))
	for _, e := range r.entries {
		if e.cancelled {
			continue
		}
		e.cancelled = true
		pending = append(pending, e.cancel)
	}
	r.mu.Unlock()

	// Run the callbacks without the lock so a callback may unregister.
	for _, cancel := range pending {
		cancel(reason)
	}
	return len(pending)
}

// Len returns the number of streams that are still registered.
func (r *Registry) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.entries)
}

// Wait blocks until no stream is registered or ctx is done, whichever comes
// first. It returns ctx.Err() in the second case.
func (r *Registry) Wait(ctx context.Context) error {
	ticker := time.NewTicker(5 * time.Millisecond)
	defer ticker.Stop()
	for {
		if r.Len() == 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}
