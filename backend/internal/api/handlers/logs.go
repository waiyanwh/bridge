package handlers

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/streams"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/client-go/kubernetes"
)

// podResolveTimeout bounds finding the pods of an aggregated log stream.
const podResolveTimeout = 10 * time.Second

// LogsHandler handles pod log streaming via WebSocket
type LogsHandler struct {
	k8sService *k8s.Service
	registry   *streams.Registry
	upgrader   websocket.Upgrader
}

// NewLogsHandler creates a new LogsHandler
func NewLogsHandler(k8sService *k8s.Service, opts StreamOptions) *LogsHandler {
	return &LogsHandler{
		k8sService: k8sService,
		registry:   opts.registry(),
		upgrader:   opts.upgrader(),
	}
}

// open upgrades the request and returns the stream together with the cluster
// connection it is pinned to. It returns ok=false when the stream could not
// be set up; the caller only has to return then. On success the caller must
// call stream.finish.
func (h *LogsHandler) open(c *gin.Context) (stream *wsStream, active k8s.ActiveClient, ok bool) {
	conn, err := h.upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		log.Printf("Failed to upgrade to WebSocket: %v", err)
		return nil, k8s.ActiveClient{}, false
	}

	// Registered before the client is looked up: a context switch from here
	// on cancels the stream, so it can never keep reading the old cluster.
	stream = newWSStream(c.Request.Context(), conn, h.registry, wsLogReadLimit)
	go stream.readLoop(nil)

	active, err = stream.activeClient(h.k8sService, c.Query(middleware.ContextQueryParam))
	if err != nil {
		if !errors.Is(err, errContextSwitched) {
			h.sendError(stream, "Client not ready: "+err.Error())
		}
		stream.finish()
		return nil, k8s.ActiveClient{}, false
	}
	return stream, active, true
}

// StreamLogs handles GET /api/v1/pods/:namespace/:name/logs
// Upgrades to WebSocket and streams pod logs
func (h *LogsHandler) StreamLogs(c *gin.Context) {
	namespace := c.Param("namespace")
	podName := c.Param("name")
	container := c.Query("container") // Optional: specific container

	stream, active, ok := h.open(c)
	if !ok {
		return
	}
	defer stream.finish()
	ctx := stream.ctx

	// Get pod to find first container if not specified
	if container == "" {
		name, err := k8s.DefaultContainerName(ctx, active.Clientset, namespace, podName)
		if err != nil {
			h.sendError(stream, "Failed to get pod: "+err.Error())
			return
		}
		container = name
	}

	// Configure log options
	opts := &corev1.PodLogOptions{
		Container: container,
		Follow:    true,
		TailLines: int64Ptr(100), // Start with last 100 lines
	}

	// Get log stream
	logs, err := k8s.OpenPodLogs(ctx, active.Clientset, namespace, podName, opts)
	if err != nil {
		h.sendError(stream, "Failed to get logs: "+err.Error())
		return
	}
	defer logs.Close()

	// Read and send logs
	err = forEachLine(logs, func(line []byte) error {
		return stream.writeMessage(websocket.TextMessage, textFrame(line))
	})
	if err != nil && stream.active() {
		log.Printf("Log stream for pod %s/%s ended: %v", namespace, podName, err)
	}
}

// sendError reports a failure to the client as one "ERROR: " text frame. A
// stream that was cancelled (client gone, context switched, shutdown) gets no
// error frame; its close frame says why it ended.
func (h *LogsHandler) sendError(stream *wsStream, msg string) {
	if !stream.active() {
		return
	}
	stream.writeMessage(websocket.TextMessage, textFrame([]byte("ERROR: "+msg)))
}

func int64Ptr(i int64) *int64 {
	return &i
}

// LogLine represents a log line with metadata
type LogLine struct {
	Pod       string `json:"pod"`
	Container string `json:"container"`
	Message   string `json:"message"`
	Timestamp string `json:"timestamp,omitempty"`
}

// StreamAggregatedLogs handles GET /api/v1/logs/stream
// Supports two modes:
// 1. Workload mode: ?type=deployment&name=myapp&namespace=default
// 2. Selector mode (legacy): ?selector=app=frontend&namespace=default
func (h *LogsHandler) StreamAggregatedLogs(c *gin.Context) {
	namespace := c.Query("namespace")
	if namespace == "" {
		namespace = "default"
	}

	workloadType := c.Query("type")
	workloadName := c.Query("name")
	selector := c.Query("selector")

	// A workload needs both its type and its name. A request with only one
	// of them and no selector must not fall through to an empty selector,
	// which matches every pod in the namespace.
	byWorkload := workloadType != "" && workloadName != ""
	if !byWorkload && selector == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Either 'type' and 'name' or 'selector' query parameter is required"})
		return
	}

	stream, active, ok := h.open(c)
	if !ok {
		return
	}
	defer stream.finish()
	ctx := stream.ctx

	// Resolve pods based on workload type or selector
	resolveCtx, cancelResolve := context.WithTimeout(ctx, podResolveTimeout)
	var pods []corev1.Pod
	var err error
	if byWorkload {
		pods, err = k8s.ListWorkloadPods(resolveCtx, active.Clientset, namespace, workloadType, workloadName)
	} else {
		pods, err = k8s.ListPodsBySelector(resolveCtx, active.Clientset, namespace, selector)
	}
	cancelResolve()
	if err != nil {
		if stream.active() {
			log.Printf("Failed to resolve pods for aggregated logs in namespace %s: %v", namespace, err)
		}
		if byWorkload {
			h.sendError(stream, "Failed to resolve pods: "+err.Error())
		} else {
			h.sendError(stream, "Failed to list pods: "+err.Error())
		}
		return
	}

	if len(pods) == 0 {
		h.sendError(stream, "No pods found")
		return
	}

	podNames := make([]string, len(pods))
	for i, pod := range pods {
		podNames[i] = pod.Name
	}

	// Send initial message about which pods we're tailing
	initMsg := map[string]interface{}{
		"type":  "init",
		"pods":  podNames,
		"count": len(podNames),
	}
	if err := stream.writeJSON(initMsg); err != nil {
		return
	}

	// Create a channel to aggregate all log lines
	logChan := make(chan LogLine, 100)
	var wg sync.WaitGroup

	// Launch a goroutine for each pod to stream its logs
	for _, pod := range pods {
		// Skip non-running pods
		if pod.Status.Phase != corev1.PodRunning {
			continue
		}

		// Get first container name
		if len(pod.Spec.Containers) == 0 {
			continue
		}
		containerName := pod.Spec.Containers[0].Name

		wg.Add(1)
		go func(podName, containerName string) {
			defer wg.Done()
			streamPodLogs(ctx, active.Clientset, namespace, podName, containerName, logChan)
		}(pod.Name, containerName)
	}

	// Close logChan when all goroutines complete
	go func() {
		wg.Wait()
		close(logChan)
	}()

	// Fan-in: Read from the aggregated channel and send to WebSocket
	for {
		select {
		case <-ctx.Done():
			return
		case logLine, ok := <-logChan:
			if !ok {
				// Channel closed, all streams ended
				return
			}
			if err := stream.writeJSON(logLine); err != nil {
				return
			}
		}
	}
}

// streamPodLogs streams logs from a single pod to the aggregated channel. It
// returns when the pod's log ends or ctx is cancelled; it never blocks on a
// channel nobody reads any more.
func streamPodLogs(ctx context.Context, clientset kubernetes.Interface, namespace, podName, containerName string, logChan chan<- LogLine) {
	opts := &corev1.PodLogOptions{
		Container:  containerName,
		Follow:     true,
		TailLines:  int64Ptr(50), // Last 50 lines per pod
		Timestamps: true,
	}

	logs, err := k8s.OpenPodLogs(ctx, clientset, namespace, podName, opts)
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("Failed to get logs for pod %s: %v", podName, err)
		}
		return
	}
	defer logs.Close()

	err = forEachLine(logs, func(line []byte) error {
		timestamp, message := splitLogTimestamp(string(line))
		select {
		case logChan <- LogLine{
			Pod:       podName,
			Container: containerName,
			Message:   message,
			Timestamp: timestamp,
		}:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	})
	if err != nil && ctx.Err() == nil {
		log.Printf("Log stream for pod %s ended: %v", podName, err)
	}
}

// splitLogTimestamp separates the RFC 3339 timestamp that the API server puts
// in front of every line (PodLogOptions.Timestamps) from the message. A line
// without one, such as a later piece of an over-long line, is returned whole.
func splitLogTimestamp(line string) (timestamp, message string) {
	candidate, rest, found := strings.Cut(line, " ")
	if _, err := time.Parse(time.RFC3339Nano, candidate); err != nil {
		return "", line
	}
	if !found {
		return candidate, ""
	}
	return candidate, rest
}
