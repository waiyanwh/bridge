package aws

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
)

// ErrDeviceAuthorizationNotFound is returned for the ID of a device
// authorization that does not exist, was used already, or has expired.
var ErrDeviceAuthorizationNotFound = errors.New("this AWS sign-in is no longer active, please start it again")

const (
	// maxPendingAuthorizations bounds how many started sign-ins are remembered.
	maxPendingAuthorizations = 32
	// maxPendingAuthorizationAge bounds how long, whatever lifetime AWS gives.
	maxPendingAuthorizationAge = 15 * time.Minute
)

// pendingAuthorization is everything needed to exchange an approved device
// authorization for a token. It never leaves the process, except that the client
// registration is stored with the token once there is one.
type pendingAuthorization struct {
	deviceCode      string
	clientId        string
	clientSecret    string
	clientExpiresAt time.Time // zero when AWS did not say
	startUrl        string
	region          string
	expiresAt       time.Time
}

// pendingAuthorizations holds the started sign-ins that nobody waits for yet,
// by a random ID. Entries leave when the wait begins, when they expire, or
// when too many newer ones arrive.
type pendingAuthorizations struct {
	mu      sync.Mutex
	entries map[string]pendingAuthorization
	now     func() time.Time
}

func newPendingAuthorizations() *pendingAuthorizations {
	return &pendingAuthorizations{entries: map[string]pendingAuthorization{}, now: time.Now}
}

// add remembers auth for at most lifetime and returns its ID.
func (p *pendingAuthorizations) add(auth pendingAuthorization, lifetime time.Duration) (string, error) {
	random := make([]byte, 16)
	if _, err := rand.Read(random); err != nil {
		return "", fmt.Errorf("failed to create a sign-in ID: %w", err)
	}
	id := hex.EncodeToString(random)

	if lifetime <= 0 || lifetime > maxPendingAuthorizationAge {
		lifetime = maxPendingAuthorizationAge
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	p.removeExpired()
	if len(p.entries) >= maxPendingAuthorizations {
		oldest := ""
		for other, entry := range p.entries {
			if oldest == "" || entry.expiresAt.Before(p.entries[oldest].expiresAt) {
				oldest = other
			}
		}
		delete(p.entries, oldest)
	}
	auth.expiresAt = p.now().Add(lifetime)
	p.entries[id] = auth
	return id, nil
}

// take returns the authorization with this ID and forgets it.
func (p *pendingAuthorizations) take(id string) (pendingAuthorization, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.removeExpired()
	auth, ok := p.entries[id]
	delete(p.entries, id)
	return auth, ok
}

func (p *pendingAuthorizations) removeExpired() {
	now := p.now()
	for id, entry := range p.entries {
		if !now.Before(entry.expiresAt) {
			delete(p.entries, id)
		}
	}
}
