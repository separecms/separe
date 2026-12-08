// 0.32 (TES-362): requests as they arrive (Server-Sent Events from the collector's in-memory stream,
// GET …/analytics/live), with the shared dimension filters, requests per second, errors and p95 over the last minute
// as sparklines, pause (new rows wait in a buffer) and a click into the request's page. When the server has no live
// stream (stream limit reached) it polls the request log every two seconds instead. The stream, polling and the pause
// buffer are lib/live-stream.ts.
// TES-517 (0.70): the Live toggle of Analytics › Requests (it was a tab).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Radio, Trash2 } from 'lucide-react'
import { fmtClock, fmtCount, fmtMs, fmtRate, requestExtras, type LiveStats, type RequestRow } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { LiveControls } from '@/components/app/LiveControls'
import { DataTable } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import { useEventStream, useLiveRows } from '@/lib/live-stream'
import { useAnalyticsSource } from './source'
import { useExport, useFilters, useTabLink } from './shared'
import { requestColumns } from './Requests'
import { Sparkline } from './charts'

const MAX_ROWS = 500
const SPARK = 60
const mergeRows = (news: RequestRow[], cur: RequestRow[]) => [...news, ...cur].slice(0, MAX_ROWS)
const rowId = (r: RequestRow) => r.id

/** The last minute's numbers from the rows themselves (when the stream sends no stats). */
function statsFrom(rows: RequestRow[], now = Date.now()): LiveStats {
  const recent = rows.filter((r) => now - Date.parse(r.time) <= 60_000)
  const ms = recent.map((r) => r.ms).sort((a, b) => a - b)
  return { rps: recent.length / 60, errors: recent.filter((r) => r.status >= 400).length, p95: ms.length ? ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.95))] : null, t: now }
}

export function LiveRequests() {
  const src = useAnalyticsSource()
  const { query, params } = useFilters()
  const link = useTabLink()
  // The period does not apply: live is "from now on". The dimension filters and the request-only ones do.
  const live = useMemo(() => {
    const q = { ...query, ...requestExtras(params) }
    delete q.range; delete q.from; delete q.to; delete q.compare
    return q
  }, [query, params])
  const key = JSON.stringify(live)
  const list = useLiveRows(mergeRows, rowId)
  const { rows, waiting, paused } = list
  const [stats, setStats] = useState<LiveStats[]>([])
  const serverStats = useRef(false)
  useExport({ view: 'requests', query: { ...live, range: '15m' }, label: 'Requests of the last 15 minutes' })

  const mode = useEventStream((alive) => {
    let latest: number | null = null
    serverStats.current = false
    list.clear(); setStats([])
    const add = (items: RequestRow[]) => {
      if (!alive()) return // an answer for the previous filters: the view already shows the new ones
      const news = items.filter((r) => latest === null || r.id > latest).sort((a, b) => b.id - a.id)
      if (!news.length) return
      latest = news[0].id
      list.add(news)
    }
    return {
      // The last 15 minutes first, so the view is not empty; then the stream from the newest of them.
      start: async () => add((await src.api.requests({ ...live, range: '15m', page: 1, pageSize: 50 })).items),
      url: () => src.api.liveUrl({ ...live, after: latest ?? undefined }),
      on: {
        request: (data) => add([JSON.parse(data)]),
        stats: (data) => { serverStats.current = true; const st = JSON.parse(data) as LiveStats; setStats((cur) => [...cur, { ...st, t: Date.now() }].slice(-SPARK)) },
      },
      poll: async () => add((await src.api.requests({ ...live, range: '15m', after: latest ?? undefined, page: 1, pageSize: 200 })).items),
      pollMs: 2000,
    }
  }, `${key} ${src.key}`)

  // Without stats from the server: compute them once a second from the rows.
  const all = useRef<RequestRow[]>([])
  all.current = paused ? [...waiting, ...rows] : rows
  useEffect(() => {
    const t = setInterval(() => { if (!serverStats.current) setStats((cur) => [...cur, statsFrom(all.current)].slice(-SPARK)) }, 1000)
    return () => clearInterval(t)
  }, [key])

  const now = stats[stats.length - 1]
  const cols = useMemo(() => requestColumns({ instance: src.instance, projectName: src.projectName, withDate: false }), [src])
  return (
    <div className="space-y-3" data-testid="live-view">
      <div className="flex flex-wrap items-center gap-2">
        <LiveControls mode={mode} paused={paused} waiting={waiting.length} onPause={list.pause} onResume={list.resume} polling="Live (polling every 2 s)" />
        <Button size="sm" variant="ghost" onClick={list.clear} disabled={!rows.length && !waiting.length}><Trash2 />Clear</Button>
        <span className="text-xs text-muted-foreground sm:ml-auto">{fmtCount(rows.length)} request{rows.length === 1 ? '' : 's'} shown · newest first · at most {MAX_ROWS}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-3" aria-label="Last minute">
        <LiveStat label="Requests / s" value={now ? fmtRate(now.rps) : '–'} values={stats.map((s) => s.rps)} color="#2a78d6" />
        <LiveStat label="Errors / min" value={now ? fmtCount(now.errors) : '–'} values={stats.map((s) => s.errors)} color="#d03b3b" warn={!!now?.errors} />
        <LiveStat label="p95, last minute" value={now ? fmtMs(now.p95) : '–'} values={stats.map((s) => s.p95)} color="#eb6834" />
      </div>
      <DataTable label="Live requests" columns={cols} rows={rows} rowKey={(r) => String(r.id)} loading={mode === 'connecting' && !rows.length} dense maxHeight="calc(100svh - 18rem)"
        rowHref={(r) => link('requests', {}, String(r.id))} rowLabel={(r) => `${r.method} ${r.path ?? r.route}, status ${r.status}, ${fmtMs(r.ms)}, ${fmtClock(r.time)}`}
        rowProps={(r) => ({ 'data-id': r.id, 'data-status': r.status, className: list.fresh.has(r.id) ? 'animate-in fade-in slide-in-from-top-1 duration-500 motion-reduce:animate-none' : undefined })}
        empty={<EmptyState icon={Radio} title="Waiting for requests">{paused ? 'Paused: resume to see new requests.' : 'New requests that match the filters appear here as they arrive.'}</EmptyState>} />
    </div>
  )
}

function LiveStat({ label, value, values, color, warn }: { label: string; value: string; values: (number | null)[]; color: string; warn?: boolean }) {
  return (
    <div className={cn('min-w-0 rounded-xl border bg-card p-3', warn && 'border-red-500/40')}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span className={cn('text-lg font-semibold tabular-nums', warn && 'text-red-700 dark:text-red-400')}>{value}</span>
      </div>
      <div className="mt-1"><Sparkline values={values} color={color} label={`${label} over the last minute`} /></div>
    </div>
  )
}
