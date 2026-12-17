// TES-819: the digest adapters of the instance widgets: what the server's own digest (instance admins, Server admin ›
// Digests) tells about each one. Each reads the widget's data provider (the same quick checks, cached update result
// and backup status as the dashboard) and says only what needs a look: failing or warning checks, a backup that
// failed, low disk space, a new release. The standing figures (disk and storage while there is room) are a note: they
// never make a digest worth sending on their own.
import type { DigestSectionOut } from '../../digest/blocks.ts'
import type { WidgetContext } from '../types.ts'

type Data = () => Promise<any>
const nothing = (): DigestSectionOut => ({ empty: true, blocks: [] })
const server = (ctx: WidgetContext, path: string) => `${ctx.app.config.publicUrl.replace(/\/$/, '')}/admin/instance/${path}`
const gb = (bytes: number | null | undefined) => (typeof bytes === 'number' ? `${(bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1)} GB` : 'unknown')
/** Below this share of free space a disk is news. */
const LOW_DISK_PERCENT = 10

export const INSTANCE_DIGESTS: Record<string, (ctx: WidgetContext, data: Data) => Promise<DigestSectionOut>> = {
  'instance-health': async (ctx, data) => {
    const d = await data()
    const problems = (d.problems ?? []) as { title: string; status: 'warn' | 'fail'; message: string }[]
    if (!problems.length) return nothing()
    return {
      empty: false,
      blocks: [{ kind: 'rows', rows: problems.map((p) => ({ label: `${p.status === 'fail' ? 'Failing' : 'Warning'}: ${p.title}`, value: p.message })) }],
      link: { label: 'Open Health', url: server(ctx, 'health') },
    }
  },
  backups: async (ctx, data) => {
    const d = await data()
    const rows: { label: string; value: string }[] = []
    const s = d.server ?? {}
    if (s.last?.status === 'error' || s.failingStreak > 0) rows.push({ label: 'Server backup', value: `The last run failed${s.failingStreak > 1 ? ` (${s.failingStreak} in a row)` : ''}${s.last?.error ? `: ${s.last.error}` : ''}` })
    for (const w of (s.warnings ?? []) as { message: string }[]) rows.push({ label: 'Server backup', value: w.message })
    const p = d.projects ?? {}
    if (p.failing > 0) rows.push({ label: 'Project backups', value: `${p.failing} project${p.failing === 1 ? '' : 's'} with a failing backup` })
    if (!rows.length) return nothing()
    return { empty: false, blocks: [{ kind: 'rows', rows }], link: { label: 'Open Backups', url: server(ctx, 'backups') } }
  },
  storage: async (ctx, data) => {
    const d = await data()
    const low = (x: { freePercent?: number | null; warn?: boolean } | null | undefined) => !!x && (x.warn === true || (typeof x.freePercent === 'number' && x.freePercent < LOW_DISK_PERCENT))
    const rows = [
      { label: 'Data disk', value: `${gb(d.data?.freeBytes)} free${typeof d.data?.freePercent === 'number' ? ` (${d.data.freePercent} %)` : ''}` },
      ...(d.backups ? [{ label: 'Backup disk', value: `${gb(d.backups.freeBytes)} free${typeof d.backups.freePercent === 'number' ? ` (${d.backups.freePercent} %)` : ''}` }] : []),
      { label: 'Media of the organizations', value: gb(d.mediaBytes) },
      ...(d.database && !d.database.reachable ? [{ label: 'Database', value: 'Not reachable' }] : []),
    ]
    const news = low(d.data) || low(d.backups) || (d.database && !d.database.reachable)
    // Room to spare is a standing report: shown when the digest goes out, never a reason to send it.
    return { empty: false, ...(news ? {} : { note: true }), blocks: [{ kind: 'rows', rows }], link: { label: 'Open Database and files', url: server(ctx, 'database/files') } }
  },
  updates: async (ctx, data) => {
    const d = await data()
    if (!d.updateAvailable || !d.latest) return nothing()
    return {
      empty: false,
      blocks: [
        { kind: 'rows', rows: [{ label: 'Running', value: String(d.current) }, { label: 'Newest', value: `${d.latest}${d.security ? ' (with security fixes)' : ''}` }] },
        ...((d.highlights ?? []).length ? [{ kind: 'list' as const, items: (d.highlights as string[]).map((h) => ({ text: String(h) })) }] : []),
      ],
      link: { label: 'Open Updates', url: server(ctx, 'updates') },
    }
  },
}
