// TES-983: a file's Traffic tab: who asked for it in the last 90 days (the answer of the asset's detail; the same numbers
// as Analytics › Media). Shown to people who read analytics, while the Analytics module is on.
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowRight, ChartColumn } from 'lucide-react'
import { useProject } from '@/lib/project'
import { fmtBytes, fmtCount, fmtExact, SOURCE_LABEL } from '@/lib/analytics'
import { dateOnly, formatDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { TimeChart } from '@/screens/analytics/charts'
import { C, RankedBars } from '@/screens/analytics/shared'
import type { FileTraffic } from './api'

/** What the numbers are: the requests a cache answered never came here. */
export const countsNote = (mediaHost: string | null): string => {
  let host = mediaHost
  try { host = mediaHost && new URL(mediaHost).host } catch { /* shown as configured */ }
  return host ? `Files are served through ${host}. What a CDN there or a browser answers from its cache never reaches Separe, so these numbers are only a part of the traffic.`
    : 'Counts the requests that reached Separe. A browser or a CDN answers repeats from its cache, so a file is shown more often than this.'
}
/** A UTC day of the traffic, whatever the time zone of the reader. */
export const utcDay = (t: number, long: boolean) => formatDate(t, { timeZone: 'UTC', month: 'short', day: 'numeric', ...(long ? { weekday: 'short', year: 'numeric' } : {}) })

export function AssetTraffic({ traffic: t, createdAt }: { traffic: FileTraffic; createdAt: string }) {
  const p = useProject()
  const n = t.totals
  // The days before the file or the recording say nothing: the chart starts there, or at the first request (a file can be newer than an earlier version of it).
  const start = Math.max(Date.parse(t.since ?? createdAt), Date.parse(createdAt)) - 86400_000
  const first = t.series.find((d) => d.requests > 0 || d.bytes > 0)?.t ?? Infinity
  const days = t.series.filter((d) => d.t > start || d.t >= first)
  const all = <Button variant="ghost" size="xs" asChild><Link to={`${p.to('analytics', 'media')}?range=90d`}>Traffic of all files<ArrowRight /></Link></Button>
  if (!n.requests && !n.bytes) return (
    <EmptyState icon={ChartColumn} size="compact" title={t.since ? 'No requests in the last 90 days' : 'No requests recorded yet'} action={all}>
      {t.since ? <>Nobody but the Studio asked for this file{Date.parse(t.since) > Date.now() - 89 * 86400_000 ? ` since ${dateOnly(t.since)}, when the recording began` : ''}.</> : 'Requests of websites and apps for this file show here.'}
    </EmptyState>
  )
  return (
    <div className="space-y-4" data-testid="asset-traffic">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs text-muted-foreground">{countsNote(t.mediaHost)}{t.versions > 1 ? ' Earlier versions of the file count with it.' : ''}</p>
        {all}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 @lg:grid-cols-3 @3xl:grid-cols-5">
        <Fact label="Requests" title={fmtExact(n.requests)}>{fmtCount(n.requests)}</Fact>
        <Fact label="Data sent">{fmtBytes(n.bytes)}</Fact>
        <Fact label="Downloads">{fmtCount(n.downloads)}</Fact>
        {n.plays > 0 && <Fact label="Video starts (estimate)">{fmtCount(n.plays)}</Fact>}
        <Fact label="Errors"><span className={n.errors ? 'text-red-700 dark:text-red-400' : undefined}>{fmtCount(n.errors)}</span></Fact>
        <Fact label="Last request">{t.lastDay ? dateOnly(t.lastDay) : '–'}</Fact>
      </dl>
      {t.large && (
        <Notice size="sm" title={`${fmtCount(t.large.requests)} ${t.large.requests === 1 ? 'request' : 'requests'} got the large image without a size (${fmtBytes(t.large.bytes)})`}>
          Ask for the width the page shows, for example <code className="font-mono">?w=1200&amp;auto=format</code>. URLs and sizes has ready addresses.
        </Notice>
      )}
      <TimeChart label="Requests per day" data={days.map((d) => ({ t: d.t, ok: d.requests - d.errors, errors: d.errors }))} interval={86400} kind="bar" stacked height={150} timeFormat={utcDay}
        series={[{ key: 'ok', label: 'Served', color: C.blue }, ...(n.errors ? [{ key: 'errors', label: 'Errors', color: C.critical }] : [])]} />
      <div className="grid gap-6 @2xl:grid-cols-2">
        <section className="min-w-0 space-y-2">
          <h3 className="text-sm font-medium">Websites</h3>
          {t.origins.length ? <RankedBars label="Websites" rows={t.origins.map((o) => ({ key: o.origin, label: <span className="font-mono text-xs">{o.origin === '(other)' ? 'Other websites' : o.origin}</span>, value: o.requests, display: fmtCount(o.requests) }))} />
            : <p className="text-sm text-muted-foreground">No website named itself. Servers and apps do not.</p>}
        </section>
        <section className="min-w-0 space-y-2">
          <h3 className="text-sm font-medium">Sources</h3>
          <RankedBars label="Sources" rows={t.sources.map((s) => ({ key: s.source, label: SOURCE_LABEL[s.source] ?? s.source, value: s.requests, display: fmtCount(s.requests) }))} />
        </section>
      </div>
    </div>
  )
}

function Fact({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-0.5 truncate text-lg font-semibold tabular-nums" title={title}>{children}</dd></div>
}
