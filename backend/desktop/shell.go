package main

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// shell is what the native side offers the web application. A page served
// from the local server cannot use the window toolkit's JavaScript bridge, so
// the web application asks the server (POST /api/v1/system/...), and the
// server calls these.
type shell struct {
	app    *application.App
	window func() application.Window
	// appearance is told which theme the page shows.
	appearance func(dark, followsSystem bool)
}

// SetAppearance passes the page's theme on to the window.
func (s *shell) SetAppearance(dark, followsSystem bool) {
	if s.appearance != nil {
		s.appearance(dark, followsSystem)
	}
}

// OpenExternal opens a link in the user's browser. The webview itself must
// never navigate away from Bridge.
func (s *shell) OpenExternal(rawURL string) error {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return errors.New("only http and https links can be opened")
	}
	return s.app.Browser.OpenURL(parsed.String())
}

// SaveFile asks where to save and writes the file. saved is false when the
// user cancelled.
func (s *shell) SaveFile(suggestedName string, data []byte) (path string, saved bool, err error) {
	dialog := s.app.Dialog.SaveFile().
		SetFilename(safeFilename(suggestedName)).
		CanCreateDirectories(true)
	if window := s.window(); window != nil {
		dialog.AttachToWindow(window)
	}

	path, err = dialog.PromptForSingleSelection()
	if err != nil {
		return "", false, err
	}
	if path == "" {
		return "", false, nil
	}

	// Owner-only: the files Bridge saves include kubeconfigs with live tokens.
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return "", false, err
	}
	return path, true, nil
}

// safeFilename reduces a suggested name to a bare file name: no directories,
// no leading dots, nothing a save dialog would misread.
func safeFilename(name string) string {
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(`<>:"/|?*`, r) {
			return '-'
		}
		return r
	}, name)
	name = strings.TrimLeft(strings.TrimSpace(name), ".")
	if name == "" {
		return "bridge-export.txt"
	}
	return name
}
