package streams

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestCancelAllCancelsEveryStreamOnceWithReason(t *testing.T) {
	r := NewRegistry()

	var mu sync.Mutex
	reasons := map[int][]string{}
	for i := 0; i < 3; i++ {
		i := i
		r.Register(func(reason string) {
			mu.Lock()
			reasons[i] = append(reasons[i], reason)
			mu.Unlock()
		})
	}

	if got := r.Len(); got != 3 {
		t.Fatalf("Len = %d, want 3", got)
	}
	if got := r.CancelAll(ReasonContextSwitched); got != 3 {
		t.Fatalf("CancelAll = %d, want 3", got)
	}
	// A second CancelAll must not cancel the same streams again.
	if got := r.CancelAll(ReasonShutdown); got != 0 {
		t.Fatalf("second CancelAll = %d, want 0", got)
	}

	for i := 0; i < 3; i++ {
		if len(reasons[i]) != 1 || reasons[i][0] != ReasonContextSwitched {
			t.Fatalf("stream %d got reasons %v, want exactly [%q]", i, reasons[i], ReasonContextSwitched)
		}
	}

	// Cancelled streams stay registered until they report that they stopped.
	if got := r.Len(); got != 3 {
		t.Fatalf("Len after CancelAll = %d, want 3", got)
	}
}

func TestUnregisterRemovesStreamAndIsIdempotent(t *testing.T) {
	r := NewRegistry()

	var cancelled int32
	unregisterA := r.Register(func(string) { atomic.AddInt32(&cancelled, 1) })
	unregisterB := r.Register(func(string) { atomic.AddInt32(&cancelled, 10) })

	unregisterA()
	unregisterA()
	if got := r.Len(); got != 1 {
		t.Fatalf("Len = %d, want 1", got)
	}

	if got := r.CancelAll("x"); got != 1 {
		t.Fatalf("CancelAll = %d, want 1", got)
	}
	if got := atomic.LoadInt32(&cancelled); got != 10 {
		t.Fatalf("cancelled = %d, want only the remaining stream (10)", got)
	}

	unregisterB()
	if got := r.Len(); got != 0 {
		t.Fatalf("Len = %d, want 0", got)
	}
}

func TestStreamRegisteredAfterCancelAllIsNotCancelled(t *testing.T) {
	r := NewRegistry()
	r.Register(func(string) {})
	r.CancelAll("first")

	var cancelled int32
	r.Register(func(string) { atomic.AddInt32(&cancelled, 1) })
	if got := atomic.LoadInt32(&cancelled); got != 0 {
		t.Fatal("a stream registered after CancelAll was cancelled retroactively")
	}
	if got := r.CancelAll("second"); got != 1 {
		t.Fatalf("CancelAll = %d, want 1 (only the new stream)", got)
	}
	if got := atomic.LoadInt32(&cancelled); got != 1 {
		t.Fatalf("cancelled = %d, want 1", got)
	}
}

func TestCancelCallbackMayUnregister(t *testing.T) {
	r := NewRegistry()

	var unregister func()
	unregister = r.Register(func(string) { unregister() })

	done := make(chan struct{})
	go func() {
		r.CancelAll("x")
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("CancelAll deadlocked when a callback unregistered its stream")
	}
	if got := r.Len(); got != 0 {
		t.Fatalf("Len = %d, want 0", got)
	}
}

func TestWait(t *testing.T) {
	r := NewRegistry()
	if err := r.Wait(context.Background()); err != nil {
		t.Fatalf("Wait on an empty registry: %v", err)
	}

	unregister := r.Register(func(string) {})

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if err := r.Wait(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Wait = %v, want context.DeadlineExceeded while a stream is registered", err)
	}

	go func() {
		time.Sleep(20 * time.Millisecond)
		unregister()
	}()
	ctx2, cancel2 := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel2()
	if err := r.Wait(ctx2); err != nil {
		t.Fatalf("Wait = %v, want nil once the stream unregistered", err)
	}
}

// Run with -race.
func TestConcurrentUse(t *testing.T) {
	r := NewRegistry()

	var cancelled int64
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 200; i++ {
				unregister := r.Register(func(string) { atomic.AddInt64(&cancelled, 1) })
				r.Len()
				if i%3 == 0 {
					r.CancelAll("x")
				}
				unregister()
			}
		}()
	}
	wg.Wait()

	if got := r.Len(); got != 0 {
		t.Fatalf("Len = %d, want 0", got)
	}
	if atomic.LoadInt64(&cancelled) == 0 {
		t.Fatal("no stream was ever cancelled")
	}
}
