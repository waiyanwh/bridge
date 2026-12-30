package protection

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestProtectedByDefault(t *testing.T) {
	for name, want := range map[string]bool{
		"prod":           true,
		"production":     true,
		"PROD-eu":        true,
		"eks-Production": true,
		"shopprod1":      true,
		"arn:aws:eks:eu-west-1:000000000000:cluster/shop-prod": true,
		"prd":                 true,
		"shop-prd":            true,
		"shop_PRD_eu":         true,
		"prd.example.com":     true,
		"admin@prd":           true,
		"cluster/prd":         true,
		"product-catalog-dev": true, // deliberate, see ProtectedByDefault
		"nonprod":             true, // deliberate, too

		"":                 false,
		"staging":          false,
		"dev":              false,
		"shopprd":          false,
		"prd1":             false,
		"prdx-dev":         false,
		"éprd":             false, // a letter is no boundary, also outside ASCII
		"pro-d":            false,
		"docker-desktop":   false,
		"kind-kind":        false,
		"improvement-labs": false,
	} {
		if got := ProtectedByDefault(name); got != want {
			t.Errorf("ProtectedByDefault(%q) = %t, want %t", name, got, want)
		}
	}
}

func set(t *testing.T, store *Store, name string, protected *bool) State {
	t.Helper()
	state, err := store.SetProtected(name, protected)
	if err != nil {
		t.Fatalf("SetProtected(%q): %v", name, err)
	}
	return state
}

func TestOverridesRoundTrip(t *testing.T) {
	yes, no := true, false
	dir := filepath.Join(t.TempDir(), "bridge")
	store := NewStoreAt(dir)

	if state := store.State("shop-prod"); state != (State{Protected: true, By: SourceDefault}) || !state.Locked() {
		t.Errorf("default: got %+v", state)
	}
	if state := store.State("main"); state != (State{}) || state.Locked() {
		t.Errorf("default: got %+v", state)
	}

	if state := set(t, store, "main", &yes); state != (State{Protected: true, By: SourceUser}) {
		t.Errorf("protect: got %+v", state)
	}
	if state := set(t, store, "shop-prod", &no); state != (State{}) {
		t.Errorf("unprotect: got %+v", state)
	}

	info, err := os.Stat(filepath.Join(dir, fileName))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("file: %v, %v; want mode 0600", info, err)
	}
	if info, err := os.Stat(dir); err != nil || info.Mode().Perm() != 0o700 {
		t.Errorf("directory: %v, %v; want mode 0700", info, err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Errorf("temporary files were left behind: %v", entries)
	}

	// Another process, or this one after a restart.
	again := NewStoreAt(dir)
	if !again.Locked("main") || again.Locked("shop-prod") {
		t.Error("the decisions were not kept")
	}

	set(t, again, "main", nil)
	set(t, again, "shop-prod", nil)
	if store.Locked("main") || !store.Locked("shop-prod") {
		t.Error("clearing the decisions did not bring the default rule back")
	}
	if err := store.Snapshot().Err(); err != nil {
		t.Error(err)
	}
}

func TestDamagedFileProtectsEverything(t *testing.T) {
	for name, content := range map[string]string{
		"empty":         ``,
		"truncated":     `{"overrides": {"main": fal`,
		"null":          `null`,
		"no overrides":  `{}`,
		"misspelt key":  `{"override": {"main": true}}`,
		"null entry":    `{"overrides": {"shop-prod": null}}`,
		"wrong type":    `{"overrides": {"shop-prod": "false"}}`,
		"a list":        `[]`,
		"trailing data": `{"overrides": {"shop-prod": false}} {}`,
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, fileName)
			if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
			store := NewStoreAt(dir)

			if err := store.Snapshot().Err(); !errors.Is(err, ErrDamaged) {
				t.Errorf("Err() = %v, want ErrDamaged", err)
			}
			for _, contextName := range []string{"main", "shop-prod"} {
				if state := store.State(contextName); state != (State{Protected: true, By: SourceDefault}) {
					t.Errorf("%s: got %+v, want protected", contextName, state)
				}
			}

			// Writing would drop whatever the file was meant to say.
			no := false
			if _, err := store.SetProtected("main", &no); !errors.Is(err, ErrDamaged) {
				t.Errorf("SetProtected: %v, want ErrDamaged", err)
			}
			if after, _ := os.ReadFile(path); string(after) != content {
				t.Errorf("the damaged file was replaced with %q", after)
			}

			// The user is not shut out while the file is damaged.
			if _, err := store.Unlock("main", DefaultUnlock); err != nil || store.Locked("main") {
				t.Errorf("Unlock: %v", err)
			}
		})
	}
}

func TestUnreadableFileMeansDefaultsOnly(t *testing.T) {
	dir := t.TempDir()
	// Reading a directory fails, whatever user runs the test.
	if err := os.Mkdir(filepath.Join(dir, fileName), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, store := range map[string]*Store{"unreadable": NewStoreAt(dir), "no location": NewStoreAt("")} {
		if err := store.Snapshot().Err(); err == nil || errors.Is(err, ErrDamaged) {
			t.Errorf("%s: Err() = %v", name, err)
		}
		if store.Locked("main") || !store.Locked("shop-prod") {
			t.Errorf("%s: the default rule does not apply", name)
		}
		yes := true
		if _, err := store.SetProtected("main", &yes); err == nil {
			t.Errorf("%s: a decision that was not stored was reported as stored", name)
		}
	}
}

type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func TestUnlockExpires(t *testing.T) {
	dir := t.TempDir()
	start := time.Date(2030, 6, 1, 12, 0, 0, 0, time.UTC)
	c := &clock{now: start}
	store := newStore(fileIn(dir), c.Now)

	state, err := store.Unlock("shop-prod", 15*time.Minute)
	if err != nil || state.Locked() || !state.Protected || !state.UnlockedUntil.Equal(start.Add(15*time.Minute)) {
		t.Fatalf("Unlock: %+v, %v", state, err)
	}
	if !store.Locked("other-prod") {
		t.Error("another context was unlocked, too")
	}
	if !newStore(fileIn(dir), c.Now).Locked("shop-prod") {
		t.Error("the unlock survived a restart")
	}

	c.Advance(15*time.Minute - time.Second)
	if store.Locked("shop-prod") {
		t.Error("locked before the time was over")
	}
	c.Advance(time.Second)
	if state := store.State("shop-prod"); !state.Locked() || !state.UnlockedUntil.IsZero() {
		t.Errorf("not locked when the time was over: %+v", state)
	}
	c.Advance(-10 * time.Minute)
	if !store.Locked("shop-prod") {
		t.Error("setting the clock back brought an unlock back")
	}
}

func TestLockAndDecisionsEndAnUnlock(t *testing.T) {
	yes := true
	for name, end := range map[string]func(*Store) (State, error){
		"lock":    func(s *Store) (State, error) { return s.Lock("shop-prod") },
		"protect": func(s *Store) (State, error) { return s.SetProtected("shop-prod", &yes) },
		"default": func(s *Store) (State, error) { return s.SetProtected("shop-prod", nil) },
	} {
		store := NewStoreAt(t.TempDir())
		if _, err := store.Unlock("shop-prod", DefaultUnlock); err != nil {
			t.Fatal(err)
		}
		if state, err := end(store); err != nil || !state.Locked() {
			t.Errorf("%s: %+v, %v; want locked", name, state, err)
		}
	}
}

func TestRefusedRequests(t *testing.T) {
	store := NewStoreAt(t.TempDir())
	for _, duration := range []time.Duration{-time.Minute, 0, MinUnlock - 1, MaxUnlock + 1} {
		if _, err := store.Unlock("shop-prod", duration); !errors.Is(err, ErrUnlockDuration) {
			t.Errorf("Unlock for %s: %v", duration, err)
		}
	}
	if !store.Locked("shop-prod") {
		t.Error("a refused unlock unlocked the context")
	}
	for _, duration := range []time.Duration{MinUnlock, MaxUnlock} {
		if _, err := store.Unlock("shop-prod", duration); err != nil {
			t.Errorf("Unlock for %s: %v", duration, err)
		}
	}
	if _, err := store.Unlock("main", DefaultUnlock); !errors.Is(err, ErrNotProtected) {
		t.Errorf("Unlock of an unprotected context: %v", err)
	}
	_, unlockErr := store.Unlock("", DefaultUnlock)
	_, lockErr := store.Lock("")
	_, setErr := store.SetProtected("", nil)
	for _, err := range []error{unlockErr, lockErr, setErr} {
		if !errors.Is(err, ErrNoContext) {
			t.Errorf("no context name: %v", err)
		}
	}
}

func TestConcurrentUse(t *testing.T) {
	store := NewStoreAt(t.TempDir())
	names := []string{"a", "b", "c", "d", "e", "f", "g", "h"}
	var wg sync.WaitGroup
	for _, name := range names {
		wg.Add(1)
		go func() {
			defer wg.Done()
			yes := true
			for range 10 {
				if _, err := store.SetProtected(name, &yes); err != nil {
					t.Error(err)
				}
				store.Unlock(name, DefaultUnlock)
				store.Locked(name)
				store.Lock(name)
			}
		}()
	}
	wg.Wait()
	for _, name := range names {
		if !store.Locked(name) {
			t.Errorf("the decision about %q was lost", name)
		}
	}
}
