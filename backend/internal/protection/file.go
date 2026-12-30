package protection

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// fileName is the file in Bridge's directory that holds the user's decisions:
//
//	{
//	  "overrides": {
//	    "arn:aws:eks:eu-west-1:000000000000:cluster/main": true,
//	    "product-catalog-dev": false
//	  }
//	}
//
// true protects a context, false does not. A context that is not listed follows
// the default rule.
const fileName = "context-protection.json"

// ErrDamaged reports that the file exists but its content cannot be understood.
// Every context then counts as protected.
var ErrDamaged = errors.New("the list of protected contexts is damaged")

type overridesFile struct {
	dir string
	// err is set when the location could not be determined.
	err error
}

func defaultFile() overridesFile {
	home, err := os.UserHomeDir()
	if err == nil && home == "" {
		err = errors.New("it is empty")
	}
	if err != nil {
		return overridesFile{err: fmt.Errorf("cannot locate the home directory for Bridge storage: %w", err)}
	}
	return fileIn(filepath.Join(home, ".bridge"))
}

func fileIn(dir string) overridesFile {
	if dir == "" {
		return overridesFile{err: errors.New("the Bridge storage path is empty")}
	}
	return overridesFile{dir: dir}
}

func (f overridesFile) path() string {
	return filepath.Join(f.dir, fileName)
}

// read returns the user's decisions; a missing file holds none. An error wraps
// ErrDamaged when the file was read but is not valid.
func (f overridesFile) read() (map[string]bool, error) {
	if f.err != nil {
		return nil, f.err
	}
	data, err := os.ReadFile(f.path())
	if errors.Is(err, os.ErrNotExist) {
		return map[string]bool{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("the list of protected contexts could not be read: %w", err)
	}
	overrides, err := parse(data)
	if err != nil {
		return nil, fmt.Errorf("%w: %s: %v", ErrDamaged, f.path(), err)
	}
	return overrides, nil
}

// parse is strict. A misspelt key or a null would otherwise read as "not
// protected", which is the one mistake this file must not make quietly.
func parse(data []byte) (map[string]bool, error) {
	var content struct {
		Overrides map[string]*bool `json:"overrides"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&content); err != nil {
		return nil, err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, errors.New("there is more after the end of the JSON object")
	}
	if content.Overrides == nil {
		return nil, errors.New(`"overrides" is missing`)
	}
	overrides := make(map[string]bool, len(content.Overrides))
	for name, protected := range content.Overrides {
		if protected == nil {
			return nil, fmt.Errorf("the entry for %q is neither true nor false", name)
		}
		overrides[name] = *protected
	}
	return overrides, nil
}

// update changes the stored decisions. The caller serializes calls.
func (f overridesFile) update(change func(overrides map[string]bool)) error {
	overrides, err := f.read()
	if err != nil {
		return err
	}
	change(overrides)

	data, err := json.MarshalIndent(map[string]any{"overrides": overrides}, "", "  ")
	if err != nil {
		return err
	}
	// Like the other files there: only the current user may enter the
	// directory, also when it already existed with wider permissions.
	if err := os.MkdirAll(f.dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(f.dir, 0o700); err != nil {
		return err
	}
	return writeFileAtomic(f.path(), append(data, '\n'))
}

// writeFileAtomic replaces path with data through a temporary file in the same
// directory (created with mode 0600), so that a reader sees the old or the new
// content and never a partial file.
func writeFileAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}
