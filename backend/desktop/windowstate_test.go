package main

import (
	"os"
	"path/filepath"
	"testing"
)

var (
	laptop   = rect{0, 25, 1470, 890}
	external = rect{1470, 0, 2560, 1415}
	fallback = size{1440, 900}
	minimum  = size{880, 560}
)

func TestPlaceWindowFirstLaunchFitsTheScreen(t *testing.T) {
	got := placeWindow(nil, []rect{laptop}, fallback, minimum)

	want := rect{48, 73, 1374, 794}
	if got.bounds != want || got.maximised {
		t.Fatalf("placement = %+v, want %+v not maximised", got, want)
	}
}

func TestPlaceWindowFirstLaunchOnALargeScreenUsesTheDefaultSize(t *testing.T) {
	got := placeWindow(nil, []rect{{0, 0, 2560, 1415}}, fallback, minimum)

	want := rect{560, 257, 1440, 900}
	if got.bounds != want {
		t.Fatalf("bounds = %+v, want %+v", got.bounds, want)
	}
}

func TestPlaceWindowNeverExceedsASmallScreen(t *testing.T) {
	small := rect{0, 0, 800, 500}
	got := placeWindow(nil, []rect{small}, fallback, minimum)

	if got.bounds != small {
		t.Fatalf("bounds = %+v, want the whole work area %+v", got.bounds, small)
	}
}

func TestPlaceWindowRestoresWhereTheUserLeftIt(t *testing.T) {
	saved := &windowState{X: 1600, Y: 120, Width: 1800, Height: 1100, Maximised: true}
	got := placeWindow(saved, []rect{laptop, external}, fallback, minimum)

	if got.bounds != (rect{1600, 120, 1800, 1100}) || !got.maximised {
		t.Fatalf("placement = %+v, want the saved bounds, maximised", got)
	}
}

func TestPlaceWindowComesBackWhenItsScreenIsGone(t *testing.T) {
	saved := &windowState{X: 1600, Y: 120, Width: 1200, Height: 800}
	got := placeWindow(saved, []rect{laptop}, fallback, minimum)

	want := rect{135, 70, 1200, 800}
	if got.bounds != want {
		t.Fatalf("bounds = %+v, want %+v (same size, centred on the remaining screen)", got.bounds, want)
	}
}

func TestPlaceWindowComesBackWhenOnlyASliverIsVisible(t *testing.T) {
	// 60 pixels of the title bar on screen is not enough to grab.
	saved := &windowState{X: 1410, Y: 100, Width: 1200, Height: 800}
	got := placeWindow(saved, []rect{laptop}, fallback, minimum)

	if got.bounds.x != 135 {
		t.Fatalf("bounds = %+v, want the window centred", got.bounds)
	}
}

func TestPlaceWindowKeepsAWindowThatHangsOffTheBottom(t *testing.T) {
	// The title bar is reachable, so the user can move it; leave it alone.
	saved := &windowState{X: 100, Y: 700, Width: 1200, Height: 800}
	got := placeWindow(saved, []rect{laptop}, fallback, minimum)

	if got.bounds != (rect{100, 700, 1200, 800}) {
		t.Fatalf("bounds = %+v, want the saved bounds", got.bounds)
	}
}

func TestPlaceWindowIgnoresAStateSmallerThanTheMinimum(t *testing.T) {
	saved := &windowState{X: 10, Y: 40, Width: 300, Height: 200}
	got := placeWindow(saved, []rect{laptop}, fallback, minimum)

	if got.bounds != (rect{48, 73, 1374, 794}) {
		t.Fatalf("bounds = %+v, want the first-launch placement", got.bounds)
	}
}

func TestPlaceWindowWithoutScreens(t *testing.T) {
	got := placeWindow(nil, nil, fallback, minimum)

	if got.bounds != (rect{0, 0, 1440, 900}) {
		t.Fatalf("bounds = %+v, want the default size", got.bounds)
	}
}

func TestStateStoreRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "desktop", "window.json")

	store := newStateStore(path)
	if store.load() != nil {
		t.Fatal("load returned a state before one was saved")
	}
	store.record(rect{40, 60, 1280, 820}, false)
	store.flush()

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode&0o077 != 0 {
		t.Errorf("the state file is readable by others: %v", mode)
	}

	loaded := newStateStore(path).load()
	if loaded == nil || *loaded != (windowState{X: 40, Y: 60, Width: 1280, Height: 820}) {
		t.Fatalf("loaded %+v", loaded)
	}
}

func TestStateStoreKeepsNormalBoundsWhileMaximised(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	store := newStateStore(path)

	store.record(rect{40, 60, 1280, 820}, false)
	// Maximised: the window reports the screen's bounds.
	store.record(rect{0, 25, 1470, 890}, true)
	store.flush()

	loaded := newStateStore(path).load()
	if loaded == nil || *loaded != (windowState{X: 40, Y: 60, Width: 1280, Height: 820, Maximised: true}) {
		t.Fatalf("loaded %+v, want the normal bounds with the maximised flag", loaded)
	}
}

func TestStateStoreIgnoresAWindowBeingClosed(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	store := newStateStore(path)

	store.record(rect{40, 60, 1280, 820}, false)
	store.record(rect{}, false)
	store.flush()

	loaded := newStateStore(path).load()
	if loaded == nil || loaded.Width != 1280 {
		t.Fatalf("loaded %+v, want the last real bounds", loaded)
	}
}

func TestStateStoreIgnoresACorruptFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if state := newStateStore(path).load(); state != nil {
		t.Fatalf("load returned %+v for a corrupt file", state)
	}
}

func TestStateStoreWithoutAPathDoesNothing(t *testing.T) {
	store := newStateStore("")
	store.record(rect{40, 60, 1280, 820}, false)
	store.flush()
	if store.load() != nil {
		t.Fatal("load returned a state without a file")
	}
}

func TestStateStoreRemembersAChosenTheme(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	store := newStateStore(path)

	// Chosen before the window reported any bounds: kept, written with them.
	store.setTheme("light")
	store.flush()
	if _, err := os.Stat(path); err == nil {
		t.Fatal("a state without bounds was written")
	}
	store.record(rect{40, 60, 1280, 820}, false)
	store.flush()

	reopened := newStateStore(path)
	if loaded := reopened.load(); loaded == nil || loaded.Theme != "light" || loaded.Width != 1280 {
		t.Fatalf("loaded %+v, want the bounds with the light theme", loaded)
	}
	if got := reopened.theme(); got != "light" {
		t.Fatalf("theme() = %q, want light", got)
	}

	// Back to following the system: the choice is forgotten, the bounds stay.
	reopened.setTheme("")
	reopened.flush()
	if loaded := newStateStore(path).load(); loaded == nil || loaded.Theme != "" || loaded.Width != 1280 {
		t.Fatalf("loaded %+v, want the bounds without a theme", loaded)
	}
}
