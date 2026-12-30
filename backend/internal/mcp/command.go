package mcp

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/waiyan/bridge/internal/aws"
)

// CommandName is the argument that makes a Bridge executable an MCP server.
const CommandName = "mcp"

// contextsVariable is the environment variable for -contexts.
const contextsVariable = "BRIDGE_MCP_CONTEXTS"

const usage = `Usage: %s mcp [--contexts a,b]

Runs a Model Context Protocol server on stdin and stdout, for an AI agent that
starts it. The agent can look at the clusters of your kubeconfig, signed in the
way Bridge does it, but cannot change them or read the value of a secret.

It opens no network port and ends when its input does. Every call is recorded in
~/.bridge/mcp-audit.log. The environment is used as it is: if your kubeconfig is
not ~/.kube/config, set KUBECONFIG in the agent's configuration of this server.

Options:
`

// Command runs the MCP server as a subcommand of an executable.
type Command struct {
	// Program is the name of the executable, for the usage text.
	Program string
	// Version is the version of Bridge.
	Version string
	// Protected is Options.Protected.
	Protected func(contextName string) bool
}

// Run serves until stdin ends or the process is told to stop, and returns the
// exit code. args are the arguments after "mcp".
func (c Command) Run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	contexts, err := c.parse(args, stderr)
	if errors.Is(err, flag.ErrHelp) {
		return 0
	}
	if err != nil {
		fmt.Fprintf(stderr, "%s mcp: %v\n", c.Program, err)
		return 2
	}

	// From here on stdout is for the protocol. Whatever else prints to it, in
	// this process or in a credential plugin of the kubeconfig, goes to stderr.
	if stdout == io.Writer(os.Stdout) {
		os.Stdout = os.Stderr
	}

	clusters, err := NewKubeconfigClusters()
	if err != nil {
		fmt.Fprintf(stderr, "%s mcp: %v\n", c.Program, err)
		return 1
	}
	server, err := NewServer(Options{
		Version:         c.Version,
		Clusters:        clusters,
		AllowedContexts: contexts,
		Protected:       c.Protected,
		Stderr:          stderr,
		AuditDir:        aws.NewStorage().Dir,
	})
	if err != nil {
		fmt.Fprintf(stderr, "%s mcp: %v\n", c.Program, err)
		return 1
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	err = server.Serve(ctx, stdin, stdout)

	// Exiting while AWS replaces the refresh token would end the sign-in of the
	// Bridge app too.
	wait, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	aws.WaitForRenewals(wait)

	if err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintf(stderr, "%s mcp: %v\n", c.Program, err)
		return 1
	}
	return 0
}

// parse returns the allowed contexts, nil for all of them.
func (c Command) parse(args []string, stderr io.Writer) ([]string, error) {
	flags := flag.NewFlagSet(CommandName, flag.ContinueOnError)
	flags.SetOutput(io.Discard) // the caller reports errors
	list := flags.String("contexts", os.Getenv(contextsVariable),
		"comma-separated contexts the agent may use; the others are refused and not listed\n(env "+contextsVariable+", default: every context of the kubeconfig)")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintf(stderr, usage, c.Program)
			flags.SetOutput(stderr)
			flags.PrintDefaults()
		}
		return nil, err
	}
	if flags.NArg() > 0 {
		return nil, fmt.Errorf("unexpected argument %q; see %s mcp --help", flags.Arg(0), c.Program)
	}

	given := *list != ""
	flags.Visit(func(f *flag.Flag) { given = given || f.Name == "contexts" })
	if !given {
		return nil, nil
	}
	var contexts []string
	for _, name := range strings.Split(*list, ",") {
		if name = strings.TrimSpace(name); name != "" {
			contexts = append(contexts, name)
		}
	}
	if len(contexts) == 0 {
		// Somebody wanted a limit. Without this it would be no limit at all.
		return nil, errors.New("the list of contexts is empty")
	}
	return contexts, nil
}
