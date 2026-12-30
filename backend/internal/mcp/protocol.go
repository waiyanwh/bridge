package mcp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
)

// The wire format: JSON-RPC 2.0, one message per line.

// protocolVersions are the versions of the protocol the server speaks, the
// newest first. They differ in nothing this server uses except for batches.
var protocolVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}

// firstVersionWithoutBatches is the version that removed JSON-RPC batches.
const firstVersionWithoutBatches = "2025-06-18"

// negotiateVersion returns the version to use with a client that asks for
// requested. A client that does not speak the answer disconnects.
func negotiateVersion(requested string) string {
	if slices.Contains(protocolVersions, requested) {
		return requested
	}
	return protocolVersions[0]
}

// Error codes of JSON-RPC.
const (
	codeParseError     = -32700
	codeInvalidRequest = -32600
	codeMethodNotFound = -32601
	codeInvalidParams  = -32602
	codeInternalError  = -32603
)

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func rpcErrorf(code int, format string, args ...any) *rpcError {
	return &rpcError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// message is an incoming request, notification or response.
type message struct {
	JSONRPC string `json:"jsonrpc"`
	// ID is nil when absent, which makes a request a notification.
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  json.RawMessage `json:"error"`
}

// response is an outgoing message. Exactly one of Result and Error is set.
type response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

func reply(id json.RawMessage, result any, err *rpcError) *response {
	if id == nil {
		id = json.RawMessage("null")
	}
	if err != nil {
		result = nil
	}
	return &response{JSONRPC: "2.0", ID: id, Result: result, Error: err}
}

// idKey returns a comparable form of a request id. ok is false for anything but
// a string or a number, which are the ids the protocol allows.
func idKey(id json.RawMessage) (key string, ok bool) {
	decoder := json.NewDecoder(bytes.NewReader(id))
	decoder.UseNumber()
	var value any
	if decoder.Decode(&value) != nil {
		return "", false
	}
	switch value := value.(type) {
	case string:
		return "s" + value, true
	case json.Number:
		return "n" + value.String(), true
	}
	return "", false
}

type initializeParams struct {
	ProtocolVersion string `json:"protocolVersion"`
}

type initializeResult struct {
	ProtocolVersion string         `json:"protocolVersion"`
	Capabilities    capabilities   `json:"capabilities"`
	ServerInfo      implementation `json:"serverInfo"`
	Instructions    string         `json:"instructions"`
}

type capabilities struct {
	Tools struct{} `json:"tools"`
}

type implementation struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type listToolsParams struct {
	Cursor string `json:"cursor"`
}

type listToolsResult struct {
	Tools []toolDescription `json:"tools"`
}

type toolDescription struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema inputSchema     `json:"inputSchema"`
	Annotations toolAnnotations `json:"annotations"`
}

type toolAnnotations struct {
	ReadOnlyHint    bool `json:"readOnlyHint"`
	DestructiveHint bool `json:"destructiveHint"`
	IdempotentHint  bool `json:"idempotentHint"`
	OpenWorldHint   bool `json:"openWorldHint"`
}

type callToolParams struct {
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
}

type callToolResult struct {
	Content []textContent `json:"content"`
	IsError bool          `json:"isError,omitempty"`
}

type textContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

func textResult(text string, isError bool) callToolResult {
	return callToolResult{Content: []textContent{{Type: "text", Text: text}}, IsError: isError}
}

type cancelledParams struct {
	RequestID json.RawMessage `json:"requestId"`
}

// encode returns value as compact JSON. Unlike json.Marshal it leaves <, > and &
// alone: nothing here ends up in HTML, and logs are full of them.
func encode(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buffer.Bytes(), []byte("\n")), nil
}

// isObject reports whether raw is a JSON object.
func isObject(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 0 && trimmed[0] == '{'
}
