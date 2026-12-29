package middleware

import (
	"crypto/sha256"
	"crypto/subtle"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/waiyan/bridge/internal/k8s"
)

// Error codes returned in the "error" field of rejected requests.
const (
	CodeForbiddenHost   = "FORBIDDEN_HOST"
	CodeForbiddenOrigin = "FORBIDDEN_ORIGIN"
	CodeUnauthenticated = "UNAUTHENTICATED"
	CodeInvalidToken    = "INVALID_TOKEN"
	CodeContextMismatch = "CONTEXT_MISMATCH"
	CodeInvalidContext  = "INVALID_CONTEXT"
	CodePayloadTooLarge = "PAYLOAD_TOO_LARGE"
)

const (
	// SessionCookieName is the cookie that carries the session token.
	SessionCookieName = "bridge_session"

	// ContextHeader carries the Kubernetes context a request was made for,
	// percent-encoded the way JavaScript's encodeURIComponent does it.
	ContextHeader = "X-Bridge-Context"

	// ContextQueryParam carries the same value for WebSocket URLs, where a
	// browser cannot set request headers.
	ContextQueryParam = "context"

	apiPrefix = "/api/"
)

func isAPIPath(path string) bool {
	return strings.HasPrefix(path, apiPrefix)
}

func reject(c *gin.Context, status int, code, message string) {
	c.AbortWithStatusJSON(status, gin.H{"error": code, "message": message})
}

// SecurityHeaders sets response headers that apply to every response.
// No Content-Security-Policy is set: the embedded frontend needs inline styles
// and WebSockets, and a policy has to be designed together with it.
func SecurityHeaders() gin.HandlerFunc {
	return func(c *gin.Context) {
		h := c.Writer.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		c.Next()
	}
}

// ---------------------------------------------------------------------------
// Host validation (DNS rebinding defence)
// ---------------------------------------------------------------------------

// hostnameOf returns the lower-case host name of a Host header value, without
// port, IPv6 brackets or a trailing dot.
func hostnameOf(hostport string) string {
	host := strings.TrimSpace(hostport)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	} else if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
	}
	return strings.ToLower(strings.TrimSuffix(host, "."))
}

// IsLoopbackHost reports whether a bind host only accepts connections from
// this machine. An empty host counts as loopback because the server binds
// 127.0.0.1 by default.
func IsLoopbackHost(host string) bool {
	name := hostnameOf(host)
	if name == "" || name == "localhost" {
		return true
	}
	ip := net.ParseIP(name)
	return ip != nil && ip.IsLoopback()
}

// IsWildcardHost reports whether a bind host means "every interface".
func IsWildcardHost(host string) bool {
	ip := net.ParseIP(hostnameOf(host))
	return ip != nil && ip.IsUnspecified()
}

// HostPolicy decides which Host header values a server accepts.
type HostPolicy struct {
	// allowIPs accepts every IP address literal.
	allowIPs bool
	hosts    map[string]struct{}
}

// NewHostPolicy builds the policy for a server bound to bindHost.
//
//   - Loopback bind: only localhost, 127.0.0.1 and ::1 (any port), plus the
//     bind address itself and any explicitly allowed host.
//   - Wildcard bind (0.0.0.0, ::): localhost, any IP address and the
//     explicitly allowed hosts. The server cannot know the names it is
//     reachable by, so they have to be listed.
//   - Any other bind: the loopback names, the bind host and the explicitly
//     allowed hosts.
//
// A web page on another site can make a browser resolve its own domain to
// 127.0.0.1 (DNS rebinding) and so become "same origin" with a local server.
// The request still carries the attacker's domain in the Host header, which is
// what this policy rejects. An IP address in the Host header is safe: such a
// page was not reached through a name that could be made to resolve elsewhere.
func NewHostPolicy(bindHost string, allowedHosts []string) HostPolicy {
	hosts := map[string]struct{}{
		"localhost": {},
		"127.0.0.1": {},
		"::1":       {},
	}
	if name := hostnameOf(bindHost); name != "" {
		hosts[name] = struct{}{}
	}
	for _, h := range allowedHosts {
		if name := hostnameOf(h); name != "" {
			hosts[name] = struct{}{}
		}
	}
	return HostPolicy{allowIPs: IsWildcardHost(bindHost), hosts: hosts}
}

// Allows reports whether a request with this Host header is accepted.
func (p HostPolicy) Allows(hostHeader string) bool {
	name := hostnameOf(hostHeader)
	if _, ok := p.hosts[name]; ok {
		return true
	}
	if p.allowIPs {
		_, err := netip.ParseAddr(name)
		return err == nil
	}
	return false
}

// HostValidation rejects every request (API, WebSocket and static) whose Host
// header is not accepted by the policy.
func HostValidation(policy HostPolicy) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !policy.Allows(c.Request.Host) {
			reject(c, http.StatusForbidden, CodeForbiddenHost,
				"This host name is not allowed to reach Bridge. Open Bridge with the address it printed at startup, or list the name in -allowed-hosts.")
			return
		}
		c.Next()
	}
}

// ---------------------------------------------------------------------------
// Origin validation (cross-site request forgery / WebSocket hijacking defence)
// ---------------------------------------------------------------------------

func defaultPort(scheme string) string {
	switch scheme {
	case "http", "ws":
		return "80"
	case "https", "wss":
		return "443"
	}
	return ""
}

func canonicalOrigin(scheme, hostname, port string) string {
	scheme = strings.ToLower(scheme)
	hostname = strings.ToLower(hostname)
	if port == defaultPort(scheme) {
		port = ""
	}
	if port != "" {
		return scheme + "://" + net.JoinHostPort(hostname, port)
	}
	if strings.Contains(hostname, ":") {
		return scheme + "://[" + hostname + "]"
	}
	return scheme + "://" + hostname
}

// parseOrigin returns the canonical form of an origin. In strict mode the
// value must look exactly like a browser's Origin header: scheme://host[:port]
// and nothing else.
func parseOrigin(value string, strict bool) (string, error) {
	if !strict {
		value = strings.TrimSuffix(strings.TrimSpace(value), "/")
	}
	if value == "" || strings.ContainsAny(value, " \t\r\n") {
		return "", fmt.Errorf("invalid origin %q", value)
	}
	u, err := url.Parse(value)
	if err != nil {
		return "", fmt.Errorf("invalid origin %q: %w", value, err)
	}
	if u.Scheme == "" || u.Hostname() == "" || u.Opaque != "" {
		return "", fmt.Errorf("invalid origin %q: expected scheme://host[:port]", value)
	}
	if u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.ForceQuery {
		return "", fmt.Errorf("invalid origin %q: expected scheme://host[:port] only", value)
	}
	return canonicalOrigin(u.Scheme, u.Hostname(), u.Port()), nil
}

// NormalizeOrigins validates a list of allowed origins ("scheme://host[:port]")
// and returns them in canonical form.
func NormalizeOrigins(origins []string) ([]string, error) {
	normalized := make([]string, 0, len(origins))
	for _, origin := range origins {
		if strings.TrimSpace(origin) == "" {
			continue
		}
		canonical, err := parseOrigin(origin, false)
		if err != nil {
			return nil, err
		}
		normalized = append(normalized, canonical)
	}
	return normalized, nil
}

// requestOrigin is the origin the request itself was sent to.
func requestOrigin(r *http.Request) string {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	u := url.URL{Host: r.Host}
	return canonicalOrigin(scheme, u.Hostname(), u.Port())
}

// headerOrigin returns the canonical Origin header of a request. present is
// false when the request has no Origin header; valid is false when it has one
// that is not a plain origin (including "null").
func headerOrigin(r *http.Request) (origin string, present, valid bool) {
	values := r.Header.Values("Origin")
	if len(values) == 0 {
		return "", false, false
	}
	if len(values) != 1 {
		return "", true, false
	}
	canonical, err := parseOrigin(values[0], true)
	if err != nil {
		return "", true, false
	}
	return canonical, true, true
}

func inAllowList(origin string, allowed []string) bool {
	for _, entry := range allowed {
		canonical, err := parseOrigin(entry, false)
		if err == nil && canonical == origin {
			return true
		}
	}
	return false
}

// OriginAllowed reports whether a request may change state or open a
// WebSocket, judging by its Origin header:
//
//   - no Origin header: allowed (not a browser cross-origin request);
//   - same origin as the request itself (scheme, host and port): allowed;
//   - exactly one of the allowed origins: allowed;
//   - anything else, including "null": rejected.
func OriginAllowed(r *http.Request, allowed []string) bool {
	origin, present, valid := headerOrigin(r)
	if !present {
		return true
	}
	if !valid {
		return false
	}
	return origin == requestOrigin(r) || inAllowList(origin, allowed)
}

// originExplicitlyAllowed reports whether the request carries an Origin header
// that is one of the allowed origins.
func originExplicitlyAllowed(r *http.Request, allowed []string) bool {
	origin, present, valid := headerOrigin(r)
	return present && valid && inAllowList(origin, allowed)
}

func isSafeMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
}

// OriginValidation protects the API from other web sites.
//
// State-changing requests and WebSocket upgrades must satisfy OriginAllowed.
// In addition, any API request that the browser marks as cross-site
// (Sec-Fetch-Site: cross-site) is rejected unless its Origin is explicitly
// allowed, which also covers cross-site GETs that carry no Origin header.
//
// No CORS headers are ever sent: allowed origins exist for a development
// proxy that forwards the browser's Origin header, not for cross-origin use.
func OriginValidation(allowed []string) gin.HandlerFunc {
	return func(c *gin.Context) {
		r := c.Request
		if !isAPIPath(r.URL.Path) {
			c.Next()
			return
		}

		crossSite := strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site")
		if crossSite && !originExplicitlyAllowed(r, allowed) {
			reject(c, http.StatusForbidden, CodeForbiddenOrigin,
				"Cross-site requests to the Bridge API are not allowed.")
			return
		}

		if (!isSafeMethod(r.Method) || websocket.IsWebSocketUpgrade(r)) && !OriginAllowed(r, allowed) {
			reject(c, http.StatusForbidden, CodeForbiddenOrigin,
				"This origin is not allowed to change data or open streams in Bridge.")
			return
		}

		c.Next()
	}
}

// ---------------------------------------------------------------------------
// Optional session token
// ---------------------------------------------------------------------------

func tokenMatches(want [sha256.Size]byte, presented string) bool {
	if presented == "" {
		return false
	}
	got := sha256.Sum256([]byte(presented))
	return subtle.ConstantTimeCompare(want[:], got[:]) == 1
}

func bearerToken(r *http.Request) string {
	value := strings.TrimSpace(r.Header.Get("Authorization"))
	const prefix = "bearer "
	if len(value) > len(prefix) && strings.EqualFold(value[:len(prefix)], prefix) {
		return strings.TrimSpace(value[len(prefix):])
	}
	return ""
}

// SessionAuth requires the session token on every API request, WebSocket
// upgrades included, as the bridge_session cookie or as
// "Authorization: Bearer <token>". Static files and /health stay public.
// With an empty token it does nothing.
func SessionAuth(token string) gin.HandlerFunc {
	if token == "" {
		return func(c *gin.Context) { c.Next() }
	}
	want := sha256.Sum256([]byte(token))

	return func(c *gin.Context) {
		r := c.Request
		if !isAPIPath(r.URL.Path) {
			c.Next()
			return
		}

		if tokenMatches(want, bearerToken(r)) {
			c.Next()
			return
		}
		if cookie, err := r.Cookie(SessionCookieName); err == nil && tokenMatches(want, cookie.Value) {
			c.Next()
			return
		}

		c.Header("WWW-Authenticate", `Bearer realm="bridge"`)
		reject(c, http.StatusUnauthorized, CodeUnauthenticated,
			"This Bridge instance requires a session. Open the link Bridge printed when it started.")
	}
}

// SessionLogin handles GET /auth?token=<token>: with the right token it sets
// the session cookie and redirects to the application.
func SessionLogin(token string) gin.HandlerFunc {
	want := sha256.Sum256([]byte(token))

	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")

		if token == "" || !tokenMatches(want, c.Query("token")) {
			reject(c, http.StatusForbidden, CodeInvalidToken,
				"The session token is missing or wrong. Open the link Bridge printed when it started.")
			return
		}

		// No Secure attribute: Bridge serves plain HTTP on the local machine.
		http.SetCookie(c.Writer, &http.Cookie{
			Name:     SessionCookieName,
			Value:    token,
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteStrictMode,
		})
		c.Redirect(http.StatusFound, "/")
	}
}

// ---------------------------------------------------------------------------
// Context guard
// ---------------------------------------------------------------------------

// contextGuardExempt lists the requests that must work whatever context the
// client believes is active: the ones it uses to find out and to change it,
// and the ones about port forwards. A port forward belongs to the Bridge
// process and stays on the cluster it was opened for, so listing and stopping
// one does not depend on the active context; opening one (POST) does.
func contextGuardExempt(method, path string) bool {
	switch {
	case strings.HasPrefix(path, "/api/v1/system/"):
		return true
	case method == http.MethodGet && (path == "/api/v1/contexts" || path == "/api/v1/contexts/current"):
		return true
	case method == http.MethodPost && path == "/api/v1/contexts/switch":
		return true
	case method == http.MethodGet && path == "/api/v1/tunnels":
		return true
	case (method == http.MethodGet || method == http.MethodDelete) && strings.HasPrefix(path, "/api/v1/tunnels/"):
		return true
	}
	return false
}

// expectedContext returns the context the client says the request is for.
func expectedContext(r *http.Request) (name string, present bool, err error) {
	if raw := r.Header.Get(ContextHeader); raw != "" {
		decoded, err := url.PathUnescape(raw)
		if err != nil {
			return "", true, err
		}
		return decoded, true, nil
	}
	if websocket.IsWebSocketUpgrade(r) {
		if values, ok := r.URL.Query()[ContextQueryParam]; ok && len(values) > 0 && values[0] != "" {
			return values[0], true, nil
		}
	}
	return "", false, nil
}

// ContextMismatchBody is the body of the 409 answer to a request that was made
// for another context than the active one.
func ContextMismatchBody(active string) gin.H {
	return gin.H{
		"error":          CodeContextMismatch,
		"message":        "The active Kubernetes context changed to \"" + active + "\". Reload the data and retry.",
		"currentContext": active,
	}
}

// ContextGuard refuses an API request that was made for a Kubernetes context
// other than the one that is active now. The client states the context in the
// X-Bridge-Context header (or the "context" query parameter of a WebSocket
// URL); requests that do not state one are not checked.
//
// Without it, a view that was showing cluster A could delete or edit an object
// in cluster B after the active context changed in another tab or window.
//
// The context can still change between this check and the moment the handler
// looks up its client. The request's context.Context is therefore pinned to
// the stated name, and the lookup itself refuses to hand out a client for any
// other one (k8s.ErrContextChanged, which handlers answer the same way).
func ContextGuard(current func() string) gin.HandlerFunc {
	return func(c *gin.Context) {
		r := c.Request
		if !isAPIPath(r.URL.Path) || contextGuardExempt(r.Method, r.URL.Path) {
			c.Next()
			return
		}

		expected, present, err := expectedContext(r)
		if err != nil {
			reject(c, http.StatusBadRequest, CodeInvalidContext,
				"The "+ContextHeader+" header is not valid percent-encoding.")
			return
		}
		if !present {
			c.Next()
			return
		}

		if active := current(); expected != active {
			c.AbortWithStatusJSON(http.StatusConflict, ContextMismatchBody(active))
			return
		}

		c.Request = r.WithContext(k8s.WithExpectedContext(r.Context(), expected))
		c.Next()
	}
}

// ---------------------------------------------------------------------------
// Request body limit
// ---------------------------------------------------------------------------

// BodyLimit caps the size of API request bodies. overrides maps a route
// pattern as registered with gin (for example "/api/v1/yaml/:resourceType/:namespace/:name")
// to its own limit; every other route gets defaultLimit.
func BodyLimit(defaultLimit int64, overrides map[string]int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		r := c.Request
		if !isAPIPath(r.URL.Path) || r.Body == nil || r.Body == http.NoBody || websocket.IsWebSocketUpgrade(r) {
			c.Next()
			return
		}

		limit := defaultLimit
		if override, ok := overrides[c.FullPath()]; ok {
			limit = override
		}

		if r.ContentLength > limit {
			reject(c, http.StatusRequestEntityTooLarge, CodePayloadTooLarge,
				fmt.Sprintf("The request body is larger than the %d byte limit for this endpoint.", limit))
			return
		}

		// Covers bodies sent without a Content-Length.
		r.Body = http.MaxBytesReader(c.Writer, r.Body, limit)
		c.Next()
	}
}
