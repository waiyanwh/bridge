//go:build darwin || linux

package main

import (
	"context"
	"log"
	"os"
	"os/exec"
	"runtime"
	"time"
)

const shellEnvironmentTimeout = 6 * time.Second

// loadShellEnvironment gives an app started from Finder, the Dock or a desktop
// launcher the environment a terminal would have.
//
// Such an app does not see what the shell profile sets. For Bridge that means
// a KUBECONFIG pointing somewhere else is ignored, so it would show different
// clusters than kubectl does, and credential helpers named in a kubeconfig
// (aws, gke-gcloud-auth-plugin, kubelogin) are not found because PATH lacks
// Homebrew and friends. Asking the user's login shell for its environment
// keeps Bridge on the same clusters, with the same credentials, as their
// terminal.
func loadShellEnvironment() {
	// Started from a terminal: the environment is already the shell's.
	if os.Getenv("TERM") != "" || os.Getenv("BRIDGE_SKIP_SHELL_ENV") != "" {
		return
	}

	self, err := os.Executable()
	if err != nil {
		return
	}
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/sh"
		if runtime.GOOS == "darwin" {
			shell = "/bin/zsh"
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), shellEnvironmentTimeout)
	defer cancel()

	cmd := shellEnvironmentCommand(ctx, shell, self)
	output, runErr := cmd.Output()

	variables, ok := parseEnvironment(output)
	if !ok {
		// A profile that fails without a terminal must not stop Bridge.
		log.Printf("Could not read the login shell environment (%v); continuing with the launcher's.", runErr)
		return
	}
	applyEnvironment(variables)
}

// shellEnvironmentCommand asks shell to run self with printEnvFlag.
func shellEnvironmentCommand(ctx context.Context, shell, self string) *exec.Cmd {
	// Login and interactive, so both the profile and the rc file are read:
	// people set KUBECONFIG and PATH in either.
	cmd := exec.CommandContext(ctx, shell, "-l", "-i", "-c", printEnvCommand)
	cmd.Env = append(os.Environ(), selfVariable+"="+self)
	cmd.Stdin = nil
	cmd.Stderr = nil
	cmd.WaitDelay = time.Second
	return cmd
}
