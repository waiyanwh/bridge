package server

import (
	"bytes"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/api/handlers"
)

// contentTypes are set explicitly instead of being looked up in the operating
// system's MIME table, which can be wrong (Windows often maps .js to
// text/plain). With "X-Content-Type-Options: nosniff" a wrong type stops the
// browser from running the application at all.
var contentTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".json":        "application/json",
	".map":         "application/json",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".gif":         "image/gif",
	".webp":        "image/webp",
	".avif":        "image/avif",
	".ico":         "image/x-icon",
	".woff":        "font/woff",
	".woff2":       "font/woff2",
	".ttf":         "font/ttf",
	".otf":         "font/otf",
	".txt":         "text/plain; charset=utf-8",
	".xml":         "application/xml",
	".wasm":        "application/wasm",
	".webmanifest": "application/manifest+json",
}

func notFound(c *gin.Context, message string) {
	c.JSON(http.StatusNotFound, handlers.ErrorResponse{
		Error:   handlers.CodeNotFound,
		Message: message,
	})
}

func isAPIPath(p string) bool {
	return p == "/api" || p == "/ws" || strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/ws/")
}

// frontendHandler serves everything that is not a registered route:
//
//   - unknown paths under /api/ and /ws/ get a JSON 404, never the application;
//   - a file that exists in the frontend is served as is;
//   - any other path without a file extension is a client-side route and gets
//     index.html, so reloading a page of the application works;
//   - a path with a file extension and no such file is a 404, so a missing
//     script or image is not answered with HTML.
func frontendHandler(frontend fs.FS) gin.HandlerFunc {
	return func(c *gin.Context) {
		requestPath := c.Request.URL.Path

		if isAPIPath(requestPath) {
			notFound(c, "No such API endpoint.")
			return
		}
		if frontend == nil {
			notFound(c, "This Bridge server has no web interface; only the API is available.")
			return
		}
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			notFound(c, "Not found.")
			return
		}

		name := strings.TrimPrefix(path.Clean("/"+requestPath), "/")
		if name == "" {
			name = "index.html"
		}

		if isHidden(name) {
			// Files such as .DS_Store are not part of the application even
			// when they ended up in the build output.
			notFound(c, "File not found.")
			return
		}
		if !isFile(frontend, name) {
			if path.Ext(name) != "" {
				notFound(c, "File not found.")
				return
			}
			name = "index.html"
		}

		serveFile(c, frontend, name)
	}
}

// isHidden reports whether any element of the slash-separated name starts
// with a dot.
func isHidden(name string) bool {
	for _, element := range strings.Split(name, "/") {
		if strings.HasPrefix(element, ".") {
			return true
		}
	}
	return false
}

func isFile(frontend fs.FS, name string) bool {
	if !fs.ValidPath(name) {
		return false
	}
	info, err := fs.Stat(frontend, name)
	return err == nil && info.Mode().IsRegular()
}

func serveFile(c *gin.Context, frontend fs.FS, name string) {
	file, err := frontend.Open(name)
	if err != nil {
		notFound(c, "File not found.")
		return
	}
	defer file.Close()

	content, ok := file.(io.ReadSeeker)
	if !ok {
		data, err := io.ReadAll(file)
		if err != nil {
			notFound(c, "File not found.")
			return
		}
		content = bytes.NewReader(data)
	}

	header := c.Writer.Header()
	if contentType, ok := contentTypes[strings.ToLower(path.Ext(name))]; ok {
		header.Set("Content-Type", contentType)
	}
	if strings.HasPrefix(name, "assets/") {
		// Build output with a content hash in the file name.
		header.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		// index.html and other unhashed files must be revalidated, or a
		// browser keeps running an old build after Bridge is upgraded.
		header.Set("Cache-Control", "no-cache")
	}

	http.ServeContent(c.Writer, c.Request, name, time.Time{}, content)
}
