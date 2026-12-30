package handlers

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/streams"
)

const (
	// CloseCodeContextSwitched is the WebSocket close code sent when a stream
	// ends because the active Kubernetes context is no longer the one the
	// stream was opened for. The close reason is streams.ReasonContextSwitched.
	CloseCodeContextSwitched = 4001

	// wsWriteTimeout bounds one write. A client that stopped reading must not
	// pin a goroutine and a cluster connection forever.
	wsWriteTimeout = 30 * time.Second

	// wsCloseTimeout bounds each step of the closing handshake.
	wsCloseTimeout = time.Second

	// wsLogReadLimit is the largest message accepted on a log stream, where
	// clients have nothing to send but control frames.
	wsLogReadLimit = 64 * 1024

	// wsExecReadLimit is the largest single terminal input message (a paste).
	wsExecReadLimit = 4 << 20

	// maxLogLineBytes is the longest log line sent as one message. Longer
	// lines are sent in pieces.
	maxLogLineBytes = 1 << 20
)

// errContextSwitched reports that the active context is not the one a stream
// was requested for.
var errContextSwitched = errors.New("the active Kubernetes context changed")

// StreamOptions is what the WebSocket handlers need from the server.
type StreamOptions struct {
	// Registry tracks active streams so they can be closed when the context
	// is switched or the server shuts down. A private one is used when nil.
	Registry *streams.Registry

	// CheckOrigin decides whether the Origin of a WebSocket handshake is
	// acceptable. When nil only same-origin handshakes (and handshakes
	// without an Origin header) are accepted.
	CheckOrigin func(r *http.Request) bool
}

func (o StreamOptions) registry() *streams.Registry {
	if o.Registry != nil {
		return o.Registry
	}
	return streams.NewRegistry()
}

func (o StreamOptions) upgrader() websocket.Upgrader {
	checkOrigin := o.CheckOrigin
	if checkOrigin == nil {
		checkOrigin = func(r *http.Request) bool { return middleware.OriginAllowed(r, nil) }
	}
	return websocket.Upgrader{
		CheckOrigin:     checkOrigin,
		ReadBufferSize:  1024,
		WriteBufferSize: 1024,
	}
}

// wsStream is one WebSocket connection that streams data from a cluster.
//
// It owns the rules gorilla/websocket leaves to the application: all data
// writes go through one mutex (a connection supports a single concurrent
// writer), every write has a deadline, and the connection is closed with a
// close frame that tells the client why.
type wsStream struct {
	conn   *websocket.Conn
	ctx    context.Context
	cancel context.CancelFunc

	unregister func()
	readerDone chan struct{}

	writeMu sync.Mutex

	mu          sync.Mutex
	closeCode   int    // close code to send; 0 means a normal closure
	closeReason string // why the stream was ended early, if it was
}

// newWSStream wraps an upgraded connection and registers it, so that from
// this point on a context switch or a shutdown cancels ctx.
//
// The caller must start exactly one readLoop and must call finish.
func newWSStream(parent context.Context, conn *websocket.Conn, registry *streams.Registry, readLimit int64) *wsStream {
	ctx, cancel := context.WithCancel(parent)
	s := &wsStream{
		conn:       conn,
		ctx:        ctx,
		cancel:     cancel,
		readerDone: make(chan struct{}),
	}
	conn.SetReadLimit(readLimit)
	s.unregister = registry.Register(func(reason string) {
		code := websocket.CloseGoingAway
		if reason == streams.ReasonContextSwitched {
			code = CloseCodeContextSwitched
		}
		s.abort(code, reason)
	})
	return s
}

// abort ends the stream early. The first code and reason given are the ones
// the client is told when the connection is closed.
func (s *wsStream) abort(code int, reason string) {
	s.mu.Lock()
	if s.closeCode == 0 {
		s.closeCode, s.closeReason = code, reason
	}
	s.mu.Unlock()
	s.cancel()
}

// active reports whether the stream has not been cancelled yet.
func (s *wsStream) active() bool {
	return s.ctx.Err() == nil
}

// readLoop reads client messages until the connection fails or is closed,
// then cancels the stream. It is the connection's only reader, and it is also
// what notices that the client went away, so onMessage must not block.
// onMessage may be nil; if it returns an error the loop ends.
func (s *wsStream) readLoop(onMessage func(messageType int, data []byte) error) {
	defer close(s.readerDone)
	defer s.cancel()
	for {
		messageType, data, err := s.conn.ReadMessage()
		if err != nil {
			return
		}
		if onMessage == nil {
			continue
		}
		if err := onMessage(messageType, data); err != nil {
			return
		}
	}
}

func (s *wsStream) writeMessage(messageType int, data []byte) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.conn.SetWriteDeadline(time.Now().Add(wsWriteTimeout))
	return s.conn.WriteMessage(messageType, data)
}

func (s *wsStream) writeJSON(v interface{}) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.conn.SetWriteDeadline(time.Now().Add(wsWriteTimeout))
	return s.conn.WriteJSON(v)
}

// activeClient returns the connection to stream from. expected is the context
// the client asked for (empty when it did not say); if it is not the active
// one the stream is ended as "context switched" and an error is returned.
//
// Everything the stream does afterwards must use the returned client, never a
// second lookup, so the stream stays on one cluster.
func (s *wsStream) activeClient(service *k8s.Service, expected string) (k8s.ActiveClient, error) {
	active, err := service.ActiveClient(s.ctx)
	if errors.Is(err, k8s.ErrContextChanged) {
		s.abort(CloseCodeContextSwitched, streams.ReasonContextSwitched)
		return k8s.ActiveClient{}, errContextSwitched
	}
	if err != nil {
		return k8s.ActiveClient{}, err
	}
	if expected != "" && active.Context != expected {
		s.abort(CloseCodeContextSwitched, streams.ReasonContextSwitched)
		return k8s.ActiveClient{}, errContextSwitched
	}
	if !s.active() {
		// Cancelled while the client was being looked up.
		return k8s.ActiveClient{}, errContextSwitched
	}
	return active, nil
}

// finish ends the stream. It tells the client why with a close frame, waits
// briefly for the client's side of the closing handshake, closes the
// connection and removes the stream from the registry.
func (s *wsStream) finish() {
	s.cancel()

	s.mu.Lock()
	code, reason := s.closeCode, s.closeReason
	s.mu.Unlock()
	if code == 0 {
		code = websocket.CloseNormalClosure
	}

	err := s.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(code, reason), time.Now().Add(wsCloseTimeout))
	if err == nil {
		// Reading on until the client answers lets it receive everything that
		// was sent before the close frame.
		select {
		case <-s.readerDone:
		case <-time.After(wsCloseTimeout):
		}
	}

	s.conn.Close()
	s.unregister()
}

// forEachLine calls fn for every line read from r, without its line
// terminator. The slice is only valid during the call. A line longer than
// maxLogLineBytes is delivered in pieces instead of ending the stream.
func forEachLine(r io.Reader, fn func(line []byte) error) error {
	reader := bufio.NewReaderSize(r, 64*1024)
	var pending []byte
	splitting := false // the previous piece ended in the middle of a line
	for {
		chunk, isPrefix, err := reader.ReadLine()
		if err != nil {
			if len(pending) > 0 {
				if ferr := fn(pending); ferr != nil {
					return ferr
				}
			}
			if err == io.EOF {
				return nil
			}
			return err
		}

		if !isPrefix && len(pending) == 0 {
			// The common case: a whole line in one read. An empty rest
			// of a line that was already delivered in pieces is not a line.
			if len(chunk) > 0 || !splitting {
				if err := fn(chunk); err != nil {
					return err
				}
			}
			splitting = false
			continue
		}

		pending = append(pending, chunk...)
		if isPrefix && len(pending) < maxLogLineBytes {
			continue
		}
		if err := fn(pending); err != nil {
			return err
		}
		splitting = isPrefix
		pending = pending[:0]
	}
}

// textFrame returns data as a valid WebSocket text payload. Browsers fail a
// connection that delivers invalid UTF-8 in a text message, so one line of
// binary output would otherwise end the whole stream.
func textFrame(data []byte) []byte {
	if utf8.Valid(data) {
		return data
	}
	return bytes.ToValidUTF8(data, []byte("\uFFFD"))
}
