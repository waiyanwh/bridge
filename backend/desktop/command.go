package main

import (
	"io"

	"github.com/waiyan/bridge/internal/mcp"
	"github.com/waiyan/bridge/internal/protection"
)

// runWithoutWindow does what the arguments ask for when that is something else
// than the app. handled is false when the app is to be started.
//
//   - printEnvFlag: a login shell runs this binary to hand over its environment;
//     see shellenv_unix.go.
//   - mcp: an AI agent runs this binary as its MCP server on stdin and stdout.
//     Unlike the app, the server does not import the environment of the login
//     shell. That would run the user's shell profile whenever an agent starts,
//     and could point the server at other clusters than the agent's
//     configuration says. An agent whose own environment lacks KUBECONFIG or a
//     PATH to the user's credential helpers sets them in that configuration.
func runWithoutWindow(args []string, stdin io.Reader, stdout, stderr io.Writer) (code int, handled bool) {
	switch {
	case len(args) == 1 && args[0] == printEnvFlag:
		printEnvironment(stdout)
		return 0, true
	case len(args) > 0 && args[0] == mcp.CommandName:
		store := protection.NewStore()
		command := mcp.Command{
			Program: appName,
			Version: version,
			// Read on every call, so a change made in the app shows at once.
			Protected: func(contextName string) bool { return store.State(contextName).Protected },
		}
		return command.Run(args[1:], stdin, stdout, stderr), true
	}
	return 0, false
}
