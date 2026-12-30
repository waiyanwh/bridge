package aws

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// ErrContextMappingNotFound reports that no AWS role is mapped to a context.
// It is distinct from a storage failure, so callers can tell "this context is
// not managed by Bridge" apart from "the mappings could not be read".
var ErrContextMappingNotFound = errors.New("no mapping found for context")

// storageMu serializes access to the files under ~/.bridge for the whole
// process. Handlers and the client manager each create their own Storage, so a
// per-instance lock would not stop two of them from interleaving a
// read-modify-write on the same file.
var storageMu sync.RWMutex

// Storage handles persistent storage for SSO tokens and sessions
type Storage struct {
	basePath string
	// baseErr is set when the storage location could not be determined. Every
	// operation then fails instead of falling back to a path relative to the
	// working directory.
	baseErr error
}

// NewStorage creates a new storage instance rooted at ~/.bridge
func NewStorage() *Storage {
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return &Storage{baseErr: fmt.Errorf("cannot locate the home directory for Bridge storage: %w", err)}
	}
	if homeDir == "" {
		return &Storage{baseErr: errors.New("cannot locate the home directory for Bridge storage")}
	}
	return &Storage{basePath: filepath.Join(homeDir, ".bridge")}
}

// NewStorageAt creates a storage instance rooted at basePath.
func NewStorageAt(basePath string) *Storage {
	if basePath == "" {
		return &Storage{baseErr: errors.New("Bridge storage path is empty")}
	}
	return &Storage{basePath: basePath}
}

// ensureDir creates the directory if it doesn't exist and makes sure only the
// current user can enter it, including when it already existed with wider
// permissions.
func (s *Storage) ensureDir(path string) error {
	if err := os.MkdirAll(path, 0700); err != nil {
		return err
	}
	if err := os.Chmod(s.basePath, 0700); err != nil {
		return err
	}
	if path == s.basePath {
		return nil
	}
	return os.Chmod(path, 0700)
}

// writeFileAtomic replaces path with data. The data is written to a temporary
// file in the same directory (created with mode 0600) and renamed into place,
// so a concurrent reader sees either the old or the new content, never a
// partial file, and a previously wider file mode is not inherited.
func writeFileAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()

	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmpName)
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		os.Remove(tmpName)
		return err
	}
	return nil
}

// tokensDir returns the path to the tokens directory
func (s *Storage) tokensDir() string {
	return filepath.Join(s.basePath, "tokens")
}

// sessionsDir returns the path to the sessions directory
func (s *Storage) sessionsDir() string {
	return filepath.Join(s.basePath, "sessions")
}

// pendingAuthDir returns the path to pending auth directory
func (s *Storage) pendingAuthDir() string {
	return filepath.Join(s.basePath, "pending")
}

// awsDir returns the path to Bridge's managed AWS config directory
func (s *Storage) awsDir() string {
	return filepath.Join(s.basePath, "aws")
}

// hashStartUrl creates a filename-safe hash of the start URL
func hashStartUrl(startUrl string) string {
	h := sha256.Sum256([]byte(startUrl))
	return hex.EncodeToString(h[:])[:16]
}

// writeJSON stores v as indented JSON in dir/filename. The caller holds storageMu.
func (s *Storage) writeJSON(dir, filename string, v interface{}) error {
	if err := s.ensureDir(dir); err != nil {
		return err
	}

	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}

	return writeFileAtomic(filepath.Join(dir, filename), data)
}

// StoreToken saves an access token
func (s *Storage) StoreToken(startUrl string, token *TokenResult) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	return s.writeJSON(s.tokensDir(), hashStartUrl(startUrl)+".json", token)
}

// ReplaceToken stores next if the stored token is still previous, and returns
// the token that is stored afterwards. A token that was stored in the meantime,
// by a new sign-in or by another Bridge process, is not overwritten.
func (s *Storage) ReplaceToken(startUrl string, previous, next *TokenResult) (*TokenResult, error) {
	if s.baseErr != nil {
		return nil, s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	current, err := s.readToken(startUrl)
	if err != nil {
		return nil, err
	}
	if current.AccessToken != previous.AccessToken || current.RefreshToken != previous.RefreshToken {
		return current, nil
	}
	if err := s.writeJSON(s.tokensDir(), hashStartUrl(startUrl)+".json", next); err != nil {
		return nil, err
	}
	return next, nil
}

// GetToken retrieves an access token for a start URL
func (s *Storage) GetToken(startUrl string) (*TokenResult, error) {
	if s.baseErr != nil {
		return nil, s.baseErr
	}
	storageMu.RLock()
	defer storageMu.RUnlock()

	return s.readToken(startUrl)
}

// readToken loads the token of a start URL. The caller holds storageMu.
func (s *Storage) readToken(startUrl string) (*TokenResult, error) {
	filename := hashStartUrl(startUrl) + ".json"
	path := filepath.Join(s.tokensDir(), filename)

	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}

	var token TokenResult
	if err := json.Unmarshal(data, &token); err != nil {
		return nil, err
	}

	return &token, nil
}

// DeleteToken removes a stored token
func (s *Storage) DeleteToken(startUrl string) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	filename := hashStartUrl(startUrl) + ".json"
	path := filepath.Join(s.tokensDir(), filename)

	return os.Remove(path)
}

// DeletePendingAuth removes the device authorization that earlier versions of
// Bridge kept on disk, client secret included. It is held in memory now.
func (s *Storage) DeletePendingAuth(startUrl string) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	filename := hashStartUrl(startUrl) + ".json"
	path := filepath.Join(s.pendingAuthDir(), filename)

	return os.Remove(path)
}

// StoreSession saves an SSO session with its accounts
func (s *Storage) StoreSession(session *SSOSession) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	return s.writeJSON(s.sessionsDir(), sanitizeName(session.Name)+".json", session)
}

// GetSession retrieves a stored session by name
func (s *Storage) GetSession(name string) (*SSOSession, error) {
	if s.baseErr != nil {
		return nil, s.baseErr
	}
	storageMu.RLock()
	defer storageMu.RUnlock()

	filename := sanitizeName(name) + ".json"
	path := filepath.Join(s.sessionsDir(), filename)

	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}

	var session SSOSession
	if err := json.Unmarshal(data, &session); err != nil {
		return nil, err
	}

	return &session, nil
}

// ListSessions returns all stored sessions
func (s *Storage) ListSessions() ([]SSOSession, error) {
	if s.baseErr != nil {
		return nil, s.baseErr
	}
	storageMu.RLock()
	defer storageMu.RUnlock()

	dir := s.sessionsDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return []SSOSession{}, nil
		}
		return nil, err
	}

	var sessions []SSOSession
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}

		path := filepath.Join(dir, entry.Name())
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}

		var session SSOSession
		if err := json.Unmarshal(data, &session); err != nil {
			continue
		}

		sessions = append(sessions, session)
	}

	return sessions, nil
}

// DeleteSession removes a stored session
func (s *Storage) DeleteSession(name string) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	filename := sanitizeName(name) + ".json"
	path := filepath.Join(s.sessionsDir(), filename)

	return os.Remove(path)
}

// ContextMapping represents a mapping from a k8s context to an AWS role
type ContextMapping struct {
	ContextName string    `json:"contextName"`
	SessionName string    `json:"sessionName"`
	AccountId   string    `json:"accountId"`
	RoleName    string    `json:"roleName"`
	StartUrl    string    `json:"startUrl"`
	Region      string    `json:"region"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// ContextMappings holds all context to AWS role mappings
type ContextMappings struct {
	Mappings []ContextMapping `json:"mappings"`
}

// mappingsPath returns the path to the context mappings file
func (s *Storage) mappingsPath() string {
	return filepath.Join(s.basePath, "context-mappings.json")
}

// readMappings loads the mappings file. A missing file is an empty set. The
// caller holds storageMu.
func (s *Storage) readMappings() (*ContextMappings, error) {
	data, err := os.ReadFile(s.mappingsPath())
	if err != nil {
		if os.IsNotExist(err) {
			return &ContextMappings{Mappings: []ContextMapping{}}, nil
		}
		return nil, err
	}

	var mappings ContextMappings
	if err := json.Unmarshal(data, &mappings); err != nil {
		return nil, fmt.Errorf("context mappings file %s is not valid JSON: %w", s.mappingsPath(), err)
	}

	return &mappings, nil
}

// GetContextMappings retrieves all context mappings
func (s *Storage) GetContextMappings() (*ContextMappings, error) {
	if s.baseErr != nil {
		return nil, s.baseErr
	}
	storageMu.RLock()
	defer storageMu.RUnlock()

	return s.readMappings()
}

// SetContextMapping adds or updates a context mapping
func (s *Storage) SetContextMapping(mapping ContextMapping) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	// Ensure base dir exists
	if err := s.ensureDir(s.basePath); err != nil {
		return err
	}

	// Load existing mappings. An unreadable file is an error: overwriting it
	// with only the new entry would silently drop every other mapping.
	mappings, err := s.readMappings()
	if err != nil {
		return err
	}

	// Update or add mapping
	mapping.UpdatedAt = time.Now()
	found := false
	for i, m := range mappings.Mappings {
		if m.ContextName == mapping.ContextName {
			mappings.Mappings[i] = mapping
			found = true
			break
		}
	}
	if !found {
		mappings.Mappings = append(mappings.Mappings, mapping)
	}

	// Save
	data, err := json.MarshalIndent(mappings, "", "  ")
	if err != nil {
		return err
	}

	return writeFileAtomic(s.mappingsPath(), data)
}

// GetContextMapping retrieves a specific context mapping. It returns an error
// wrapping ErrContextMappingNotFound when the context has no mapping.
func (s *Storage) GetContextMapping(contextName string) (*ContextMapping, error) {
	mappings, err := s.GetContextMappings()
	if err != nil {
		return nil, err
	}

	for _, m := range mappings.Mappings {
		if m.ContextName == contextName {
			return &m, nil
		}
	}

	return nil, fmt.Errorf("%w: %s", ErrContextMappingNotFound, contextName)
}

// DeleteContextMapping removes a context mapping
// This allows deleting ALL mappings including the last one (results in empty array)
func (s *Storage) DeleteContextMapping(contextName string) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	if _, err := os.Stat(s.mappingsPath()); os.IsNotExist(err) {
		// File doesn't exist, nothing to delete
		return nil
	}

	mappings, err := s.readMappings()
	if err != nil {
		return err
	}

	// Filter out the mapping - initialize as empty slice (not nil) to ensure JSON serializes as []
	newMappings := make([]ContextMapping, 0)
	for _, m := range mappings.Mappings {
		if m.ContextName != contextName {
			newMappings = append(newMappings, m)
		}
	}
	mappings.Mappings = newMappings

	// Write the result even if empty - this is valid and expected
	data, err := json.MarshalIndent(mappings, "", "  ")
	if err != nil {
		return err
	}

	return writeFileAtomic(s.mappingsPath(), data)
}

// awsFileSection returns the section with this header line, up to the next
// section, or "" when content has none.
func awsFileSection(content, header string) string {
	var section strings.Builder
	inside := false
	for _, line := range strings.SplitAfter(content, "\n") {
		if strings.HasPrefix(line, "[") {
			if inside {
				break
			}
			inside = strings.TrimSpace(line) == header
		}
		if inside {
			section.WriteString(line)
		}
	}
	if section.Len() == 0 {
		return ""
	}
	return strings.TrimRight(section.String(), "\r\n") + "\n\n"
}

// keepAWSFileSections appends to content the sections that the file at path has
// and content lacks.
func keepAWSFileSections(path, content string, headers []string) (string, error) {
	if len(headers) == 0 {
		return content, nil
	}
	existing, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return "", err
	}
	for _, header := range headers {
		if awsFileSection(content, header) == "" {
			content += awsFileSection(string(existing), header)
		}
	}
	return content, nil
}

// writeAWSFiles replaces Bridge's managed AWS config and credentials files. The
// profiles named in keep are taken over from the existing files.
func (s *Storage) writeAWSFiles(configContent, credentialsContent string, keep []string) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	dir := s.awsDir()
	if err := s.ensureDir(dir); err != nil {
		return err
	}

	var configHeaders, credentialsHeaders []string
	for _, profileName := range keep {
		configHeaders = append(configHeaders, fmt.Sprintf("[profile %s]", profileName))
		credentialsHeaders = append(credentialsHeaders, fmt.Sprintf("[%s]", profileName))
	}
	configPath, credentialsPath := filepath.Join(dir, "config"), filepath.Join(dir, "credentials")
	configContent, err := keepAWSFileSections(configPath, configContent, configHeaders)
	if err != nil {
		return fmt.Errorf("failed to read config: %w", err)
	}
	credentialsContent, err = keepAWSFileSections(credentialsPath, credentialsContent, credentialsHeaders)
	if err != nil {
		return fmt.Errorf("failed to read credentials: %w", err)
	}

	if err := writeFileAtomic(configPath, []byte(configContent)); err != nil {
		return fmt.Errorf("failed to write config: %w", err)
	}
	if err := writeFileAtomic(credentialsPath, []byte(credentialsContent)); err != nil {
		return fmt.Errorf("failed to write credentials: %w", err)
	}

	return nil
}

// upsertAWSProfile adds configEntry for profileName to Bridge's managed AWS
// config when the profile is not there yet, and replaces the profile's section
// in the credentials file with credEntry. The whole read-modify-write runs
// under storageMu: credentials are regenerated on every EKS token refresh, and
// two refreshes for different contexts must not overwrite each other's entry.
func (s *Storage) upsertAWSProfile(profileName, configEntry, credEntry string) error {
	if s.baseErr != nil {
		return s.baseErr
	}
	storageMu.Lock()
	defer storageMu.Unlock()

	dir := s.awsDir()
	if err := s.ensureDir(dir); err != nil {
		return err
	}

	// Append the config profile when missing
	configPath := filepath.Join(dir, "config")
	existingConfig, err := os.ReadFile(configPath)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	if !strings.Contains(string(existingConfig), fmt.Sprintf("[profile %s]", profileName)) {
		if err := writeFileAtomic(configPath, []byte(string(existingConfig)+configEntry)); err != nil {
			return err
		}
	}

	// Replace the credentials entry
	credentialsPath := filepath.Join(dir, "credentials")
	existingCreds, err := os.ReadFile(credentialsPath)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	credStr := string(existingCreds)

	// Remove existing entry if present
	if idx := strings.Index(credStr, fmt.Sprintf("[%s]", profileName)); idx >= 0 {
		// Find the end of this section (next [ or end of file)
		endIdx := strings.Index(credStr[idx+1:], "\n[")
		if endIdx == -1 {
			credStr = credStr[:idx]
		} else {
			credStr = credStr[:idx] + credStr[idx+1+endIdx+1:]
		}
	}

	// Append new entry
	credStr += credEntry

	return writeFileAtomic(credentialsPath, []byte(credStr))
}
