import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import { matchPath } from 'react-router-dom'
import {
    Bell,
    Box,
    Boxes,
    CalendarClock,
    Cloud,
    Database,
    FileCog,
    FolderTree,
    Globe,
    Grid3X3,
    HardDrive,
    KeyRound,
    Layers,
    LayoutDashboard,
    Link2,
    Network,
    Package,
    Puzzle,
    Server,
    Settings,
    Shield,
    ShieldCheck,
    ShieldPlus,
    SlidersHorizontal,
    SquareStack,
    TrendingUp,
    UserRound,
    Users,
    Waypoints,
    Workflow,
    Cylinder,
    type LucideIcon,
} from 'lucide-react'

export type NavigationCategory =
    | 'Overview'
    | 'Workloads'
    | 'Network'
    | 'Storage'
    | 'Configuration'
    | 'Access'
    | 'Applications'
    | 'Cluster'

/**
 * What a page's data is scoped to. It decides what the top bar offers:
 * `namespaced` pages get the namespace picker, `cluster` pages show cluster-wide data,
 * `global` pages (settings, AWS sign-in) work without a cluster connection.
 */
export type RouteScope = 'namespaced' | 'cluster' | 'global'

export interface RouteMeta {
    path: string
    label: string
    scope: RouteScope
    /** Each page is its own chunk, loaded on first visit. */
    component: LazyExoticComponent<ComponentType>
    /** Starts loading the page's chunk, e.g. when the pointer reaches its link. */
    preload: () => void
}

export interface AppRoute extends RouteMeta {
    description: string
    category: NavigationCategory
    icon: LucideIcon
    keywords: string[]
    showInNavigation?: boolean
}

export type NavigationItem = AppRoute

function page<M, K extends keyof M>(load: () => Promise<M>, name: K): Pick<RouteMeta, 'component' | 'preload'> {
    return {
        component: lazy(() => load().then((module) => ({ default: module[name] as ComponentType }))),
        preload: () => {
            // A failed preload is not an error yet; the real navigation reports it.
            load().catch(() => undefined)
        },
    }
}

/** Where an AWS sign-in is renewed. Linked from errors that a new sign-in resolves. */
export const CLOUD_ACCOUNTS_PATH = '/cloud-accounts'

export const appRoutes: AppRoute[] = [
    { path: '/', label: 'Overview', description: 'Cluster health and activity', category: 'Overview', icon: LayoutDashboard, keywords: ['dashboard', 'health', 'home'], scope: 'cluster', ...page(() => import('@/pages/Home'), 'Home') },

    { path: '/pods', label: 'Pods', description: 'Running workload instances', category: 'Workloads', icon: Box, keywords: ['containers', 'workloads', 'logs', 'shell'], scope: 'namespaced', ...page(() => import('@/pages/PodsPage'), 'PodsPage') },
    { path: '/deployments', label: 'Deployments', description: 'Declarative application rollouts', category: 'Workloads', icon: Layers, keywords: ['replicas', 'rollouts', 'restart', 'scale'], scope: 'namespaced', ...page(() => import('@/pages/DeploymentsPage'), 'DeploymentsPage') },
    { path: '/statefulsets', label: 'StatefulSets', description: 'Stateful replicated workloads', category: 'Workloads', icon: Database, keywords: ['stateful', 'replicas'], scope: 'namespaced', ...page(() => import('@/pages/StatefulSetsPage'), 'StatefulSetsPage') },
    { path: '/daemonsets', label: 'DaemonSets', description: 'One pod per node', category: 'Workloads', icon: Grid3X3, keywords: ['nodes', 'agents'], scope: 'namespaced', ...page(() => import('@/pages/DaemonSetsPage'), 'DaemonSetsPage') },
    { path: '/cronjobs', label: 'CronJobs', description: 'Scheduled workloads', category: 'Workloads', icon: CalendarClock, keywords: ['jobs', 'schedule', 'suspend'], scope: 'namespaced', ...page(() => import('@/pages/CronJobsPage'), 'CronJobsPage') },
    { path: '/hpa', label: 'Autoscalers', description: 'Horizontal pod autoscaling', category: 'Workloads', icon: TrendingUp, keywords: ['hpa', 'scale'], scope: 'namespaced', ...page(() => import('@/pages/HPAPage'), 'HPAPage') },

    { path: '/services', label: 'Services', description: 'Stable network endpoints', category: 'Network', icon: Network, keywords: ['ports', 'load balancer', 'port forward'], scope: 'namespaced', ...page(() => import('@/pages/ServicesPage'), 'ServicesPage') },
    { path: '/ingresses', label: 'Ingresses', description: 'External HTTP routes', category: 'Network', icon: Globe, keywords: ['hosts', 'routes'], scope: 'namespaced', ...page(() => import('@/pages/IngressesPage'), 'IngressesPage') },
    { path: '/networkpolicies', label: 'Network Policies', description: 'Workload traffic rules', category: 'Network', icon: ShieldCheck, keywords: ['security', 'traffic'], scope: 'namespaced', ...page(() => import('@/pages/NetworkPoliciesPage'), 'NetworkPoliciesPage') },

    { path: '/pvcs', label: 'Volume Claims', description: 'Namespaced storage requests', category: 'Storage', icon: HardDrive, keywords: ['pvc', 'persistent'], scope: 'namespaced', ...page(() => import('@/pages/PVCsPage'), 'PVCsPage') },
    { path: '/pvs', label: 'Persistent Volumes', description: 'Cluster storage volumes', category: 'Storage', icon: Cylinder, keywords: ['pv', 'persistent'], scope: 'cluster', ...page(() => import('@/pages/PVsPage'), 'PVsPage') },
    { path: '/storageclasses', label: 'Storage Classes', description: 'Dynamic storage profiles', category: 'Storage', icon: SquareStack, keywords: ['provisioner', 'storage'], scope: 'cluster', ...page(() => import('@/pages/StorageClassesPage'), 'StorageClassesPage') },

    { path: '/configmaps', label: 'ConfigMaps', description: 'Application configuration', category: 'Configuration', icon: FileCog, keywords: ['config', 'environment'], scope: 'namespaced', ...page(() => import('@/pages/ConfigMapsPage'), 'ConfigMapsPage') },
    { path: '/secrets', label: 'Secrets', description: 'Sensitive configuration', category: 'Configuration', icon: KeyRound, keywords: ['credentials', 'keys'], scope: 'namespaced', ...page(() => import('@/pages/SecretsPage'), 'SecretsPage') },

    { path: '/serviceaccounts', label: 'Service Accounts', description: 'Workload identities', category: 'Access', icon: UserRound, keywords: ['identity', 'rbac'], scope: 'namespaced', ...page(() => import('@/pages/ServiceAccountsPage'), 'ServiceAccountsPage') },
    { path: '/roles', label: 'Roles', description: 'Namespaced permissions', category: 'Access', icon: Shield, keywords: ['rbac', 'permissions'], scope: 'namespaced', ...page(() => import('@/pages/RolesPage'), 'RolesPage') },
    { path: '/rolebindings', label: 'Role Bindings', description: 'Namespaced permission assignments', category: 'Access', icon: Link2, keywords: ['rbac', 'subjects'], scope: 'namespaced', ...page(() => import('@/pages/RoleBindingsPage'), 'RoleBindingsPage') },
    { path: '/clusterroles', label: 'Cluster Roles', description: 'Cluster-wide permissions', category: 'Access', icon: ShieldPlus, keywords: ['rbac', 'permissions'], scope: 'cluster', ...page(() => import('@/pages/ClusterRolesPage'), 'ClusterRolesPage') },
    { path: '/clusterrolebindings', label: 'Cluster Role Bindings', description: 'Cluster-wide permission assignments', category: 'Access', icon: Waypoints, keywords: ['rbac', 'subjects'], scope: 'cluster', ...page(() => import('@/pages/ClusterRoleBindingsPage'), 'ClusterRoleBindingsPage') },
    { path: '/team-access', label: 'Team Access', description: 'Time-limited kubeconfigs for teammates', category: 'Access', icon: Users, keywords: ['access', 'kubeconfig', 'grant', 'revoke'], scope: 'cluster', ...page(() => import('@/pages/TeamAccessPage'), 'TeamAccessPage') },

    { path: '/helm', label: 'Helm Releases', description: 'Installed application packages', category: 'Applications', icon: Package, keywords: ['charts', 'releases'], scope: 'namespaced', ...page(() => import('@/pages/HelmPage'), 'HelmPage') },
    { path: '/topology', label: 'Topology', description: 'Resource relationship map', category: 'Applications', icon: Workflow, keywords: ['graph', 'relationships', 'map'], scope: 'namespaced', ...page(() => import('@/pages/TopologyPage'), 'TopologyPage') },

    { path: '/nodes', label: 'Nodes', description: 'Cluster compute capacity', category: 'Cluster', icon: Server, keywords: ['servers', 'machines', 'capacity'], scope: 'cluster', ...page(() => import('@/pages/NodesPage'), 'NodesPage') },
    { path: '/namespaces', label: 'Namespaces', description: 'Cluster resource boundaries', category: 'Cluster', icon: FolderTree, keywords: ['scope', 'tenancy', 'quota'], scope: 'cluster', ...page(() => import('@/pages/NamespacesPage'), 'NamespacesPage') },
    { path: '/events', label: 'Events', description: 'Recent cluster activity', category: 'Cluster', icon: Bell, keywords: ['warnings', 'activity'], scope: 'namespaced', ...page(() => import('@/pages/EventsPage'), 'EventsPage') },
    { path: '/crds', label: 'Custom Resources', description: 'Installed Kubernetes extensions', category: 'Cluster', icon: Puzzle, keywords: ['crd', 'extensions', 'operators'], scope: 'cluster', ...page(() => import('@/pages/CRDExplorerPage'), 'CRDExplorerPage') },
    { path: CLOUD_ACCOUNTS_PATH, label: 'AWS SSO', description: 'AWS sign-in and cluster roles', category: 'Cluster', icon: Cloud, keywords: ['eks', 'accounts', 'roles', 'login'], scope: 'global', ...page(() => import('@/pages/CloudAccountsPage'), 'CloudAccountsPage') },

    { path: '/settings', label: 'Settings', description: 'Interface preferences', category: 'Overview', icon: Settings, keywords: ['theme', 'refresh', 'density'], scope: 'global', showInNavigation: false, ...page(() => import('@/pages/SettingsPage'), 'SettingsPage') },
]

/** Pages reached from another page rather than from the navigation. */
export const detailRoutes: RouteMeta[] = [
    { path: '/namespaces/:namespace', label: 'Namespace', scope: 'cluster', ...page(() => import('@/pages/NamespaceDetailPage'), 'NamespaceDetailPage') },
    { path: '/crds/:group/:version/:resource', label: 'Custom Resources', scope: 'namespaced', ...page(() => import('@/pages/CRDListPage'), 'CRDListPage') },
]

export const categoryIcons: Record<NavigationCategory, LucideIcon> = {
    Overview: LayoutDashboard,
    Workloads: Boxes,
    Network: Network,
    Storage: HardDrive,
    Configuration: SlidersHorizontal,
    Access: ShieldCheck,
    Applications: Package,
    Cluster: Server,
}

const categoryOrder: NavigationCategory[] = [
    'Overview',
    'Workloads',
    'Network',
    'Storage',
    'Configuration',
    'Access',
    'Applications',
    'Cluster',
]

export const navigationGroups = categoryOrder
    .map((category) => ({
        category,
        icon: categoryIcons[category],
        items: appRoutes.filter((route) => route.category === category && route.showInNavigation !== false),
    }))
    .filter((group) => group.items.length > 0)

export const commandItems = appRoutes.filter((route) => route.showInNavigation !== false)

/** True when `pathname` is this route or one of its detail pages. */
export function isRouteActive(pathname: string, path: string): boolean {
    if (path === '/') return pathname === '/'
    return pathname === path || pathname.startsWith(`${path}/`)
}

/** The registered route that renders `pathname`, if any. */
export function matchRoute(pathname: string): RouteMeta | undefined {
    return (
        appRoutes.find((route) => route.path === pathname) ??
        detailRoutes.find((route) => matchPath({ path: route.path, end: true }, pathname) !== null)
    )
}
