package mcp

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	// maxResultBytes caps the JSON text of a result.
	maxResultBytes = 256 << 10

	// maxLogBytes caps the log text in a result; escaping makes it longer.
	maxLogBytes = 200 << 10
)

// render returns a result as compact JSON of at most limit bytes. A result that
// is longer loses the ends of its longest lists, and says so: "truncated" is
// true and "total" has the full length of each list that was cut.
func render(result any, limit int) (string, error) {
	full, err := encode(result)
	if err != nil {
		return "", err
	}
	if len(full) <= limit {
		return string(full), nil
	}

	var fields map[string]json.RawMessage
	if err := json.Unmarshal(full, &fields); err != nil {
		return "", errTooLarge
	}
	lists := map[string][]json.RawMessage{}
	rest := map[string]json.RawMessage{}
	for name, value := range fields {
		var list []json.RawMessage
		if bytes.HasPrefix(value, []byte("[")) && json.Unmarshal(value, &list) == nil {
			lists[name] = list
		} else {
			rest[name] = value
		}
	}

	// What is not a list stays. 64 bytes for each list pay for its name, twice.
	fixed, err := encode(rest)
	if err != nil {
		return "", err
	}
	budget := limit - len(fixed) - len(`"truncated":true,"total":{}`) - 64*len(lists)

	// The shortest list first, so that what it does not need goes to the others.
	size := func(list []json.RawMessage) (n int) {
		for _, item := range list {
			n += len(item) + 1
		}
		return n
	}
	names := make([]string, 0, len(lists))
	for name := range lists {
		names = append(names, name)
	}
	slices.SortFunc(names, func(a, b string) int { return size(lists[a]) - size(lists[b]) })

	total := map[string]int{}
	output := map[string]any{"truncated": true, "total": total}
	for name, value := range rest {
		output[name] = value
	}
	for i, name := range names {
		list, share, kept := lists[name], budget/(len(names)-i), 0
		for used := 0; kept < len(list); kept++ {
			if used += len(list[kept]) + 1; used > share {
				break
			}
		}
		budget -= size(list[:kept])
		output[name] = list[:kept]
		if kept < len(list) {
			total[name] = len(list)
		}
	}
	text, err := encode(output)
	if err != nil {
		return "", err
	}
	if len(text) > limit || len(total) == 0 {
		return "", errTooLarge
	}
	return string(text), nil
}

var errTooLarge = argumentErrorf("The result is too large to return. Ask for less, for example for one namespace or one object.")

// renderText renders a result that holds one long text, which build puts in its
// place. The text is cut line by line until the result fits: at the start with
// keepEnd, as for a log, and at the end otherwise.
func renderText(text string, keepEnd bool, limit int, build func(text string, truncated bool) any) (string, error) {
	truncated := false
	for {
		full, err := encode(build(text, truncated))
		if err != nil {
			return "", err
		}
		excess := len(full) - limit
		if excess <= 0 {
			return string(full), nil
		}
		if text == "" {
			return "", errTooLarge
		}
		// The JSON is at least as long as the text, so this may cut more than
		// necessary, but never everything while half of it would do.
		truncated = true
		text = cutText(text, len(text)-min(excess, (len(text)+1)/2), keepEnd)
	}
}

// cutText shortens text to at most size bytes at a line break if there is one.
func cutText(text string, size int, keepEnd bool) string {
	if len(text) <= size {
		return text
	}
	if keepEnd {
		cut := text[len(text)-size:]
		if _, rest, found := strings.Cut(cut, "\n"); found && rest != "" {
			return rest
		}
		for cut != "" && !utf8.RuneStart(cut[0]) {
			cut = cut[1:]
		}
		return cut
	}
	cut := text[:size]
	if i := strings.LastIndexByte(cut, '\n'); i > 0 {
		return cut[:i+1]
	}
	return strings.ToValidUTF8(cut, "")
}

// readTail reads a log to its end and keeps the last size bytes, from the start
// of a line. The end of a log is where the news is.
func readTail(log io.Reader, size int) (text string, truncated bool, err error) {
	tail := make([]byte, 0, 2*size)
	chunk := make([]byte, min(32<<10, size)) // so that tail always has size bytes to keep
	for {
		n, err := log.Read(chunk)
		if len(tail)+n > cap(tail) {
			keep := tail[len(tail)-size:]
			tail = tail[:copy(tail, keep)]
			truncated = true
		}
		tail = append(tail, chunk[:n]...)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", false, err
		}
	}
	if len(tail) > size {
		return cutText(string(tail), size, true), true, nil
	}
	return string(tail), truncated, nil
}

// shortenValues shortens the longest values of a map until they have at most
// limit bytes together. It returns the full length of each one it cut.
func shortenValues(values map[string]string, limit int) (short map[string]string, cut map[string]int) {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	slices.SortFunc(names, func(a, b string) int { return len(values[a]) - len(values[b]) })

	short, cut = make(map[string]string, len(values)), map[string]int{}
	for i, name := range names {
		share := limit / (len(names) - i)
		short[name] = cutText(values[name], share, false)
		if len(short[name]) < len(values[name]) {
			cut[name] = len(values[name])
		}
		limit -= len(short[name])
	}
	return short, cut
}
