// Package filelock is a lock between processes: a file that exists while
// somebody holds it. It needs nothing but exclusive file creation, so it works
// the same on macOS, Linux and Windows.
//
// It serves short critical sections that are merely wasteful or unfortunate to
// run twice. A lock whose holder died is taken over after a while, and two
// processes could, in a very small window, both believe they did so: what the
// lock protects must stay correct (not just efficient) if that happens.
package filelock

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"runtime"
	"time"
)

// ErrHeld is wrapped by the error of an Acquire that ran out of time because
// somebody else holds the lock.
var ErrHeld = errors.New("the lock is held by another process")

const (
	minPoll = 10 * time.Millisecond
	maxPoll = 200 * time.Millisecond
)

// owner is the content of a lock file. It is for people who find one, and tells
// a lock from the one that replaced it. It must never hold anything secret.
type owner struct {
	PID   int       `json:"pid"`
	Time  time.Time `json:"time"`
	Nonce string    `json:"nonce"`
}

// Acquire creates the lock file at path, waiting until ctx ends for whoever
// holds it. The directory must exist. A lock older than staleAfter is taken
// over: its holder is gone, or should be. Nobody may hold a lock that long.
//
// release removes the lock, unless somebody has taken it over meanwhile.
func Acquire(ctx context.Context, path string, staleAfter time.Duration) (release func(), err error) {
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	id := hex.EncodeToString(nonce)
	content, err := json.Marshal(owner{PID: os.Getpid(), Time: time.Now().UTC(), Nonce: id})
	if err != nil {
		return nil, err
	}

	for wait := minPoll; ; wait = min(2*wait, maxPoll) {
		err := create(path, content)
		if err == nil {
			return func() { remove(path, content) }, nil
		}
		if !isContention(err) {
			return nil, err
		}
		if clearStale(path, path+".stale-"+id, staleAfter) {
			continue
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("%w: %w", ErrHeld, ctx.Err())
		case <-time.After(wait):
		}
	}
}

func create(path string, content []byte) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(content)
	if err := errors.Join(err, file.Close()); err != nil {
		_ = os.Remove(path)
		return err
	}
	return nil
}

// isContention reports whether creating the file failed because it is there.
// Windows answers "access denied" for a file that is just being deleted.
func isContention(err error) bool {
	return errors.Is(err, fs.ErrExist) || runtime.GOOS == "windows" && errors.Is(err, fs.ErrPermission)
}

// clearStale removes the lock at path if it is stale, and reports whether it is
// worth trying to create it at once. aside is a name of the caller's own.
func clearStale(path, aside string, staleAfter time.Duration) bool {
	// Read before looking at the age. The other way round, a new lock could be
	// mistaken for the old one it replaced in between.
	content, err := os.ReadFile(path)
	if err != nil {
		return errors.Is(err, fs.ErrNotExist)
	}
	info, err := os.Stat(path)
	if err != nil {
		return errors.Is(err, fs.ErrNotExist)
	}
	// A time far in the future means that the clock was set back.
	if age := time.Since(info.ModTime()); age <= staleAfter && age >= -staleAfter {
		return false
	}

	// Renaming tells which file was removed, which deleting does not: another
	// process may have taken over the stale lock a moment ago.
	if err := os.Rename(path, aside); err != nil {
		return errors.Is(err, fs.ErrNotExist)
	}
	moved, err := os.ReadFile(aside)
	movedInfo, statErr := os.Stat(aside)
	if err == nil && statErr == nil && (!bytes.Equal(moved, content) || !movedInfo.ModTime().Equal(info.ModTime())) {
		// It was a live lock: put it back, unless there is a new one already.
		_ = os.Link(aside, path)
	}
	_ = os.Remove(aside)
	return true
}

// remove deletes the lock at path if it is still the one with this content.
func remove(path string, content []byte) {
	for attempt := 0; ; attempt++ {
		current, err := os.ReadFile(path)
		if err == nil && !bytes.Equal(current, content) || errors.Is(err, fs.ErrNotExist) {
			return
		}
		if err == nil {
			err = os.Remove(path)
		}
		// Windows refuses to delete a file somebody is reading just now.
		if err == nil || attempt == 10 {
			return
		}
		time.Sleep(minPoll)
	}
}
