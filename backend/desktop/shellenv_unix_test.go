//go:build darwin || linux

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Runs the real command in every shell this machine has, with an empty home
// directory so that nobody's profile is read. Before the fix the path was
// passed as "$1", which fish does not know.
func TestShellEnvironmentCommandWorksInEveryShell(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{"HOME", "ZDOTDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME"} {
		t.Setenv(name, home)
	}
	t.Setenv("ENV", "")
	t.Setenv("BRIDGE_TEST_VALUE", "from the parent")

	// Stands in for the Bridge binary. The path has characters that a shell
	// would interpret if it were part of the script text.
	dir := filepath.Join(t.TempDir(), `Bridge's "$HOME" (beta).app`)
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	self := filepath.Join(dir, "bridge")
	script := "#!/bin/sh\n" +
		`[ "$#" = 1 ] && [ "$1" = "` + printEnvFlag + `" ] || exit 3` + "\n" +
		`printf '\000__BRIDGE_ENV_START__\000'` + "\n" +
		`printf 'BRIDGE_TEST_VALUE=%s\000BRIDGE_SELF=%s\000' "$BRIDGE_TEST_VALUE" "$BRIDGE_SELF"` + "\n" +
		`printf '\000__BRIDGE_ENV_END__\000'` + "\n"
	if err := os.WriteFile(self, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	for _, shell := range []string{"sh", "bash", "zsh", "fish"} {
		t.Run(shell, func(t *testing.T) {
			path, err := exec.LookPath(shell)
			if err != nil {
				t.Skipf("%s is not installed", shell)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()

			output, err := shellEnvironmentCommand(ctx, path, self).Output()
			variables, ok := parseEnvironment(output)
			if !ok {
				t.Fatalf("no environment in the output (%v): %q", err, output)
			}
			if variables["BRIDGE_TEST_VALUE"] != "from the parent" {
				t.Errorf("BRIDGE_TEST_VALUE = %q", variables["BRIDGE_TEST_VALUE"])
			}
			if value, found := variables[selfVariable]; found {
				t.Errorf("%s=%q became part of the imported environment", selfVariable, value)
			}
		})
	}
}
