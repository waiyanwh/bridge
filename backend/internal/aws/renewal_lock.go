package aws

import (
	"context"
	"path/filepath"
	"time"

	"github.com/waiyan/bridge/internal/filelock"
)

// More than one Bridge process may use ~/.bridge at a time: the app, and an MCP
// server for every agent. Each would renew an expiring sign-in, and when AWS
// replaces the refresh token on use, the process that comes second would present
// a used one and lose the sign-in for all of them. So a renewal also takes a
// lock file next to the token; `renewals` settles it within a process.

// renewalLockStaleAfter is well above accessTokenRenewTimeout, so only the lock
// of a process that was killed gets this old.
const renewalLockStaleAfter = 30 * time.Second

// renewalLockWait is how long a renewal waits for the one of another process. A
// renewal takes a second or so. Tests replace it.
var renewalLockWait = 10 * time.Second

func (s *Storage) renewalLockPath(startUrl string) string {
	return filepath.Join(s.tokensDir(), hashStartUrl(startUrl)+".lock")
}

// renewExclusively renews the token of startUrl while no other process does.
// ctx only carries values: the waits have limits of their own.
func (c *SSOClient) renewExclusively(ctx context.Context, startUrl string) (*TokenResult, error) {
	release, err := c.storage.lockRenewal(ctx, startUrl)
	if err != nil {
		// The holder may have finished just now, and an access token that has
		// not expired yet is good enough.
		stored, readErr := c.storedToken(startUrl)
		if readErr != nil {
			return nil, readErr
		}
		if token, err, decided := stored.withoutRenewal(time.Now()); decided {
			return token, err
		}
		if stored.usable(time.Now()) {
			return stored, nil
		}
		return nil, newRenewalError(&renewalLockError{err})
	}
	defer release()

	ctx, cancel := context.WithTimeout(ctx, accessTokenRenewTimeout)
	defer cancel()
	// Reads the token again first, and is done if another process renewed it.
	return c.renewStoredToken(ctx, startUrl)
}

func (s *Storage) lockRenewal(ctx context.Context, startUrl string) (release func(), err error) {
	if s.baseErr != nil {
		return nil, s.baseErr
	}
	if err := s.ensureDir(s.tokensDir()); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, renewalLockWait)
	defer cancel()
	return filelock.Acquire(ctx, s.renewalLockPath(startUrl), renewalLockStaleAfter)
}

// renewalLockError says that a renewal was not attempted.
type renewalLockError struct{ cause error }

func (e *renewalLockError) Error() string { return "the sign-in is locked: " + e.cause.Error() }
func (e *renewalLockError) Unwrap() error { return e.cause }

// WaitForRenewals waits until no renewal is running in this process, or ctx
// ends. A process that exits during a renewal loses the new refresh token, and
// with it the sign-in.
func WaitForRenewals(ctx context.Context) {
	renewals.Lock()
	running := make([]*renewal, 0, len(renewals.running))
	for _, r := range renewals.running {
		running = append(running, r)
	}
	renewals.Unlock()

	for _, r := range running {
		select {
		case <-r.done:
		case <-ctx.Done():
			return
		}
	}
}

// Dir returns the directory Bridge stores its files in and makes sure that it
// exists and only the user can enter it.
func (s *Storage) Dir() (string, error) {
	if s.baseErr != nil {
		return "", s.baseErr
	}
	return s.basePath, s.ensureDir(s.basePath)
}
