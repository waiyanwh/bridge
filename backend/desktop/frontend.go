package main

import (
	"bytes"
	"io"
	"io/fs"
	"time"
)

const indexFile = "index.html"

// shellFrontend returns the web application with its index.html marked as
// running inside the desktop shell on the given platform:
//
//	<html data-shell="desktop" data-platform="darwin" lang="en">
//
// The mark is in the document itself, so styles that depend on it apply from
// the first paint and nothing shifts once the page has asked the server what
// it runs in.
func shellFrontend(dist fs.FS, platform string) (fs.FS, error) {
	original, err := fs.ReadFile(dist, indexFile)
	if err != nil {
		return nil, err
	}

	marked, ok := markDocument(original, platform)
	if !ok {
		// Not the document the build produces (the placeholder used by
		// tests, for instance): serve it as it is.
		return dist, nil
	}
	return &overlayFS{base: dist, name: indexFile, data: marked}, nil
}

// markDocument adds the shell attributes to the opening <html> tag.
func markDocument(document []byte, platform string) ([]byte, bool) {
	tag := []byte("<html")
	at := bytes.Index(bytes.ToLower(document), tag)
	if at < 0 {
		return nil, false
	}
	end := at + len(tag)
	// "<html>" or "<html lang=...>", not "<htmlfoo".
	if end >= len(document) || !bytes.ContainsRune([]byte(" \t\r\n>"), rune(document[end])) {
		return nil, false
	}
	for _, r := range platform {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') {
			return nil, false
		}
	}

	attributes := ` data-shell="desktop" data-platform="` + platform + `"`
	marked := make([]byte, 0, len(document)+len(attributes))
	marked = append(marked, document[:end]...)
	marked = append(marked, attributes...)
	marked = append(marked, document[end:]...)
	return marked, true
}

// overlayFS is base with one file replaced by data held in memory.
type overlayFS struct {
	base fs.FS
	name string
	data []byte
}

func (o *overlayFS) Open(name string) (fs.File, error) {
	if name == o.name {
		return &memoryFile{Reader: bytes.NewReader(o.data), name: o.name, size: int64(len(o.data))}, nil
	}
	return o.base.Open(name)
}

// memoryFile is a read-only, seekable file.
type memoryFile struct {
	*bytes.Reader
	name   string
	size   int64
	closed bool
}

var (
	_ fs.File       = (*memoryFile)(nil)
	_ io.ReadSeeker = (*memoryFile)(nil)
)

func (f *memoryFile) Stat() (fs.FileInfo, error) { return memoryInfo{name: f.name, size: f.size}, nil }

func (f *memoryFile) Read(p []byte) (int, error) {
	if f.closed {
		return 0, &fs.PathError{Op: "read", Path: f.name, Err: fs.ErrClosed}
	}
	return f.Reader.Read(p)
}

func (f *memoryFile) Close() error {
	if f.closed {
		return &fs.PathError{Op: "close", Path: f.name, Err: fs.ErrClosed}
	}
	f.closed = true
	return nil
}

type memoryInfo struct {
	name string
	size int64
}

func (i memoryInfo) Name() string       { return i.name }
func (i memoryInfo) Size() int64        { return i.size }
func (i memoryInfo) Mode() fs.FileMode  { return 0o444 }
func (i memoryInfo) ModTime() time.Time { return time.Time{} }
func (i memoryInfo) IsDir() bool        { return false }
func (i memoryInfo) Sys() any           { return nil }
