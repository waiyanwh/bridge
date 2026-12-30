package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/waiyan/bridge/internal/k8s"
)

// fakeReader answers with the functions that are set and panics on the others:
// the embedded interface is nil.
type fakeReader struct {
	Reader
	namespaces func(ctx context.Context) ([]string, error)
	pods       func(ctx context.Context, namespace, selector string) ([]k8s.PodInfo, error)
	logs       func(options LogOptions) string
	configMap  *k8s.ConfigMapInfo
	yaml       func(kind, namespace, name string) string
}

func (f *fakeReader) Namespaces(ctx context.Context) ([]string, error) { return f.namespaces(ctx) }
func (f *fakeReader) Pods(ctx context.Context, namespace, selector string) ([]k8s.PodInfo, error) {
	return f.pods(ctx, namespace, selector)
}
func (f *fakeReader) PodLogs(_ context.Context, _, _ string, options LogOptions) (string, io.ReadCloser, error) {
	return "main", io.NopCloser(strings.NewReader(f.logs(options))), nil
}
func (f *fakeReader) ConfigMap(context.Context, string, string) (*k8s.ConfigMapInfo, error) {
	return f.configMap, nil
}
func (f *fakeReader) ResourceYAML(_ context.Context, kind, namespace, name string) (string, error) {
	return f.yaml(kind, namespace, name), nil
}

// fakeClusters has the contexts staging and production.
type fakeClusters struct {
	reader *fakeReader
	mu     sync.Mutex
	asked  []string
}

func (f *fakeClusters) Contexts() ([]k8s.ContextSummary, error) {
	return []k8s.ContextSummary{{Name: "production", Cluster: "p", AWSRoleMapped: true}, {Name: "staging", Cluster: "s"}}, nil
}

func (f *fakeClusters) Reader(name string) (Reader, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, name)
	if name != "staging" && name != "production" {
		return nil, k8s.ErrUnknownContext
	}
	return f.reader, nil
}

// lockedBuffer may be read while the server writes to it.
type lockedBuffer struct {
	mu     sync.Mutex
	buffer bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buffer.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buffer.String()
}

// client talks to a server over in-memory pipes.
type client struct {
	t      *testing.T
	in     *io.PipeWriter
	lines  chan string // what the server wrote, closed at its end
	served chan error
	stderr *lockedBuffer
}

func newTestServer(t *testing.T, reader *fakeReader, change func(*Options)) (*Server, *lockedBuffer) {
	t.Helper()
	stderr, dir := &lockedBuffer{}, t.TempDir()
	options := Options{Version: "1.2.3", Clusters: &fakeClusters{reader: reader}, Stderr: stderr, AuditDir: func() (string, error) { return dir, nil }}
	if change != nil {
		change(&options)
	}
	server, err := NewServer(options)
	if err != nil {
		t.Fatal(err)
	}
	return server, stderr
}

func connect(t *testing.T, server *Server, stderr *lockedBuffer) *client {
	t.Helper()
	inReader, inWriter := io.Pipe()
	outReader, outWriter := io.Pipe()
	c := &client{t: t, in: inWriter, lines: make(chan string, 100), served: make(chan error, 1), stderr: stderr}
	go func() {
		c.served <- server.Serve(context.Background(), inReader, outWriter)
		outWriter.Close()
	}()
	go func() {
		defer close(c.lines)
		reader := bufio.NewReader(outReader)
		for {
			line, err := reader.ReadString('\n')
			if line != "" {
				c.lines <- line
			}
			if err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() { inWriter.Close() })
	return c
}

func (c *client) send(lines ...string) {
	c.t.Helper()
	for _, line := range lines {
		if _, err := io.WriteString(c.in, line+"\n"); err != nil {
			c.t.Fatal(err)
		}
	}
}

// answer is a response as a client sees it.
type answer struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *rpcError       `json:"error"`
}

// tool returns the text of the result of a tool call.
func (a answer) tool(t *testing.T) (text string, isError bool) {
	t.Helper()
	var result callToolResult
	if err := json.Unmarshal(a.Result, &result); err != nil || len(result.Content) != 1 || result.Content[0].Type != "text" {
		t.Fatalf("not a tool result: %s, error %+v", a.Result, a.Error)
	}
	return result.Content[0].Text, result.IsError
}

func (c *client) line() string {
	c.t.Helper()
	select {
	case line, ok := <-c.lines:
		if !ok {
			c.t.Fatal("the server closed the connection")
		}
		return line
	case <-time.After(10 * time.Second):
		c.t.Fatal("no answer")
	}
	return ""
}

func (c *client) receive() answer {
	c.t.Helper()
	line := c.line()
	var a answer
	decoder := json.NewDecoder(strings.NewReader(line))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&a); err != nil || a.JSONRPC != "2.0" || (a.Result == nil) == (a.Error == nil) || !strings.HasSuffix(line, "\n") {
		c.t.Fatalf("not a response: %q (%v)", line, err)
	}
	return a
}

func (c *client) ask(line string) answer {
	c.t.Helper()
	c.send(line)
	return c.receive()
}

func (c *client) initialize(version string) answer {
	c.t.Helper()
	a := c.ask(`{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"` + version + `","capabilities":{"roots":{}},"clientInfo":{"name":"test","version":"1"}}}`)
	c.send(`{"jsonrpc":"2.0","method":"notifications/initialized"}`)
	return a
}

func (c *client) call(tool, arguments string) (text string, isError bool) {
	c.t.Helper()
	return c.ask(`{"jsonrpc":"2.0","id":"call","method":"tools/call","params":{"name":"` + tool + `","arguments":` + arguments + `}}`).tool(c.t)
}

// close ends the input and returns what the server still wrote.
func (c *client) close() (rest []string) {
	c.t.Helper()
	c.in.Close()
	for line := range c.lines {
		rest = append(rest, line)
	}
	if err := <-c.served; err != nil {
		c.t.Errorf("Serve: %v", err)
	}
	return rest
}
