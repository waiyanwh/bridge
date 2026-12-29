package main

import (
	"bytes"
	"io"
	"os"
	"strings"
)

// printEnvFlag makes this binary print its environment and exit. A login shell
// is asked to run it; what it prints is the environment a terminal would have.
const printEnvFlag = "--bridge-print-environment"

// selfVariable names this binary to the login shell. It is set only for that
// shell and never becomes part of the imported environment.
const selfVariable = "BRIDGE_SELF"

// printEnvCommand is what the login shell runs. It must mean the same in sh,
// bash, zsh and fish, which rules out positional parameters ("$1"): fish has
// none. The path is in a variable, not in the text, so it may contain any
// character.
const printEnvCommand = `exec "$` + selfVariable + `" ` + printEnvFlag

const (
	envStartMarker = "\x00__BRIDGE_ENV_START__\x00"
	envEndMarker   = "\x00__BRIDGE_ENV_END__\x00"
)

// Variables that describe the shell that printed them, not the user's setup.
var shellOnlyVariables = map[string]bool{
	"_": true, "PWD": true, "OLDPWD": true, "SHLVL": true, "TERM": true,
	"TERM_PROGRAM": true, "TERM_PROGRAM_VERSION": true, "TERM_SESSION_ID": true,
	"COLUMNS": true, "LINES": true, "PS1": true, "PS2": true, "PROMPT": true,
	selfVariable: true,
}

// printEnvironment writes every variable as NAME=value, separated by NUL and
// wrapped in markers, so banners a shell profile prints cannot be mistaken
// for it and values may span lines.
func printEnvironment(w io.Writer) {
	var out bytes.Buffer
	out.WriteString(envStartMarker)
	for _, entry := range os.Environ() {
		out.WriteString(entry)
		out.WriteByte(0)
	}
	out.WriteString(envEndMarker)
	_, _ = w.Write(out.Bytes())
}

// parseEnvironment reads what printEnvironment wrote, ignoring anything a
// shell profile printed around it. ok is false when the markers are missing.
func parseEnvironment(output []byte) (variables map[string]string, ok bool) {
	start := bytes.LastIndex(output, []byte(envStartMarker))
	if start < 0 {
		return nil, false
	}
	body := output[start+len(envStartMarker):]
	end := bytes.Index(body, []byte(envEndMarker))
	if end < 0 {
		return nil, false
	}

	variables = make(map[string]string)
	for _, entry := range bytes.Split(body[:end], []byte{0}) {
		name, value, found := strings.Cut(string(entry), "=")
		if !found || name == "" || shellOnlyVariables[name] {
			continue
		}
		variables[name] = value
	}
	return variables, true
}

// applyEnvironment makes the process environment match the shell's. Values are
// never logged: they routinely hold credentials.
func applyEnvironment(variables map[string]string) {
	for name, value := range variables {
		_ = os.Setenv(name, value)
	}
}
