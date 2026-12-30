# AGENTS.md

## Scope and source of truth

These instructions apply to the entire repository.

Read `LLM.md` for background, then verify every path and command against the current source. When documentation disagrees, use this order:

1. Source code and manifests (`backend/go.mod`, `frontend/package.json`, `frontend/tsconfig*.json`)
2. Build and CI definitions (`Makefile`, scripts, `.github/workflows/`)
3. `AGENTS.md`
4. `LLM.md` and `README.md`

Do not preserve a documented path or behavior that the repository no longer implements.

## Project model

Bridge is a local-first Kubernetes dashboard distributed as one Go binary with an embedded React application. It runs with the local user's kubeconfig and AWS credentials; its effective permissions are the user's cluster permissions.

Production flow:

```text
React page
  -> frontend/src/hooks (TanStack Query)
  -> frontend/src/api (HTTP or WebSocket under /api/v1)
  -> backend/internal/api/handlers
  -> backend/internal/k8s.Service / ClientManager
  -> Kubernetes API
```

Build flow:

```text
frontend/src
  -> npm run build
  -> frontend/dist
  -> copied to backend/dist
  -> //go:embed dist/* in backend/main.go
  -> backend/bridge
```

Key areas:

- `backend/main.go`: CLI entry point (flags and environment), then `internal/server`. `backend/embed.go` embeds the SPA.
- `backend/internal/server/`: builds the HTTP server: shared client manager, janitor, Gin, middleware order, static files, graceful shutdown.
- `backend/internal/api/router.go`: central route registration.
- `backend/internal/api/middleware/`: host and origin validation, optional session auth, context guard, body limits.
- `backend/internal/api/handlers/`: HTTP/WebSocket request binding and response envelopes.
- `backend/internal/k8s/`: shared client, context switching, Kubernetes operations, and many API DTOs.
- `backend/internal/aws/`: Bridge-managed AWS SSO sessions and context mappings.
- `backend/internal/aws/eks/`: native EKS token generation.
- `backend/internal/janitor/`: cleanup of expired Bridge-managed access resources.
- `backend/internal/tunnel/`: in-process Kubernetes port forwards.
- `backend/internal/streams/`: registry of open log and exec streams, cancelled on context switch and shutdown.
- `backend/internal/protection/`: which contexts are protected (name rule plus the user's overrides in `~/.bridge/context-protection.json`) and which are unlocked for the moment (memory only).
- `backend/internal/mcp/`: the read-only MCP server behind `bridge mcp` (stdio, no listener). `backend/internal/filelock/` is the lock file that keeps two Bridge processes from renewing one AWS sign-in at the same moment.
- `backend/desktop/`: the desktop app, a separate Go module (Wails v3) that runs `internal/server` in-process behind a native window. `package.sh` builds and packages it.
- `frontend/scripts/mock-api.mjs`: stand-in backend with fixtures for UI work; it must mirror the Go DTOs and error bodies.
- `frontend/src/api/`: transport functions and WebSocket URL builders.
- `frontend/src/hooks/`: TanStack Query hooks.
- `frontend/src/store/`: Zustand UI state.
- `frontend/src/pages/` and `frontend/src/components/`: routes and presentation.
- `frontend/src/types/`: shared frontend API types.

## Architecture invariants

### Backend

- Keep Kubernetes/client-go operations in `internal/k8s`, not in Gin handlers. Handlers bind input, call a service, map errors, and serialize output.
- Register every endpoint explicitly in `internal/api/router.go`. Preserve the `/api/v1` prefix and existing domain grouping.
- Pass `c.Request.Context()` into Kubernetes and AWS calls where the called API accepts a context.
- `ClientManager` is shared process-wide. A context switch changes the cluster used by subsequent client lookups. Existing tunnels, logs, and exec sessions may still hold resources from the previous context, so treat context-switch and token-cache changes as concurrency-sensitive.
- Clients that depend on the active context must be obtained lazily from `Service` or `ClientManager`; do not capture a stale client/config across context switches.
- `internal/server` registers `SetOnContextChange` to cancel every open log and exec stream (`streams.ReasonContextSwitched`). Port forwards are not cancelled: a tunnel captures its cluster connection when it is created and keeps pointing at that cluster. Keep both behaviors covered when changing streaming, exec, tunnel, or context code.
- Storing or deleting an AWS role mapping for the active context rebuilds its connection (`ClientManager.ReloadActiveContext`, also `POST /api/v1/contexts/reload`). Only the identity changes, so streams are not cancelled; they and port forwards keep the credentials they started with.
- Every cluster request carries the context it was made for (`X-Bridge-Context` header, `context` query parameter on WebSockets). `middleware.ContextGuard` answers 409 `CONTEXT_MISMATCH` when it is not the active one. New cluster routes are guarded by default; exempt a route only when it is not about the active cluster.
- `middleware` protection guard, after `ContextGuard`: on a protected context that is not unlocked, a request that can change the cluster answers 403 `CONTEXT_PROTECTED`. It is default-deny: every non-GET route counts as a change unless `internal/api/protection.go` lists it with a reason, and `GET /exec` is listed as a change. A new non-GET route is therefore refused on protected contexts until it is classified there; a test fails until it is. The janitor skips a protected context that is locked, so expired grants stay there until an unlock. In the interface a control that changes the cluster is a `GuardedButton`.
- `internal/mcp` must stay unable to change a cluster: tools see only its read-only `Reader` interface, every tool carries the read-only annotation, the per-context connection refuses every HTTP method but GET and HEAD (and exec, attach, port-forward, proxy and single-Secret reads), and nothing in it returns secret values. It does not use `internal/server` because it serves no HTTP; it must never open a listener. Each tool call names its context and gets a client pinned to it (`k8s` context pool); it never switches another process's context.
- Error bodies are `{"error": "<STABLE_CODE>", "message": "<readable>"}`. Map Kubernetes errors with the helpers in `handlers/errors.go` rather than answering 500 for everything.
- Native Bridge SSO (`handlers/aws_sso.go`, `internal/aws/`) is the preferred AWS path. Do not extend legacy `handlers/aws.go` behavior that mutates `~/.aws/config` or invokes the AWS CLI unless the task explicitly concerns legacy compatibility.
- Preserve JSON field names. Backend DTO changes are API contract changes and require matching frontend type and consumer changes.
- Access grants are Kubernetes resources managed by labels/annotations and cleaned by the janitor. Changes to names, `bridge.io/*` metadata, expiry parsing, ServiceAccounts, Roles, RoleBindings, or token requests must be reviewed as one lifecycle.

### Frontend

- Server data belongs in TanStack Query. Add or reuse an API function in `src/api/`, then expose it through a `src/hooks/use*.ts` hook with a stable query key.
- Zustand is for cross-page UI state such as namespace selection and layout state, not cached Kubernetes resources.
- Keep query keys deterministic and include every input that changes the response, especially namespace, context, name, and resource kind.
- Use the `@/` alias for imports from `src`.
- Match the existing local component style. UI primitives live in `src/components/ui`; feature-specific behavior belongs in the relevant component or page directory.
- Shared DTOs generally live in `src/types/api.ts`; some domain response types currently live beside API functions. Reuse the existing owner rather than creating a second interface for the same payload.
- Build WebSocket URLs from `window.location.protocol` and `window.location.host`, as the existing log and exec clients do; development traffic is proxied by Vite.

### End-to-end API changes

For a new or changed resource flow, update all affected layers in the same change:

1. Kubernetes operation and Go DTO.
2. Gin handler and error response.
3. Route in `backend/internal/api/router.go`.
4. Frontend transport function.
5. TypeScript payload type.
6. TanStack Query hook or mutation, including invalidation.
7. Page/component consumer.

Do not add compatibility aliases or duplicate routes unless the task explicitly requires backward compatibility.

## Safety constraints

The API includes secret reveal, shell exec, YAML apply, workload mutation, RBAC creation/revocation, context switching, AWS SSO, and local port-forward operations, all with the local user's credentials. Bridge has no user accounts and no authorization model of its own. What protects it:

- It listens on `127.0.0.1` by default (`-host` / `BRIDGE_HOST` changes that, with a warning).
- `HostValidation` rejects unexpected `Host` headers (DNS rebinding), also on a wildcard bind (`0.0.0.0`, `::`), where it accepts IP literals, `localhost` and the names in `BRIDGE_ALLOWED_HOSTS`; `OriginValidation` rejects state-changing requests and WebSocket upgrades from other origins. Extra origins and hosts are opt-in (`BRIDGE_ALLOWED_ORIGINS`, `BRIDGE_ALLOWED_HOSTS`); `backend/dev.sh` allows the Vite dev server.
- Session auth is optional for the CLI (`-auth` / `BRIDGE_AUTH=1`) and always on in the desktop app: a random token, exchanged at `/auth` for an HttpOnly SameSite=Strict cookie.
- No transport security: Bridge serves plain HTTP.

Therefore:

- Do not add a write-capable MCP tool, an unlock path that does not name its context, or a way for the MCP server to unlock a protected context. Protection guards against mistakes and is not an authorization model.
- Do not weaken or bypass these checks, and do not add CORS headers. A new entry point must go through `internal/server` so it gets the same middleware.
- Do not expose Bridge to a non-loopback interface or deploy it as a shared service without adding an explicit authorization and transport-security design; session auth alone is one shared secret, not user accounts.
- Do not exercise mutating endpoints against a real cluster merely as a smoke test. Use pure/unit tests, fake clients, or a disposable cluster unless the user explicitly authorizes the target cluster and operation.
- Never log, commit, snapshot, or place in fixtures: kubeconfigs, bearer tokens, ServiceAccount tokens, decoded Secrets, AWS access keys, SSO access/refresh tokens, or contents of `~/.bridge/` and `~/.aws/`.
- Treat `KUBECONFIG`, the active context, namespace, and AWS account/role as safety boundaries. Never silently fall back to a different target for a write operation.
- Preserve the metadata-only contract of secret list/detail responses unless a user explicitly invokes the reveal path.

## Development commands

Required versions are defined by manifests, not the README:

- Go: `backend/go.mod` requires Go 1.24.0 and toolchain 1.24.5. `backend/desktop/go.mod` (the desktop app) requires Go 1.26.
- Frontend: use the committed `frontend/package-lock.json`; CI currently uses Node 20.

Install frontend dependencies:

```bash
cd frontend
npm ci
```

Run development servers in separate terminals:

```bash
cd frontend && npm run dev
./backend/dev.sh
```

The frontend listens on port 3000 and proxies `/api` (including WebSockets) to port 8080, or to `BRIDGE_API_URL` when it is set in the environment or in `frontend/.env.local`. `backend/dev.sh` creates a dummy `backend/dist/index.html` when embedded assets are absent, allows the dev server's origin, then runs the backend.

For interface work that needs no cluster, run the mock API in place of the backend:

```bash
cd frontend && PORT=18090 npm run mock
# and in frontend/.env.local: BRIDGE_API_URL=http://127.0.0.1:18090
```

Build the current platform binary:

```bash
make build
./backend/bridge
```

Build release artifacts only when release/cross-platform behavior is in scope:

```bash
make release
```

Build the desktop app only when it is in scope (output in `bin/desktop/`):

```bash
make desktop-test       # unit tests of the shell, no window is opened
make desktop            # macOS: Bridge.app + .dmg; Linux: packages; see backend/desktop/package.sh
```

Do not launch the desktop app as a smoke test against the user's real kubeconfig. Opened from Finder or a launcher it imports the login-shell environment; for a controlled run start the executable from a terminal with `BRIDGE_SKIP_SHELL_ENV=1` and `KUBECONFIG` pointing at a scratch file.

## Validation

Use the narrowest checks that cover the changed contract.

Backend formatting and tests:

```bash
gofmt -w <changed-go-files>
cd backend
go test ./internal/...
```

`go test ./...` includes package `main`, whose `go:embed dist/*` requires `backend/dist` to exist. For integrated backend/main validation, build/copy the frontend first or run the repository build:

```bash
make frontend
cd backend && go test ./...
```

Frontend type-check and production bundle:

```bash
cd frontend
npm run build
```

Frontend lint and unit tests:

```bash
cd frontend
npm run lint    # eslint, zero warnings allowed
npm test        # vitest, pure helpers only
```

Desktop shell:

```bash
make desktop-test
```

For behavioral changes:

- Read-only backend endpoint: exercise the specific endpoint against a controlled context.
- Frontend behavior: run both dev servers and verify the actual page and network request.
- WebSocket behavior: verify connection, message flow, cancellation, and context-switch cleanup.
- Mutating Kubernetes behavior: use fake clients or a disposable cluster and verify the resulting object plus cleanup/rollback behavior.
- AWS token logic: run the focused tests under `backend/internal/aws/eks` without using live credentials.

## Generated and binary files

Do not manually edit or commit build output:

- `frontend/dist/`
- `backend/dist/`
- `backend/desktop/dist/`
- `backend/desktop/*.syso`
- `backend/bridge`
- `bin/`
- `node_modules/`

The repository also currently tracks generated/stale artifacts despite ignore rules:

- `frontend/tsconfig.tsbuildinfo`
- `frontend/tsconfig.node.tsbuildinfo`
- `backend/k8s-ui`

TypeScript build metadata is now written under `frontend/node_modules/.tmp`, so a build no longer touches the two tracked `.tsbuildinfo` files; they are stale and can be removed from the index. `frontend/vite.config.js` and `frontend/vite.config.d.ts` were stale compiler output that shadowed `vite.config.ts`; they are deleted and must not come back. Never patch the committed binaries.

The icon files under `backend/desktop/build/` are generated from `build/appicon.svg` (`package.sh icons`) but are committed on purpose: the build needs them and regenerating them needs macOS.

## Known repository drift

Account for these existing issues; do not misattribute them to an unrelated change:

- `LLM.md` and `README.md` are summaries; verify paths against the source as described at the top of this file.
- The release workflow is tag-only; there is no pull-request CI coverage. Its desktop jobs have not run yet. Locally (on macOS), `package.sh macos`, `package.sh windows` and `package.sh linux-docker` for amd64 and arm64 run to completion and their outputs were inspected; the macOS app is signed ad hoc only and was launched once from a terminal against an empty scratch kubeconfig (window opened, interface loaded, clean shutdown), the Windows installer step needs `makensis`, and the Windows and Linux packages have not been launched or installed.
- The janitor finds access grants by their ServiceAccount, so a Role or RoleBinding left behind without one is removed only by an explicit revoke.
- `backend/internal/api/handlers/aws.go` and `backend/internal/k8s/client.go` are not gofmt-clean (`client.go` still has CRLF line endings); the other Go files were normalised to LF.
- The frontend production build warns about chunks over 500 kB: the YAML editor (Monaco) is large by nature and is loaded only when the editor is opened.
- The RBAC list DTOs carry less than the interface could use (resource names and non-resource URLs of a rule, the namespace of a service account subject, the image pull secrets of a service account). Their sheets point to Edit YAML for those details instead of inventing data.

If a task fixes one of these baseline defects, update this section in the same change.

## Completion checklist

Before finishing a change:

- Every affected backend/frontend contract layer is updated.
- Active-context, namespace, and credential boundaries remain explicit.
- No live-cluster mutation was performed without authorization.
- No secrets or generated binaries entered the diff.
- Relevant focused checks were run; existing baseline failures are separated from new failures.
- User-facing commands or behavior changes are reflected in `README.md` or `LLM.md` when those documents are in scope.
