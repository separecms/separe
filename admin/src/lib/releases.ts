// TES-010: releases and scheduled publishing: API client, query keys and hooks, the editor's perspective (draft or a
// release version, remembered per project and dataset), and time zone helpers for the schedule dialog.
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { api } from './api'
import type { Doc, ValidationIssue } from './types'
import { storage } from './hooks'
import { create } from '@/components/app/store'
import { TONE_DOT, type Tone } from '@/lib/tone'
import { DATE_LOCALE } from '@/lib/time'

export type ReleaseType = 'asap' | 'scheduled' | 'undecided'
export type ReleaseState = 'active' | 'scheduled' | 'published' | 'archived'
export interface ReleaseError { code: string; message: string; at: string; details?: unknown }
export interface Release {
  id: string; title: string; description: string; releaseType: ReleaseType; state: ReleaseState
  publishAt: string | null; timezone: string | null; reverts: string | null
  publishedAt: string | null; publishedBy: string | null; transactionId: string | null; archivedAt: string | null
  error: ReleaseError | null; perspective: string; documentCount?: number; createdBy: string; createdAt: string; updatedAt: string
  /** TES-770: the release's summary (written or drafted with AI and edited), or null. */
  summary?: ReleaseSummary | null
}
/** TES-770: the stored summary: its text, and who drafted it with which model (null when written by hand). */
export interface ReleaseSummary { text: string; unreadable: number; draftedAt: string | null; draftedBy: string | null; model: string | null; updatedAt: string; updatedBy: string }
/** TES-770: a draft from POST …/summary/draft (not stored). */
export interface SummaryDraft { releaseId: string; text: string; unreadable: number; documents: number; moreDocuments: number; model: string | null; draftedAt: string }
export interface ReleaseDoc {
  id: string; type: string; action: 'upsert' | 'unpublish'; rev: string; status: 'new' | 'changed' | 'unpublish'
  published: boolean; hasDraft: boolean; outdated: boolean; title: string; updatedAt: string
}
export interface FieldChange { path: string; op: 'added' | 'removed' | 'changed'; before?: unknown; after?: unknown }
export interface Version {
  release: Release; id: string; type: string; action: 'upsert' | 'unpublish'; rev: string; baseRev: string | null
  document: Doc | null; published: Doc | null; draft: Doc | null; diff: FieldChange[]
  validation: { valid: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[] }
}
export interface ReleaseReport { valid: boolean; documents: { id: string; type: string; action: string; valid: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[] }[]; error?: { code: string; message: string } }
export interface DocSchedule { id: string; documentId: string; action: 'publish' | 'unpublish'; runAt: string; timezone: string | null; state: 'scheduled' | 'done' | 'failed' | 'cancelled'; error: ReleaseError | null }
export interface Membership { documents: Record<string, { releaseId: string; title: string; state: ReleaseState; publishAt: string | null; action: string }[]>; schedules: Record<string, { id: string; action: string; runAt: string }[]> }

/** TES-770: what update() stores as the summary: text (kept draft facts), the draft's facts with the text, or null to remove it. */
export type SummaryInput = string | null | { text: string; draftedAt?: string; model?: string | null; unreadable?: number }

export const releaseKeys = {
  all: (pid: string, ds: string) => ['releases', pid, ds] as const,
  list: (pid: string, ds: string) => ['releases', pid, ds, 'list'] as const,
  page: (pid: string, ds: string, q: unknown) => ['releases', pid, ds, 'page', q] as const,
  one: (pid: string, ds: string, id: string) => ['releases', pid, ds, 'one', id] as const,
  report: (pid: string, ds: string, id: string) => ['releases', pid, ds, 'report', id] as const,
  version: (pid: string, ds: string, id: string, doc: string) => ['releases', pid, ds, 'version', id, doc] as const,
  doc: (pid: string, ds: string, doc: string) => ['releases', pid, ds, 'doc', doc] as const,
  membership: (pid: string, ds: string) => ['releases', pid, ds, 'membership'] as const,
}
/** Refetch everything release-related of a dataset (cheap: a handful of small queries). */
export const invalidateReleases = (qc: QueryClient, pid: string, ds: string) => qc.invalidateQueries({ queryKey: releaseKeys.all(pid, ds) })

export function releasesApi(pid: string, ds: string) {
  const base = `/p/${pid}/v1/releases/${encodeURIComponent(ds)}`
  const sched = `/p/${pid}/v1/schedules/${encodeURIComponent(ds)}`
  const one = (id: string) => `${base}/${encodeURIComponent(id)}`
  const doc = (id: string, d: string) => `${one(id)}/documents/${encodeURIComponent(d)}`
  // 0.17: release and version writes are Sanity actions (POST /data/actions/:dataset); each returns `releases: [result]`.
  type Acted<T> = { transactionId: string; releases: T[] }
  const act = <T>(action: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    api<Acted<T>>(`/p/${pid}/v1/data/actions/${encodeURIComponent(ds)}`, { method: 'POST', body: { actions: [action], ...extra } }).then((r) => r.releases[0])
  const release = (actionType: string, releaseId: string, extra: Record<string, unknown> = {}) => act<Release>({ actionType, releaseId, ...extra })
  const meta = (v: { title?: string; description?: string; releaseType?: ReleaseType; publishAt?: string | null; timezone?: string | null; summary?: SummaryInput }) => {
    const { publishAt, ...rest } = v
    return { ...rest, ...(publishAt !== undefined ? { intendedPublishAt: publishAt } : {}) }
  }
  type Bulk = { documents: { id: string; rev: string; created: boolean; document?: Doc | null; validation: Version['validation'] }[] }
  return {
    list: () => api<{ releases: Release[] }>(base).then((r) => r.releases),
    /** TES-364: one page of releases in these states, with the total and the counts per state of the dataset. */
    page: (q: { state: string; page: number; pageSize: number; sort?: string; order: 'asc' | 'desc' }) =>
      api<{ releases: Release[]; total: number; counts: Partial<Record<ReleaseState, number>> }>(base, { query: q }),
    get: (id: string) => api<Release & { documents: ReleaseDoc[] }>(one(id)),
    create: (body: { title: string; description?: string; releaseType?: ReleaseType; publishAt?: string | null; timezone?: string | null }) => act<Release>({ actionType: 'sanity.action.release.create', metadata: meta(body) }),
    update: (id: string, body: Partial<Pick<Release, 'title' | 'description' | 'releaseType' | 'publishAt' | 'timezone'>> & { summary?: SummaryInput }) => release('sanity.action.release.edit', id, { patch: { set: { metadata: meta(body) } } }),
    /** TES-770: a summary drafted with the project's AI model (nothing stored; save it with update({ summary })). */
    draftSummary: (id: string) => api<{ draft: SummaryDraft }>(`${one(id)}/summary/draft`, { method: 'POST', body: {} }).then((r) => r.draft),
    remove: (id: string) => release('sanity.action.release.delete', id),
    report: (id: string) => api<ReleaseReport>(`${one(id)}/validation`),
    version: (id: string, d: string) => api<Version>(doc(id, d)),
    /** Put a version into a release: a patch (edit), full content (version.create with a document), or a copy of the draft/published document. */
    putVersion: async (id: string, d: string, body: { document?: Record<string, unknown>; patch?: { set?: Record<string, unknown>; unset?: string[] }; from?: 'draft' | 'published'; type?: string; ifRevisionID?: string }) => {
      const versionId = `versions.${id}.${d}`
      const action = body.patch
        ? { actionType: 'sanity.action.document.edit', publishedId: d, versionId, patch: body.patch, ...(body.ifRevisionID ? { ifRevisionId: body.ifRevisionID } : {}) }
        : { actionType: 'sanity.action.document.version.create', publishedId: d, versionId, ...(body.document ? { document: { ...(body.type ? { _type: body.type } : {}), ...body.document } } : {}), ...(body.from === 'published' ? { baseId: d } : {}) }
      const r = (await act<Bulk>(action, { returnDocuments: true })).documents[0]
      return { id: r.id, rev: r.rev, created: r.created, document: r.document ?? null, validation: r.validation }
    },
    removeVersion: (id: string, d: string) => act({ actionType: 'sanity.action.document.version.discard', versionId: `versions.${id}.${d}` }),
    publish: (id: string, dryRun = false) => api<Acted<{ release: Release; transactionId: string } & Partial<ReleaseReport>>>(`/p/${pid}/v1/data/actions/${encodeURIComponent(ds)}`, { method: 'POST', body: { actions: [{ actionType: 'sanity.action.release.publish', releaseId: id }], dryRun } }).then((r) => r.releases[0]),
    schedule: (id: string, publishAt: string, timezone: string) => release('sanity.action.release.schedule', id, { publishAt, timezone }),
    unschedule: (id: string) => release('sanity.action.release.unschedule', id),
    archive: (id: string) => release('sanity.action.release.archive', id),
    unarchive: (id: string) => release('sanity.action.release.unarchive', id),
    revert: (id: string, publish: boolean) => act<{ release: Release; changedSince: string[] }>({ actionType: 'separe.action.release.revert', releaseId: id, publish }),
    documentReleases: (d: string) => api<{ id: string; releases: { release: Release; action: string; rev: string; updatedAt: string }[]; schedules: DocSchedule[] }>(`${base}/documents/${encodeURIComponent(d)}`),
    membership: () => api<Membership>(`${base}/membership`),
    // TES-688: an optional note for readers goes to the draft's corrections log with the schedule (one request).
    scheduleDocument: (documentId: string, action: 'publish' | 'unpublish', at: string, timezone: string, correction?: { kind: string; text: string } | null) =>
      api<DocSchedule & { correction?: { kind: string; text: string; date: string } }>(sched, { method: 'POST', body: { documentId, action, at, timezone, ...(correction ? { correction } : {}) } }),
    cancelSchedule: (id: string) => api<DocSchedule>(`${sched}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  }
}
export type ReleasesApi = ReturnType<typeof releasesApi>

export const useReleases = (pid: string, ds: string, enabled = true) =>
  useQuery({ queryKey: releaseKeys.list(pid, ds), queryFn: () => releasesApi(pid, ds).list(), enabled, staleTime: 10_000 })
/** Document id → open releases and pending schedules, for list badges (one request per dataset). */
export const useMembership = (pid: string, ds: string) =>
  useQuery({ queryKey: releaseKeys.membership(pid, ds), queryFn: () => releasesApi(pid, ds).membership(), staleTime: 30_000, retry: false })

// ---------------------------------------------------------------- the editor's perspective
// null = drafts (the default editing mode); otherwise the id of the release whose version the editor shows and edits.
const perspectives = create<Record<string, string | null>>({})
const keyOf = (pid: string, ds: string) => `perspective.${pid}.${ds}`
export function usePerspective(pid: string, ds: string): [string | null, (release: string | null) => void] {
  const all = perspectives.use()
  const key = keyOf(pid, ds)
  const value = key in all ? all[key] : storage.get<string | null>(key, null)
  const set = (release: string | null) => { storage.set(key, release); perspectives.set((cur) => ({ ...cur, [key]: release })) }
  return [value, set]
}

// ---------------------------------------------------------------- labels and time
export const TYPE_LABEL: Record<ReleaseType, string> = { asap: 'As soon as possible', scheduled: 'At a time', undecided: 'Undecided' }
export const STATE_STYLE: Record<ReleaseState, { label: string; tone: Tone; dot: string }> = {
  active: { label: 'Active', tone: 'info', dot: TONE_DOT.info },
  scheduled: { label: 'Scheduled', tone: 'violet', dot: TONE_DOT.violet },
  published: { label: 'Published', tone: 'ok', dot: TONE_DOT.ok },
  archived: { label: 'Archived', tone: 'muted', dot: TONE_DOT.muted },
}

export const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } }
export function timeZones(): string[] {
  try { const z = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone'); if (z?.length) return z.includes('UTC') ? z : ['UTC', ...z] } catch { /* old engines */ }
  return ['UTC', browserZone()]
}
/** Offset of `zone` at `date` in minutes (east of UTC positive). */
function zoneOffset(date: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date)
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  return (Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - date.getTime()) / 60000
}
/** "2026-12-01" + "09:00" in `zone` → the absolute instant (ISO, UTC). */
export function zonedToUtc(date: string, time: string, zone: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  const t = /^(\d{2}):(\d{2})$/.exec(time)
  if (!m || !t) return null
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1], +t[2])
  let guess = naive - zoneOffset(new Date(naive), zone) * 60000
  guess = naive - zoneOffset(new Date(guess), zone) * 60000 // second pass settles DST transitions
  return new Date(guess).toISOString()
}
/** An instant as date and time inputs in `zone`. */
export function utcToZoned(iso: string, zone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(iso))
  const v = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
  return { date: `${v('year')}-${v('month')}-${v('day')}`, time: `${v('hour')}:${v('minute')}` }
}
/** "Dec 1, 2026, 09:00 (Europe/Bratislava)" in the zone the time was picked in. */
export function formatInZone(iso: string | null | undefined, zone?: string | null): string {
  if (!iso) return ''
  const z = zone || browserZone()
  try { return `${new Date(iso).toLocaleString(DATE_LOCALE, { dateStyle: 'medium', timeStyle: 'short', timeZone: z })}${zone && zone !== browserZone() ? ` (${zone})` : ''}` } catch { return new Date(iso).toLocaleString() }
}
/** "in 3 hours" / "2 days ago". */
export function relative(iso: string | null | undefined): string {
  if (!iso) return ''
  const diff = Date.parse(iso) - Date.now()
  const abs = Math.abs(diff)
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  const [n, unit] = abs < 3600e3 ? [Math.round(diff / 60000), 'minute'] : abs < 86400e3 ? [Math.round(diff / 3600e3), 'hour'] : [Math.round(diff / 86400e3), 'day']
  return rtf.format(n, unit as Intl.RelativeTimeFormatUnit)
}
