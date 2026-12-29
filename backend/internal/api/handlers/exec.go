package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/streams"
	"k8s.io/client-go/tools/remotecommand"
)

// execInputBufferLimit is how much terminal input may wait to be delivered to
// the container. A session whose process stopped reading is ended when this
// much has piled up, instead of holding input in memory without bound.
const execInputBufferLimit = 8 << 20

var errExecInputOverflow = errors.New("terminal input overflow")

// ExecHandler handles exec WebSocket connections
type ExecHandler struct {
	k8sService *k8s.Service
	registry   *streams.Registry
	upgrader   websocket.Upgrader
}

// NewExecHandler creates a new ExecHandler
func NewExecHandler(k8sService *k8s.Service, opts StreamOptions) *ExecHandler {
	return &ExecHandler{
		k8sService: k8sService,
		registry:   opts.registry(),
		upgrader:   opts.upgrader(),
	}
}

// ResizeMessage represents a terminal resize message from the client
type ResizeMessage struct {
	Type string `json:"type"`
	Rows uint16 `json:"rows"`
	Cols uint16 `json:"cols"`
}

// parseResize reports whether a client message is a terminal resize request
// rather than terminal input.
func parseResize(data []byte) (remotecommand.TerminalSize, bool) {
	if len(data) == 0 || data[0] != '{' {
		return remotecommand.TerminalSize{}, false
	}
	var msg ResizeMessage
	if err := json.Unmarshal(data, &msg); err != nil || msg.Type != "resize" {
		return remotecommand.TerminalSize{}, false
	}
	return remotecommand.TerminalSize{Width: msg.Cols, Height: msg.Rows}, true
}

// terminalSizeQueue implements remotecommand.TerminalSizeQueue. It keeps only
// the most recent size that has not been applied yet.
type terminalSizeQueue struct {
	sizes chan remotecommand.TerminalSize
	done  <-chan struct{}
}

func newTerminalSizeQueue(done <-chan struct{}) *terminalSizeQueue {
	return &terminalSizeQueue{
		sizes: make(chan remotecommand.TerminalSize, 1),
		done:  done,
	}
}

// push queues a size, replacing one that is still waiting. It never blocks.
// It must only be called from one goroutine at a time.
func (q *terminalSizeQueue) push(size remotecommand.TerminalSize) {
	for {
		select {
		case q.sizes <- size:
			return
		default:
		}
		select {
		case <-q.sizes:
		default:
		}
	}
}

// Next returns the next size to apply, or nil when the session is over.
func (q *terminalSizeQueue) Next() *remotecommand.TerminalSize {
	select {
	case size := <-q.sizes:
		return &size
	case <-q.done:
		return nil
	}
}

// stdinBuffer carries terminal input from the WebSocket read loop to the
// executor. Write never blocks, so the read loop always keeps reading and
// notices a client that went away; Read blocks until there is input.
type stdinBuffer struct {
	mu     sync.Mutex
	cond   *sync.Cond
	data   []byte
	limit  int
	closed bool
}

func newStdinBuffer(limit int) *stdinBuffer {
	b := &stdinBuffer{limit: limit}
	b.cond = sync.NewCond(&b.mu)
	return b
}

func (b *stdinBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return 0, io.ErrClosedPipe
	}
	if len(b.data)+len(p) > b.limit {
		return 0, errExecInputOverflow
	}
	b.data = append(b.data, p...)
	b.cond.Signal()
	return len(p), nil
}

// Read copies at most len(p) bytes of pending input. The rest stays queued for
// the next call, whatever the size of the message it arrived in.
func (b *stdinBuffer) Read(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for len(b.data) == 0 && !b.closed {
		b.cond.Wait()
	}
	if len(b.data) == 0 {
		return 0, io.EOF
	}
	n := copy(p, b.data)
	b.data = b.data[n:]
	if len(b.data) == 0 {
		b.data = nil // let a large paste be collected
	}
	return n, nil
}

// Close ends the input: pending and future reads return io.EOF once the
// buffered input is consumed, and further writes fail.
func (b *stdinBuffer) Close() error {
	b.mu.Lock()
	b.closed = true
	b.mu.Unlock()
	b.cond.Broadcast()
	return nil
}

// execOutput sends the container's output to the client as binary messages.
type execOutput struct {
	stream *wsStream
}

func (w execOutput) Write(p []byte) (int, error) {
	if err := w.stream.writeMessage(websocket.BinaryMessage, p); err != nil {
		return 0, err
	}
	return len(p), nil
}

// Exec handles GET /api/v1/exec WebSocket connection
// Query parameters: namespace, pod, container, command
func (h *ExecHandler) Exec(c *gin.Context) {
	namespace := c.Query("namespace")
	podName := c.Query("pod")
	container := c.Query("container")
	command := c.Query("command")

	if namespace == "" || podName == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "namespace and pod are required"})
		return
	}

	// Upgrade to WebSocket
	conn, err := h.upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		log.Printf("Failed to upgrade to WebSocket: %v", err)
		return
	}

	// Registered before the client is looked up: a context switch from here
	// on cancels the session, so it can never keep a shell open in a cluster
	// the UI no longer shows.
	stream := newWSStream(c.Request.Context(), conn, h.registry, wsExecReadLimit)
	defer stream.finish()
	ctx := stream.ctx

	stdin := newStdinBuffer(execInputBufferLimit)
	defer stdin.Close()
	sizes := newTerminalSizeQueue(ctx.Done())

	// Send initial size
	sizes.push(remotecommand.TerminalSize{Width: 80, Height: 24})

	go stream.readLoop(func(_ int, data []byte) error {
		if size, ok := parseResize(data); ok {
			sizes.push(size)
			return nil
		}
		if _, err := stdin.Write(data); err != nil {
			if errors.Is(err, errExecInputOverflow) {
				stream.abort(websocket.CloseMessageTooBig, errExecInputOverflow.Error())
			}
			return err
		}
		return nil
	})

	active, err := stream.activeClient(h.k8sService, c.Query(middleware.ContextQueryParam))
	if err != nil {
		if !errors.Is(err, errContextSwitched) {
			h.sendError(stream, "Client not ready: "+err.Error())
		}
		return
	}

	// Get the first container if not specified
	if container == "" {
		name, err := k8s.DefaultContainerName(ctx, active.Clientset, namespace, podName)
		if err != nil {
			h.sendError(stream, "Failed to get pod: "+err.Error())
			return
		}
		container = name
	}

	// Build command array - try shells in order of preference
	var cmdArray []string
	if command != "" {
		// If a specific command is provided, use it
		cmdArray = []string{command}
	} else {
		// Use /bin/sh -c to run a command that finds the best available shell
		// This tries bash first (best experience), then ash (Alpine), then falls back to sh
		cmdArray = []string{
			"/bin/sh", "-c",
			"if [ -x /bin/bash ]; then exec /bin/bash -l; elif [ -x /bin/ash ]; then exec /bin/ash; else exec /bin/sh; fi",
		}
	}

	// The request URL and the transport come from the same snapshot.
	executor, err := k8s.NewPodExecutor(active, namespace, podName, container, cmdArray)
	if err != nil {
		h.sendError(stream, "Failed to create executor: "+err.Error())
		return
	}

	output := execOutput{stream: stream}

	// Run the exec stream
	err = executor.StreamWithContext(ctx, remotecommand.StreamOptions{
		Stdin:             stdin,
		Stdout:            output,
		Stderr:            output,
		Tty:               true,
		TerminalSizeQueue: sizes,
	})

	if err != nil && stream.active() {
		log.Printf("Exec stream error: %v", err)
		h.sendError(stream, "Exec failed: "+err.Error())
	}
}

// sendError shows a failure in the client's terminal. A session that was
// cancelled (client gone, context switched, shutdown) gets no message; its
// close frame says why it ended.
func (h *ExecHandler) sendError(stream *wsStream, msg string) {
	if !stream.active() {
		return
	}
	stream.writeMessage(websocket.TextMessage, textFrame([]byte("\r\n\033[31mError: "+msg+"\033[0m\r\n")))
}

// Ensure interfaces are implemented
var (
	_ io.Reader                       = (*stdinBuffer)(nil)
	_ io.Writer                       = (*stdinBuffer)(nil)
	_ io.Writer                       = execOutput{}
	_ remotecommand.TerminalSizeQueue = (*terminalSizeQueue)(nil)
)
