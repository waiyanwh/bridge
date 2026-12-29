package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

type fakeDesktop struct {
	opened     []string
	appearance []string
}

func (f *fakeDesktop) OpenExternal(url string) error {
	f.opened = append(f.opened, url)
	return nil
}

func (f *fakeDesktop) SaveFile(string, []byte) (string, bool, error) {
	return "", false, nil
}

func (f *fakeDesktop) SetAppearance(dark, followsSystem bool) {
	theme := "light"
	if dark {
		theme = "dark"
	}
	if followsSystem {
		theme += " (system)"
	}
	f.appearance = append(f.appearance, theme)
}

func systemRouter(desktop DesktopIntegration) *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	handler := NewSystemHandler(SystemOptions{Version: "v1.2.3", BuildTime: "now", Desktop: desktop})
	router.GET("/system/info", handler.GetInfo)
	router.POST("/system/open-external", handler.OpenExternal)
	router.POST("/system/appearance", handler.SetAppearance)
	return router
}

func post(router *gin.Engine, path, body string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(recorder, request)
	return recorder
}

func TestSystemInfoReportsTheDesktopShell(t *testing.T) {
	for name, tt := range map[string]struct {
		desktop DesktopIntegration
		want    string
	}{
		"server":  {desktop: nil, want: `"desktop":false`},
		"desktop": {desktop: &fakeDesktop{}, want: `"desktop":true`},
	} {
		t.Run(name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			systemRouter(tt.desktop).ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/system/info", nil))
			if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), tt.want) {
				t.Fatalf("got %d %s, want 200 with %s", recorder.Code, recorder.Body, tt.want)
			}
		})
	}
}

func TestDesktopEndpointsNeedTheDesktopShell(t *testing.T) {
	router := systemRouter(nil)
	for _, path := range []string{"/system/open-external", "/system/appearance"} {
		recorder := post(router, path, `{"url":"https://example.com","theme":"dark"}`)
		if recorder.Code != http.StatusNotFound || !strings.Contains(recorder.Body.String(), CodeNotAvailable) {
			t.Errorf("%s: got %d %s, want 404 %s", path, recorder.Code, recorder.Body, CodeNotAvailable)
		}
	}
}

func TestOpenExternalOnlyAcceptsWebLinks(t *testing.T) {
	desktop := &fakeDesktop{}
	router := systemRouter(desktop)

	for _, url := range []string{
		"file:///etc/passwd",
		"javascript:alert(1)",
		"slack://open",
		"https://user:secret@example.com/",
		"//example.com",
		"example.com",
		" https://example.com",
		"",
	} {
		recorder := post(router, "/system/open-external", `{"url":"`+url+`"}`)
		if recorder.Code != http.StatusBadRequest {
			t.Errorf("%q: got %d, want 400", url, recorder.Code)
		}
	}
	if len(desktop.opened) != 0 {
		t.Fatalf("rejected URLs reached the shell: %v", desktop.opened)
	}

	recorder := post(router, "/system/open-external", `{"url":"https://example.com/docs?page=2"}`)
	if recorder.Code != http.StatusOK || len(desktop.opened) != 1 || desktop.opened[0] != "https://example.com/docs?page=2" {
		t.Fatalf("got %d, opened %v", recorder.Code, desktop.opened)
	}
}

func TestSetAppearance(t *testing.T) {
	desktop := &fakeDesktop{}
	router := systemRouter(desktop)

	for _, body := range []string{`{"theme":"sepia"}`, `{}`, `{"theme":""}`, `not json`} {
		if recorder := post(router, "/system/appearance", body); recorder.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d, want 400", body, recorder.Code)
		}
	}
	if len(desktop.appearance) != 0 {
		t.Fatalf("invalid requests reached the shell: %v", desktop.appearance)
	}

	post(router, "/system/appearance", `{"theme":"dark","followsSystem":true}`)
	post(router, "/system/appearance", `{"theme":"light"}`)
	want := []string{"dark (system)", "light"}
	if len(desktop.appearance) != 2 || desktop.appearance[0] != want[0] || desktop.appearance[1] != want[1] {
		t.Fatalf("shell saw %v, want %v", desktop.appearance, want)
	}
}
