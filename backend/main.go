package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/mcp"
	"github.com/waiyan/bridge/internal/protection"
	"github.com/waiyan/bridge/internal/server"
)

// Set at build time: -ldflags "-X main.Version=... -X main.BuildTime=...".
var (
	Version   = "dev"
	BuildTime = ""
)

const (
	defaultPort     = "8080"
	shutdownTimeout = 5 * time.Second
)

func main() {
	// `bridge mcp` is another program: a server for an AI agent on stdin and
	// stdout. It starts neither the HTTP server nor anything that belongs to it.
	if len(os.Args) > 1 && os.Args[1] == mcp.CommandName {
		command := mcp.Command{Program: "bridge", Version: Version, Protected: protectedContexts()}
		os.Exit(command.Run(os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
	}

	if err := run(); err != nil {
		log.Printf("ERROR: %v", err)
		os.Exit(1)
	}
}

func run() error {
	// Command-line flags. Each falls back to an environment variable.
	portFlag := flag.String("port", "", "HTTP server port (overrides the PORT env var, default: "+defaultPort+")")
	hostFlag := flag.String("host", envOr("BRIDGE_HOST", server.DefaultHost),
		"address to listen on (env BRIDGE_HOST). Anything but a loopback address exposes the API to the network")
	originsFlag := flag.String("allowed-origins", os.Getenv("BRIDGE_ALLOWED_ORIGINS"),
		"comma-separated extra origins that may use the API, e.g. http://localhost:3000 for the Vite dev server (env BRIDGE_ALLOWED_ORIGINS)")
	hostsFlag := flag.String("allowed-hosts", os.Getenv("BRIDGE_ALLOWED_HOSTS"),
		"comma-separated host names Bridge may be opened with besides localhost and its own address, e.g. this machine's name or a reverse proxy (env BRIDGE_ALLOWED_HOSTS)")
	authFlag := flag.Bool("auth", envBool("BRIDGE_AUTH"),
		"require a session token; the link to open is printed at startup (env BRIDGE_AUTH=1)")
	flag.Parse()

	// Get port: CLI flag > environment variable > default
	portText := *portFlag
	if portText == "" {
		portText = os.Getenv("PORT")
	}
	if portText == "" {
		portText = defaultPort
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 0 || port > 65535 {
		return fmt.Errorf("invalid port %q: expected a number between 0 and 65535", portText)
	}

	frontend, err := frontendAssets()
	if err != nil {
		return fmt.Errorf("the web application is not embedded in this binary: %w", err)
	}

	token := ""
	if *authFlag {
		if token, err = newSessionToken(); err != nil {
			return fmt.Errorf("cannot generate a session token: %w", err)
		}
	}

	srv, err := server.New(server.Options{
		Host:           *hostFlag,
		Port:           port,
		Frontend:       frontend,
		AllowedOrigins: splitList(*originsFlag),
		AllowedHosts:   splitList(*hostsFlag),
		AuthToken:      token,
		Version:        Version,
		BuildTime:      BuildTime,
	})
	if err != nil {
		return fmt.Errorf("%w\nHint: Bridge needs a kubeconfig at ~/.kube/config, or set the KUBECONFIG environment variable", err)
	}

	if !middleware.IsLoopbackHost(*hostFlag) {
		if token == "" {
			log.Printf("WARNING: Bridge is listening on %s, which other machines can reach, and the API is NOT authenticated. "+
				"Anyone who can connect can read secrets, open shells in pods and change the cluster with your credentials. "+
				"Use -host 127.0.0.1 (the default), or at least add -auth.", *hostFlag)
		} else {
			log.Printf("WARNING: Bridge is listening on %s, which other machines can reach. The session token is sent over plain HTTP; "+
				"anyone on the network path can read it. Prefer -host 127.0.0.1 (the default).", *hostFlag)
		}
	}

	if middleware.IsWildcardHost(*hostFlag) {
		log.Printf("WARNING: %s accepts requests addressed to localhost or to an IP address. "+
			"To open Bridge by a host name, list the name in -allowed-hosts; other names are refused.", *hostFlag)
	}

	if err := srv.Start(); err != nil {
		return err
	}

	log.Printf("Bridge %s is running at %s", Version, srv.URL())
	if token != "" {
		// The only place the token is ever printed.
		fmt.Fprintf(os.Stderr, "Open: %s/auth?token=%s\n", srv.URL(), token)
	}

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)

	select {
	case err := <-srv.Done():
		// The listener failed; there is nothing left to shut down gracefully.
		if err != nil {
			return fmt.Errorf("server stopped: %w", err)
		}
		return nil
	case sig := <-signals:
		log.Printf("Received %s, shutting down", sig)
		// A second signal ends the process immediately.
		signal.Stop(signals)
	}

	ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		return fmt.Errorf("shutdown did not finish cleanly: %w", err)
	}
	log.Printf("Bridge stopped")
	return nil
}

// newSessionToken returns 32 random bytes as hex.
func newSessionToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

func envOr(name, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(name)); value != "" {
		return value
	}
	return fallback
}

func envBool(name string) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(name))) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// splitList splits a comma-separated list, dropping empty entries.
func splitList(value string) []string {
	var items []string
	for _, item := range strings.Split(value, ",") {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	return items
}

// protectedContexts tells the MCP server which contexts are protected, so that
// list_contexts can say so to the agent. The server is read-only either way;
// the flag only tells the agent where to be careful. It reads the user's
// setting on every call, so a change in the app shows without a restart.
func protectedContexts() func(contextName string) bool {
	store := protection.NewStore()
	return func(contextName string) bool { return store.State(contextName).Protected }
}
