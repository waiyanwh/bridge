package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/waiyan/bridge/internal/k8s"
)

func initialized(t *testing.T, reader *fakeReader, change func(*Options)) *client {
	t.Helper()
	server, stderr := newTestServer(t, reader, change)
	c := connect(t, server, stderr)
	c.initialize("2025-06-18")
	return c
}

func onePod(context.Context, string, string) ([]k8s.PodInfo, error) {
	return []k8s.PodInfo{{Name: "web-1", Namespace: "shop", Status: "Running <ok>"}}, nil
}

func TestInitializeNegotiatesTheVersion(t *testing.T) {
	for requested, want := range map[string]string{
		"2025-11-25": "2025-11-25", "2025-06-18": "2025-06-18", "2025-03-26": "2025-03-26", "2024-11-05": "2024-11-05",
		"2099-01-01": "2025-11-25", "1.0": "2025-11-25",
	} {
		server, stderr := newTestServer(t, nil, nil)
		c := connect(t, server, stderr)
		var result map[string]json.RawMessage
		if err := json.Unmarshal(c.initialize(requested).Result, &result); err != nil {
			t.Fatal(err)
		}
		if string(result["protocolVersion"]) != `"`+want+`"` || string(result["capabilities"]) != `{"tools":{}}` ||
			string(result["serverInfo"]) != `{"name":"bridge","version":"1.2.3"}` ||
			!strings.Contains(string(result["instructions"]), "read-only") || !strings.Contains(string(result["instructions"]), "`context`") {
			t.Errorf("%s: %s", requested, result)
		}
		if rest := c.close(); len(rest) != 0 {
			t.Errorf("unexpected output: %q", rest)
		}
	}
}

func TestToolsList(t *testing.T) {
	c := initialized(t, nil, nil)
	var result struct {
		Tools []struct {
			Name        string
			Description string
			InputSchema struct {
				Type                 string
				Properties           map[string]map[string]any
				Required             []string
				AdditionalProperties *bool
			}
			Annotations map[string]bool
		}
	}
	if err := json.Unmarshal(c.ask(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`).Result, &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Tools) < 20 || result.Tools[0].Name != "list_contexts" {
		t.Fatalf("%d tools", len(result.Tools))
	}
	for _, tool := range result.Tools {
		schema := tool.InputSchema
		if schema.Type != "object" || schema.Properties == nil || schema.AdditionalProperties == nil || *schema.AdditionalProperties {
			t.Errorf("%s: schema = %+v", tool.Name, schema)
		}
		if tool.Name != "list_contexts" && !slices.Contains(schema.Required, "context") {
			t.Errorf("%s does not require a context", tool.Name)
		}
		for _, name := range schema.Required {
			if schema.Properties[name] == nil {
				t.Errorf("%s requires %q, which it does not describe", tool.Name, name)
			}
		}
		for name, p := range schema.Properties {
			if !slices.Contains([]any{"string", "integer", "boolean"}, p["type"]) || p["description"] == "" || strings.ToLower(name) != name {
				t.Errorf("%s: %s = %v", tool.Name, name, p)
			}
		}
		if len(tool.Annotations) != 4 || !tool.Annotations["readOnlyHint"] || tool.Annotations["destructiveHint"] || !tool.Annotations["idempotentHint"] || tool.Annotations["openWorldHint"] {
			t.Errorf("%s: annotations = %v", tool.Name, tool.Annotations)
		}
		if tool.Description == "" || !strings.HasSuffix(tool.Description, ".") {
			t.Errorf("%s: description = %q", tool.Name, tool.Description)
		}
	}
}

func TestToolCall(t *testing.T) {
	var got []string
	c := initialized(t, &fakeReader{pods: func(ctx context.Context, namespace, selector string) ([]k8s.PodInfo, error) {
		got = append(got, namespace+"|"+selector)
		if _, ok := ctx.Deadline(); !ok {
			t.Error("the call has no time limit")
		}
		return onePod(ctx, namespace, selector)
	}}, nil)
	text, isError := c.call("list_pods", `{"context":"staging","namespace":"shop","label_selector":"app=web"}`)
	var result struct {
		Pods      []k8s.PodInfo
		Count     int
		Namespace string
	}
	if err := json.Unmarshal([]byte(text), &result); err != nil || isError || len(result.Pods) != 1 || result.Count != 1 || result.Namespace != "shop" {
		t.Errorf("result = %s", text)
	}
	if !strings.Contains(text, `"status":"Running <ok>"`) || strings.Contains(text, "truncated") {
		t.Errorf("result = %s", text)
	}
	if text, isError = c.call("list_pods", `{"context":"staging","namespace":null}`); isError || !strings.Contains(text, `"namespace":"all"`) {
		t.Errorf("result = %s", text)
	}
	if !slices.Equal(got, []string{"shop|app=web", "|"}) {
		t.Errorf("read %q", got)
	}
}

func TestProtocolErrors(t *testing.T) {
	server, stderr := newTestServer(t, nil, nil)
	c := connect(t, server, stderr)
	for _, test := range []struct {
		line, id string
		code     int
	}{
		{`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, `1`, codeInvalidRequest}, // not initialized
		{`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_contexts"}}`, `1`, codeInvalidRequest},
		{`{"jsonrpc":"2.0","id":2,"method":"initialize"}`, `2`, codeInvalidParams},
		{`{"jsonrpc":"2.0","id":2,"method":"initialize","params":[1]}`, `2`, codeInvalidParams},
	} {
		if a := c.ask(test.line); a.Error == nil || a.Error.Code != test.code || string(a.ID) != test.id {
			t.Errorf("%s: id %s, error %+v", test.line, a.ID, a.Error)
		}
	}
	// ping works at any time.
	if a := c.ask(`{"jsonrpc":"2.0","id":"p","method":"ping"}`); string(a.Result) != "{}" || string(a.ID) != `"p"` {
		t.Errorf("ping = %+v", a)
	}

	c.initialize("2025-06-18")
	for _, test := range []struct {
		line, id string
		code     int
	}{
		{`{"jsonrpc":"2.0","id":1,`, `null`, codeParseError},
		{`not json`, `null`, codeParseError},
		{`{"jsonrpc":"2.0","id":3,"method":"tools/run"}`, `3`, codeMethodNotFound},
		{`{"jsonrpc":"2.0","id":3,"method":"resources/list"}`, `3`, codeMethodNotFound},
		{`{"jsonrpc":"1.0","id":3,"method":"ping"}`, `3`, codeInvalidRequest},
		{`{"jsonrpc":"2.0","id":3}`, `3`, codeInvalidRequest},
		{`{"jsonrpc":"2.0","id":null,"method":"ping"}`, `null`, codeInvalidRequest},
		{`{"jsonrpc":"2.0","id":{"a":1},"method":"ping"}`, `null`, codeInvalidRequest},
		{`"text"`, `null`, codeInvalidRequest},
		{`[{"jsonrpc":"2.0","id":3,"method":"ping"}]`, `null`, codeInvalidRequest},
		{`{"jsonrpc":"2.0","id":4,"method":"tools/call"}`, `4`, codeInvalidParams},
		{`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":"x"}`, `4`, codeInvalidParams},
		{`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":7}}`, `4`, codeInvalidParams},
		{`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_contexts","arguments":[]}}`, `4`, codeInvalidParams},
		{`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"delete_pod","arguments":{}}}`, `4`, codeInvalidParams},
		{`{"jsonrpc":"2.0","id":4,"method":"tools/list","params":{"cursor":"x"}}`, `4`, codeInvalidParams},
		{`{"jsonrpc":"2.0","id":5,"method":"ping","params":"` + strings.Repeat("x", maxMessageBytes) + `"}`, `null`, codeInvalidRequest},
	} {
		if a := c.ask(test.line); a.Error == nil || a.Error.Code != test.code || string(a.ID) != test.id {
			t.Errorf("%.120s: id %s, error %+v", test.line, a.ID, a.Error)
		}
	}

	// Nothing of this has an answer.
	c.send(``, `  `, `{"jsonrpc":"2.0","method":"notifications/unknown"}`, `{"jsonrpc":"2.0","method":"ping"}`,
		`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":99}}`, `{"jsonrpc":"2.0","method":"notifications/cancelled"}`,
		`{"jsonrpc":"2.0","id":1,"result":{}}`)
	if a := c.ask("{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"ping\"}\r"); string(a.ID) != "7" {
		t.Errorf("the next answer is %+v", a)
	}
}

func TestArgumentErrorsAreResults(t *testing.T) {
	c := initialized(t, &fakeReader{}, nil)
	for _, test := range []struct{ tool, arguments, want string }{
		{"list_pods", `{}`, `"context" is required`},
		{"list_pods", `{"context":""}`, `"context" must not be empty`},
		{"list_pods", `{"context":7}`, `"context" must be a string`},
		{"list_pods", `{"context":"staging","ns":"x"}`, `no argument "ns". The arguments are: context, label_selector, namespace.`},
		{"list_pods", `{"context":"staging","namespace":"x/secrets"}`, `"namespace" is not a valid`},
		{"list_pods", `{"context":"staging","label_selector":"a in ("}`, `not a valid label selector`},
		{"get_pod", `{"context":"staging","namespace":"x"}`, `"name" is required`},
		{"get_pod", `{"context":"staging","namespace":"x","name":"../secrets/y"}`, `"name" is not a valid`},
		{"get_pod", `{"context":"staging","namespace":"x","name":".."}`, `"name" is not a valid`},
		{"get_pod_logs", `{"context":"staging","namespace":"x","name":"y","tail_lines":2001}`, `at most 2000`},
		{"get_pod_logs", `{"context":"staging","namespace":"x","name":"y","tail_lines":0}`, `at least 1`},
		{"get_pod_logs", `{"context":"staging","namespace":"x","name":"y","tail_lines":1.5}`, `whole number`},
		{"get_pod_logs", `{"context":"staging","namespace":"x","name":"y","previous":"yes"}`, `true or false`},
		{"get_pod_logs", `{"context":"staging","namespace":"x","name":"y","follow":true}`, `no argument "follow"`},
		{"get_workload", `{"context":"staging","namespace":"x","name":"y","kind":"pod"}`, `must be one of: deployment`},
		{"get_resource_yaml", `{"context":"staging","namespace":"x","name":"y","kind":"Secret"}`, `Secrets cannot be read`},
		{"get_resource_yaml", `{"context":"staging","namespace":"x","name":"y","kind":"secrets"}`, `Secrets cannot be read`},
		{"get_resource_yaml", `{"context":"staging","namespace":"x","name":"y","kind":"Widget"}`, `cannot be read. The kinds are:`},
		{"get_resource_yaml", `{"context":"staging","name":"y","kind":"Pod"}`, `"namespace" is required`},
		{"list_contexts", `{"context":"staging"}`, `no argument`},
	} {
		if text, isError := c.call(test.tool, test.arguments); !isError || !strings.Contains(text, test.want) {
			t.Errorf("%s %s: %v, %q", test.tool, test.arguments, isError, text)
		}
	}
}

func TestCancellation(t *testing.T) {
	started, stopped := make(chan struct{}), make(chan struct{})
	c := initialized(t, &fakeReader{pods: onePod, namespaces: func(ctx context.Context) ([]string, error) {
		close(started)
		<-ctx.Done()
		close(stopped)
		return nil, ctx.Err()
	}}, nil)
	c.send(`{"jsonrpc":"2.0","id":"slow","method":"tools/call","params":{"name":"list_namespaces","arguments":{"context":"staging"}}}`)
	<-started
	// The connection is not blocked meanwhile, and the id is taken.
	if a := c.ask(`{"jsonrpc":"2.0","id":"slow","method":"tools/call","params":{"name":"list_contexts"}}`); a.Error == nil || a.Error.Code != codeInvalidRequest {
		t.Errorf("duplicate id: %+v", a)
	}
	c.send(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"other","reason":"x"}}`)
	c.send(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"slow","reason":"x"}}`)
	<-stopped
	if text, isError := c.call("list_pods", `{"context":"staging"}`); isError {
		t.Errorf("the next call: %s", text)
	}
	if rest := c.close(); len(rest) != 0 {
		t.Errorf("a cancelled request was answered: %q", rest)
	}
	if log := c.stderr.String(); !strings.Contains(log, `"tool":"list_namespaces","context":"staging","outcome":"cancelled"`) {
		t.Errorf("log = %s", log)
	}
}

func TestConcurrentCallsAreBounded(t *testing.T) {
	const calls = 40
	var running, peak atomic.Int32
	c := initialized(t, &fakeReader{pods: func(_ context.Context, namespace, _ string) ([]k8s.PodInfo, error) {
		n := running.Add(1)
		defer running.Add(-1)
		for old := peak.Load(); n > old && !peak.CompareAndSwap(old, n); old = peak.Load() {
		}
		time.Sleep(5 * time.Millisecond)
		return []k8s.PodInfo{{Name: "of-" + namespace}}, nil
	}}, nil)
	go func() {
		for i := range calls {
			c.send(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"method":"tools/call","params":{"name":"list_pods","arguments":{"context":"staging","namespace":"n%d"}}}`, i, i))
		}
	}()
	seen := map[string]bool{}
	for range calls {
		a := c.receive()
		if text, isError := a.tool(t); isError || !strings.Contains(text, `"of-n`+string(a.ID)+`"`) {
			t.Errorf("id %s: %s", a.ID, text)
		}
		seen[string(a.ID)] = true
	}
	if len(seen) != calls || peak.Load() < 2 || peak.Load() > 8 {
		t.Errorf("%d answers, %d at a time", len(seen), peak.Load())
	}
}

func TestTimeoutAndPanic(t *testing.T) {
	server, stderr := newTestServer(t, &fakeReader{
		namespaces: func(ctx context.Context) ([]string, error) { <-ctx.Done(); return nil, errors.New("closed") },
		pods:       func(context.Context, string, string) ([]k8s.PodInfo, error) { panic("cluster data") },
	}, nil)
	server.callTimeout = 20 * time.Millisecond
	c := connect(t, server, stderr)
	c.initialize("2025-06-18")
	if text, isError := c.call("list_namespaces", `{"context":"staging"}`); !isError || !strings.Contains(text, "did not answer in time") {
		t.Errorf("timeout = %q", text)
	}
	if text, isError := c.call("list_pods", `{"context":"staging"}`); !isError || strings.Contains(text, "cluster data") {
		t.Errorf("panic = %q", text)
	}
	if log := stderr.String(); strings.Contains(log, "cluster data") || !strings.Contains(log, "failed with a panic") || !strings.Contains(log, `"outcome":"timeout"`) {
		t.Errorf("log = %s", log)
	}
}

// `printf ... | bridge mcp` closes the input right after the last request.
func TestRequestsBeforeTheEndAreAnswered(t *testing.T) {
	c := initialized(t, &fakeReader{pods: func(ctx context.Context, n, s string) ([]k8s.PodInfo, error) {
		time.Sleep(50 * time.Millisecond)
		return onePod(ctx, n, s)
	}}, nil)
	c.send(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_pods","arguments":{"context":"staging"}}}`)
	if rest := c.close(); len(rest) != 1 || !strings.Contains(rest[0], "web-1") {
		t.Errorf("rest = %q", rest)
	}
}

func TestEndOfInputStopsCalls(t *testing.T) {
	started := make(chan struct{})
	server, stderr := newTestServer(t, &fakeReader{namespaces: func(ctx context.Context) ([]string, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	}}, nil)
	server.drainTimeout = 10 * time.Millisecond
	c := connect(t, server, stderr)
	c.initialize("2025-06-18")
	c.send(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_namespaces","arguments":{"context":"staging"}}}`)
	<-started
	if rest := c.close(); len(rest) != 0 {
		t.Errorf("rest = %q", rest)
	}
}

func TestBatchesOfOldVersions(t *testing.T) {
	server, stderr := newTestServer(t, &fakeReader{pods: onePod}, nil)
	c := connect(t, server, stderr)
	c.initialize("2025-03-26")
	c.send(`[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/x"},7,{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_pods","arguments":{"context":"staging"}}}]`)
	var answers []answer
	if err := json.Unmarshal([]byte(c.line()), &answers); err != nil || len(answers) != 3 || string(answers[0].ID) != "1" || answers[1].Error == nil || string(answers[2].ID) != "2" {
		t.Errorf("answers = %+v, %v", answers, err)
	}
	if a := c.ask(`[]`); a.Error == nil || a.Error.Code != codeInvalidRequest {
		t.Errorf("empty batch = %+v", a)
	}
	c.send(`[{"jsonrpc":"2.0","method":"notifications/x"}]`)
	if rest := c.close(); len(rest) != 0 {
		t.Errorf("rest = %q", rest)
	}
}

func TestContextsAreLimited(t *testing.T) {
	clusters := &fakeClusters{reader: &fakeReader{pods: onePod}}
	c := initialized(t, nil, func(o *Options) { o.Clusters, o.AllowedContexts = clusters, []string{"staging", "missing"} })
	text, _ := c.call("list_contexts", `{}`)
	if want := `{"contexts":[{"name":"staging","cluster":"s","awsRoleMapped":false}],"count":1}`; text != want {
		t.Errorf("contexts = %s", text)
	}
	if text, isError := c.call("list_pods", `{"context":"staging"}`); isError {
		t.Error(text)
	}
	refused, isError := c.call("list_pods", `{"context":"production"}`)
	if !isError || strings.Contains(refused, "production") || strings.Contains(refused, "staging") {
		t.Errorf("production = %q", refused)
	}
	// Whether a context exists is nobody's business either.
	if unknown, _ := c.call("list_pods", `{"context":"missing"}`); unknown != refused {
		t.Errorf("missing = %q", unknown)
	}
	if slices.Contains(clusters.asked, "production") {
		t.Error("a refused context was opened")
	}
}

func TestProtectedIsShownWhenKnown(t *testing.T) {
	c := initialized(t, nil, func(o *Options) { o.Protected = func(name string) bool { return name == "production" } })
	text, _ := c.call("list_contexts", `{}`)
	want := `{"contexts":[{"name":"production","cluster":"p","awsRoleMapped":true,"protected":true},{"name":"staging","cluster":"s","awsRoleMapped":false,"protected":false}],"count":2}`
	if text != want {
		t.Errorf("contexts = %s", text)
	}
}
