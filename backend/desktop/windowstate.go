package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type rect struct{ x, y, width, height int }

type size struct{ width, height int }

// windowState is where the user left the window. Bounds are the window's
// normal (not maximised) position, in the toolkit's device-independent pixels.
type windowState struct {
	X         int  `json:"x"`
	Y         int  `json:"y"`
	Width     int  `json:"width"`
	Height    int  `json:"height"`
	Maximised bool `json:"maximised"`
	// Theme is "dark" or "light" when a theme was chosen in Bridge, empty
	// when the page follows the system. It lets the window open in the
	// right colour before the page has loaded.
	Theme string `json:"theme,omitempty"`
}

type placement struct {
	bounds    rect
	maximised bool
}

const (
	// A window counts as reachable when at least this much of its top edge,
	// where the title bar is, lies on a screen.
	reachableWidth  = 120
	reachableHeight = 40

	// The first window leaves some desktop visible around it.
	firstLaunchMargin = 48
)

// placeWindow decides where the window opens: where the user left it when
// that is still on a connected screen, otherwise centred on the primary one.
// workAreas lists the usable area of each screen, primary first.
func placeWindow(saved *windowState, workAreas []rect, fallback, minimum size) placement {
	if len(workAreas) == 0 {
		// No screen information: let the size stand and the origin be zero.
		return placement{bounds: rect{0, 0, fallback.width, fallback.height}}
	}

	if saved != nil && saved.Width >= minimum.width && saved.Height >= minimum.height {
		bounds := rect{saved.X, saved.Y, saved.Width, saved.Height}
		for _, area := range workAreas {
			if titleBarReachable(bounds, area) {
				return placement{bounds: bounds, maximised: saved.Maximised}
			}
		}
		// The screen it was on is gone: keep the size, bring it back.
		return placement{bounds: centre(size{saved.Width, saved.Height}, workAreas[0], 0, minimum), maximised: saved.Maximised}
	}

	return placement{bounds: centre(fallback, workAreas[0], firstLaunchMargin, minimum)}
}

// titleBarReachable reports whether enough of the window's top strip is on
// the screen for the user to grab it.
func titleBarReachable(window, area rect) bool {
	left := max(window.x, area.x)
	right := min(window.x+window.width, area.x+area.width)
	top := max(window.y, area.y)
	bottom := min(window.y+reachableHeight, area.y+area.height)
	return right-left >= reachableWidth && bottom-top >= reachableHeight
}

// centre fits a window of the wanted size into area, margin away from its
// edges where the area allows, and centres it.
func centre(wanted size, area rect, margin int, minimum size) rect {
	width := min(wanted.width, max(area.width-2*margin, minimum.width))
	height := min(wanted.height, max(area.height-2*margin, minimum.height))
	width = min(width, area.width)
	height = min(height, area.height)
	return rect{
		x:      area.x + (area.width-width)/2,
		y:      area.y + (area.height-height)/2,
		width:  width,
		height: height,
	}
}

// stateFilePath is where the window state is kept, beside Bridge's other
// local state. Empty when there is no home directory, which turns saving off.
func stateFilePath() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".bridge", "desktop", "window.json")
}

const saveDelay = 500 * time.Millisecond

// stateStore keeps the window state in memory and writes it shortly after it
// stops changing, so dragging a window does not write a file per pixel.
type stateStore struct {
	path string

	mu      sync.Mutex
	current windowState
	valid   bool
	dirty   bool
	timer   *time.Timer
}

func newStateStore(path string) *stateStore {
	return &stateStore{path: path}
}

// load reads the saved state. nil means there is none worth using.
func (s *stateStore) load() *windowState {
	if s.path == "" {
		return nil
	}
	data, err := os.ReadFile(s.path)
	if err != nil {
		return nil
	}
	var state windowState
	if err := json.Unmarshal(data, &state); err != nil || state.Width <= 0 || state.Height <= 0 {
		return nil
	}

	s.mu.Lock()
	s.current, s.valid = state, true
	s.mu.Unlock()
	return &state
}

// record notes the window's current bounds. While the window is maximised its
// bounds are the screen's, so only the flag changes and the normal bounds stay.
func (s *stateStore) record(bounds rect, maximised bool) {
	if bounds.width <= 0 || bounds.height <= 0 {
		// A window that is being torn down reports nothing useful.
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	next := s.current
	next.Maximised = maximised
	if !maximised || !s.valid {
		next.X, next.Y, next.Width, next.Height = bounds.x, bounds.y, bounds.width, bounds.height
	}
	if s.valid && next == s.current {
		return
	}
	s.current, s.valid, s.dirty = next, true, true

	if s.timer != nil {
		s.timer.Stop()
	}
	s.timer = time.AfterFunc(saveDelay, s.flush)
}

// setTheme notes the theme chosen in Bridge; empty means it follows the system.
func (s *stateStore) setTheme(theme string) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.current.Theme == theme {
		return
	}
	s.current.Theme = theme
	if !s.valid {
		// No bounds yet: the theme is written with the first of them.
		return
	}
	s.dirty = true
	if s.timer != nil {
		s.timer.Stop()
	}
	s.timer = time.AfterFunc(saveDelay, s.flush)
}

// theme returns the theme chosen in Bridge, or "" when it follows the system.
func (s *stateStore) theme() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.current.Theme
}

// flush writes pending changes now.
func (s *stateStore) flush() {
	s.mu.Lock()
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	if !s.dirty || !s.valid || s.path == "" {
		s.mu.Unlock()
		return
	}
	state := s.current
	s.dirty = false
	s.mu.Unlock()

	if err := writeState(s.path, state); err != nil {
		log.Printf("Could not save the window position: %v", err)
	}
}

func writeState(path string, state windowState) error {
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	// Written beside the target and renamed, so a crash never leaves half a file.
	temporary, err := os.CreateTemp(filepath.Dir(path), ".window-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())

	if _, err := temporary.Write(data); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	return os.Rename(temporary.Name(), path)
}
