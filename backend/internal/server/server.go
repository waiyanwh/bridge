// Package server builds the complete Bridge HTTP server: the Kubernetes client
// manager, the API routes with their security middleware, and the embedded
// web application. Both the command-line binary and a desktop shell start
// Bridge through this package.
package server

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/api"
	"github.com/waiyan/bridge/internal/api/handlers"
	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/janitor"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/protection"
	"github.com/waiyan/bridge/internal/streams"
	"github.com/waiyan/bridge/internal/tunnel"
)

const (
	// DefaultHost is the bind host used when Options.Host is empty.
	DefaultHost = "127.0.0.1"

	janitorInterval   = 10 * time.Minute
	readHeaderTimeout = 10 * time.Second
)

// DesktopIntegration is what a desktop shell offers the web application:
//
//	OpenExternal(url string) error
//	SaveFile(suggestedName string, data []byte) (path string, saved bool, err error)
//
// OpenExternal opens an http/https URL in the user's default browser. SaveFile
// shows a native "save as" dialog and writes data; saved=false means the user
// cancelled.
type DesktopIntegration = handlers.DesktopIntegration

// Options configures a Server.
type Options struct {
	// Host is the bind host; "" means 127.0.0.1. It also decides which Host
	// headers are accepted: for a loopback host only localhost, 127.0.0.1 and
	// ::1; for 0.0.0.0 or :: also any IP address; otherwise the loopback names
	// plus this host. Other names must be listed in AllowedHosts.
	Host string
	// Port is the bind port; 0 picks a free port.
	Port int
	// Frontend is the built web application with index.html at its root.
	// nil serves the API only.
	Frontend fs.FS
	// AllowedOrigins are extra origins ("scheme://host[:port]") that may
	// change data and open WebSockets, besides the server's own origin.
	AllowedOrigins []string
	// AllowedHosts are extra Host header names to accept, for a reverse proxy,
	// a desktop shell or another machine that reaches the server by name.
	AllowedHosts []string
	// AuthToken, when not empty, must accompany every API request as the
	// bridge_session cookie or a Bearer token. GET /auth?token=<token> sets
	// the cookie.
	AuthToken string
	// Version and BuildTime are reported by GET /api/v1/system/info.
	Version   string
	BuildTime string
	// Desktop enables the desktop-only endpoints. nil in CLI mode.
	Desktop DesktopIntegration

	// disableJanitor keeps tests from starting the cleanup loop.
	disableJanitor bool
}

// Server is a configured Bridge server. Create it with New, then call Start
// (it listens on Host:Port itself) or Serve (the caller owns the listener),
// and Shutdown when done.
type Server struct {
	opts Options

	manager    *k8s.ClientManager
	k8sService *k8s.Service
	protection *protection.Store
	janitor    *janitor.Janitor
	tunnels    *tunnel.Manager
	streams    *streams.Registry

	engine     *gin.Engine
	httpServer *http.Server

	// baseCtx is the parent of every request context. It is cancelled at the
	// end of Shutdown, which releases handlers that outlived its deadline.
	baseCtx    context.Context
	cancelBase context.CancelFunc

	mu       sync.Mutex
	listener net.Listener
	url      string
	started  bool
	stopping bool

	done     chan error
	doneOnce sync.Once

	shutdownOnce sync.Once
	shutdownErr  error
}

// New builds the client manager, the Kubernetes service, the janitor, the
// HTTP engine and all routes. It does not listen yet and does not contact a
// cluster's API beyond what building the client needs.
//
// It fails when the kubeconfig cannot be found or read, or when an option is
// invalid.
func New(opts Options) (*Server, error) {
	if opts.Host == "" {
		opts.Host = DefaultHost
	}
	if opts.Port < 0 || opts.Port > 65535 {
		return nil, fmt.Errorf("invalid port %d: must be between 0 and 65535", opts.Port)
	}

	origins, err := middleware.NormalizeOrigins(opts.AllowedOrigins)
	if err != nil {
		return nil, fmt.Errorf("invalid allowed origin: %w", err)
	}
	opts.AllowedOrigins = origins

	if opts.Frontend != nil {
		if _, err := fs.Stat(opts.Frontend, "index.html"); err != nil {
			return nil, fmt.Errorf("the frontend has no index.html at its root: %w", err)
		}
	}

	manager, err := k8s.NewClientManager()
	if err != nil {
		return nil, fmt.Errorf("cannot load the Kubernetes configuration: %w", err)
	}
	k8sService := k8s.NewService(manager)

	protections := protection.NewStore()

	baseCtx, cancelBase := context.WithCancel(context.Background())
	s := &Server{
		opts:       opts,
		manager:    manager,
		k8sService: k8sService,
		protection: protections,
		janitor:    janitor.New(k8sService, janitorInterval, protections.Locked),
		tunnels:    tunnel.NewManager(k8sService),
		streams:    streams.NewRegistry(),
		baseCtx:    baseCtx,
		cancelBase: cancelBase,
		done:       make(chan error, 1),
	}

	// A log or exec stream belongs to the cluster it was opened on. Once the
	// active context has changed, the UI shows another cluster, so every
	// open stream is closed. Port forwards deliberately stay up.
	manager.SetOnContextChange(func() {
		s.streams.CancelAll(streams.ReasonContextSwitched)
	})

	s.engine = s.newEngine()
	s.httpServer = &http.Server{
		Handler:           s.engine,
		ReadHeaderTimeout: readHeaderTimeout,
		BaseContext:       func(net.Listener) context.Context { return s.baseCtx },
	}
	return s, nil
}

func (s *Server) newEngine() *gin.Engine {
	if os.Getenv(gin.EnvGinMode) == "" {
		gin.SetMode(gin.ReleaseMode)
	}

	engine := gin.New()
	// Bridge is not deployed behind a proxy; never trust X-Forwarded-For.
	engine.SetTrustedProxies(nil)
	// A redirect for a missing or extra trailing slash would be answered
	// before any middleware runs. Unknown paths get a plain 404 instead.
	engine.RedirectTrailingSlash = false
	engine.RedirectFixedPath = false

	origins := s.opts.AllowedOrigins

	engine.Use(
		requestLogger(),
		recovery(),
		middleware.SecurityHeaders(),
		middleware.HostValidation(middleware.NewHostPolicy(s.opts.Host, s.opts.AllowedHosts)),
		middleware.OriginValidation(origins),
		middleware.SessionAuth(s.opts.AuthToken),
		middleware.ContextGuard(s.manager.GetCurrentContext),
		middleware.ProtectionGuard(s.manager.GetCurrentContext, s.protection.Locked, api.ChangesCluster),
		middleware.BodyLimit(api.DefaultBodyLimit, api.BodyLimits()),
	)

	if s.opts.AuthToken != "" {
		engine.GET("/auth", middleware.SessionLogin(s.opts.AuthToken))
	}

	api.SetupRoutes(engine, api.Options{
		K8sService: s.k8sService,
		Tunnels:    s.tunnels,
		Streams:    s.streams,
		Protection: s.protection,
		CheckOrigin: func(r *http.Request) bool {
			return middleware.OriginAllowed(r, origins)
		},
		System: handlers.SystemOptions{
			Version:   s.opts.Version,
			BuildTime: s.opts.BuildTime,
			Desktop:   s.opts.Desktop,
		},
	})

	engine.NoRoute(frontendHandler(s.opts.Frontend))
	return engine
}

// Handler returns the fully configured HTTP handler (middleware, API routes
// and static files), for tests and for hosts that do their own serving.
func (s *Server) Handler() http.Handler {
	return s.engine
}

// Start listens on Host:Port and serves in a background goroutine. Listen
// errors are returned here; the error that ends serving arrives on Done.
func (s *Server) Start() error {
	address := net.JoinHostPort(s.opts.Host, strconv.Itoa(s.opts.Port))
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return fmt.Errorf("cannot listen on %s: %w", address, err)
	}
	if err := s.attach(listener); err != nil {
		listener.Close()
		return err
	}
	go s.serve(listener)
	return nil
}

// Serve serves on a listener the caller created and blocks until the server
// stops. It returns nil after a clean Shutdown. The Host option still decides
// which Host headers are accepted, so it should match the listener.
func (s *Server) Serve(listener net.Listener) error {
	if err := s.attach(listener); err != nil {
		return err
	}
	return s.serve(listener)
}

// attach records the listener and starts the background work. A Server
// serves once.
func (s *Server) attach(listener net.Listener) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping {
		return http.ErrServerClosed
	}
	if s.started {
		return errors.New("the server has already been started")
	}
	s.started = true
	s.listener = listener
	s.url = listenerURL(s.opts.Host, listener.Addr())
	if tcp, ok := listener.Addr().(*net.TCPAddr); ok {
		s.tunnels.ReservePort(tcp.Port)
	}

	if !s.opts.disableJanitor {
		s.janitor.Start()
	}
	return nil
}

func (s *Server) serve(listener net.Listener) error {
	err := s.httpServer.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		err = nil
	}
	s.finish(err)
	return err
}

// finish publishes the terminal error once.
func (s *Server) finish(err error) {
	s.doneOnce.Do(func() {
		s.done <- err
		close(s.done)
	})
}

// listenerURL is the URL to reach the server at from this machine.
func listenerURL(host string, addr net.Addr) string {
	tcp, ok := addr.(*net.TCPAddr)
	if !ok {
		return "http://" + addr.String()
	}

	name := tcp.IP.String()
	switch {
	case host != "" && net.ParseIP(host) == nil:
		// Bound by name ("localhost"): keep the name the user chose.
		name = host
	case len(tcp.IP) == 0 || tcp.IP.IsUnspecified():
		// Bound to every interface: this machine reaches it on loopback.
		name = "127.0.0.1"
		if len(tcp.IP) != 0 && tcp.IP.To4() == nil {
			name = "::1"
		}
	}
	return "http://" + net.JoinHostPort(name, strconv.Itoa(tcp.Port))
}

// URL is the address of the running server, for example
// "http://127.0.0.1:53124". It is empty before Start or Serve.
func (s *Server) URL() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.url
}

// Addr is the address the server listens on, or nil before Start or Serve.
func (s *Server) Addr() net.Addr {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.listener == nil {
		return nil
	}
	return s.listener.Addr()
}

// Done receives the error that ended serving, nil after a clean shutdown, and
// is then closed.
func (s *Server) Done() <-chan error {
	return s.done
}

// Shutdown stops the server: it closes the open log and exec streams, stops
// the port forwards and the janitor, and shuts the HTTP server down, waiting
// for requests in flight until ctx is done. It is safe to call more than
// once; later calls return the first result.
func (s *Server) Shutdown(ctx context.Context) error {
	s.shutdownOnce.Do(func() {
		s.mu.Lock()
		s.stopping = true
		started := s.started
		s.mu.Unlock()

		s.streams.CancelAll(streams.ReasonShutdown)
		s.tunnels.Close()
		s.janitor.Stop()

		err := s.httpServer.Shutdown(ctx)

		// A stream that was accepted while the listener was closing.
		s.streams.CancelAll(streams.ReasonShutdown)
		if waitErr := s.streams.Wait(ctx); err == nil {
			err = waitErr
		}

		// Release handlers that are still running; after a clean shutdown
		// there are none left.
		s.cancelBase()
		if err != nil {
			// Out of time: drop the remaining connections.
			s.httpServer.Close()
		}

		if !started {
			s.finish(nil)
		}
		s.shutdownErr = err
	})
	return s.shutdownErr
}
