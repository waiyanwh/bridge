package k8s

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/waiyan/bridge/internal/aws"
	"github.com/waiyan/bridge/internal/aws/eks"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/tools/clientcmd/api"
	"k8s.io/client-go/transport"
)

const (
	// tokenRefreshWindow is how close to expiry a Bridge-generated EKS token
	// must be before it is renewed.
	tokenRefreshWindow = 2 * time.Minute

	// tokenExpiryMargin is how close to expiry a token is treated as unusable.
	// Inside this margin callers wait for the renewal instead of sending a
	// request the API server may already reject.
	tokenExpiryMargin = 30 * time.Second

	// refreshRetryInterval limits how often a failed renewal is retried while
	// the current token is still valid.
	refreshRetryInterval = 15 * time.Second

	// credentialTimeout bounds credential work (AWS SSO calls) that is not tied
	// to a request context: startup, lazy connection and token renewal.
	credentialTimeout = 30 * time.Second
)

// ErrClientNotReady reports that no usable connection to the active context
// exists and that building one failed (for example an expired AWS SSO
// session). Match it with errors.Is.
var ErrClientNotReady = errors.New("kubernetes client not ready")

// notReadyError is an ErrClientNotReady that keeps a specific message and the
// underlying cause.
type notReadyError struct {
	message string
	cause   error
}

func (e *notReadyError) Error() string {
	return e.message + ": " + e.cause.Error()
}

func (e *notReadyError) Unwrap() []error {
	return []error{ErrClientNotReady, e.cause}
}

// ContextInfo represents information about a kubeconfig context
type ContextInfo struct {
	Name      string `json:"name"`
	Cluster   string `json:"cluster"`
	User      string `json:"user"`
	Namespace string `json:"namespace"`
	IsCurrent bool   `json:"isCurrent"`
}

// ActiveClient is one committed connection: the context name together with
// the clientset and REST config that were built for it. Operations that make
// several calls or outlive a request (log streams, exec sessions, port
// forwards) take one ActiveClient and keep using it, so a concurrent context
// switch can never mix two clusters inside a single operation.
type ActiveClient struct {
	Context   string
	Clientset *kubernetes.Clientset
	Config    *rest.Config
}

// tokenGenerator produces a short-lived bearer token for a context that is
// mapped to a Bridge-managed AWS SSO role.
type tokenGenerator func(ctx context.Context, mapping *aws.ContextMapping, clusterName string) (token string, expiry time.Time, err error)

// mappingLookup returns the AWS role mapped to a context. It returns an error
// wrapping aws.ErrContextMappingNotFound (or a nil mapping) when the context
// is not managed by Bridge.
type mappingLookup func(contextName string) (*aws.ContextMapping, error)

// clientState is one fully built connection. It is immutable once committed:
// a context switch or a token renewal builds a new clientState and swaps the
// pointer, so a reader never observes a half-updated connection.
type clientState struct {
	contextName string
	config      *rest.Config
	clientset   *kubernetes.Clientset

	// Native EKS authentication. Set only for contexts mapped to a Bridge SSO
	// role; the mapping and cluster name are pinned for the lifetime of the
	// connection so a renewal can never change the identity or the target.
	token       string
	tokenExpiry time.Time
	mapping     *aws.ContextMapping
	clusterName string
}

// flight is one in-progress lazy connection or token renewal shared by every
// caller that needs its result.
type flight struct {
	from  *clientState
	done  chan struct{}
	state *clientState
	err   error
}

// ClientManager manages dynamic switching between Kubernetes contexts
type ClientManager struct {
	// kubeconfigPaths are the kubeconfig files in order of precedence.
	kubeconfigPaths []string

	// Dependencies, replaced in tests.
	lookupMapping mappingLookup
	generateToken tokenGenerator
	now           func() time.Time

	// wrapTransport, when set, wraps the transport of every connection the
	// manager builds. See ContextPool.
	wrapTransport transport.WrapperFunc

	// switchMu serializes explicit context switches and reloads. It is held while the new
	// connection is built, which may involve network calls; mu is not.
	switchMu sync.Mutex

	// mu guards the committed view below. It is only held to read or replace
	// these fields, never across disk or network I/O.
	mu              sync.RWMutex
	rawConfig       *api.Config
	currentContext  string
	state           *clientState
	onContextChange func()

	// flightMu guards the single-flight bookkeeping.
	flightMu         sync.Mutex
	connectFlight    *flight
	refreshFlight    *flight
	refreshFailedFor *clientState
	refreshRetryAt   time.Time
}

// managerOptions configures a ClientManager.
type managerOptions struct {
	// kubeconfigPath is one kubeconfig file or, like KUBECONFIG, a list of
	// them separated by the operating system's path list separator.
	kubeconfigPath string
	lookupMapping  mappingLookup
	generateToken  tokenGenerator
	now            func() time.Time
}

// NewClientManager creates a new ClientManager for the kubeconfig named by
// KUBECONFIG, or ~/.kube/config when it is unset. KUBECONFIG may list several
// files; they are merged the way kubectl does it.
//
// It fails when the kubeconfig cannot be read. A failed initial connection
// (for example an expired SSO session) is not an error: the manager records
// the kubeconfig's current context and connects on the first request.
func NewClientManager() (*ClientManager, error) {
	kubeconfig := os.Getenv("KUBECONFIG")
	if kubeconfig == "" {
		homeDir, err := os.UserHomeDir()
		if err != nil {
			return nil, fmt.Errorf("failed to get user home directory: %w", err)
		}
		kubeconfig = filepath.Join(homeDir, ".kube", "config")
	}

	ssoStorage := aws.NewStorage()
	return newClientManager(managerOptions{
		kubeconfigPath: kubeconfig,
		lookupMapping:  ssoStorage.GetContextMapping,
		generateToken:  nativeEKSTokenGenerator(aws.NewSSOClient()),
	})
}

// newClientManager builds a manager from explicit dependencies. Tests use it
// with a temporary kubeconfig and a fake token generator.
func newClientManager(opts managerOptions) (*ClientManager, error) {
	cm := &ClientManager{
		kubeconfigPaths: filepath.SplitList(opts.kubeconfigPath),
		lookupMapping:   opts.lookupMapping,
		generateToken:   opts.generateToken,
		now:             opts.now,
	}
	if cm.now == nil {
		cm.now = time.Now
	}

	rawConfig, err := cm.loadRawConfig()
	if err != nil {
		return nil, err
	}

	// Record the kubeconfig's view first so contexts can be listed and
	// switched even when the connection below fails.
	cm.rawConfig = rawConfig
	cm.currentContext = rawConfig.CurrentContext

	ctx, cancel := context.WithTimeout(context.Background(), credentialTimeout)
	defer cancel()

	state, rawConfig, err := cm.build(ctx, "")
	if err != nil {
		log.Printf("[Startup] Initial connection failed (will retry on request): %v", err)
		return cm, nil
	}

	cm.rawConfig = rawConfig
	cm.currentContext = state.contextName
	cm.state = state
	return cm, nil
}

// kubeconfigSource names the kubeconfig files for error messages.
func (cm *ClientManager) kubeconfigSource() string {
	return strings.Join(cm.kubeconfigPaths, string(filepath.ListSeparator))
}

// loadingRules returns client-go's rules for merging the kubeconfig files: the
// first file to set a value wins, and files that do not exist are skipped. It
// is an error when none of them exists.
func (cm *ClientManager) loadingRules() (*clientcmd.ClientConfigLoadingRules, error) {
	found := false
	for _, path := range cm.kubeconfigPaths {
		if path == "" {
			continue
		}
		if _, err := os.Stat(path); err == nil {
			found = true
		} else if !os.IsNotExist(err) {
			return nil, fmt.Errorf("failed to read kubeconfig at %s: %w", path, err)
		}
	}
	if !found {
		return nil, fmt.Errorf("kubeconfig not found at %s", cm.kubeconfigSource())
	}
	return &clientcmd.ClientConfigLoadingRules{Precedence: cm.kubeconfigPaths}, nil
}

// loadRawConfig reads the kubeconfig from disk without contacting a cluster.
func (cm *ClientManager) loadRawConfig() (*api.Config, error) {
	loadingRules, err := cm.loadingRules()
	if err != nil {
		return nil, err
	}
	kubeConfig := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, &clientcmd.ConfigOverrides{})

	rawConfig, err := kubeConfig.RawConfig()
	if err != nil {
		return nil, fmt.Errorf("failed to load raw kubeconfig: %w", err)
	}
	return &rawConfig, nil
}

// build creates a complete connection for contextName (the kubeconfig's
// current-context when empty) without touching the manager's committed state.
// It reads the kubeconfig from disk and, for contexts mapped to a Bridge SSO
// role, generates an EKS token, so it must not be called with mu held.
func (cm *ClientManager) build(ctx context.Context, contextName string) (*clientState, *api.Config, error) {
	loadingRules, err := cm.loadingRules()
	if err != nil {
		return nil, nil, err
	}
	configOverrides := &clientcmd.ConfigOverrides{}
	if contextName != "" {
		configOverrides.CurrentContext = contextName
	}
	kubeConfig := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, configOverrides)

	rawConfig, err := kubeConfig.RawConfig()
	if err != nil {
		return nil, nil, fmt.Errorf("failed to load raw kubeconfig: %w", err)
	}

	if contextName == "" {
		contextName = rawConfig.CurrentContext
	}
	if contextName == "" {
		return nil, nil, fmt.Errorf("kubeconfig at %s has no current-context; select a context", cm.kubeconfigSource())
	}
	if _, exists := rawConfig.Contexts[contextName]; !exists {
		return nil, nil, fmt.Errorf("context '%s' not found in kubeconfig", contextName)
	}

	config, err := kubeConfig.ClientConfig()
	if err != nil {
		return nil, nil, fmt.Errorf("failed to build config for context '%s': %w", contextName, err)
	}

	state := &clientState{contextName: contextName}

	// Native EKS authentication: when the context is mapped to an AWS SSO
	// role, Bridge generates the bearer token itself.
	var mapping *aws.ContextMapping
	if cm.lookupMapping != nil {
		var mappingErr error
		mapping, mappingErr = cm.lookupMapping(contextName)
		if mappingErr != nil && !errors.Is(mappingErr, aws.ErrContextMappingNotFound) {
			// The mappings could not be read. Falling back to the kubeconfig's
			// own credentials here would silently use a different identity.
			return nil, nil, fmt.Errorf("failed to read the Bridge AWS mapping for context '%s': %w", contextName, mappingErr)
		}
		if mappingErr != nil {
			mapping = nil
		}
	}

	if mapping != nil {
		log.Printf("[Auth] Bridge identity used for context: %s -> %s/%s", contextName, mapping.AccountId, mapping.RoleName)

		// Bridge owns authentication for a mapped context: never run the
		// kubeconfig's exec plugin (aws CLI / aws-iam-authenticator) for it.
		config.ExecProvider = nil

		clusterName := extractClusterName(contextName, &rawConfig)
		if clusterName != "" {
			if cm.generateToken == nil {
				return nil, nil, fmt.Errorf("Bridge SSO Error: Failed to generate token for '%s'. Error: SSO client not initialized", contextName)
			}
			token, expiry, tokenErr := cm.generateToken(ctx, mapping, clusterName)
			if tokenErr != nil {
				log.Printf("[Auth] Bridge SSO error for '%s': %v", contextName, tokenErr)
				return nil, nil, fmt.Errorf("Bridge SSO Error: Failed to generate token for '%s'.%s Error: %w", contextName, sessionHint(tokenErr, " Please check your session expiry."), tokenErr)
			}
			log.Printf("[Auth] Native EKS token generated (expires: %s)", expiry.Format(time.RFC3339))

			config.BearerToken = token
			state.token = token
			state.tokenExpiry = expiry
			state.mapping = mapping
			state.clusterName = clusterName
		} else {
			log.Printf("[Auth] Could not extract cluster name for '%s'. Bridge auth disabled.", contextName)
		}
	} else {
		// Passthrough mode: client-go authenticates with whatever the
		// kubeconfig specifies (Minikube, Docker Desktop, the user's own AWS
		// credentials, ...).
		log.Printf("[Auth] No Bridge identity for '%s'. Using standard kubeconfig auth.", contextName)
	}

	if cm.wrapTransport != nil {
		config.Wrap(cm.wrapTransport)
	}

	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to create clientset for context '%s': %w", contextName, err)
	}

	state.config = config
	state.clientset = clientset
	return state, &rawConfig, nil
}

// sessionHint returns hint, which suggests that the AWS session ended, unless
// err says that the session is fine and could only not be renewed just now.
func sessionHint(err error, hint string) string {
	if errors.Is(err, aws.ErrRenewalFailed) {
		return ""
	}
	return hint
}

// nativeEKSTokenGenerator generates EKS bearer tokens with the AWS SDK, using
// role credentials from Bridge's own SSO session. This bypasses the need for
// the aws-iam-authenticator binary.
func nativeEKSTokenGenerator(ssoClient *aws.SSOClient) tokenGenerator {
	return func(ctx context.Context, mapping *aws.ContextMapping, clusterName string) (string, time.Time, error) {
		if ssoClient == nil {
			return "", time.Time{}, fmt.Errorf("SSO client not initialized")
		}

		// Get role credentials from SSO
		creds, _, err := ssoClient.GenerateProfileCredentials(ctx, mapping.SessionName, mapping.AccountId, mapping.RoleName)
		if err != nil {
			return "", time.Time{}, fmt.Errorf("SSO credentials error%s: %w", sessionHint(err, " (session may be expired)"), err)
		}

		// Generate native EKS token
		token, expiry, err := eks.GenerateTokenForContext(
			ctx,
			creds.AccessKeyId,
			creds.SecretAccessKey,
			creds.SessionToken,
			clusterName,
			mapping.Region,
		)
		if err != nil {
			return "", time.Time{}, fmt.Errorf("EKS token generation failed: %w", err)
		}

		// The token is a URL signed with the role credentials, so it cannot
		// outlive them.
		if !creds.Expiration.IsZero() && creds.Expiration.Before(expiry) {
			expiry = creds.Expiration
		}

		return token, expiry, nil
	}
}

// extractClusterName returns the EKS cluster name of a context, which the
// token is signed for. The kubeconfig has no field for it, but the tools that
// write kubeconfigs put it into the names of their entries: the AWS CLI uses
// the cluster's ARN, eksctl uses <cluster>.<region>.eksctl.io. The cluster
// entry is preferred, since contexts are the ones people rename.
func extractClusterName(contextName string, rawConfig *api.Config) string {
	ctx, exists := rawConfig.Contexts[contextName]
	if !exists {
		return ""
	}

	for _, reference := range []string{ctx.Cluster, contextName} {
		if name, err := eks.ExtractClusterNameFromARN(reference); err == nil {
			return name
		}
		if name, ok := eksctlClusterName(reference); ok {
			return name
		}
	}

	// A plain name. A cluster name cannot contain a slash, so whatever is in
	// front of one is not part of it.
	return ctx.Cluster[strings.LastIndex(ctx.Cluster, "/")+1:]
}

// eksctlClusterName reads the names eksctl gives to clusters
// (<cluster>.<region>.eksctl.io) and contexts (<user>@<cluster>.<region>.eksctl.io).
func eksctlClusterName(reference string) (string, bool) {
	rest, found := strings.CutSuffix(reference, ".eksctl.io")
	if !found {
		return "", false
	}
	// The user may contain dots and an @; the cluster name and region cannot.
	rest = rest[strings.LastIndex(rest, "@")+1:]
	name, region, found := strings.Cut(rest, ".")
	if !found || name == "" || region == "" {
		return "", false
	}
	return name, true
}

// IsUsingNativeAuth returns true if the current context is using native EKS authentication
func (cm *ClientManager) IsUsingNativeAuth() bool {
	cm.mu.RLock()
	defer cm.mu.RUnlock()
	return cm.state != nil && cm.state.token != ""
}

// GetTokenExpiry returns when the current native token expires (if using native auth)
func (cm *ClientManager) GetTokenExpiry() time.Time {
	cm.mu.RLock()
	defer cm.mu.RUnlock()
	if cm.state == nil {
		return time.Time{}
	}
	return cm.state.tokenExpiry
}

// GetClientset returns the Kubernetes clientset for the active context.
//
// If no connection exists yet (for example after a failed startup) it connects
// first, and it renews a Bridge-generated EKS token that is about to expire.
//
// ctx bounds the wait for that work and may be pinned to a context with
// WithExpectedContext. When the active context is not the pinned one, or
// changes while the call waits, the error is ErrContextChanged. The same holds
// for GetConfig and ActiveClient.
func (cm *ClientManager) GetClientset(ctx context.Context) (*kubernetes.Clientset, error) {
	state, err := cm.activeState(ctx)
	if err != nil {
		return nil, err
	}
	return state.clientset, nil
}

// GetConfig returns a copy of the REST config for the active context, with the
// same lazy connection and token renewal as GetClientset.
func (cm *ClientManager) GetConfig(ctx context.Context) (*rest.Config, error) {
	state, err := cm.activeState(ctx)
	if err != nil {
		return nil, err
	}
	return rest.CopyConfig(state.config), nil
}

// ActiveClient returns the context name, clientset and REST config of one
// committed connection, taken atomically.
func (cm *ClientManager) ActiveClient(ctx context.Context) (ActiveClient, error) {
	state, err := cm.activeState(ctx)
	if err != nil {
		return ActiveClient{}, err
	}
	return ActiveClient{
		Context:   state.contextName,
		Clientset: state.clientset,
		Config:    rest.CopyConfig(state.config),
	}, nil
}

// activeState returns a usable connection for the context the caller means:
// the one ctx is pinned to, or else the one that is active when the call
// starts. It never returns a connection to another context, however long it
// had to wait and whatever was switched in the meantime.
func (cm *ClientManager) activeState(ctx context.Context) (*clientState, error) {
	cm.mu.RLock()
	state := cm.state
	current := cm.currentContext
	cm.mu.RUnlock()

	expected, pinned := ExpectedContext(ctx)
	if !pinned {
		expected = current
	}
	if expected != current {
		return nil, &ContextChangedError{Expected: expected, Current: current}
	}

	state, err := cm.usableState(ctx, state)
	if err != nil {
		if ctx.Err() == nil {
			// The attempt was for a context that is no longer active; its
			// failure says nothing about the active one.
			if current := cm.GetCurrentContext(); expected != "" && current != expected {
				return nil, &ContextChangedError{Expected: expected, Current: current}
			}
		}
		return nil, err
	}
	// expected is only empty when the kubeconfig had no current-context.
	if expected != "" && state.contextName != expected {
		return nil, &ContextChangedError{Expected: expected, Current: state.contextName}
	}
	return state, nil
}

// usableState returns state, or the connection that replaces it when it does
// not exist yet or its token has to be renewed first. That may be a connection
// to another context if one was switched to meanwhile; activeState checks it.
func (cm *ClientManager) usableState(ctx context.Context, state *clientState) (*clientState, error) {
	if state == nil {
		return cm.connect(ctx)
	}
	if state.token == "" || state.tokenExpiry.IsZero() {
		return state, nil
	}

	now := cm.now()
	if now.Before(state.tokenExpiry.Add(-tokenRefreshWindow)) {
		return state, nil
	}

	if now.Before(state.tokenExpiry.Add(-tokenExpiryMargin)) {
		// The token is still good: renew it in the background and keep
		// serving requests with the current connection.
		cm.flightMu.Lock()
		backingOff := cm.refreshFailedFor == state && now.Before(cm.refreshRetryAt)
		cm.flightMu.Unlock()
		if !backingOff {
			cm.startRefresh(state)
		}
		return state, nil
	}

	// The token is expired (or about to be): every caller waits for the one
	// renewal in flight.
	return cm.startRefresh(state).wait(ctx)
}

// wait returns the flight's result. A caller that gives up (its request was
// cancelled) does not stop the flight: others may be waiting for it.
func (f *flight) wait(ctx context.Context) (*clientState, error) {
	select {
	case <-f.done:
		if f.err != nil {
			return nil, f.err
		}
		return f.state, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// connect establishes the connection for the recorded current context when
// none exists. Concurrent callers share a single attempt.
func (cm *ClientManager) connect(ctx context.Context) (*clientState, error) {
	cm.flightMu.Lock()
	f := cm.connectFlight
	if f == nil {
		f = &flight{done: make(chan struct{})}
		cm.connectFlight = f
		go func() {
			f.state, f.err = cm.connectOnce()
			cm.flightMu.Lock()
			cm.connectFlight = nil
			cm.flightMu.Unlock()
			close(f.done)
		}()
	}
	cm.flightMu.Unlock()

	return f.wait(ctx)
}

func (cm *ClientManager) connectOnce() (*clientState, error) {
	cm.mu.RLock()
	state := cm.state
	target := cm.currentContext
	cm.mu.RUnlock()
	if state != nil {
		return state, nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), credentialTimeout)
	defer cancel()

	next, rawConfig, err := cm.build(ctx, target)
	if err != nil {
		if current := cm.replacementOf(nil); current != nil {
			return current, nil
		}
		return nil, &notReadyError{message: "kubernetes client not initialized (please check SSO status)", cause: err}
	}

	cm.mu.Lock()
	defer cm.mu.Unlock()
	if cm.state != nil {
		// An explicit switch committed while this attempt was running. Its
		// result is the active connection; this one is discarded. Callers that
		// waited for the previous context are refused in activeState.
		return cm.state, nil
	}
	cm.rawConfig = rawConfig
	cm.currentContext = next.contextName
	cm.state = next
	log.Printf("[Context] Loaded: %s (cluster: %s)", next.contextName, next.config.Host)
	return next, nil
}

// startRefresh starts the renewal of state's token, or returns the renewal
// already in flight for it.
func (cm *ClientManager) startRefresh(state *clientState) *flight {
	cm.flightMu.Lock()
	defer cm.flightMu.Unlock()

	if f := cm.refreshFlight; f != nil && f.from == state {
		return f
	}

	f := &flight{from: state, done: make(chan struct{})}
	cm.refreshFlight = f
	go func() {
		f.state, f.err = cm.refreshOnce(state)

		cm.flightMu.Lock()
		if cm.refreshFlight == f {
			cm.refreshFlight = nil
		}
		if f.err != nil {
			cm.refreshFailedFor = state
			cm.refreshRetryAt = cm.now().Add(refreshRetryInterval)
		}
		cm.flightMu.Unlock()
		close(f.done)
	}()
	return f
}

// refreshOnce generates a new token for state's pinned identity and swaps in a
// connection that uses it. The committed connection is replaced only if it is
// still the one being renewed.
func (cm *ClientManager) refreshOnce(state *clientState) (*clientState, error) {
	cm.mu.RLock()
	current := cm.state
	cm.mu.RUnlock()
	if current != state {
		// Already renewed, or the context was switched.
		return current, nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), credentialTimeout)
	defer cancel()

	token, expiry, err := cm.generateToken(ctx, state.mapping, state.clusterName)
	if err != nil {
		if current := cm.replacementOf(state); current != nil {
			return current, nil
		}
		log.Printf("[Auth] Token refresh failed for '%s': %v", state.contextName, err)
		return nil, &notReadyError{
			message: fmt.Sprintf("Bridge SSO Error: Failed to refresh the EKS token for '%s'.%s Error", state.contextName, sessionHint(err, " Your AWS SSO session may have expired; sign in again.")),
			cause:   err,
		}
	}

	// Never modify the committed config in place: requests in flight keep
	// using the connection they were handed.
	config := rest.CopyConfig(state.config)
	config.BearerToken = token

	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		return nil, &notReadyError{
			message: fmt.Sprintf("failed to recreate clientset for context '%s'", state.contextName),
			cause:   err,
		}
	}

	next := &clientState{
		contextName: state.contextName,
		config:      config,
		clientset:   clientset,
		token:       token,
		tokenExpiry: expiry,
		mapping:     state.mapping,
		clusterName: state.clusterName,
	}

	cm.mu.Lock()
	defer cm.mu.Unlock()
	if cm.state != state {
		// A context switch committed while the token was being generated.
		// Callers that waited for it are refused in activeState.
		return cm.state, nil
	}
	cm.state = next
	log.Printf("[Auth] Token refreshed for '%s' (expires: %s)", next.contextName, expiry.Format(time.RFC3339))
	return next, nil
}

// replacementOf returns the connection that a switch or reload committed in
// place of state, or nil when state is still the committed one. An attempt that
// failed for state's identity says nothing about its replacement, so callers
// that waited for it get the replacement; activeState refuses it when it
// belongs to another context.
func (cm *ClientManager) replacementOf(state *clientState) *clientState {
	cm.mu.RLock()
	defer cm.mu.RUnlock()
	if cm.state == state {
		return nil
	}
	return cm.state
}

// GetCurrentContext returns the name of the current context
func (cm *ClientManager) GetCurrentContext() string {
	cm.mu.RLock()
	defer cm.mu.RUnlock()
	return cm.currentContext
}

// ListContexts returns all available contexts from kubeconfig, sorted by name
func (cm *ClientManager) ListContexts() ([]ContextInfo, error) {
	cm.mu.RLock()
	defer cm.mu.RUnlock()

	if cm.rawConfig == nil {
		return nil, fmt.Errorf("kubeconfig not loaded")
	}

	contexts := make([]ContextInfo, 0, len(cm.rawConfig.Contexts))
	for name, ctx := range cm.rawConfig.Contexts {
		contexts = append(contexts, ContextInfo{
			Name:      name,
			Cluster:   ctx.Cluster,
			User:      ctx.AuthInfo,
			Namespace: ctx.Namespace,
			IsCurrent: name == cm.currentContext,
		})
	}
	sort.Slice(contexts, func(i, j int) bool { return contexts[i].Name < contexts[j].Name })

	return contexts, nil
}

// SwitchContext switches to a different kubeconfig context.
//
// The switch is transactional: the new connection is built completely before
// anything is committed. If any step fails (unknown context, invalid cluster
// entry, SSO token generation, ...), the manager keeps the previous context,
// client and cached token, and the context-change callback is not invoked.
func (cm *ClientManager) SwitchContext(ctx context.Context, contextName string) error {
	if contextName == "" {
		return fmt.Errorf("context name is required")
	}

	cm.switchMu.Lock()
	defer cm.switchMu.Unlock()

	if err := cm.replaceConnection(ctx, contextName); err != nil {
		return err
	}
	log.Printf("[ClientManager] Switched to context: %s", contextName)
	return nil
}

// ReloadActiveContext rebuilds the connection to contextName if that is the
// active context, so that a changed AWS mapping or kubeconfig entry applies
// at once. reloaded is false, without an error, when another context is active:
// that one has nothing to reload, and contextName is read afresh when it is
// switched to.
//
// It is transactional like SwitchContext: when the new connection cannot be
// built, the previous one stays in use and the error says why. Building it
// generates the EKS token but does not contact the cluster, so whether the
// cluster accepts the new identity shows on the first request.
//
// Only the identity changes, not the cluster. The context-change callback is
// therefore not invoked (unless the kubeconfig now names another API server):
// open log and exec streams keep running with the credentials they started
// with, as port forwards always do, and requests pinned to the context with
// WithExpectedContext stay valid. The previous token goes with the previous
// connection, which is the only place it is cached, and a renewal of it that is
// still running is discarded.
func (cm *ClientManager) ReloadActiveContext(ctx context.Context, contextName string) (reloaded bool, err error) {
	if contextName == "" {
		return false, fmt.Errorf("context name is required")
	}

	// Checked under switchMu: a switch cannot commit between the check and the
	// reload, which would move the user back to the context they just left.
	cm.switchMu.Lock()
	defer cm.switchMu.Unlock()

	if cm.GetCurrentContext() != contextName {
		return false, nil
	}
	if err := cm.replaceConnection(ctx, contextName); err != nil {
		return false, err
	}
	log.Printf("[ClientManager] Reconnected to context: %s", contextName)
	return true, nil
}

// replaceConnection builds a connection to contextName and commits it as the
// active one, or changes nothing when that fails. The caller holds switchMu.
func (cm *ClientManager) replaceConnection(ctx context.Context, contextName string) error {
	ctx, cancel := context.WithTimeout(ctx, credentialTimeout)
	defer cancel()

	next, rawConfig, err := cm.build(ctx, contextName)
	if err != nil {
		return err
	}

	cm.mu.Lock()
	previous := cm.state
	previousContext := cm.currentContext
	cm.rawConfig = rawConfig
	cm.currentContext = next.contextName
	cm.state = next
	notify := cm.onContextChange
	cm.mu.Unlock()

	log.Printf("[Context] Loaded: %s (cluster: %s)", next.contextName, next.config.Host)

	// Reloading the context that is already active (same name, same API
	// server) is not a change for streams that are attached to it.
	changed := previousContext != next.contextName ||
		(previous != nil && previous.config.Host != next.config.Host)
	if changed && notify != nil {
		notify()
	}
	return nil
}

// SetOnContextChange sets a callback that runs after every successful switch
// to a different context (or to a different API server for the same context
// name). It runs outside the manager's locks and is not called when a switch
// fails. It is used to close streams that belong to the previous context.
func (cm *ClientManager) SetOnContextChange(fn func()) {
	cm.mu.Lock()
	defer cm.mu.Unlock()
	cm.onContextChange = fn
}

// GetClusterInfo returns information about the current cluster
// Returns: contextName, clusterName, serverURL
func (cm *ClientManager) GetClusterInfo() (string, string, string) {
	cm.mu.RLock()
	defer cm.mu.RUnlock()

	serverURL := ""
	clusterName := ""

	if cm.state != nil {
		serverURL = cm.state.config.Host
	}

	// Look up the cluster name from the context
	if cm.rawConfig != nil && cm.currentContext != "" {
		if ctx, exists := cm.rawConfig.Contexts[cm.currentContext]; exists {
			clusterName = ctx.Cluster
		}
	}

	// Fallback for cluster name
	if clusterName == "" {
		clusterName = "In-Cluster"
	}

	return cm.currentContext, clusterName, serverURL
}
