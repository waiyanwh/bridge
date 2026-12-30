package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestMCPRunsWithoutAWindow(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	kubeconfig := filepath.Join(home, "kubeconfig")
	if err := os.WriteFile(kubeconfig, []byte(`{"apiVersion":"v1","kind":"Config",
		"clusters":[{"name":"c","cluster":{"server":"https://127.0.0.1:1"}}],
		"contexts":[{"name":"from-the-environment","context":{"cluster":"c","user":"u"}}],
		"users":[{"name":"u","user":{}}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KUBECONFIG", kubeconfig)

	// As started by an app: no terminal, and a login shell that would tell.
	asked := filepath.Join(home, "shell-was-asked")
	if runtime.GOOS != "windows" {
		shell := filepath.Join(home, "shell")
		if err := os.WriteFile(shell, []byte("#!/bin/sh\n: > '"+asked+"'\n"), 0o700); err != nil {
			t.Fatal(err)
		}
		t.Setenv("SHELL", shell)
	}
	t.Setenv("TERM", "")
	t.Setenv("BRIDGE_SKIP_SHELL_ENV", "")

	input := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_contexts"}}
`
	var stdout, stderr bytes.Buffer
	code, handled := runWithoutWindow([]string{"mcp"}, strings.NewReader(input), &stdout, &stderr)
	if !handled || code != 0 {
		t.Fatalf("handled = %v, code = %d, stderr = %s", handled, code, &stderr)
	}
	lines := strings.Split(strings.TrimSpace(stdout.String()), "\n")
	if len(lines) != 2 || !json.Valid([]byte(lines[0])) || !strings.Contains(lines[0], `"name":"bridge"`) || !strings.Contains(lines[1], "from-the-environment") {
		t.Errorf("stdout = %s", &stdout)
	}
	if _, err := os.Stat(asked); err == nil {
		t.Error("the login shell was asked for its environment")
	}
}

func TestMCPHelp(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code, handled := runWithoutWindow([]string{"mcp", "--help"}, strings.NewReader(""), &stdout, &stderr)
	if !handled || code != 0 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "Usage: Bridge mcp") {
		t.Errorf("handled = %v, code = %d, stdout = %q, stderr = %q", handled, code, &stdout, &stderr)
	}
}

func TestEverythingElseStartsTheApp(t *testing.T) {
	for _, args := range [][]string{nil, {}, {"-psn_0_12345"}, {"MCP"}, {"--mcp"}, {"x", "mcp"}, {printEnvFlag, "more"}} {
		var stdout, stderr bytes.Buffer
		if _, handled := runWithoutWindow(args, strings.NewReader(""), &stdout, &stderr); handled || stdout.Len()+stderr.Len() > 0 {
			t.Errorf("%q: handled = %v, output = %q %q", args, handled, &stdout, &stderr)
		}
	}
}

func TestPrintEnvironmentIsStillHandled(t *testing.T) {
	var stdout bytes.Buffer
	if code, handled := runWithoutWindow([]string{printEnvFlag}, nil, &stdout, nil); !handled || code != 0 {
		t.Fatalf("handled = %v, code = %d", handled, code)
	}
	if _, ok := parseEnvironment(stdout.Bytes()); !ok {
		t.Error("the environment was not printed")
	}
}
