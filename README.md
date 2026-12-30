# 🌉 Bridge

**A modern, single-binary Kubernetes dashboard with native AWS SSO integration.**

Bridge provides RBAC-scoped kubeconfig generation, built-in expiration cleanup, and seamless multi-account EKS access — all without external dependencies or database requirements.

![Bridge Dashboard](https://img.shields.io/badge/Kubernetes-Dashboard-326CE5?style=for-the-badge&logo=kubernetes&logoColor=white)
![Go](https://img.shields.io/badge/Go-1.21+-00ADD8?style=for-the-badge&logo=go&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black)
![AWS](https://img.shields.io/badge/AWS_SSO-Native-FF9900?style=for-the-badge&logo=amazonaws&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)

---

## 🎯 Why Bridge?

| Problem | Bridge Solution |
|---------|-----------------|
| Managing AWS credentials across 50+ accounts | **Native SSO** — One login, all accounts |
| `aws-iam-authenticator` binary dependency | **Native tokens** — Pure Go, zero binaries |
| Messy `~/.aws/config` with hundreds of profiles | **Isolated mode** — Credentials in `~/.bridge/` |
| "Unable to locate credentials" spam | **Clean logging** — Clear status indicators |
| Complex RBAC setup for temporary access | **One-click grants** — Automatic cleanup |

---

## ✨ Features

### 🔐 AWS SSO Integration (NEW!)

> **The Leapp-Style Experience** — Connect to all your EKS clusters without polluting global AWS config.

- **Device Code Flow** — Browser-based SSO login with visual user code
- **Multi-Account Discovery** — Automatically sync all accounts and roles
- **Context Mapping** — Link Kubernetes contexts to AWS SSO roles
- **Native EKS Tokens** — Bypasses `aws-iam-authenticator` entirely
- **Isolated Credentials** — Stored in `~/.bridge/`, not `~/.aws/config`
- **Self-Renewing Sign-In** — Sign in once; Bridge renews it until your IAM Identity Center session ends

```
✅ [Auth] Bridge Identity used for context: prod-cluster -> 123456789/AdministratorAccess
✅ [Auth] Native EKS token generated (expires: 2025-12-22T20:30:00Z)
✅ [Context] Loaded: prod-cluster (cluster: https://xxx.eks.amazonaws.com)
```

### 🎫 Access Control

- **Scoped Kubeconfig Generation** — Create time-limited kubeconfigs with precise RBAC permissions
- **Namespace-Level Isolation** — Grant access to specific namespaces only
- **Automatic Expiration** — Built-in janitor cleans up expired ServiceAccounts, Roles, and RoleBindings
- **Zero Database** — Purely stateless, uses Kubernetes as the source of truth

### 📊 Dashboard

- **Mission Control** — Real-time cluster health, active users, and expiring tokens at a glance
- **Connection Status** — Live indicator showing cluster connectivity (Connected/Degraded/Disconnected)
- **Workload Explorer** — Browse Pods, Deployments, StatefulSets, DaemonSets, and CronJobs
- **Network View** — Services, Ingresses, and Network Policies
- **Storage Management** — PVCs, PVs, and Storage Classes
- **Configuration** — ConfigMaps and Secrets with reveal functionality
- **RBAC Viewer** — ServiceAccounts, Roles, RoleBindings, ClusterRoles
- **Custom Resources** — Browse and explore CRDs and their instances

### 🗺️ Visualization

- **Topology Map** — Interactive visualization of Ingress → Service → Deployment → Pod relationships
- **Context Switching** — Seamlessly switch between multiple Kubernetes clusters
- **Real-time Logs** — Stream pod logs via WebSocket with aggregated multi-pod view
- **Command Palette** — `⌘K` for instant navigation

### ⚡ Developer Experience

- **Single Binary** — No external dependencies, just download and run
- **Embedded UI** — Frontend compiled into the Go binary
- **Port Forwarding** — Built-in tunnel management for local development
- **Helm Integration** — View Helm releases and their resources

---

## 🚀 Quick Start

### Download

Grab the latest release for your platform:

| Platform | Download |
|----------|----------|
| Linux (AMD64) | `bridge-linux-amd64` |
| Linux (ARM64) | `bridge-linux-arm64` |
| macOS (Intel) | `bridge-darwin-amd64` |
| macOS (Apple Silicon) | `bridge-darwin-arm64` |
| Windows | `bridge-windows-amd64.exe` |

### Run

```bash
# Linux / macOS
chmod +x bridge-*
./bridge-linux-amd64  # or your platform

# Windows
.\bridge-windows-amd64.exe
```

Open **http://localhost:8080** in your browser.

> **Note:** Bridge uses your local `~/.kube/config` to connect to clusters. Make sure you have a valid kubeconfig.

Bridge listens on `127.0.0.1` only. It acts with your own cluster and AWS credentials and has no user accounts, so it is not meant to be reached from other machines. See **Configuration** below before changing that.

### Desktop app

The same Bridge in its own window, without a terminal or a browser tab. Each release also carries:

| Platform | Download |
|----------|----------|
| macOS (Apple Silicon and Intel) | `Bridge-<version>-macos-universal.dmg` |
| Windows (installer, x64 and ARM64) | `Bridge-<version>-windows-setup.exe` |
| Windows (portable) | `Bridge-<version>-windows-amd64.exe`, `Bridge-<version>-windows-arm64.exe` |
| Debian / Ubuntu | `bridge-desktop_*.deb` |
| Fedora / RHEL | `bridge-desktop-*.rpm` |
| Other Linux | `bridge-desktop-<version>-linux-<arch>.tar.gz` (unpack, run `./install.sh`) |

What to know:

- **Same clusters as your terminal.** On macOS and Linux the app reads the environment of your login shell when it starts, so `KUBECONFIG`, `PATH` and AWS settings match what `kubectl` sees.
- **Private to you.** The app serves itself on a loopback port and gives its own window a random session token; another browser or process on the machine cannot use it.
- **Windows** needs the WebView2 runtime, which Windows 11 includes; the installer adds it when it is missing.
- **Linux** needs GTK 4 and WebKitGTK 6.0 (`libgtk-4-1`, `libwebkitgtk-6.0-4`); the packages declare them.
- **Unsigned builds.** Unless a release was signed with a Developer ID, macOS asks for confirmation the first time (right-click the app, then Open) and Windows SmartScreen shows "More info → Run anyway".
- **Logs.** Start the app's executable from a terminal to see the server log.

---

## 🔗 AWS SSO Setup

### 1. Add Your SSO Session

Navigate to **AWS SSO** in the sidebar, then click **Add Session**:

```
SSO Start URL: https://your-company.awsapps.com/start
Region: us-east-1
```

### 2. Complete Device Authorization

Bridge displays a user code (e.g., `WDJM-QDJS`). Click to open AWS and authorize.

The sign-in renews itself until your IAM Identity Center session ends; then Bridge asks you to sign in again. How long that session lasts is set by your organisation's Identity Center administrator, not by Bridge.

### 3. Sync Accounts

Click **Sync** to discover all accounts and roles available to you.

### 4. Map Contexts

For each EKS cluster, click **Map to Cluster** and select the appropriate AWS role:

```
Context: arn:aws:eks:us-east-1:123456789:cluster/prod
  └── Maps to: 123456789 / AdministratorAccess
```

### 5. Connect!

Bridge now uses native authentication. No `aws-iam-authenticator` required.

```bash
# Your existing kubectl commands just work
kubectl get pods  # ✅ Uses Bridge's native EKS token
```

---

## 🏗️ Building from Source

### Prerequisites

- Go 1.24+ (the desktop app in `backend/desktop` needs Go 1.26+)
- Node.js 20+
- npm

### Development

```bash
# Clone the repo
git clone https://github.com/yourusername/bridge.git
cd bridge

# Start frontend dev server (Terminal 1)
cd frontend && npm ci && npm run dev

# Start backend (Terminal 2)
./backend/dev.sh
```

Frontend runs on `http://localhost:3000` with hot reload.
Backend API runs on `http://localhost:8080`; `backend/dev.sh` allows the dev server's origin for you.

To work on the interface without a cluster, run the mock API instead of the backend. It serves realistic fixtures (long names, failing pods, empty namespaces) and never touches a cluster:

```bash
cd frontend
PORT=18090 npm run mock                                       # Terminal 2
echo 'BRIDGE_API_URL=http://127.0.0.1:18090' > .env.local     # point the dev server at it
```

Checks:

```bash
cd frontend && npm run lint && npm test && npm run build
cd backend && go test ./internal/...
```

### Production Build

```bash
# Build single binary for current platform
make build
./backend/bridge

# Build release binaries for all platforms
make release
ls -la bin/
```

### Desktop App Build

The desktop app lives in `backend/desktop`, a Go module of its own built on [Wails](https://wails.io) v3. It embeds the same web application and runs the same server in-process.

```bash
make desktop            # the app for the machine you are on
make desktop-macos      # Bridge.app (universal) + .dmg          (needs macOS)
make desktop-windows    # .exe for x64 and ARM64; installer when makensis is installed (any host)
make desktop-linux      # .deb, .rpm, .tar.gz (on Linux; elsewhere it builds inside Docker)
make desktop-test       # unit tests of the desktop shell
ls -la bin/desktop/
```

Set `MACOS_SIGN_IDENTITY` to a Developer ID to sign the macOS build for distribution; without it the app is signed ad hoc. Tagging `v*` builds and publishes all of the above through `.github/workflows/release.yml`.

---

## 🎛️ Configuration

| Environment Variable | Flag | Default | Description |
|---------------------|------|---------|-------------|
| `PORT` | `-port` | `8080` | HTTP server port |
| `BRIDGE_HOST` | `-host` | `127.0.0.1` | Address to listen on |
| `BRIDGE_AUTH` | `-auth` | off | `1` requires a session: Bridge prints a one-time sign-in link at startup |
| `BRIDGE_ALLOWED_ORIGINS` | `-allowed-origins` | none | Extra origins (comma-separated) allowed to change data and open streams |
| `BRIDGE_ALLOWED_HOSTS` | `-allowed-hosts` | none | Extra host names (comma-separated) Bridge answers to |
| `KUBECONFIG` | | `~/.kube/config` | Path to the kubeconfig file, or several paths separated as for `kubectl` (`:`, on Windows `;`), which are merged |

Bridge can reveal secrets, open shells in pods and change workloads with your credentials. Its defaults keep that on your machine:

- It listens on loopback only and answers only to `localhost` / `127.0.0.1` host names, which blocks DNS-rebinding attacks.
- Requests that change anything, and log/terminal streams, must come from Bridge's own page; other websites open in your browser cannot drive it.
- Secret values are only sent when you use Reveal; Secrets cannot be opened in the YAML editor.
- A YAML edit is refused when the object changed after you opened it, instead of overwriting the other change.
- Every cluster request names the context it was made for. If the active context changed in the meantime (another tab, another window), the request is refused instead of running against the wrong cluster. Open log and terminal streams are closed on a context switch.

Listening on another address (`-host 0.0.0.0`) exposes all of this to the network. Bridge warns when you do it; use `-auth` at the very least, and put it behind TLS. On such an address Bridge answers to `localhost` and IP addresses only: to open it by a host name, list the name in `-allowed-hosts`.

### Data Directories

| Directory | Purpose |
|-----------|---------|
| `~/.bridge/tokens/` | SSO access and refresh tokens, with the client registration that renews them |
| `~/.bridge/sessions/` | SSO session metadata |
| `~/.bridge/context-mappings.json` | Context → AWS role mappings |
| `~/.bridge/desktop/window.json` | Desktop app window size and position |
| `~/.bridge/context-protection.json` | Which contexts you protected or unprotected yourself |
| `~/.bridge/mcp-audit.log` | One line per tool call an AI agent made through `bridge mcp` |

### Protected contexts

Bridge refuses every change to a protected cluster until you unlock it: scale, restart, YAML apply, access grants and the pod shell. Reading always works, and so do logs, port forwards and secret reveal.

- A context is protected when its name contains `prod`, or `prd` as a whole word. Change that per context under **Settings → Protected contexts**.
- A locked action opens an unlock dialog: type the cluster's name and pick 5, 15, 30 or 60 minutes. The context relocks by itself, or at once with **Lock now**. A restart relocks everything.
- While a protected context is locked, Bridge's background cleanup of expired access grants skips it too.

This guards against mistakes, not against someone who has access to your computer.

### AI agents (MCP)

`bridge mcp` runs a read-only [Model Context Protocol](https://modelcontextprotocol.io) server on stdin and stdout, so an AI agent can investigate your clusters with the same sign-ins Bridge uses. It opens no network port.

```json
{"mcpServers": {"bridge": {"command": "/path/to/bridge", "args": ["mcp", "--contexts", "staging,production"]}}}
```

With the desktop app, the command is the app's own executable, for example `/Applications/Bridge.app/Contents/MacOS/Bridge`.

- **Read-only by construction.** There are 22 tools (pods, logs, events, workloads, services, nodes, config maps, Helm releases, YAML of an object and more) and none can change anything. Underneath, the server's cluster connection refuses every request that is not a read, and it never returns a Secret's values.
- **Every call names its context.** The agent cannot switch the context your Bridge window is on. `--contexts` (or `BRIDGE_MCP_CONTEXTS`) limits it to the contexts you list; `list_contexts` tells it which ones are protected.
- **Audit log.** Each call is recorded in `~/.bridge/mcp-audit.log` (tool, context, namespace, name, outcome), never its output.
- **Environment.** The server uses the environment the agent starts it with. If your kubeconfig is not at the default path, or it needs a credential helper on your `PATH`, set `KUBECONFIG` and `PATH` in the agent's MCP configuration.
- **What it can still see.** Logs, config map values and plain environment values are returned as they are. If secrets are stored there, the agent reads them.

---

## 📸 Screenshots

<details>
<summary>Click to expand screenshots</summary>

### Mission Control Dashboard
Real-time overview of cluster health, active access grants, and quick actions.

![Dashboard](docs/screenshots/dashboard.png)

### AWS SSO Identity Manager
Browser-based SSO login with account tree explorer.

![AWS SSO](docs/screenshots/aws-sso.png)

### Team Access Control
Generate scoped kubeconfigs with specific permissions and expiration times.

![Access Control](docs/screenshots/access-control.png)

### Topology Map
Interactive visualization of your cluster's network topology.

![Topology Map](docs/screenshots/topology.png)

### Workload Explorer
Browse and manage pods, deployments, and other workloads.

![Workload Explorer](docs/screenshots/workload.png)

### Real-time Logs
Stream pod logs via WebSocket.

![Logs](docs/screenshots/logs.png)

### Command Palette (⌘K)
Quick navigation and actions with keyboard-first design.

![Command Palette](docs/screenshots/cmd_k.png)

</details>

---

## 🔐 How Access Control Works

1. **Admin creates access grant** with:
   - User label (for identification)
   - Target namespace
   - Permission level (read-only, power-user, or custom)
   - Expiration duration (or permanent)

2. **Bridge creates Kubernetes resources**:
   - `ServiceAccount` with labels and annotations
   - `Role` with specified permissions
   - `RoleBinding` to connect them
   - Token via `TokenRequest` API

3. **User receives kubeconfig** that works immediately

4. **Janitor cleans up** expired resources every 10 minutes

All state lives in Kubernetes — Bridge itself is completely stateless.

---

## 🔑 How AWS SSO Authentication Works

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│   Bridge    │────▶│  AWS SSO    │────▶│     EKS     │
│  Dashboard  │     │   OIDC      │     │   Cluster   │
└─────────────┘     └─────────────┘     └─────────────┘
      │                    │                    │
      │  1. Device Code    │                    │
      │◀───────────────────│                    │
      │                    │                    │
      │  2. User Approves  │                    │
      │───────────────────▶│                    │
      │                    │                    │
      │  3. Access Token   │                    │
      │◀───────────────────│                    │
      │                    │                    │
      │  4. GetRoleCredentials                  │
      │───────────────────▶│                    │
      │                    │                    │
      │  5. Temp AK/SK/Token                    │
      │◀───────────────────│                    │
      │                    │                    │
      │  6. Presigned STS GetCallerIdentity     │
      │─────────────────────────────────────────▶
      │                    │                    │
      │  7. k8s-aws-v1.xxx EKS Token           │
      │─────────────────────────────────────────▶
```

**Key Innovation**: Bridge generates EKS tokens natively using `aws-sdk-go-v2`, eliminating the need for `aws-iam-authenticator` binary.

---

## 🛠️ Tech Stack

| Component | Technology |
|-----------|------------|
| Backend | Go, Gin, client-go, aws-sdk-go-v2 |
| Frontend | React 18, TypeScript, Vite |
| Styling | Tailwind CSS, shadcn/ui |
| Desktop app | Wails v3 (system webview) |
| State | TanStack Query, Zustand |
| Visualization | ReactFlow, Dagre |

---

## 📋 Roadmap

- [x] AWS SSO device authorization flow
- [x] Native EKS token generation
- [x] Multi-account context mapping
- [x] Smart re-authentication
- [ ] Google Cloud (GKE) integration
- [ ] Azure (AKS) integration
- [ ] Multi-cluster federation
- [ ] Audit logging

---

## 📄 License

MIT License — see [LICENSE](LICENSE) for details.

---

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

---

<p align="center">
  <sub>Built with ❤️ for platform engineers who manage too many AWS accounts</sub>
</p>
