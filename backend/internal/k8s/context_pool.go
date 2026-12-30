package k8s

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/waiyan/bridge/internal/aws"
	"k8s.io/client-go/transport"
)

var (
	// ErrUnknownContext reports a context the kubeconfig does not have.
	ErrUnknownContext = errors.New("the kubeconfig has no such context")

	// ErrKubeconfig reports that the kubeconfig could not be read. The cause may
	// quote the file, so only this error is fit to be shown.
	ErrKubeconfig = errors.New("the kubeconfig could not be read")
)

// ContextSummary is a context of a ContextPool, without anything about its user.
type ContextSummary struct {
	Name    string `json:"name"`
	Cluster string `json:"cluster"`
	// AWSRoleMapped tells whether Bridge signs in to the cluster with an AWS
	// role the user mapped to the context, instead of the kubeconfig's own way.
	AWSRoleMapped bool `json:"awsRoleMapped"`
}

// ContextPool gives access to several contexts at a time, for callers that name
// the context of every operation. There is no active context: each one gets a
// ClientManager of its own that is pinned to it and never switched.
//
// The connections are built, authenticated and renewed exactly like those of
// NewClientManager, so a context means the same identity in both. Nothing here
// writes to the kubeconfig.
type ContextPool struct {
	opts managerOptions
	wrap transport.WrapperFunc

	mu      sync.Mutex
	entries map[string]poolEntry
}

type poolEntry struct {
	service *Service
	// source is what the connection was made from, see ContextPool.source.
	source string
}

// NewContextPool returns a pool for the kubeconfig NewClientManager uses. It
// reads nothing yet. wrap wraps the transport of every connection the pool ever
// makes, renewed ones included.
func NewContextPool(wrap transport.WrapperFunc) (*ContextPool, error) {
	kubeconfig := os.Getenv("KUBECONFIG")
	if kubeconfig == "" {
		homeDir, err := os.UserHomeDir()
		if err != nil {
			return nil, fmt.Errorf("failed to get user home directory: %w", err)
		}
		kubeconfig = filepath.Join(homeDir, ".kube", "config")
	}
	return newContextPool(managerOptions{
		kubeconfigPath: kubeconfig,
		lookupMapping:  aws.NewStorage().GetContextMapping,
		generateToken:  nativeEKSTokenGenerator(aws.NewSSOClient()),
	}, wrap)
}

func newContextPool(opts managerOptions, wrap transport.WrapperFunc) (*ContextPool, error) {
	if wrap == nil {
		return nil, errors.New("a context pool needs a transport wrapper")
	}
	return &ContextPool{opts: opts, wrap: wrap, entries: map[string]poolEntry{}}, nil
}

// manager returns a manager that has read the kubeconfig but is not connected.
func (p *ContextPool) manager() (*ClientManager, error) {
	cm := &ClientManager{
		kubeconfigPaths: filepath.SplitList(p.opts.kubeconfigPath),
		lookupMapping:   p.opts.lookupMapping,
		generateToken:   p.opts.generateToken,
		now:             p.opts.now,
		wrapTransport:   p.wrap,
	}
	if cm.now == nil {
		cm.now = time.Now
	}
	rawConfig, err := cm.loadRawConfig()
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrKubeconfig, err)
	}
	cm.rawConfig = rawConfig
	return cm, nil
}

// mapping returns the AWS role mapped to a context, nil when there is none.
func (p *ContextPool) mapping(contextName string) (*aws.ContextMapping, error) {
	if p.opts.lookupMapping == nil {
		return nil, nil
	}
	mapping, err := p.opts.lookupMapping(contextName)
	if errors.Is(err, aws.ErrContextMappingNotFound) {
		return nil, nil
	}
	if err != nil {
		// Never go on as if there was none: that would be another identity.
		return nil, fmt.Errorf("failed to read the Bridge AWS mapping for context '%s': %w", contextName, err)
	}
	return mapping, nil
}

// Contexts lists the contexts of the kubeconfig as it is now, sorted by name.
func (p *ContextPool) Contexts() ([]ContextSummary, error) {
	cm, err := p.manager()
	if err != nil {
		return nil, err
	}
	contexts := make([]ContextSummary, 0, len(cm.rawConfig.Contexts))
	for name, entry := range cm.rawConfig.Contexts {
		mapping, err := p.mapping(name)
		if err != nil {
			return nil, err
		}
		contexts = append(contexts, ContextSummary{Name: name, Cluster: entry.Cluster, AWSRoleMapped: mapping != nil})
	}
	sort.Slice(contexts, func(i, j int) bool { return contexts[i].Name < contexts[j].Name })
	return contexts, nil
}

// Service returns the service of one context. It does not connect: the first
// operation does, and callers that come together share the attempt.
//
// The service is kept until the kubeconfig or the AWS role mapped to the context
// changes, which another Bridge process may do at any time. The next call then
// gets one with the new identity.
func (p *ContextPool) Service(contextName string) (*Service, error) {
	source, err := p.source(contextName)
	if err != nil {
		return nil, err
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	if entry, ok := p.entries[contextName]; ok && entry.source == source {
		return entry.service, nil
	}
	cm, err := p.manager()
	if err != nil {
		return nil, err
	}
	if _, ok := cm.rawConfig.Contexts[contextName]; !ok || contextName == "" {
		delete(p.entries, contextName)
		return nil, ErrUnknownContext
	}
	cm.currentContext = contextName
	service := NewService(cm)
	p.entries[contextName] = poolEntry{service: service, source: source}
	return service, nil
}

// source describes what a connection to the context depends on: the mapped role
// and the state of the kubeconfig files. It holds no credentials.
func (p *ContextPool) source(contextName string) (string, error) {
	mapping, err := p.mapping(contextName)
	if err != nil {
		return "", err
	}
	var source strings.Builder
	if mapping != nil {
		fmt.Fprintf(&source, "%q %q %q %q %q\n", mapping.SessionName, mapping.AccountId, mapping.RoleName, mapping.StartUrl, mapping.Region)
	}
	for _, path := range filepath.SplitList(p.opts.kubeconfigPath) {
		if info, err := os.Stat(path); err == nil {
			fmt.Fprintf(&source, "%q %d %d\n", path, info.Size(), info.ModTime().UnixNano())
		}
	}
	return source.String(), nil
}
