package filelock

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const stale = time.Minute

func within(t *testing.T, d time.Duration) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), d)
	t.Cleanup(cancel)
	return ctx
}

func entries(t *testing.T, dir string) (names []string) {
	t.Helper()
	list, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range list {
		names = append(names, entry.Name())
	}
	return names
}

func TestOneHolderAtATime(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.lock")
	var holders, peak atomic.Int32
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			release, err := Acquire(within(t, 20*time.Second), path, stale)
			if err != nil {
				t.Error(err)
				return
			}
			if n := holders.Add(1); n > 1 {
				peak.Store(n)
			}
			time.Sleep(time.Millisecond)
			holders.Add(-1)
			release()
		}()
	}
	wg.Wait()
	if peak.Load() != 0 {
		t.Errorf("%d holders at the same time", peak.Load())
	}
	if left := entries(t, filepath.Dir(path)); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
}

func TestGivesUpWhenHeld(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.lock")
	release, err := Acquire(context.Background(), path, stale)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Acquire(within(t, 50*time.Millisecond), path, stale); !errors.Is(err, ErrHeld) || !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v", err)
	}
	release()
	if _, err := Acquire(within(t, time.Second), path, stale); err != nil {
		t.Errorf("after the release: %v", err)
	}
}

func TestStaleLockIsTakenOverByOne(t *testing.T) {
	for name, modTime := range map[string]time.Time{
		"old":               time.Now().Add(-2 * stale),
		"clock turned back": time.Now().Add(2 * stale),
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "x.lock")
			releaseOld, err := Acquire(context.Background(), path, stale)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Chtimes(path, modTime, modTime); err != nil {
				t.Fatal(err)
			}
			release, err := Acquire(within(t, time.Second), path, stale)
			if err != nil {
				t.Fatal(err)
			}
			// The old holder comes back to life and must not remove the new lock.
			releaseOld()
			if _, err := Acquire(within(t, 50*time.Millisecond), path, stale); !errors.Is(err, ErrHeld) {
				t.Errorf("the lock was lost: %v", err)
			}
			release()
			if left := entries(t, filepath.Dir(path)); len(left) != 0 {
				t.Errorf("left behind: %v", left)
			}
		})
	}
}

func TestLockFileContent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.lock")
	release, err := Acquire(context.Background(), path, stale)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil || len(fields) != 3 || int(fields["pid"].(float64)) != os.Getpid() || fields["time"] == "" || len(fields["nonce"].(string)) != 32 {
		t.Errorf("content = %s, %v", raw, err)
	}
	if info, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, %v", info.Mode(), err)
	}
}

func TestUnusableDirectoryFailsAtOnce(t *testing.T) {
	start := time.Now()
	_, err := Acquire(within(t, 10*time.Second), filepath.Join(t.TempDir(), "missing", "x.lock"), stale)
	if err == nil || errors.Is(err, ErrHeld) || time.Since(start) > 5*time.Second || !strings.Contains(err.Error(), "missing") {
		t.Errorf("err = %v after %v", err, time.Since(start))
	}
}
