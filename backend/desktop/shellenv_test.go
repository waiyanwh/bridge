package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestParseEnvironmentIgnoresProfileNoise(t *testing.T) {
	output := []byte("Welcome back!\n" + envStartMarker +
		"KUBECONFIG=/home/me/.kube/prod:/home/me/.kube/dev\x00" +
		"PATH=/opt/homebrew/bin:/usr/bin\x00" +
		"MULTILINE=first\nsecond\x00" +
		"EMPTY=\x00" +
		"WITH_EQUALS=a=b=c\x00" +
		envEndMarker + "\nbye\n")

	got, ok := parseEnvironment(output)
	if !ok {
		t.Fatal("parseEnvironment did not find the markers")
	}
	want := map[string]string{
		"KUBECONFIG":  "/home/me/.kube/prod:/home/me/.kube/dev",
		"PATH":        "/opt/homebrew/bin:/usr/bin",
		"MULTILINE":   "first\nsecond",
		"EMPTY":       "",
		"WITH_EQUALS": "a=b=c",
	}
	if len(got) != len(want) {
		t.Fatalf("got %d variables, want %d: %v", len(got), len(want), got)
	}
	for name, value := range want {
		if got[name] != value {
			t.Errorf("%s = %q, want %q", name, got[name], value)
		}
	}
}

func TestParseEnvironmentDropsShellOnlyVariables(t *testing.T) {
	output := []byte(envStartMarker + "PWD=/tmp\x00SHLVL=2\x00TERM=dumb\x00_=/usr/bin/env\x00BRIDGE_SELF=/Applications/Bridge.app/bridge\x00HOME=/home/me\x00" + envEndMarker)

	got, ok := parseEnvironment(output)
	if !ok {
		t.Fatal("parseEnvironment did not find the markers")
	}
	if len(got) != 1 || got["HOME"] != "/home/me" {
		t.Fatalf("got %v, want only HOME", got)
	}
}

// fish has no positional parameters, and it is not always installed where the
// tests run, so the command is also checked as text.
func TestPrintEnvCommandIsPortable(t *testing.T) {
	if want := `exec "$BRIDGE_SELF" --bridge-print-environment`; printEnvCommand != want {
		t.Fatalf("printEnvCommand = %q, want %q", printEnvCommand, want)
	}
	for _, unsupported := range []string{"$1", "$@", "${"} {
		if strings.Contains(printEnvCommand, unsupported) {
			t.Errorf("fish does not understand %s in %q", unsupported, printEnvCommand)
		}
	}
}

func TestParseEnvironmentRejectsIncompleteOutput(t *testing.T) {
	for name, output := range map[string][]byte{
		"empty":         nil,
		"no markers":    []byte("PATH=/usr/bin\n"),
		"no end marker": []byte(envStartMarker + "PATH=/usr/bin\x00"),
	} {
		if _, ok := parseEnvironment(output); ok {
			t.Errorf("%s: parseEnvironment accepted incomplete output", name)
		}
	}
}

func TestPrintEnvironmentRoundTrips(t *testing.T) {
	t.Setenv("BRIDGE_TEST_VALUE", "line one\nline two = x")

	var out bytes.Buffer
	printEnvironment(&out)

	got, ok := parseEnvironment(out.Bytes())
	if !ok {
		t.Fatal("parseEnvironment did not find the markers printEnvironment wrote")
	}
	if got["BRIDGE_TEST_VALUE"] != "line one\nline two = x" {
		t.Errorf("BRIDGE_TEST_VALUE = %q", got["BRIDGE_TEST_VALUE"])
	}
}

func TestSafeFilename(t *testing.T) {
	for input, want := range map[string]string{
		"pod-logs.txt":           "pod-logs.txt",
		"../../etc/passwd":       "passwd",
		`C:\Users\me\kubeconfig`: "kubeconfig",
		".hidden":                "hidden",
		"":                       "bridge-export.txt",
		"   ":                    "bridge-export.txt",
		"name: with \"quotes\"?": "name- with -quotes--",
		"line\nbreak.yaml":       "line-break.yaml",
	} {
		if got := safeFilename(input); got != want {
			t.Errorf("safeFilename(%q) = %q, want %q", input, got, want)
		}
	}
}
