package mcp

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func readAudit(t *testing.T, path string) (entries []map[string]any) {
	t.Helper()
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(strings.TrimSuffix(string(content), "\n"), "\n") {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("%q: %v", line, err)
		}
		entries = append(entries, entry)
	}
	return entries
}

func TestEveryCallIsAudited(t *testing.T) {
	dir := t.TempDir()
	c := initialized(t, &fakeReader{pods: onePod, logs: func(LogOptions) string { return "log-content" }}, func(o *Options) {
		o.AuditDir = func() (string, error) { return dir, nil }
	})
	c.call("list_pods", `{"context":"staging","namespace":"shop","label_selector":"free=text"}`)
	c.call("get_pod_logs", `{"context":"production","namespace":"shop","name":"web-1"}`)
	c.call("list_pods", `{"context":"gone\"}"}`)
	c.call("list_pods", `{"context":"staging","namespace":"free text\n{}"}`)
	c.ask(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"free text"}}`)
	c.ask(`{"jsonrpc":"2.0","id":1,"method":"tools/call"}`)
	c.ask(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	c.close()

	path := filepath.Join(dir, auditFileName)
	entries := readAudit(t, path)
	want := []map[string]any{
		{"tool": "list_pods", "context": "staging", "namespace": "shop", "outcome": "ok"},
		{"tool": "get_pod_logs", "context": "production", "namespace": "shop", "name": "web-1", "outcome": "ok"},
		{"tool": "list_pods", "context": `gone"}`, "outcome": "context_unavailable"},
		{"tool": "list_pods", "outcome": "invalid_arguments"},
		{"tool": "(unknown)", "outcome": "unknown_tool"},
		{"tool": "(none)", "outcome": "invalid_arguments"},
	}
	if len(entries) != len(want) {
		t.Fatalf("%d entries, want %d", len(entries), len(want))
	}
	for i, entry := range entries {
		if _, err := time.Parse(time.RFC3339Nano, entry["time"].(string)); err != nil {
			t.Error(err)
		}
		if _, ok := entry["durationMs"].(float64); !ok || len(entry) != len(want[i])+2 {
			t.Errorf("entry %d = %v", i, entry)
		}
		for key, value := range want[i] {
			if entry[key] != value {
				t.Errorf("entry %d: %s = %v, want %v", i, key, entry[key], value)
			}
		}
	}
	content, _ := os.ReadFile(path)
	for _, text := range []string{"free", "log-content"} {
		if strings.Contains(string(content)+c.stderr.String(), text) {
			t.Errorf("%q was logged", text)
		}
	}
	if strings.Count(c.stderr.String(), `"outcome"`) != len(want) {
		t.Errorf("stderr = %s", c.stderr)
	}
	if info, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, %v", info.Mode(), err)
	}
}

func TestAuditRotationBySeveralServers(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, auditFileName)
	if err := os.WriteFile(path, []byte(`{"tool":"before"}`+"\n"+strings.Repeat("{}\n", 700)), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path+".1", []byte("older\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 4 {
		log := &auditLog{stderr: &lockedBuffer{}, dir: func() (string, error) { return dir, nil }, maxBytes: 2000}
		for range 5 {
			wg.Add(1)
			go func() { defer wg.Done(); log.write(auditEntry{Tool: "after"}) }()
		}
	}
	wg.Wait()

	// Rotated once: nothing that was logged is lost.
	old := readAudit(t, path+".1")
	if old[0]["tool"] != "before" {
		t.Errorf("the old file starts with %v", old[0])
	}
	after := 0
	for _, entry := range append(old, readAudit(t, path)...) {
		if entry["tool"] == "after" {
			after++
		}
	}
	files, _ := os.ReadDir(dir)
	if after != 20 || len(files) != 2 {
		t.Errorf("%d of 20 entries, files = %v", after, files)
	}
}

func TestAuditFailureDoesNotFailTheCall(t *testing.T) {
	c := initialized(t, &fakeReader{pods: onePod}, func(o *Options) {
		o.AuditDir = func() (string, error) { return "", errors.New("no storage") }
	})
	for range 3 {
		if text, isError := c.call("list_pods", `{"context":"staging"}`); isError {
			t.Error(text)
		}
	}
	if log := c.stderr.String(); strings.Count(log, "no storage") != 1 || strings.Count(log, `"outcome":"ok"`) != 3 {
		t.Errorf("log = %s", log)
	}
}
