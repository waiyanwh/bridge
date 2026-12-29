import { ExternalLink } from 'lucide-react'
import { isApiError } from '@/api'
import { Button } from '@/components/ui/button'
import { DetailItem, DetailList } from '@/components/ui/detail'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { useSystemInfo } from '@/hooks'
import { openExternal } from '@/lib/shell'
import { formatBuildTime, formatPlatform, releaseVersion } from './buildInfo'

const SOURCE_URL = 'https://github.com/waiyanwh/bridge'

function openSource() {
    openExternal(SOURCE_URL).catch(() => {
        toast.error("Couldn't open the browser", { description: SOURCE_URL })
    })
}

/** What is running: version, build time and platform, as the Bridge process itself reports them. */
export function AboutBridge() {
    const query = useSystemInfo()

    let details
    if (query.data !== undefined) {
        const info = query.data
        const version = releaseVersion(info.version)
        const built = formatBuildTime(info.buildTime)
        details = (
            <DetailList>
                <DetailItem label="Version" mono={version !== ''}>{version || 'Development build'}</DetailItem>
                <DetailItem label="Built">
                    {built || <span className="text-muted-foreground">Not recorded in this build</span>}
                </DetailItem>
                <DetailItem label="Platform">{formatPlatform(info.platform, info.arch)}</DetailItem>
                <DetailItem label="Running as">{info.desktop ? 'Desktop app' : 'Local server, opened in a browser'}</DetailItem>
            </DetailList>
        )
    } else if (query.isError && isApiError(query.error) && query.error.status === 404) {
        // An older Bridge binary has no version endpoint. Asking again would not change that.
        details = <p className="text-sm text-muted-foreground">This Bridge build does not report its version. Newer builds do.</p>
    } else if (query.isError) {
        details = (
            <ErrorState
                size="sm"
                title="Couldn't load version information"
                message={query.error.message}
                onRetry={() => void query.refetch()}
                isRetrying={query.isFetching}
            />
        )
    } else {
        details = (
            <div className="grid grid-cols-[minmax(7rem,max-content)_minmax(0,1fr)] gap-x-4 gap-y-2" aria-busy="true" aria-label="Loading version information">
                {['Version', 'Built', 'Platform', 'Running as'].map((label) => (
                    <div key={label} className="contents">
                        <span className="text-sm text-muted-foreground">{label}</span>
                        <span className="flex h-5 items-center"><Skeleton className="h-4 w-40 max-w-full" /></span>
                    </div>
                ))}
            </div>
        )
    }

    return (
        <div className="px-4 py-4">
            <p className="text-sm leading-5 text-muted-foreground">
                Bridge is a Kubernetes dashboard that runs on your own machine. It reaches clusters with your kubeconfig and the AWS sign-ins you add to it.
            </p>
            <div className="mt-4">{details}</div>
            <Button variant="outline" size="sm" className="mt-4" onClick={openSource}>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                View source on GitHub
            </Button>
        </div>
    )
}
