package middleware

import (
	"crypto/tls"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func init() {
	gin.SetMode(gin.TestMode)
}

// newTestEngine returns an engine with the given middleware and a catch-all
// handler that records whether it ran.
func newTestEngine(handlerRan *bool, mw ...gin.HandlerFunc) *gin.Engine {
	engine := gin.New()
	engine.Use(mw...)
	ok := func(c *gin.Context) {
		if handlerRan != nil {
			*handlerRan = true
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
	}
	engine.Any("/api/v1/*path", ok)
	engine.Any("/health", ok)
	engine.NoRoute(ok)
	return engine
}

type testRequest struct {
	method  string
	target  string
	host    string
	headers map[string]string
	tls     bool
	body    string
}

func (tr testRequest) build() *http.Request {
	method := tr.method
	if method == "" {
		method = http.MethodGet
	}
	target := tr.target
	if target == "" {
		target = "/api/v1/pods"
	}
	var req *http.Request
	if tr.body != "" {
		req = httptest.NewRequest(method, target, strings.NewReader(tr.body))
	} else {
		req = httptest.NewRequest(method, target, nil)
	}
	if tr.host != "" {
		req.Host = tr.host
	} else {
		req.Host = "127.0.0.1:8080"
	}
	for k, v := range tr.headers {
		req.Header.Set(k, v)
	}
	if tr.tls {
		req.TLS = &tls.ConnectionState{}
	}
	return req
}

func websocketHeaders(extra map[string]string) map[string]string {
	h := map[string]string{
		"Connection":            "Upgrade",
		"Upgrade":               "websocket",
		"Sec-WebSocket-Version": "13",
		"Sec-WebSocket-Key":     "dGhlIHNhbXBsZSBub25jZQ==",
	}
	for k, v := range extra {
		h[k] = v
	}
	return h
}

func errorCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		return ""
	}
	code, _ := body["error"].(string)
	if code != "" {
		if msg, _ := body["message"].(string); msg == "" {
			t.Errorf("error response %q has no message", code)
		}
	}
	return code
}

func TestSecurityHeaders(t *testing.T) {
	engine := newTestEngine(nil, SecurityHeaders(), HostValidation(NewHostPolicy("127.0.0.1", nil)))

	for _, tr := range []testRequest{
		{target: "/api/v1/pods"},
		{target: "/index.html"},
		{target: "/health"},
		{target: "/api/v1/pods", host: "evil.example"}, // rejected responses carry them too
	} {
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, tr.build())

		want := map[string]string{
			"X-Content-Type-Options":     "nosniff",
			"X-Frame-Options":            "DENY",
			"Referrer-Policy":            "no-referrer",
			"Cross-Origin-Opener-Policy": "same-origin",
		}
		for name, value := range want {
			if got := rec.Header().Get(name); got != value {
				t.Errorf("%s (host %q): %s = %q, want %q", tr.target, tr.host, name, got, value)
			}
		}
		if got := rec.Header().Get("Content-Security-Policy"); got != "" {
			t.Errorf("unexpected Content-Security-Policy %q", got)
		}
		for name := range rec.Header() {
			if strings.HasPrefix(strings.ToLower(name), "access-control-") {
				t.Errorf("unexpected CORS header %s", name)
			}
		}
	}
}

func TestHostValidation(t *testing.T) {
	tests := []struct {
		name         string
		bind         string
		allowedHosts []string
		host         string
		want         bool
	}{
		// Loopback bind
		{name: "loopback: localhost with port", bind: "127.0.0.1", host: "localhost:8080", want: true},
		{name: "loopback: localhost without port", bind: "127.0.0.1", host: "localhost", want: true},
		{name: "loopback: upper case", bind: "127.0.0.1", host: "LocalHost:8080", want: true},
		{name: "loopback: trailing dot", bind: "127.0.0.1", host: "localhost.:8080", want: true},
		{name: "loopback: 127.0.0.1 any port", bind: "127.0.0.1", host: "127.0.0.1:53124", want: true},
		{name: "loopback: ipv6 with port", bind: "127.0.0.1", host: "[::1]:8080", want: true},
		{name: "loopback: ipv6 without port", bind: "127.0.0.1", host: "[::1]", want: true},
		{name: "loopback: default bind", bind: "", host: "127.0.0.1:8080", want: true},
		{name: "loopback: bind by name", bind: "localhost", host: "localhost:8080", want: true},
		{name: "loopback: ipv6 bind", bind: "::1", host: "[::1]:8080", want: true},
		{name: "loopback: other loopback address is the bind address", bind: "127.0.0.2", host: "127.0.0.2:8080", want: true},
		{name: "loopback: rebinding domain", bind: "127.0.0.1", host: "evil.example:8080", want: false},
		{name: "loopback: rebinding domain without port", bind: "127.0.0.1", host: "evil.example", want: false},
		{name: "loopback: lookalike suffix", bind: "127.0.0.1", host: "localhost.evil.example:8080", want: false},
		{name: "loopback: lookalike prefix", bind: "127.0.0.1", host: "evil-localhost:8080", want: false},
		{name: "loopback: lookalike ip prefix", bind: "127.0.0.1", host: "127.0.0.1.evil.example", want: false},
		{name: "loopback: lan address", bind: "127.0.0.1", host: "192.168.1.10:8080", want: false},
		{name: "loopback: unspecified address", bind: "127.0.0.1", host: "0.0.0.0:8080", want: false},
		{name: "loopback: empty host", bind: "127.0.0.1", host: " ", want: false},
		{name: "loopback: two ports", bind: "127.0.0.1", host: "localhost:80:80", want: false},
		{name: "loopback: explicitly allowed host", bind: "127.0.0.1", allowedHosts: []string{"bridge.test"}, host: "bridge.test:8080", want: true},

		// Specific non-loopback bind
		{name: "lan: bind address", bind: "192.168.1.10", host: "192.168.1.10:8080", want: true},
		{name: "lan: loopback name", bind: "192.168.1.10", host: "localhost:8080", want: true},
		{name: "lan: allowed host", bind: "192.168.1.10", allowedHosts: []string{"Bridge.Internal.Example"}, host: "bridge.internal.example:8080", want: true},
		{name: "lan: allowed host given with port", bind: "192.168.1.10", allowedHosts: []string{"bridge.internal.example:8080"}, host: "bridge.internal.example", want: true},
		{name: "lan: other host", bind: "192.168.1.10", allowedHosts: []string{"bridge.internal.example"}, host: "evil.example:8080", want: false},
		{name: "lan: other address", bind: "192.168.1.10", host: "192.168.1.11:8080", want: false},
		{name: "named bind", bind: "bridge.internal.example", host: "bridge.internal.example:8080", want: true},

		// Wildcard bind
		{name: "wildcard v4: rebinding domain", bind: "0.0.0.0", host: "evil.example:8080", want: false},
		{name: "wildcard v6: rebinding domain", bind: "::", host: "evil.example", want: false},
		{name: "wildcard: lookalike of an address", bind: "0.0.0.0", host: "10.0.0.5.evil.example:8080", want: false},
		{name: "wildcard: empty host", bind: "0.0.0.0", host: " ", want: false},
		{name: "wildcard v4: localhost", bind: "0.0.0.0", host: "localhost:8080", want: true},
		{name: "wildcard v4: lan address", bind: "0.0.0.0", host: "192.168.1.10:8080", want: true},
		{name: "wildcard v6: ipv6 address", bind: "::", host: "[2001:db8::5]:8080", want: true},
		{name: "wildcard bracketed: lan address", bind: "[::]", host: "10.0.0.5:8080", want: true},
		{name: "wildcard: allowed host", bind: "0.0.0.0", allowedHosts: []string{"bridge.internal.example"}, host: "bridge.internal.example:8080", want: true},
		{name: "wildcard: other host than the allowed one", bind: "0.0.0.0", allowedHosts: []string{"bridge.internal.example"}, host: "evil.example:8080", want: false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			policy := NewHostPolicy(tt.bind, tt.allowedHosts)
			if got := policy.Allows(tt.host); got != tt.want {
				t.Fatalf("Allows(%q) = %v, want %v", tt.host, got, tt.want)
			}

			// The middleware applies the policy to API, WebSocket and static
			// requests alike and never runs the handler for a rejected host.
			for _, tr := range []testRequest{
				{target: "/api/v1/pods", host: tt.host},
				{method: http.MethodPost, target: "/api/v1/pods", host: tt.host},
				{target: "/api/v1/exec", host: tt.host, headers: websocketHeaders(nil)},
				{target: "/assets/app.js", host: tt.host},
				{target: "/health", host: tt.host},
			} {
				ran := false
				engine := newTestEngine(&ran, HostValidation(policy))
				rec := httptest.NewRecorder()
				engine.ServeHTTP(rec, tr.build())

				if tt.want {
					if rec.Code != http.StatusOK || !ran {
						t.Errorf("%s %s: status %d, handler ran %v; want 200 and the handler to run", tr.method, tr.target, rec.Code, ran)
					}
					continue
				}
				if rec.Code != http.StatusForbidden || ran {
					t.Errorf("%s %s: status %d, handler ran %v; want 403 and no handler", tr.method, tr.target, rec.Code, ran)
				}
				if code := errorCode(t, rec); code != CodeForbiddenHost {
					t.Errorf("%s %s: error code %q, want %q", tr.method, tr.target, code, CodeForbiddenHost)
				}
			}
		})
	}
}

func TestIsLoopbackHost(t *testing.T) {
	tests := map[string]bool{
		"":             true,
		"localhost":    true,
		"LOCALHOST":    true,
		"127.0.0.1":    true,
		"127.1.2.3":    true,
		"::1":          true,
		"[::1]":        true,
		"0.0.0.0":      false,
		"::":           false,
		"192.168.1.10": false,
		"example.com":  false,
	}
	for host, want := range tests {
		if got := IsLoopbackHost(host); got != want {
			t.Errorf("IsLoopbackHost(%q) = %v, want %v", host, got, want)
		}
	}
	for host, want := range map[string]bool{"0.0.0.0": true, "::": true, "[::]": true, "127.0.0.1": false, "": false, "localhost": false} {
		if got := IsWildcardHost(host); got != want {
			t.Errorf("IsWildcardHost(%q) = %v, want %v", host, got, want)
		}
	}
}

func TestOriginAllowed(t *testing.T) {
	devProxy := []string{"http://localhost:3000"}

	tests := []struct {
		name    string
		host    string
		tls     bool
		origins []string // Origin header values; nil means no header
		allowed []string
		want    bool
	}{
		{name: "no origin header", host: "127.0.0.1:8080", want: true},
		{name: "same origin", host: "127.0.0.1:8080", origins: []string{"http://127.0.0.1:8080"}, want: true},
		{name: "same origin, case differs", host: "LocalHost:8080", origins: []string{"HTTP://localhost:8080"}, want: true},
		{name: "same origin, default http port implied by host", host: "localhost", origins: []string{"http://localhost:80"}, want: true},
		{name: "same origin, default http port implied by origin", host: "localhost:80", origins: []string{"http://localhost"}, want: true},
		{name: "same origin over tls", host: "bridge.example", tls: true, origins: []string{"https://bridge.example"}, want: true},
		{name: "same origin over tls, explicit 443", host: "bridge.example:443", tls: true, origins: []string{"https://bridge.example"}, want: true},
		{name: "same origin ipv6", host: "[::1]:8080", origins: []string{"http://[::1]:8080"}, want: true},
		{name: "different port", host: "127.0.0.1:8080", origins: []string{"http://127.0.0.1:9090"}, want: false},
		{name: "different scheme", host: "127.0.0.1:8080", origins: []string{"https://127.0.0.1:8080"}, want: false},
		{name: "http origin against tls request", host: "bridge.example", tls: true, origins: []string{"http://bridge.example"}, want: false},
		{name: "different host", host: "127.0.0.1:8080", origins: []string{"http://localhost:8080"}, want: false},
		{name: "other site", host: "127.0.0.1:8080", origins: []string{"https://evil.example"}, want: false},
		{name: "host as prefix of other site", host: "127.0.0.1:8080", origins: []string{"http://127.0.0.1:8080.evil.example"}, want: false},
		{name: "null origin", host: "127.0.0.1:8080", origins: []string{"null"}, want: false},
		{name: "null origin even when listed", host: "127.0.0.1:8080", origins: []string{"null"}, allowed: []string{"null"}, want: false},
		{name: "empty origin header", host: "127.0.0.1:8080", origins: []string{""}, want: false},
		{name: "origin with path", host: "127.0.0.1:8080", origins: []string{"http://127.0.0.1:8080/"}, want: false},
		{name: "origin with userinfo", host: "127.0.0.1:8080", origins: []string{"http://user@127.0.0.1:8080"}, want: false},
		{name: "origin without scheme", host: "127.0.0.1:8080", origins: []string{"127.0.0.1:8080"}, want: false},
		{name: "two origin headers", host: "127.0.0.1:8080", origins: []string{"http://127.0.0.1:8080", "https://evil.example"}, want: false},
		{name: "browser extension", host: "127.0.0.1:8080", origins: []string{"chrome-extension://abcdefghijklmnop"}, want: false},
		{name: "dev proxy origin allowed", host: "localhost:8080", origins: []string{"http://localhost:3000"}, allowed: devProxy, want: true},
		{name: "allowed entry with trailing slash and case", host: "localhost:8080", origins: []string{"http://localhost:3000"}, allowed: []string{"HTTP://LocalHost:3000/"}, want: true},
		{name: "allowed list does not match other port", host: "localhost:8080", origins: []string{"http://localhost:3001"}, allowed: devProxy, want: false},
		{name: "allowed list does not match other scheme", host: "localhost:8080", origins: []string{"https://localhost:3000"}, allowed: devProxy, want: false},
		{name: "allowed list is exact, not a prefix", host: "localhost:8080", origins: []string{"http://localhost:3000.evil.example"}, allowed: devProxy, want: false},
		{name: "custom scheme allowed explicitly", host: "127.0.0.1:8080", origins: []string{"wails://wails"}, allowed: []string{"wails://wails"}, want: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := testRequest{method: http.MethodPost, host: tt.host, tls: tt.tls}.build()
			for _, origin := range tt.origins {
				req.Header.Add("Origin", origin)
			}
			if got := OriginAllowed(req, tt.allowed); got != tt.want {
				t.Fatalf("OriginAllowed = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestNormalizeOrigins(t *testing.T) {
	got, err := NormalizeOrigins([]string{" http://LocalHost:3000/ ", "", "https://bridge.example:443", "http://[::1]:5173"})
	if err != nil {
		t.Fatalf("NormalizeOrigins: %v", err)
	}
	want := []string{"http://localhost:3000", "https://bridge.example", "http://[::1]:5173"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("NormalizeOrigins = %v, want %v", got, want)
	}

	for _, bad := range []string{"localhost:3000", "null", "*", "http://", "http://localhost:3000/app", "http://user@localhost", "http://localhost:3000?x=1"} {
		if _, err := NormalizeOrigins([]string{bad}); err == nil {
			t.Errorf("NormalizeOrigins(%q) succeeded, want an error", bad)
		}
	}
}

func TestOriginValidation(t *testing.T) {
	allowed := []string{"http://localhost:3000"}
	const self = "http://127.0.0.1:8080"

	tests := []struct {
		name    string
		method  string
		target  string
		headers map[string]string
		want    int
	}{
		// Reads: no Origin requirement of their own.
		{name: "GET without origin", method: "GET", want: 200},
		{name: "GET from another origin is not state changing", method: "GET", headers: map[string]string{"Origin": "https://evil.example"}, want: 200},
		{name: "HEAD without origin", method: "HEAD", want: 200},

		// State-changing methods.
		{name: "POST without origin (non-browser client)", method: "POST", want: 200},
		{name: "POST same origin", method: "POST", headers: map[string]string{"Origin": self}, want: 200},
		{name: "POST allowed dev origin", method: "POST", headers: map[string]string{"Origin": "http://localhost:3000"}, want: 200},
		{name: "POST other origin", method: "POST", headers: map[string]string{"Origin": "https://evil.example"}, want: 403},
		{name: "POST null origin", method: "POST", headers: map[string]string{"Origin": "null"}, want: 403},
		{name: "PUT other origin", method: "PUT", headers: map[string]string{"Origin": "https://evil.example"}, want: 403},
		{name: "PATCH other origin", method: "PATCH", headers: map[string]string{"Origin": "https://evil.example"}, want: 403},
		{name: "DELETE other origin", method: "DELETE", headers: map[string]string{"Origin": "https://evil.example"}, want: 403},
		{name: "DELETE same origin", method: "DELETE", headers: map[string]string{"Origin": self}, want: 200},
		{name: "POST same host other port", method: "POST", headers: map[string]string{"Origin": "http://127.0.0.1:9999"}, want: 403},

		// WebSocket upgrades are GETs but are checked like state changes.
		{name: "websocket without origin", method: "GET", target: "/api/v1/exec", headers: websocketHeaders(nil), want: 200},
		{name: "websocket same origin", method: "GET", target: "/api/v1/exec", headers: websocketHeaders(map[string]string{"Origin": self}), want: 200},
		{name: "websocket allowed dev origin", method: "GET", target: "/api/v1/exec", headers: websocketHeaders(map[string]string{"Origin": "http://localhost:3000"}), want: 200},
		{name: "websocket other origin", method: "GET", target: "/api/v1/exec", headers: websocketHeaders(map[string]string{"Origin": "https://evil.example"}), want: 403},
		{name: "websocket null origin", method: "GET", target: "/api/v1/logs/stream", headers: websocketHeaders(map[string]string{"Origin": "null"}), want: 403},

		// Fetch metadata: cross-site requests are refused for every method.
		{name: "cross-site GET without origin", method: "GET", headers: map[string]string{"Sec-Fetch-Site": "cross-site"}, want: 403},
		{name: "cross-site GET with other origin", method: "GET", headers: map[string]string{"Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example"}, want: 403},
		{name: "cross-site GET claiming this origin", method: "GET", headers: map[string]string{"Sec-Fetch-Site": "cross-site", "Origin": self}, want: 403},
		{name: "cross-site GET from allowed origin", method: "GET", headers: map[string]string{"Sec-Fetch-Site": "cross-site", "Origin": "http://localhost:3000"}, want: 200},
		{name: "cross-site POST from allowed origin", method: "POST", headers: map[string]string{"Sec-Fetch-Site": "Cross-Site", "Origin": "http://localhost:3000"}, want: 200},
		{name: "cross-site POST without origin", method: "POST", headers: map[string]string{"Sec-Fetch-Site": "cross-site"}, want: 403},
		{name: "same-origin GET", method: "GET", headers: map[string]string{"Sec-Fetch-Site": "same-origin"}, want: 200},
		{name: "same-site GET", method: "GET", headers: map[string]string{"Sec-Fetch-Site": "same-site"}, want: 200},
		{name: "user-initiated GET", method: "GET", headers: map[string]string{"Sec-Fetch-Site": "none"}, want: 200},

		// Only the API is covered: static files and /health are public.
		{name: "cross-site static file", method: "GET", target: "/index.html", headers: map[string]string{"Sec-Fetch-Site": "cross-site"}, want: 200},
		{name: "cross-origin POST to non-API path", method: "POST", target: "/health", headers: map[string]string{"Origin": "https://evil.example"}, want: 200},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ran := false
			engine := newTestEngine(&ran, OriginValidation(allowed))
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, testRequest{method: tt.method, target: tt.target, headers: tt.headers}.build())

			if rec.Code != tt.want {
				t.Fatalf("status = %d, want %d (body %s)", rec.Code, tt.want, rec.Body.String())
			}
			if tt.want == http.StatusForbidden {
				if ran {
					t.Fatal("handler ran for a rejected request")
				}
				if tt.method != http.MethodHead {
					if code := errorCode(t, rec); code != CodeForbiddenOrigin {
						t.Fatalf("error code %q, want %q", code, CodeForbiddenOrigin)
					}
				}
			} else if !ran {
				t.Fatal("handler did not run for an allowed request")
			}
			for name := range rec.Header() {
				if strings.HasPrefix(strings.ToLower(name), "access-control-") {
					t.Fatalf("unexpected CORS header %s", name)
				}
			}
		})
	}
}

func TestSessionAuth(t *testing.T) {
	const token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

	tests := []struct {
		name    string
		token   string
		target  string
		headers map[string]string
		want    int
	}{
		{name: "disabled: no credentials needed", token: "", want: 200},
		{name: "api without credentials", token: token, want: 401},
		{name: "api with cookie", token: token, headers: map[string]string{"Cookie": SessionCookieName + "=" + token}, want: 200},
		{name: "api with cookie among others", token: token, headers: map[string]string{"Cookie": "theme=dark; " + SessionCookieName + "=" + token + "; x=y"}, want: 200},
		{name: "api with bearer", token: token, headers: map[string]string{"Authorization": "Bearer " + token}, want: 200},
		{name: "api with lower-case bearer scheme", token: token, headers: map[string]string{"Authorization": "bearer " + token}, want: 200},
		{name: "api with wrong cookie", token: token, headers: map[string]string{"Cookie": SessionCookieName + "=" + strings.Repeat("f", 64)}, want: 401},
		{name: "api with token prefix", token: token, headers: map[string]string{"Authorization": "Bearer " + token[:63]}, want: 401},
		{name: "api with token plus suffix", token: token, headers: map[string]string{"Authorization": "Bearer " + token + "0"}, want: 401},
		{name: "api with empty bearer", token: token, headers: map[string]string{"Authorization": "Bearer "}, want: 401},
		{name: "api with basic auth", token: token, headers: map[string]string{"Authorization": "Basic " + token}, want: 401},
		{name: "api with token in another cookie", token: token, headers: map[string]string{"Cookie": "other=" + token}, want: 401},
		{name: "wrong bearer but right cookie", token: token, headers: map[string]string{"Authorization": "Bearer nope", "Cookie": SessionCookieName + "=" + token}, want: 200},
		{name: "websocket without credentials", token: token, target: "/api/v1/exec", headers: websocketHeaders(nil), want: 401},
		{name: "websocket with cookie", token: token, target: "/api/v1/exec", headers: websocketHeaders(map[string]string{"Cookie": SessionCookieName + "=" + token}), want: 200},
		{name: "token in query string is not accepted by the api", token: token, target: "/api/v1/pods?token=" + token, want: 401},
		{name: "health stays public", token: token, target: "/health", want: 200},
		{name: "static files stay public", token: token, target: "/assets/app.js", want: 200},
		{name: "index stays public", token: token, target: "/", want: 200},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ran := false
			engine := newTestEngine(&ran, SessionAuth(tt.token))
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, testRequest{target: tt.target, headers: tt.headers}.build())

			if rec.Code != tt.want {
				t.Fatalf("status = %d, want %d", rec.Code, tt.want)
			}
			if tt.want == http.StatusUnauthorized {
				if ran {
					t.Fatal("handler ran without a valid session")
				}
				if code := errorCode(t, rec); code != CodeUnauthenticated {
					t.Fatalf("error code %q, want %q", code, CodeUnauthenticated)
				}
				if strings.Contains(rec.Body.String(), tt.token) {
					t.Fatal("the response leaks the session token")
				}
			} else if !ran {
				t.Fatal("handler did not run")
			}
		})
	}
}

func TestSessionLogin(t *testing.T) {
	const token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

	engine := gin.New()
	engine.GET("/auth", SessionLogin(token))

	t.Run("right token sets the cookie and redirects", func(t *testing.T) {
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/auth?token="+token, nil))

		if rec.Code != http.StatusFound {
			t.Fatalf("status = %d, want 302", rec.Code)
		}
		if loc := rec.Header().Get("Location"); loc != "/" {
			t.Fatalf("Location = %q, want /", loc)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
			t.Fatalf("Cache-Control = %q, want no-store", cc)
		}

		cookies := rec.Result().Cookies()
		if len(cookies) != 1 {
			t.Fatalf("got %d cookies, want 1", len(cookies))
		}
		c := cookies[0]
		if c.Name != SessionCookieName || c.Value != token {
			t.Fatalf("unexpected cookie %s", c.Name)
		}
		if !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/" {
			t.Fatalf("cookie attributes: HttpOnly=%v SameSite=%v Path=%q", c.HttpOnly, c.SameSite, c.Path)
		}
		if c.Secure {
			t.Fatal("cookie must not be Secure: Bridge serves plain HTTP locally")
		}
		if c.MaxAge != 0 || !c.Expires.IsZero() {
			t.Fatal("cookie should be a session cookie")
		}

		// The cookie it sets is accepted by SessionAuth.
		ran := false
		api := newTestEngine(&ran, SessionAuth(token))
		req := testRequest{}.build()
		req.AddCookie(c)
		apiRec := httptest.NewRecorder()
		api.ServeHTTP(apiRec, req)
		if apiRec.Code != http.StatusOK || !ran {
			t.Fatalf("API rejected the login cookie: %d", apiRec.Code)
		}
	})

	for name, query := range map[string]string{
		"wrong token":   "?token=" + strings.Repeat("0", 64),
		"missing token": "",
		"empty token":   "?token=",
		"token prefix":  "?token=" + token[:10],
	} {
		t.Run(name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/auth"+query, nil))
			if rec.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403", rec.Code)
			}
			if code := errorCode(t, rec); code != CodeInvalidToken {
				t.Fatalf("error code %q, want %q", code, CodeInvalidToken)
			}
			if len(rec.Result().Cookies()) != 0 {
				t.Fatal("a cookie was set for a wrong token")
			}
		})
	}

	t.Run("disabled login never accepts", func(t *testing.T) {
		disabled := gin.New()
		disabled.GET("/auth", SessionLogin(""))
		rec := httptest.NewRecorder()
		disabled.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/auth?token=", nil))
		if rec.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", rec.Code)
		}
	})
}

func TestContextGuard(t *testing.T) {
	const arn = "arn:aws:eks:us-east-1:000000000000:cluster/fake prod+1"

	// encodeURIComponent output for the names used below.
	encoded := func(name string) string { return url.PathEscape(name) }

	tests := []struct {
		name        string
		current     string
		method      string
		target      string
		headers     map[string]string
		want        int
		wantCurrent string
	}{
		{name: "no header: not checked", current: "alpha", want: 200},
		{name: "empty header: not checked", current: "alpha", headers: map[string]string{ContextHeader: ""}, want: 200},
		{name: "matching header", current: "alpha", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "mismatching header", current: "beta", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "beta"},
		{name: "mismatch on a mutation", current: "beta", method: "DELETE", target: "/api/v1/pods/default/web-0", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "beta"},
		{name: "percent-encoded arn matches", current: arn, headers: map[string]string{ContextHeader: encoded(arn)}, want: 200},
		{name: "encodeURIComponent literal", current: "a b/c+d", headers: map[string]string{ContextHeader: "a%20b%2Fc%2Bd"}, want: 200},
		{name: "plus is not a space", current: "a b", headers: map[string]string{ContextHeader: "a+b"}, want: 409, wantCurrent: "a b"},
		{name: "unicode name", current: "prod-é", headers: map[string]string{ContextHeader: "prod-%C3%A9"}, want: 200},
		{name: "case sensitive", current: "Alpha", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "Alpha"},
		{name: "malformed encoding", current: "alpha", headers: map[string]string{ContextHeader: "alpha%zz"}, want: 400},
		{name: "no active context", current: "", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: ""},

		// WebSocket URLs carry the context as a query parameter.
		{name: "websocket matching query", current: "alpha", target: "/api/v1/exec?namespace=default&pod=web-0&context=alpha", headers: websocketHeaders(nil), want: 200},
		{name: "websocket mismatching query", current: "beta", target: "/api/v1/exec?namespace=default&pod=web-0&context=alpha", headers: websocketHeaders(nil), want: 409, wantCurrent: "beta"},
		{name: "websocket encoded query", current: arn, target: "/api/v1/logs/stream?context=" + url.QueryEscape(arn), headers: websocketHeaders(nil), want: 200},
		{name: "websocket without context", current: "alpha", target: "/api/v1/exec?namespace=default&pod=web-0", headers: websocketHeaders(nil), want: 200},
		{name: "query parameter is ignored for plain requests", current: "beta", target: "/api/v1/pods?context=alpha", want: 200},
		{name: "websocket header wins over query", current: "beta", target: "/api/v1/exec?context=beta", headers: websocketHeaders(map[string]string{ContextHeader: "alpha"}), want: 409, wantCurrent: "beta"},

		// Exempt endpoints: how a client learns and changes the context.
		{name: "exempt: list contexts", current: "beta", target: "/api/v1/contexts", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "exempt: current context", current: "beta", target: "/api/v1/contexts/current", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "exempt: switch context", current: "beta", method: "POST", target: "/api/v1/contexts/switch", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "exempt: system info", current: "beta", target: "/api/v1/system/info", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "exempt: system post", current: "beta", method: "POST", target: "/api/v1/system/open-external", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "exempt: health", current: "beta", target: "/health", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "not exempt: POST to contexts", current: "beta", method: "POST", target: "/api/v1/contexts", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "beta"},
		{name: "not exempt: GET on switch", current: "beta", target: "/api/v1/contexts/switch", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "beta"},
		{name: "not exempt: lookalike path", current: "beta", target: "/api/v1/systemx/info", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "beta"},
		{name: "static files are not checked", current: "beta", target: "/index.html", headers: map[string]string{ContextHeader: "alpha"}, want: 200},

		// Port forwards outlive context switches: listing and stopping them
		// is never refused, opening one is.
		{name: "exempt: list tunnels", current: "beta", target: "/api/v1/tunnels", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "exempt: get tunnel", current: "beta", target: "/api/v1/tunnels/1a2b3c4d", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "exempt: delete tunnel", current: "beta", method: "DELETE", target: "/api/v1/tunnels/1a2b3c4d", headers: map[string]string{ContextHeader: "alpha"}, want: 200},
		{name: "not exempt: create tunnel", current: "beta", method: "POST", target: "/api/v1/tunnels", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "beta"},
		{name: "not exempt: tunnels lookalike", current: "beta", target: "/api/v1/tunnelsx", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "beta"},
		{name: "not exempt: DELETE on the tunnel collection", current: "beta", method: "DELETE", target: "/api/v1/tunnels", headers: map[string]string{ContextHeader: "alpha"}, want: 409, wantCurrent: "beta"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ran := false
			engine := newTestEngine(&ran, ContextGuard(func() string { return tt.current }))
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, testRequest{method: tt.method, target: tt.target, headers: tt.headers}.build())

			if rec.Code != tt.want {
				t.Fatalf("status = %d, want %d (body %s)", rec.Code, tt.want, rec.Body.String())
			}
			switch tt.want {
			case http.StatusOK:
				if !ran {
					t.Fatal("handler did not run")
				}
			case http.StatusConflict:
				if ran {
					t.Fatal("handler ran although the context does not match")
				}
				var body struct {
					Error          string  `json:"error"`
					Message        string  `json:"message"`
					CurrentContext *string `json:"currentContext"`
				}
				if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
					t.Fatalf("invalid JSON: %v", err)
				}
				if body.Error != CodeContextMismatch {
					t.Fatalf("error = %q, want %q", body.Error, CodeContextMismatch)
				}
				if body.CurrentContext == nil || *body.CurrentContext != tt.wantCurrent {
					t.Fatalf("currentContext = %v, want %q", body.CurrentContext, tt.wantCurrent)
				}
				wantMessage := "The active Kubernetes context changed to \"" + tt.wantCurrent + "\". Reload the data and retry."
				if body.Message != wantMessage {
					t.Fatalf("message = %q, want %q", body.Message, wantMessage)
				}
			case http.StatusBadRequest:
				if ran {
					t.Fatal("handler ran for a malformed header")
				}
				if code := errorCode(t, rec); code != CodeInvalidContext {
					t.Fatalf("error code %q, want %q", code, CodeInvalidContext)
				}
			}
		})
	}
}

func TestBodyLimit(t *testing.T) {
	overrides := map[string]int64{"/api/v1/big/:name": 64}

	newEngine := func(read *int, readErr *error) *gin.Engine {
		engine := gin.New()
		engine.Use(BodyLimit(16, overrides))
		handler := func(c *gin.Context) {
			buf := make([]byte, 1024)
			total := 0
			for {
				n, err := c.Request.Body.Read(buf)
				total += n
				if err != nil {
					if err.Error() != "EOF" {
						*readErr = err
					}
					break
				}
			}
			*read = total
			c.Status(http.StatusNoContent)
		}
		engine.POST("/api/v1/small", handler)
		engine.PUT("/api/v1/big/:name", handler)
		engine.POST("/upload", handler)
		return engine
	}

	tests := []struct {
		name        string
		method      string
		target      string
		body        string
		chunked     bool
		wantStatus  int
		wantReadErr bool
	}{
		{name: "within default limit", method: "POST", target: "/api/v1/small", body: strings.Repeat("a", 16), wantStatus: 204},
		{name: "over default limit", method: "POST", target: "/api/v1/small", body: strings.Repeat("a", 17), wantStatus: 413},
		{name: "override allows more", method: "PUT", target: "/api/v1/big/x", body: strings.Repeat("a", 64), wantStatus: 204},
		{name: "over override limit", method: "PUT", target: "/api/v1/big/x", body: strings.Repeat("a", 65), wantStatus: 413},
		{name: "unknown length is cut off while reading", method: "POST", target: "/api/v1/small", body: strings.Repeat("a", 40), chunked: true, wantStatus: 204, wantReadErr: true},
		{name: "non-API path is not limited", method: "POST", target: "/upload", body: strings.Repeat("a", 200), wantStatus: 204},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			read := 0
			var readErr error
			engine := newEngine(&read, &readErr)

			req := httptest.NewRequest(tt.method, tt.target, strings.NewReader(tt.body))
			if tt.chunked {
				req.ContentLength = -1
			}
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, req)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d", rec.Code, tt.wantStatus)
			}
			if tt.wantStatus == http.StatusRequestEntityTooLarge {
				if code := errorCode(t, rec); code != CodePayloadTooLarge {
					t.Fatalf("error code %q, want %q", code, CodePayloadTooLarge)
				}
				if read != 0 {
					t.Fatal("handler ran for an oversized request")
				}
				return
			}
			if tt.wantReadErr {
				if readErr == nil {
					t.Fatalf("handler read %d bytes without an error, want the limit to stop it", read)
				}
				if read > 16 {
					t.Fatalf("handler read %d bytes, more than the 16 byte limit", read)
				}
				return
			}
			if readErr != nil || read != len(tt.body) {
				t.Fatalf("handler read %d bytes (err %v), want %d", read, readErr, len(tt.body))
			}
		})
	}
}
