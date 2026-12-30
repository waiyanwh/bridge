# Bridge - AI Context File

> **Note to AI Agents:** This file, `LLM.md`, is your primary source of truth for understanding the Bridge architecture. Read this first to ground yourself in the codebase.

## Project Overview
**Bridge** is a local-first, single-binary Kubernetes dashboard designed to simplify access to EKS clusters.
-   **Philosophy:** "Local-first". No complex server installs. Runs on the user's machine.
-   **Key Feature:** Proxies Kubernetes API requests using the user's local `kubeconfig` and AWS SSO credentials. It replaces the need for `aws-iam-authenticator` by generating EKS tokens natively within the backend.

## Tech Stack

### Backend
-   **Language:** Go (v1.24+)
-   **Framework:** Gin (`github.com/gin-gonic/gin`)
-   **Kubernetes:** `k8s.io/client-go` (v0.34.2)
-   **AWS:** `github.com/aws/aws-sdk-go-v2` (SSO, SSOOIDC, STS)
-   **Architecture:** REST API + WebSockets (for logs/shells).
-   **Key Libraries:** `gorilla/websocket`, `helm.sh/helm/v3`.

### Frontend
-   **Build Tool:** Vite
-   **Framework:** React (v18+) with TypeScript
-   **State Management:**
    -   **Server State:** `@tanstack/react-query` (v5)
    -   **Global UI State:** `zustand` (v4) (e.g., `namespaceStore`, `uiStore`)
-   **Styling:** Tailwind CSS + Shadcn UI (`lucide-react` icons)
-   **Routing:** `react-router-dom` (though typically single-page feel)

## Repository Map

```text
/
├── backend/
│   ├── main.go                 # CLI entry point: flags, then internal/server.
│   ├── embed.go                # Embeds backend/dist (the built web application).
│   ├── dev.sh                  # Runs the backend for development.
│   ├── internal/
│   │   ├── server/             # Builds the HTTP server: middleware, routes, static files, shutdown.
│   │   ├── api/
│   │   │   ├── router.go       # Every route, under /api/v1.
│   │   │   ├── middleware/     # Host and origin checks, session auth, context guard, body limits.
│   │   │   └── handlers/       # HTTP/WebSocket handlers: bind, call a service, map errors.
│   │   │       ├── pods.go, workloads.go, network.go, ...
│   │   │       ├── aws_sso.go  # Bridge-managed AWS SSO and context mappings.
│   │   │       ├── system.go   # Version info and desktop-shell integration.
│   │   │       └── errors.go   # Kubernetes error -> HTTP status and stable code.
│   │   ├── k8s/                # client-go operations and the shared, context-aware client.
│   │   ├── aws/                # SSO sessions, token storage, EKS token generation (aws/eks).
│   │   ├── streams/            # Registry of open log/exec streams (closed on context switch).
│   │   ├── protection/         # Protected contexts: name rule, user overrides, timed unlocks.
│   │   ├── mcp/                # Read-only MCP server for AI agents (`bridge mcp`, stdio only).
│   │   ├── tunnel/             # In-process port forwards.
│   │   └── janitor/            # Cleans up expired Bridge-managed access grants.
│   └── desktop/                # Desktop app: a separate Go module (Wails v3) around internal/server.
│       ├── main.go, shell.go, shellenv*.go, windowstate.go, frontend.go
│       ├── package.sh          # Builds and packages for macOS, Windows and Linux.
│       └── build/              # Icons, Info.plist, Windows resources and installer, Linux packaging.
│
├── frontend/
│   ├── scripts/mock-api.mjs    # Stand-in backend with fixtures, for UI work without a cluster.
│   └── src/
│       ├── api/                # Transport (client.ts) and one module per domain.
│       ├── hooks/              # TanStack Query hooks (useClusterQuery, usePods, ...).
│       ├── store/              # Zustand stores for UI state (namespace, layout).
│       ├── context/            # Cluster, theme and settings providers.
│       ├── routes.tsx          # The route table: path, label, icon, lazy page.
│       ├── components/
│       │   ├── ui/             # Primitives (button, sheet, data-table, ...).
│       │   ├── layout/         # Sidebar, top bar, namespace picker, error boundaries.
│       │   ├── resource/       # Shared list/detail building blocks (columns, cells, ResourceSheet).
│       │   └── pods/, workloads/, network/, storage/, ...   # Feature components.
│       ├── pages/              # One file per route.
│       ├── lib/                # Formatting, status tones, theme, clipboard, desktop shell.
│       ├── types/              # Shared API types.
│       └── index.css           # Design tokens, motion classes, base styles.
│
├── Makefile                    # build, release, desktop-* targets.
└── .github/workflows/release.yml   # Tag builds: CLI binaries and desktop apps.
```

## Critical Workflows

### 1. Data Fetching Cycle "The Bridge Pattern"
Data flows from K8s to the UI in a strict path:
1.  **Kubernetes:** Resource exists (e.g., a Pod).
2.  **Backend (Service):** `internal/k8s/service.go` fetches via `client-go`.
3.  **Backend (Handler):** `internal/api/handlers/cluster.go` calls Service, formats JSON.
4.  **Frontend (API):** `src/api/pods.ts` makes `fetch('/api/v1/...')` call.
5.  **Frontend (Hook):** `src/hooks/useCluster.ts` wraps API in `useQuery`.
6.  **Frontend (UI):** Component (e.g., `PodsPage.tsx`) consumes hook data.

### 2. AWS SSO Authentication Flow
Bridge handles AWS Auth internally to avoid external dependencies.
-   **Start:** User triggers login via UI (`IntegrationSettings.tsx` -> `aws_sso.go`).
-   **Device Code:** Backend calls `sso.StartDeviceAuthorization`. The device code and client secret stay in backend memory; the browser gets an `authorizationId` that completes the sign-in once.
-   **Token:** Backend polls `sso.CreateToken`.
-   **Mapping:** `MapContext` handler links a K8s Context (e.g., `arn:aws:eks...`) to an AWS Role.
-   **EKS Access:** When accessing a cluster, `k8s/client.go` uses the mapped AWS credentials to generate a **native EKS Bearer Token** (signed URL) to authenticate with the K8s API server.

## Development Standards

### Naming Conventions
-   **Go:** `CamelCase` for structs/fields (exported). `snake_case` for filenames.
-   **TS:** `PascalCase` for Components/Interfaces. `camelCase` for functions/variables.
-   **Files:** `kebab-case` for frontend files (e.g., `data-table.tsx`), or `PascalCase` for Components (`PodDetailSheet.tsx`).

### Type Safety
-   Always check `backend/internal/api/types` (if exists) or struct definitions in `service.go`.
-   Ensure `frontend/src/types/api.ts` is manually kept in sync with Backend JSON responses.
-   **Diffs:** When adding a field to a Go struct, immediately add it to the TS interface.

### State Rules
-   **Global UI State:** Use `src/store/*.ts` (Zustand). Example: Selected ID, Namespace filter.
-   **Data Caching:** Use `React Query` hooks. Do NOT manually store API data in Zustand/Context/State unless absolutely necessary.

## Operational Commands

-   **Run Dev (Backend):** `./backend/dev.sh`
-   **Run Dev (Frontend):** `cd frontend && npm run dev`
-   **Mock API (no cluster):** `cd frontend && PORT=18090 npm run mock`, with `BRIDGE_API_URL=http://127.0.0.1:18090` in `frontend/.env.local`
-   **Checks:** `cd frontend && npm run lint && npm test && npm run build`; `cd backend && go test ./internal/...`
-   **Build Binary:** `make build`
-   **Build Desktop App:** `make desktop` (see `backend/desktop/package.sh`)
