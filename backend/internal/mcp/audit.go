package mcp

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/waiyan/bridge/internal/filelock"
)

const (
	auditFileName = "mcp-audit.log"

	// maxAuditBytes is the size at which the log is rotated. One old file is
	// kept.
	maxAuditBytes = 5 << 20

	// maxAuditField bounds what a caller can put into a line.
	maxAuditField = 253
)

// auditEntry says that a tool was called, on what, and how it went. It has no
// room for other arguments or for what the call returned.
type auditEntry struct {
	Time       time.Time `json:"time"`
	Tool       string    `json:"tool"`
	Context    string    `json:"context,omitempty"`
	Namespace  string    `json:"namespace,omitempty"`
	Name       string    `json:"name,omitempty"`
	Outcome    string    `json:"outcome"`
	DurationMS int64     `json:"durationMs"`
}

// auditLog writes every entry as a line of JSON to stderr and to a file. JSON
// keeps a line break in an argument from forging another entry.
type auditLog struct {
	stderr io.Writer
	// dir returns the directory of the file.
	dir      func() (string, error)
	maxBytes int64

	mu     sync.Mutex
	failed bool // reported once
}

func (a *auditLog) write(entry auditEntry) {
	for _, field := range []*string{&entry.Tool, &entry.Context, &entry.Namespace, &entry.Name} {
		if len(*field) > maxAuditField {
			*field = (*field)[:maxAuditField]
		}
	}
	line, err := encode(entry)
	if err != nil {
		return
	}
	line = append(line, '\n')

	a.mu.Lock()
	defer a.mu.Unlock()
	fmt.Fprintf(a.stderr, "[mcp] %s", line)
	if err := a.append(line); err != nil && !a.failed {
		a.failed = true
		fmt.Fprintf(a.stderr, "[mcp] The audit file cannot be written; calls are only logged here: %v\n", err)
	}
}

// append adds a line to the file. The file is opened for every line, because
// another MCP server may have rotated it.
func (a *auditLog) append(line []byte) error {
	if a.dir == nil {
		return errors.New("there is no directory for it")
	}
	dir, err := a.dir()
	if err != nil {
		return err
	}
	path := filepath.Join(dir, auditFileName)
	if a.isFull(path) {
		a.rotate(path)
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(line)
	return errors.Join(err, file.Close())
}

func (a *auditLog) isFull(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Size() >= a.maxBytes
}

// rotate moves the file away. Two servers must not both do so, or the second
// would replace the old entries with the few new ones. If it does not work out
// the file just grows until the next line.
func (a *auditLog) rotate(path string) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	release, err := filelock.Acquire(ctx, path+".lock", 30*time.Second)
	if err != nil {
		return
	}
	defer release()
	if a.isFull(path) {
		// Windows does not rename over a file somebody has open.
		_ = os.Rename(path, path+".1")
	}
}
