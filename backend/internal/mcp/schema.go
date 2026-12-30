package mcp

import (
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"

	"k8s.io/apimachinery/pkg/api/validation/path"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/validation"
)

// inputSchema is the JSON schema of a tool's arguments.
type inputSchema struct {
	Type       string              `json:"type"`
	Properties map[string]property `json:"properties"`
	Required   []string            `json:"required,omitempty"`
	// AdditionalProperties is always false.
	AdditionalProperties bool `json:"additionalProperties"`
}

// property is one argument. The schema and the validation of a call both come
// from it, so they cannot disagree.
type property struct {
	Type        string   `json:"type"`
	Description string   `json:"description"`
	Enum        []string `json:"enum,omitempty"`
	Default     any      `json:"default,omitempty"`
	Minimum     *int64   `json:"minimum,omitempty"`
	Maximum     *int64   `json:"maximum,omitempty"`

	// check returns what is wrong with a string, "" for nothing.
	check func(value string) string
}

const (
	typeString  = "string"
	typeInteger = "integer"
	typeBoolean = "boolean"
)

// arguments are the checked arguments of a call: string, int64 or bool. The ones
// that were left out have their default, or else the zero value.
type arguments map[string]any

func (a arguments) str(name string) string { value, _ := a[name].(string); return value }
func (a arguments) num(name string) int64  { value, _ := a[name].(int64); return value }
func (a arguments) flag(name string) bool  { value, _ := a[name].(bool); return value }

// parse checks the arguments of a call. Its errors are for the agent.
func (s inputSchema) parse(raw json.RawMessage) (arguments, error) {
	given := map[string]json.RawMessage{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &given); err != nil {
			return nil, argumentErrorf("The arguments must be a JSON object.")
		}
	}
	for name := range given {
		if _, ok := s.Properties[name]; !ok {
			return nil, argumentErrorf("There is no argument %q. The arguments are: %s.", clip(name), strings.Join(s.names(), ", "))
		}
	}

	parsed := arguments{}
	for _, name := range s.names() {
		p, value := s.Properties[name], given[name]
		// Some clients send null for what the model left out.
		if len(value) == 0 || string(value) == "null" {
			if slices.Contains(s.Required, name) {
				return nil, argumentErrorf("The argument %q is required.", name)
			}
			if p.Default != nil {
				parsed[name] = p.Default
			}
			continue
		}
		v, problem := p.parse(value)
		if problem == "" && v == "" && slices.Contains(s.Required, name) {
			problem = "must not be empty"
		}
		if problem != "" {
			return nil, argumentErrorf("The argument %q %s.", name, problem)
		}
		parsed[name] = v
	}
	return parsed, nil
}

func (s inputSchema) names() []string {
	names := make([]string, 0, len(s.Properties))
	for name := range s.Properties {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

func (p property) parse(raw json.RawMessage) (value any, problem string) {
	switch p.Type {
	case typeBoolean:
		var v bool
		if json.Unmarshal(raw, &v) != nil {
			return nil, "must be true or false"
		}
		return v, ""
	case typeInteger:
		// 200.0 is an integer in JSON schema.
		var v float64
		if json.Unmarshal(raw, &v) != nil || v != math.Trunc(v) || math.Abs(v) > 1<<53 {
			return nil, "must be a whole number"
		}
		n := int64(v)
		if p.Minimum != nil && n < *p.Minimum {
			return nil, "must be at least " + number(*p.Minimum)
		}
		if p.Maximum != nil && n > *p.Maximum {
			return nil, "must be at most " + number(*p.Maximum)
		}
		return n, ""
	}

	var v string
	if json.Unmarshal(raw, &v) != nil {
		return nil, "must be a string"
	}
	if len(p.Enum) > 0 && !slices.Contains(p.Enum, v) {
		return nil, "must be one of: " + strings.Join(p.Enum, ", ")
	}
	// An empty optional argument is the same as none.
	if v != "" && p.check != nil {
		if problem := p.check(v); problem != "" {
			return nil, problem
		}
	}
	return v, ""
}

func number(n int64) string {
	text, _ := json.Marshal(n)
	return string(text)
}

func clip(text string) string {
	if len(text) > 60 {
		return strings.ToValidUTF8(text[:60], "") + "..."
	}
	return text
}

// The checks below keep an argument from being anything but the name it stands
// for: with a slash in it, a namespace would address another API path.

func checkNamespace(value string) string {
	if len(validation.IsDNS1123Label(value)) > 0 {
		return "is not a valid namespace name"
	}
	return ""
}

func checkName(value string) string {
	if len(value) > validation.DNS1123SubdomainMaxLength || len(path.IsValidPathSegmentName(value)) > 0 || hasControl(value) {
		return "is not a valid object name"
	}
	return ""
}

func checkContext(value string) string {
	if len(value) > 1024 || hasControl(value) {
		return "is not a valid context name"
	}
	return ""
}

func checkLabelSelector(value string) string {
	if _, err := labels.Parse(value); err != nil {
		return `is not a valid label selector; write it like "app=web,tier!=cache"`
	}
	return ""
}

var kindPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]{0,62}$`)

func checkKind(value string) string {
	if !kindPattern.MatchString(value) {
		return `is not a valid kind; write it like "Pod"`
	}
	return ""
}

func hasControl(value string) bool {
	return strings.ContainsFunc(value, func(r rune) bool { return r < ' ' || r == 0x7f })
}
