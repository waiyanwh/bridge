// Bridge desktop runs the Bridge server and its web application inside a
// native window, so Bridge can be installed and started like any other app.
//
// It is a separate Go module on purpose: the window toolkit (Wails) needs a
// newer Go release, and cgo on macOS and Linux, and none of that should reach
// the plain `bridge` binary in the parent module.
package main

import (
	"context"
	"crypto/rand"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
	"io/fs"
	"log"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/waiyan/bridge/internal/server"
)

// The web application, copied from frontend/dist by the build (see the
// desktop targets in the Makefile).
//
//go:embed all:dist
var frontendFS embed.FS

// The window and taskbar icon on Windows and Linux. macOS takes its icon from
// the application bundle.
//
//go:embed build/appicon.png
var appIcon []byte

// Set at build time with -ldflags "-X main.version=... -X main.buildTime=...".
var (
	version   = "dev"
	buildTime = "unknown"
)

const (
	appName = "Bridge"
	appID   = "io.bridge.desktop"

	// The web application keeps its preferences (theme, last namespace per
	// cluster) in the webview's local storage, which belongs to an origin:
	// scheme, host and port. A fixed port keeps them between launches.
	preferredPort = 17654

	defaultWidth, defaultHeight = 1440, 900
	minWidth, minHeight         = 880, 560

	shutdownTimeout = 5 * time.Second
	captureDelay    = 150 * time.Millisecond
)

func main() {
	// A login shell runs this binary with printEnvFlag to hand over its
	// environment; see shellenv_unix.go.
	if len(os.Args) == 2 && os.Args[1] == printEnvFlag {
		printEnvironment(os.Stdout)
		return
	}

	var (
		window atomic.Pointer[application.WebviewWindow]
		state  = newStateStore(stateFilePath())

		// Closed once the server has started or failed to; srv, url and
		// startErr are only read after that.
		ready    = make(chan struct{})
		srv      *server.Server
		url      string
		startErr error
	)

	app := application.New(application.Options{
		Name:        appName,
		Description: "Local-first Kubernetes dashboard",
		Icon:        appIcon,
		Mac: application.MacOptions{
			// One window is the whole application.
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		Windows: application.WindowsOptions{
			// The default is a folder named after the executable, which
			// changes with every renamed download.
			WebviewUserDataPath: webviewDataPath(),
		},
		Linux: application.LinuxOptions{
			ProgramName:   "bridge-desktop",
			ApplicationID: appID,
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: appID,
			// Starting Bridge again brings the running window forward
			// instead of opening a second server on another port.
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				if w := window.Load(); w != nil {
					w.UnMinimise()
					w.Show()
					w.Focus()
				}
			},
		},
		OnShutdown: func() {
			state.flush()

			select {
			case <-ready:
			case <-time.After(shutdownTimeout):
				return
			}
			if srv == nil {
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
			defer cancel()
			// Closes log and exec streams and stops port forwards.
			if err := srv.Shutdown(ctx); err != nil {
				log.Printf("Bridge did not stop cleanly: %v", err)
			}
		},
	})
	// Past this point this is the only running instance: a second launch has
	// already handed over to the first one and exited inside application.New.

	if runtime.GOOS == "darwin" {
		app.Menu.SetApplicationMenu(macMenu())
	}

	// isDark is the theme the window is drawn in: the one chosen in Bridge
	// when there is one, the system's otherwise.
	isDark := func() bool {
		switch state.theme() {
		case "dark":
			return true
		case "light":
			return false
		}
		return app.Env.IsDarkMode()
	}

	bridge := &shell{
		app: app,
		window: func() application.Window {
			if w := window.Load(); w != nil {
				return w
			}
			return nil
		},
		appearance: func(dark, followsSystem bool) {
			theme := ""
			if !followsSystem {
				theme = "light"
				if dark {
					theme = "dark"
				}
			}
			state.setTheme(theme)
			if w := window.Load(); w != nil {
				w.SetBackgroundColour(pageBackground(dark))
			}
		},
	}

	// The server starts while the toolkit does, so neither waits for the other.
	go func() {
		defer close(ready)
		// An app started from Finder, the Dock or a launcher does not have
		// the environment a terminal has; see shellenv_unix.go.
		loadShellEnvironment()

		srv, url, startErr = startServer(bridge)
		if startErr != nil {
			log.Printf("Bridge could not start: %v", startErr)
		}
	}()

	// The window is created once the toolkit is up: only then are the
	// screens and the system appearance known.
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		<-ready

		// Read first: the saved state also says which theme to open in.
		saved := state.load()
		options := application.WebviewWindowOptions{
			Name:      "main",
			Title:     appName,
			MinWidth:  minWidth,
			MinHeight: minHeight,
			URL:       url,
			// Shown before the page has painted, and behind the title bar
			// on macOS.
			BackgroundColour: pageBackground(isDark()),
			Mac: application.MacWindow{
				// The title bar takes the window's background colour, so
				// it reads as part of the page instead of a grey strip.
				TitleBar: application.MacTitleBar{AppearsTransparent: true, HideTitle: true},
			},
			// Placed before it is shown, so it never jumps.
			Hidden: true,
		}
		wanted, minimum := size{defaultWidth, defaultHeight}, size{minWidth, minHeight}
		if startErr != nil {
			// There is no terminal to print to: say it in a small window.
			options.URL = ""
			options.HTML = startupErrorPage(startErr)
			wanted, minimum, saved = size{720, 480}, size{480, 320}, nil
			options.MinWidth, options.MinHeight = minimum.width, minimum.height
		}

		w := app.Window.NewWithOptions(options)

		placed := placeWindow(saved, workAreas(app), wanted, minimum)
		w.SetBounds(application.Rect{X: placed.bounds.x, Y: placed.bounds.y, Width: placed.bounds.width, Height: placed.bounds.height})
		if placed.maximised {
			w.Maximise()
		}
		w.Show()
		w.Focus()
		window.Store(w)

		if startErr == nil {
			trackWindow(w, state)
		}
	})

	// The page follows the system appearance unless a theme was chosen in
	// Bridge; keep what shows behind it and in the title bar in step.
	app.Event.OnApplicationEvent(events.Common.ThemeChanged, func(*application.ApplicationEvent) {
		if w := window.Load(); w != nil {
			w.SetBackgroundColour(pageBackground(isDark()))
		}
	})

	if err := app.Run(); err != nil {
		log.Fatalf("Bridge desktop stopped with an error: %v", err)
	}
}

// startServer starts Bridge on a loopback port and returns the URL that signs
// the window in. Bridge can read secrets and open shells with the user's
// cluster permissions, so even on loopback every request needs the session
// token: other local users and web pages in a browser do not have it.
func startServer(desktop server.DesktopIntegration) (*server.Server, string, error) {
	dist, err := fs.Sub(frontendFS, "dist")
	if err != nil {
		return nil, "", fmt.Errorf("the web application is missing from this build: %w", err)
	}
	frontend, err := shellFrontend(dist, runtime.GOOS)
	if err != nil {
		return nil, "", fmt.Errorf("the web application in this build is incomplete: %w", err)
	}

	token, err := newToken()
	if err != nil {
		return nil, "", fmt.Errorf("cannot create a session token: %w", err)
	}

	srv, err := server.New(server.Options{
		Host:      server.DefaultHost,
		Frontend:  frontend,
		AuthToken: token,
		Version:   version,
		BuildTime: buildTime,
		Desktop:   desktop,
	})
	if err != nil {
		return nil, "", err
	}

	listener, err := listenLoopback()
	if err != nil {
		return nil, "", err
	}

	go func() {
		if err := srv.Serve(listener); err != nil {
			log.Printf("Bridge server stopped: %v", err)
		}
	}()

	return srv, "http://" + listener.Addr().String() + "/auth?token=" + token, nil
}

// listenLoopback prefers the fixed port and falls back to any free one. The
// fallback loses the saved preferences for that run, never the ability to start.
func listenLoopback() (net.Listener, error) {
	listener, err := net.Listen("tcp", net.JoinHostPort(server.DefaultHost, strconv.Itoa(preferredPort)))
	if err == nil {
		return listener, nil
	}
	log.Printf("Port %d is in use (%v); using a free port. Interface preferences are kept per port.", preferredPort, err)

	listener, err = net.Listen("tcp", net.JoinHostPort(server.DefaultHost, "0"))
	if err != nil {
		return nil, fmt.Errorf("cannot listen on %s: %w", server.DefaultHost, err)
	}
	return listener, nil
}

func newToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

// webviewDataPath is where the Windows webview keeps cookies and local
// storage: %LOCALAPPDATA%\Bridge\WebView2. Empty leaves the toolkit's default.
// The other platforms pick a stable location from the application's identifier.
func webviewDataPath() string {
	if runtime.GOOS != "windows" {
		return ""
	}
	base, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(base, appName, "WebView2")
}

// macMenu is the standard macOS menu bar. Without an Edit menu, copy and
// paste shortcuts do nothing in a webview. Wails' own default menu is not
// used because its Help item loads a website into the window.
func macMenu() *application.Menu {
	menu := application.NewMenu()
	menu.AddRole(application.AppMenu)
	menu.AddRole(application.FileMenu)
	menu.AddRole(application.EditMenu)
	menu.AddRole(application.ViewMenu)
	menu.AddRole(application.WindowMenu)
	return menu
}

// pageBackground is the page background of each theme (--background in
// frontend/src/index.css, repeated in frontend/index.html).
func pageBackground(dark bool) application.RGBA {
	if dark {
		return application.NewRGB(13, 16, 23)
	}
	return application.NewRGB(249, 250, 251)
}

// workAreas lists the usable area of every screen, the primary one first.
func workAreas(app *application.App) []rect {
	var areas []rect
	for _, screen := range app.Screen.GetAll() {
		if screen == nil {
			continue
		}
		area := rect{screen.WorkArea.X, screen.WorkArea.Y, screen.WorkArea.Width, screen.WorkArea.Height}
		if screen.IsPrimary {
			areas = append([]rect{area}, areas...)
		} else {
			areas = append(areas, area)
		}
	}
	return areas
}

// trackWindow remembers where the user put the window. Moving or resizing a
// window raises an event per frame; the window is read once they pause.
func trackWindow(w *application.WebviewWindow, state *stateStore) {
	var scheduled atomic.Bool
	capture := func(*application.WindowEvent) {
		if !scheduled.CompareAndSwap(false, true) {
			return
		}
		time.AfterFunc(captureDelay, func() {
			scheduled.Store(false)
			if w.IsMinimised() || w.IsFullscreen() {
				return
			}
			bounds := w.Bounds()
			state.record(rect{bounds.X, bounds.Y, bounds.Width, bounds.Height}, w.IsMaximised())
		})
	}
	for _, event := range []events.WindowEventType{
		events.Common.WindowDidMove,
		events.Common.WindowDidResize,
		events.Common.WindowMaximise,
		events.Common.WindowUnMaximise,
		events.Common.WindowUnFullscreen,
	} {
		w.OnWindowEvent(event, capture)
	}
}

// startupErrorPage explains why Bridge could not start. The usual cause is a
// missing or unreadable kubeconfig.
func startupErrorPage(err error) string {
	hint := "Check that your kubeconfig exists and is readable, then open Bridge again."
	var missing *fs.PathError
	if errors.As(err, &missing) {
		hint = "Bridge looked for a kubeconfig at " + missing.Path + ". Create one, or set KUBECONFIG in your shell profile, then open Bridge again."
	}
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bridge</title><style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;background:Canvas;color:CanvasText}
main{max-width:34rem;padding:2rem}
h1{font-size:1.125rem;margin:0 0 .5rem}
p{margin:0 0 1rem;opacity:.85}
pre{margin:0;padding:.75rem 1rem;border:1px solid color-mix(in srgb,CanvasText 20%,transparent);border-radius:.5rem;font:12.5px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;-webkit-user-select:text}
</style></head><body><main><h1>Bridge couldn't start</h1><p>` + html.EscapeString(hint) + `</p><pre>` + html.EscapeString(err.Error()) + `</pre></main></body></html>`
}
