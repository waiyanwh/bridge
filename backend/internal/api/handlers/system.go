package handlers

import (
	"net/http"
	"net/url"
	"path"
	"runtime"
	"strings"

	"github.com/gin-gonic/gin"
)

// MaxSaveFileBodyBytes is the largest request body SaveFile accepts.
const MaxSaveFileBodyBytes = 5 << 20

// maxExternalURLLength bounds the URL handed to the desktop shell.
const maxExternalURLLength = 8192

// CodeNotAvailable is returned by the endpoints that only exist when Bridge
// runs inside its desktop shell.
const CodeNotAvailable = "NOT_AVAILABLE"

// DesktopIntegration is what the desktop shell offers the web application.
// It is nil when Bridge runs as a plain local server.
type DesktopIntegration interface {
	// OpenExternal opens an http/https URL in the user's default browser.
	OpenExternal(url string) error
	// SaveFile shows a native "save as" dialog and writes data. saved=false means the user cancelled.
	SaveFile(suggestedName string, data []byte) (path string, saved bool, err error)
	// SetAppearance tells the shell which theme the page shows, so the
	// window around it (title bar, background while loading) can match.
	// followsSystem is true when the page simply follows the system setting.
	SetAppearance(dark, followsSystem bool)
}

// SystemOptions describes the running Bridge process to the system endpoints.
type SystemOptions struct {
	Version   string
	BuildTime string
	Desktop   DesktopIntegration
}

// SystemHandler serves information about Bridge itself and the endpoints that
// reach into the desktop shell.
type SystemHandler struct {
	opts SystemOptions
}

// NewSystemHandler creates a new SystemHandler
func NewSystemHandler(opts SystemOptions) *SystemHandler {
	return &SystemHandler{opts: opts}
}

// SystemInfo is the response of GET /api/v1/system/info
type SystemInfo struct {
	Version   string `json:"version"`
	BuildTime string `json:"buildTime"`
	Desktop   bool   `json:"desktop"`
	Platform  string `json:"platform"`
	Arch      string `json:"arch"`
}

// OpenExternalRequest is the body of POST /api/v1/system/open-external
type OpenExternalRequest struct {
	URL string `json:"url"`
}

// SaveFileRequest is the body of POST /api/v1/system/save-file
type SaveFileRequest struct {
	Filename string `json:"filename"`
	Content  string `json:"content"`
}

// AppearanceRequest is the body of POST /api/v1/system/appearance
type AppearanceRequest struct {
	// Theme is the theme the page shows now: "dark" or "light".
	Theme string `json:"theme"`
	// FollowsSystem is true when that theme comes from the system setting
	// and not from a choice made in Bridge.
	FollowsSystem bool `json:"followsSystem"`
}

// SaveFileResponse is the response of POST /api/v1/system/save-file
type SaveFileResponse struct {
	Saved bool   `json:"saved"`
	Path  string `json:"path,omitempty"`
}

// GetInfo handles GET /api/v1/system/info
func (h *SystemHandler) GetInfo(c *gin.Context) {
	c.JSON(http.StatusOK, SystemInfo{
		Version:   h.opts.Version,
		BuildTime: h.opts.BuildTime,
		Desktop:   h.opts.Desktop != nil,
		Platform:  runtime.GOOS,
		Arch:      runtime.GOARCH,
	})
}

// requireDesktop answers 404 and returns false when Bridge does not run
// inside its desktop shell.
func (h *SystemHandler) requireDesktop(c *gin.Context) bool {
	if h.opts.Desktop != nil {
		return true
	}
	c.JSON(http.StatusNotFound, ErrorResponse{
		Error:   CodeNotAvailable,
		Message: "This action is only available in the Bridge desktop app.",
	})
	return false
}

// externalURL validates a URL that is about to be handed to the operating
// system. Only absolute http and https URLs with a host and without embedded
// credentials are accepted, so a page can never make the shell open a local
// file or another application's URL scheme. The normalised URL is returned.
func externalURL(raw string) (string, bool) {
	if raw == "" || len(raw) > maxExternalURLLength || strings.TrimSpace(raw) != raw {
		return "", false
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	if u.Opaque != "" || u.Hostname() == "" || u.User != nil {
		return "", false
	}
	return u.String(), true
}

// OpenExternal handles POST /api/v1/system/open-external
func (h *SystemHandler) OpenExternal(c *gin.Context) {
	if !h.requireDesktop(c) {
		return
	}

	var req OpenExternalRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		if respondBodyTooLarge(c, err) {
			return
		}
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}

	target, ok := externalURL(req.URL)
	if !ok {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_URL",
			Message: "Only absolute http and https URLs can be opened.",
		})
		return
	}

	if err := h.opts.Desktop.OpenExternal(target); err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "OPEN_FAILED",
			Message: "Could not open the link: " + err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// SetAppearance handles POST /api/v1/system/appearance
func (h *SystemHandler) SetAppearance(c *gin.Context) {
	if !h.requireDesktop(c) {
		return
	}

	var req AppearanceRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		if respondBodyTooLarge(c, err) {
			return
		}
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}
	if req.Theme != "dark" && req.Theme != "light" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_THEME",
			Message: `theme must be "dark" or "light"`,
		})
		return
	}

	h.opts.Desktop.SetAppearance(req.Theme == "dark", req.FollowsSystem)
	c.JSON(http.StatusOK, gin.H{"success": true})
}

// saveFileName reduces a client-supplied file name to a bare name that is safe
// to suggest in a save dialog: no directories in either separator style, no
// control characters, and not empty, "." or "..".
func saveFileName(name string) (string, bool) {
	base := path.Base(strings.ReplaceAll(name, `\`, "/"))
	base = strings.TrimSpace(base)
	if base == "" || base == "." || base == ".." || base == "/" {
		return "", false
	}
	for _, r := range base {
		if r < 0x20 || r == 0x7f {
			return "", false
		}
	}
	return base, true
}

// SaveFile handles POST /api/v1/system/save-file
// The file content is never logged.
func (h *SystemHandler) SaveFile(c *gin.Context) {
	if !h.requireDesktop(c) {
		return
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxSaveFileBodyBytes)

	var req SaveFileRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		if respondBodyTooLarge(c, err) {
			return
		}
		// Not err.Error(): a JSON syntax error can quote part of the content.
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "The request body is not valid JSON.",
		})
		return
	}

	name, ok := saveFileName(req.Filename)
	if !ok {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_FILENAME",
			Message: "A file name without a directory is required.",
		})
		return
	}

	savedPath, saved, err := h.opts.Desktop.SaveFile(name, []byte(req.Content))
	if err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "SAVE_FAILED",
			Message: "Could not save the file: " + err.Error(),
		})
		return
	}
	if !saved {
		savedPath = ""
	}

	c.JSON(http.StatusOK, SaveFileResponse{
		Saved: saved,
		Path:  savedPath,
	})
}
