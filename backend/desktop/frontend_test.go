package main

import (
	"io"
	"io/fs"
	"strings"
	"testing"
	"testing/fstest"
)

func TestMarkDocument(t *testing.T) {
	for name, test := range map[string]struct {
		document string
		want     string
		ok       bool
	}{
		"with attributes": {"<!DOCTYPE html>\n<html lang=\"en\">\n<head>", "<!DOCTYPE html>\n<html data-shell=\"desktop\" data-platform=\"darwin\" lang=\"en\">\n<head>", true},
		"bare tag":        {"<html><body>", "<html data-shell=\"desktop\" data-platform=\"darwin\"><body>", true},
		"upper case":      {"<HTML LANG=\"en\">", "<HTML data-shell=\"desktop\" data-platform=\"darwin\" LANG=\"en\">", true},
		"no html tag":     {"<!doctype html><title>Bridge</title>", "", false},
		"lookalike tag":   {"<htmlx>", "", false},
		"truncated":       {"<html", "", false},
		"empty":           {"", "", false},
	} {
		got, ok := markDocument([]byte(test.document), "darwin")
		if ok != test.ok || string(got) != test.want {
			t.Errorf("%s: markDocument = %q, %v; want %q, %v", name, got, ok, test.want, test.ok)
		}
	}
}

func TestMarkDocumentRejectsUnexpectedPlatform(t *testing.T) {
	if _, ok := markDocument([]byte("<html>"), `x" onload="alert(1)`); ok {
		t.Fatal("markDocument accepted a platform that is not a plain word")
	}
}

func TestShellFrontendMarksOnlyTheIndex(t *testing.T) {
	dist := fstest.MapFS{
		"index.html":    {Data: []byte("<!DOCTYPE html>\n<html lang=\"en\"><head></head></html>")},
		"assets/app.js": {Data: []byte("console.log('<html>')")},
		"favicon.svg":   {Data: []byte("<svg/>")},
	}

	frontend, err := shellFrontend(dist, "linux")
	if err != nil {
		t.Fatal(err)
	}

	index, err := fs.ReadFile(frontend, "index.html")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(index), `<html data-shell="desktop" data-platform="linux" lang="en">`) {
		t.Errorf("index.html is not marked: %s", index)
	}

	script, err := fs.ReadFile(frontend, "assets/app.js")
	if err != nil {
		t.Fatal(err)
	}
	if string(script) != "console.log('<html>')" {
		t.Errorf("another file was changed: %s", script)
	}

	// The server looks files up with Stat and serves them with Seek.
	info, err := fs.Stat(frontend, "index.html")
	if err != nil {
		t.Fatal(err)
	}
	if !info.Mode().IsRegular() || info.Size() != int64(len(index)) {
		t.Errorf("Stat reports mode %v and size %d for %d bytes", info.Mode(), info.Size(), len(index))
	}

	file, err := frontend.Open("index.html")
	if err != nil {
		t.Fatal(err)
	}
	seeker, ok := file.(io.ReadSeeker)
	if !ok {
		t.Fatal("the marked index.html cannot seek")
	}
	if end, err := seeker.Seek(0, io.SeekEnd); err != nil || end != int64(len(index)) {
		t.Errorf("Seek to the end = %d, %v", end, err)
	}
	if err := file.Close(); err != nil {
		t.Errorf("Close: %v", err)
	}
	if _, err := file.Read(make([]byte, 1)); err == nil {
		t.Error("Read succeeded on a closed file")
	}
}

func TestShellFrontendKeepsAnUnexpectedIndex(t *testing.T) {
	dist := fstest.MapFS{"index.html": {Data: []byte("<!doctype html><title>Bridge</title>")}}

	frontend, err := shellFrontend(dist, "darwin")
	if err != nil {
		t.Fatal(err)
	}
	index, err := fs.ReadFile(frontend, "index.html")
	if err != nil {
		t.Fatal(err)
	}
	if string(index) != "<!doctype html><title>Bridge</title>" {
		t.Errorf("index.html was changed: %s", index)
	}
}

func TestShellFrontendNeedsAnIndex(t *testing.T) {
	if _, err := shellFrontend(fstest.MapFS{}, "darwin"); err == nil {
		t.Fatal("shellFrontend accepted a frontend without index.html")
	}
}
