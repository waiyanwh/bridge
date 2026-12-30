// Package protection decides which Kubernetes contexts are protected against
// changes, and for how long a protected one is unlocked.
//
// A context is protected when its name looks like production (see
// ProtectedByDefault), unless the user decided otherwise for that context.
// The user's decisions are kept in a small file in Bridge's own directory; an
// unlock is kept in memory only, so a restart locks everything again.
//
// This is a guard against mistakes: a click, a script or a tool that meant
// another cluster. It is not a security boundary. Whoever can use this machine
// can unlock a context, edit the file, or use the same credentials with kubectl.
package protection

import (
	"errors"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	// DefaultUnlock is how long an unlock lasts when no duration is given.
	DefaultUnlock = 15 * time.Minute
	// MinUnlock and MaxUnlock bound the duration of an unlock.
	MinUnlock = time.Minute
	MaxUnlock = time.Hour
)

var (
	// ErrUnlockDuration reports an unlock duration outside the allowed range.
	ErrUnlockDuration = errors.New("a context can be unlocked for 1 to 60 minutes")
	// ErrNotProtected reports an unlock of a context that is not protected.
	ErrNotProtected = errors.New("the context is not protected, so there is nothing to unlock")
	// ErrNoContext reports an operation that does not name a context.
	ErrNoContext = errors.New("the context name is required")
)

// Source says who decided that a context is protected.
type Source string

const (
	// SourceDefault: the default rule, or the settings file is damaged.
	SourceDefault Source = "default"
	// SourceUser: the user protected the context.
	SourceUser Source = "user"
)

// State is the protection of one context at one moment.
type State struct {
	Protected bool
	// By is empty when the context is not protected.
	By Source
	// UnlockedUntil is the end of the current unlock, or zero when there is none.
	UnlockedUntil time.Time
}

// Locked reports whether changes to the context are refused.
func (s State) Locked() bool {
	return s.Protected && s.UnlockedUntil.IsZero()
}

// ProtectedByDefault is the rule for contexts the user has not decided about.
// A name is protected when it contains "prod", or "prd" as a whole word between
// characters that are not letters or digits, both in any case.
//
// "prod" matches inside words on purpose. That also protects names such as
// "product-catalog-dev" and "nonprod", which costs the user one switch in the
// settings; a narrower rule would miss names such as "shopprod1", which could
// cost them a change in production.
func ProtectedByDefault(contextName string) bool {
	name := strings.ToLower(contextName)
	if strings.Contains(name, "prod") {
		return true
	}
	words := strings.FieldsFunc(name, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	for _, word := range words {
		if word == "prd" {
			return true
		}
	}
	return false
}

// Store answers which contexts are protected and unlocked. It is safe for
// concurrent use. Create it with NewStore or NewStoreAt.
type Store struct {
	file overridesFile
	now  func() time.Time

	// mu guards unlocked, and serializes changes to the file.
	mu       sync.Mutex
	unlocked map[string]time.Time
}

// NewStore returns the store that keeps its file in ~/.bridge.
func NewStore() *Store {
	return newStore(defaultFile(), time.Now)
}

// NewStoreAt returns a store that keeps its file in the directory basePath.
func NewStoreAt(basePath string) *Store {
	return newStore(fileIn(basePath), time.Now)
}

func newStore(file overridesFile, now func() time.Time) *Store {
	return &Store{file: file, now: now, unlocked: make(map[string]time.Time)}
}

// Snapshot is the user's decisions as they were read at one moment, so that a
// list of contexts is answered from a single read of the file.
type Snapshot struct {
	store     *Store
	overrides map[string]bool
	err       error
}

// Snapshot reads the user's decisions. The file is read every time: another
// Bridge process (the desktop app next to the command line) may have changed it.
func (s *Store) Snapshot() Snapshot {
	overrides, err := s.file.read()
	return Snapshot{store: s, overrides: overrides, err: err}
}

// Err is the reason the user's decisions could not be used, or nil. When the
// file is damaged (ErrDamaged) every context counts as protected; when it could
// not be read at all, only the default rule applies.
func (n Snapshot) Err() error {
	return n.err
}

// State returns the protection of one context.
func (n Snapshot) State(contextName string) State {
	state := State{}
	override, decided := n.overrides[contextName]
	switch {
	case errors.Is(n.err, ErrDamaged):
		state = State{Protected: true, By: SourceDefault}
	case decided && override:
		state = State{Protected: true, By: SourceUser}
	case !decided && ProtectedByDefault(contextName):
		state = State{Protected: true, By: SourceDefault}
	}
	if state.Protected {
		state.UnlockedUntil = n.store.unlockedUntil(contextName)
	}
	return state
}

// State returns the current protection of one context.
func (s *Store) State(contextName string) State {
	return s.Snapshot().State(contextName)
}

// Locked reports whether changes to the context are refused right now.
func (s *Store) Locked(contextName string) bool {
	return s.State(contextName).Locked()
}

// SetProtected records the user's decision about a context: protected, not
// protected, or nil to go back to the default rule. It ends an unlock of the
// context, so that a context that was just protected is locked.
//
// It fails without changing anything when the existing file cannot be used,
// because replacing it would drop the decisions about every other context.
func (s *Store) SetProtected(contextName string, protected *bool) (State, error) {
	if contextName == "" {
		return State{}, ErrNoContext
	}
	s.mu.Lock()
	err := s.file.update(func(overrides map[string]bool) {
		if protected == nil {
			delete(overrides, contextName)
		} else {
			overrides[contextName] = *protected
		}
	})
	if err == nil {
		delete(s.unlocked, contextName)
	}
	s.mu.Unlock()
	if err != nil {
		return State{}, err
	}
	return s.State(contextName), nil
}

// Unlock allows changes to a protected context for a limited time, counted
// from now. A later unlock replaces an earlier one.
func (s *Store) Unlock(contextName string, duration time.Duration) (State, error) {
	if contextName == "" {
		return State{}, ErrNoContext
	}
	if duration < MinUnlock || duration > MaxUnlock {
		return State{}, ErrUnlockDuration
	}
	if !s.State(contextName).Protected {
		return State{}, ErrNotProtected
	}
	s.mu.Lock()
	s.unlocked[contextName] = s.now().Add(duration)
	s.mu.Unlock()
	return s.State(contextName), nil
}

// Lock ends an unlock. Locking a context that is not unlocked does nothing.
func (s *Store) Lock(contextName string) (State, error) {
	if contextName == "" {
		return State{}, ErrNoContext
	}
	s.mu.Lock()
	delete(s.unlocked, contextName)
	s.mu.Unlock()
	return s.State(contextName), nil
}

// unlockedUntil returns the end of the context's unlock, or zero when there is
// none or it is over.
func (s *Store) unlockedUntil(contextName string) time.Time {
	s.mu.Lock()
	defer s.mu.Unlock()
	until, ok := s.unlocked[contextName]
	if !ok {
		return time.Time{}
	}
	now := s.now()
	// time.Time compares on the monotonic clock, which stands still while the
	// computer sleeps. The wall clock does not, but it can be set back. The
	// unlock is over as soon as either of them says so.
	if !now.Before(until) || !now.Round(0).Before(until.Round(0)) {
		delete(s.unlocked, contextName)
		return time.Time{}
	}
	return until
}
