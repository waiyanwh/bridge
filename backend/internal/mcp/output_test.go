package mcp

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"testing"
	"testing/iotest"
	"unicode/utf8"

	"github.com/waiyan/bridge/internal/k8s"
)

func decode(t *testing.T, text string) map[string]any {
	t.Helper()
	var value map[string]any
	if err := json.Unmarshal([]byte(text), &value); err != nil {
		t.Fatalf("not a JSON object: %v in %.200s", err, text)
	}
	return value
}

func TestRenderCutsLists(t *testing.T) {
	pods := make([]k8s.PodInfo, 1000)
	for i := range pods {
		pods[i].Name = fmt.Sprintf("web-%d", i)
	}
	text, err := render(listing("pods", pods, ""), 10_000)
	if err != nil || len(text) > 10_000 || len(text) < 9_000 {
		t.Fatalf("%d bytes, %v", len(text), err)
	}
	result := decode(t, text)
	kept := result["pods"].([]any)
	if result["truncated"] != true || result["total"].(map[string]any)["pods"] != 1000.0 || result["count"] != 1000.0 || len(kept) == 0 || kept[0].(map[string]any)["name"] != "web-0" {
		t.Errorf("%d kept, result = %.300s", len(kept), text)
	}

	// A short list next to a long one stays whole.
	text, err = render(k8s.WorkloadList{Deployments: make([]k8s.DeploymentInfo, 3), Jobs: make([]k8s.JobInfo, 500)}, 10_000)
	if err != nil || len(text) > 10_000 {
		t.Fatalf("%d bytes, %v", len(text), err)
	}
	result = decode(t, text)
	if total := result["total"].(map[string]any); len(result["deployments"].([]any)) != 3 || total["jobs"] != 500.0 || len(total) != 1 {
		t.Errorf("total = %v", total)
	}

	if _, err := render(map[string]any{"labels": strings.Repeat("x", 20_000)}, 10_000); err == nil {
		t.Error("something without a list was cut")
	}
	if text, err := render(listing("pods", pods[:1], ""), 10_000); err != nil || strings.Contains(text, "truncated") {
		t.Errorf("result = %s, %v", text, err)
	}
}

func TestLogsAreCutAtTheStart(t *testing.T) {
	var log strings.Builder
	for i := range 40_000 {
		// Escaping makes this several times as long.
		fmt.Fprintf(&log, "line %d \x1b[31m\"é\"\x1b[0m\n", i)
	}
	var asked LogOptions
	c := initialized(t, &fakeReader{logs: func(options LogOptions) string { asked = options; return log.String() }}, nil)
	text, isError := c.call("get_pod_logs", `{"context":"staging","namespace":"shop","name":"web-1","previous":true,"since_seconds":60}`)
	if isError || len(text) > maxResultBytes || len(text) < maxResultBytes/4 {
		t.Fatalf("%d bytes: %.200s", len(text), text)
	}
	result := decode(t, text)
	lines := result["log"].(string)
	if result["truncated"] != true || result["container"] != "main" || !strings.HasPrefix(lines, "line ") || !strings.HasSuffix(lines, "\n") || !strings.Contains(lines, "line 39999 ") {
		t.Errorf("result = %.300s", text)
	}
	if int(result["lines"].(float64)) != strings.Count(lines, "\n") {
		t.Errorf("lines = %v", result["lines"])
	}
	if asked != (LogOptions{TailLines: defaultTailLines, SinceSeconds: 60, Previous: true}) {
		t.Errorf("asked for %+v", asked)
	}
}

func TestReadTail(t *testing.T) {
	for _, test := range []struct {
		log, want string
		cut       bool
	}{
		{"", "", false}, {"a\nb\n", "a\nb\n", false}, {"0123456789", "0123456789", false},
		{"first\nsecond\nthird\n", "third\n", true},
		{"no line break at all", "eak at all", true},
		{strings.Repeat("x", 100) + "\nend", "end", true},
		{"ééééééééé", "ééééé", true}, {"aéééééé", "ééééé", true}, {"éééééa", "ééééa", true},
	} {
		for name, reader := range map[string]io.Reader{"at once": strings.NewReader(test.log), "by bytes": iotest.OneByteReader(strings.NewReader(test.log))} {
			got, cut, err := readTail(reader, 10)
			if got != test.want || cut != test.cut || err != nil || !utf8.ValidString(got) {
				t.Errorf("%s, %q: %q, %v, %v", name, test.log, got, cut, err)
			}
		}
	}
	if _, _, err := readTail(iotest.ErrReader(io.ErrUnexpectedEOF), 10); err == nil {
		t.Error("a broken stream was taken for a whole log")
	}
}

func TestLargeObjects(t *testing.T) {
	big := strings.Repeat("key: value\n", 40_000)
	c := initialized(t, &fakeReader{
		yaml:      func(string, string, string) string { return big },
		configMap: &k8s.ConfigMapInfo{Name: "c", Keys: []string{"big", "small"}, Data: map[string]string{"big": big, "small": "whole"}},
	}, nil)

	text, isError := c.call("get_resource_yaml", `{"context":"staging","namespace":"x","kind":"Node","name":"a"}`)
	result := decode(t, text)
	if yaml, _ := result["yaml"].(string); isError || len(text) > maxResultBytes || result["truncated"] != true || !strings.HasPrefix(big, yaml) || len(yaml) < 100_000 || !strings.HasSuffix(yaml, "\n") {
		t.Errorf("%d bytes: %.200s", len(text), text)
	}
	if _, ok := result["namespace"]; ok {
		t.Error("a node has a namespace")
	}

	text, isError = c.call("get_config_map", `{"context":"staging","namespace":"x","name":"c"}`)
	result = decode(t, text)
	data, _ := result["data"].(map[string]any)
	if isError || len(text) > maxResultBytes || result["truncated"] != true || data["small"] != "whole" || result["total"].(map[string]any)["big"] != float64(len(big)) || len(data["big"].(string)) < 100_000 {
		t.Errorf("%d bytes: %.200s", len(text), text)
	}
}
