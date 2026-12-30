package janitor

import (
	"context"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/waiyan/bridge/internal/k8s"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

const (
	// LabelManagedBy is the label used to identify Bridge-managed resources
	LabelManagedBy = k8s.LabelManagedBy
	// ManagedByBridge is the value for the managed-by label
	ManagedByBridge = k8s.ManagedByBridge
	// AnnotationExpiresAt is the annotation used to store expiration time
	AnnotationExpiresAt = k8s.AnnotationExpiresAt

	// cleanupTimeout bounds one cleanup pass so a hung API call cannot stall
	// the janitor forever.
	cleanupTimeout = 2 * time.Minute
)

// Janitor periodically cleans up expired Bridge access resources. It deletes
// nothing in a context that is locked: nobody asked for that change at that
// moment. The grants stay until the context is unlocked, but the tokens issued
// for them expire on their own.
type Janitor struct {
	k8sService *k8s.Service
	interval   time.Duration
	locked     func(contextName string) bool

	// reportedLocked holds the contexts whose skipped cleanup has been logged
	// since they were last found unlocked. Only the cleanup goroutine uses it.
	reportedLocked map[string]bool

	ctx       context.Context
	cancel    context.CancelFunc
	startOnce sync.Once
	stopOnce  sync.Once
}

// New creates a new Janitor instance. locked reports whether changes to a
// context are refused right now (protection.Store.Locked).
func New(k8sService *k8s.Service, interval time.Duration, locked func(contextName string) bool) *Janitor {
	ctx, cancel := context.WithCancel(context.Background())
	return &Janitor{
		k8sService:     k8sService,
		interval:       interval,
		locked:         locked,
		reportedLocked: make(map[string]bool),
		ctx:            ctx,
		cancel:         cancel,
	}
}

// Start begins the cleanup loop in a goroutine. Calling it again has no effect.
func (j *Janitor) Start() {
	j.startOnce.Do(func() {
		go j.run()
		log.Printf("[Janitor] Started with cleanup interval of %s", j.interval)
	})
}

// Stop signals the janitor to stop and cancels a cleanup pass that is in
// progress. It is safe to call more than once and before Start.
func (j *Janitor) Stop() {
	j.stopOnce.Do(func() {
		j.cancel()
		log.Println("[Janitor] Stopped")
	})
}

func (j *Janitor) run() {
	ticker := time.NewTicker(j.interval)
	defer ticker.Stop()

	// Run cleanup immediately on start
	j.cleanup()

	for {
		select {
		case <-ticker.C:
			j.cleanup()
		case <-j.ctx.Done():
			return
		}
	}
}

func (j *Janitor) cleanup() {
	if j.ctx.Err() != nil {
		return
	}

	// One connection for the whole pass: the grants that are deleted must be
	// in the cluster they were listed from, even if the active context is
	// switched while the pass is running.
	active, err := j.k8sService.ActiveClient(j.ctx)
	if err != nil {
		log.Printf("[Janitor] Client not ready, skipping cleanup: %v", err)
		return
	}

	if j.locked(active.Context) {
		if !j.reportedLocked[active.Context] {
			j.reportedLocked[active.Context] = true
			log.Printf("[Janitor] Context %q is protected, skipping cleanup until it is unlocked", active.Context)
		}
		return
	}
	delete(j.reportedLocked, active.Context)

	ctx, cancel := context.WithTimeout(j.ctx, cleanupTimeout)
	defer cancel()

	cleanedUp, err := CleanupExpired(ctx, active.Clientset, time.Now(), func() bool { return !j.locked(active.Context) })
	if err != nil {
		log.Printf("[Janitor] Cleanup in context %q incomplete: %v", active.Context, err)
	}
	if cleanedUp > 0 {
		log.Printf("[Janitor] Cleaned up %d expired access(es) in context %q", cleanedUp, active.Context)
	}
}

// CleanupExpired revokes every Bridge access grant in the cluster behind
// clientset whose bridge.io/expires-at annotation is in the past, and returns
// how many grants were removed completely.
//
// A grant is only removed when its expiry is present and parses as RFC 3339:
// a missing annotation means permanent access, and an unreadable one is
// reported and left alone rather than guessed at.
//
// mayDelete is asked before each grant, because the context can be locked while
// the cleanup runs; the rest is then left for a later pass.
func CleanupExpired(ctx context.Context, clientset kubernetes.Interface, now time.Time, mayDelete func() bool) (int, error) {
	// List all ServiceAccounts with Bridge label across all namespaces
	labelSelector := LabelManagedBy + "=" + ManagedByBridge

	saList, err := clientset.CoreV1().ServiceAccounts("").List(ctx, metav1.ListOptions{
		LabelSelector: labelSelector,
	})
	if err != nil {
		return 0, fmt.Errorf("listing ServiceAccounts: %w", err)
	}

	cleanedUp := 0
	failed := 0

	for _, sa := range saList.Items {
		if ctx.Err() != nil {
			return cleanedUp, ctx.Err()
		}

		// The label selector is applied by the API server; check again so a
		// misbehaving server or proxy cannot widen what gets deleted.
		if !k8s.IsBridgeManaged(sa.Labels) {
			continue
		}

		expiresAtStr, ok := sa.Annotations[AnnotationExpiresAt]
		if !ok || expiresAtStr == "" {
			continue // No expiration, skip
		}

		// Parse expiration time
		expiresAt, err := time.Parse(time.RFC3339, expiresAtStr)
		if err != nil {
			log.Printf("[Janitor] Invalid expires-at annotation for %s/%s, leaving it alone: %v", sa.Namespace, sa.Name, err)
			continue
		}

		// Check if expired
		if expiresAt.After(now) {
			continue // Not expired yet
		}

		// Grants are named <base>-sa. Anything else was not created as a
		// grant, and its related object names cannot be derived.
		if !strings.HasSuffix(sa.Name, "-sa") {
			log.Printf("[Janitor] Expired ServiceAccount %s/%s is not named like a Bridge grant, leaving it alone", sa.Namespace, sa.Name)
			continue
		}

		if !mayDelete() {
			break
		}

		log.Printf("[Janitor] Cleaning up expired access for %s/%s (expired at %s)", sa.Namespace, sa.Name, expiresAtStr)
		_, errs := k8s.RevokeAccessGrant(ctx, clientset, sa.Namespace, k8s.AccessBaseName(sa.Name))
		if len(errs) > 0 {
			// The ServiceAccount is still there (it goes last), so the next
			// pass finds this grant again and retries.
			failed++
			for _, err := range errs {
				log.Printf("[Janitor] Error cleaning up %s/%s: %v", sa.Namespace, sa.Name, err)
			}
			continue
		}
		cleanedUp++
	}

	if failed > 0 {
		return cleanedUp, fmt.Errorf("%d expired access grant(s) could not be removed completely", failed)
	}
	return cleanedUp, nil
}
