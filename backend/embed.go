package main

import (
	"embed"
	"io/fs"
)

// The built web application. The build copies frontend/dist to backend/dist
// before compiling (see the Makefile); backend/dev.sh creates a placeholder.
//
// "all:" matters: without it, files in dist/assets whose names start with "_"
// or "." are silently left out, and bundlers do emit chunks with such names
// (for example _commonjsHelpers-<hash>.js).
//
// The desktop app (backend/desktop, a module of its own) embeds its own copy.
//
//go:embed all:dist
var frontendFS embed.FS

// frontendAssets returns the web application with index.html at its root.
func frontendAssets() (fs.FS, error) {
	return fs.Sub(frontendFS, "dist")
}
