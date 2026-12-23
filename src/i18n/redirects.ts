// WS-K 0.5 (TES-248): the redirect manager. Managed redirects live in the `redirects` table (000_baseline.sql, the admin
// database of both storage modes), per project and dataset. Matching is the shared pure code in sdk/i18n.js, so the
// resolver, the routing snapshot (`…/routes/:dataset/config` → the Next proxy) and the Studio agree.
//
//   - exact or regex sources, 301/302/307/308, optional site and language scope, enable/disable, a note
//   - loops are refused (409 redirect_loop); chains are reported as warnings
//   - CSV import (merge or replace, dry run), and import from documents of a schema type (the old demo `redirect` type)
//   - automatic redirects (settings.redirects.auto): when a published URL changes, `old → new` is added (and earlier
//     automatic redirects to the old URL are re-pointed, so there are no chains); a document that takes a path back
//     removes the automatic redirect from it
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ActivityInput, Actor } from '../activity/log.ts'
import type { Dataset, Project } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { parseCsv, toCsv } from '../lib/csv.ts'
import {
  REDIRECT_STATUSES, checkRedirect, compileRedirects, matchRedirect, redirectKey, redirectLoops, redirectSourceKey,
  type CompiledRedirects, type Redirect as RedirectDef, type RedirectStatus,
} from '../../sdk/i18n.js'
import type { RedirectLookup } from './resolver.ts'
import type { ActivityAction } from '../activity/actions.ts'

export interface RedirectRow {
  id: string
  from: string
  to: string
  status: RedirectStatus
  match: 'exact' | 'regex'
  site: string
  lang: string
  enabled: boolean
  auto: boolean
  docId: string | null
  note: string
  position: number
  createdAt: string
  updatedAt: string
}

export interface RedirectInput { from?: unknown; to?: unknown; status?: unknown; match?: unknown; site?: unknown; lang?: unknown; enabled?: unknown; note?: unknown; position?: unknown }
interface RedirectSettings { auto?: boolean; autoStatus?: 301 | 308 }
export interface RedirectWarning { code: 'redirect_chain' | 'redirect_shadows_page'; id?: string; message: string }
export interface ImportReport { created: number; updated: number; deleted: number; unchanged: number; errors: { line: number; field?: string; message: string }[]; warnings: RedirectWarning[] }
/** TES-744: what a dataset promotion did (or would do) with the managed redirects. */
export type PromoteRedirectsReport =
  | { carried: true; created: number; updated: number; unchanged: number; kept: number; conflicts: { from: string; site?: string; lang?: string; target: { to: string; status: RedirectStatus; enabled: boolean; auto: boolean }; source: { to: string; status: RedirectStatus; enabled: boolean } }[]; warnings: RedirectWarning[] }
  | { carried: false; reason: 'ids' | 'off'; left: number; hint: string }

/** TES-750: what restoring a snapshot did (or would do) with a dataset's redirects. */
export interface RedirectRestoreReport { restored: number; removed: number; unchanged: number; skipped?: number }

/** TES-750: a redirect row read back from a snapshot manifest (null when it is not one). */
function portableRedirect(x: unknown): RedirectRow | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null
  const o = x as Record<string, unknown>
  const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d)
  if (typeof o.id !== 'string' || !o.id || typeof o.from !== 'string' || !o.from || typeof o.to !== 'string' || !o.to) return null
  if (!(REDIRECT_STATUSES as readonly unknown[]).includes(o.status)) return null
  const now = nowIso()
  return {
    id: o.id, from: o.from, to: o.to, status: o.status as RedirectStatus, match: o.match === 'regex' ? 'regex' : 'exact', site: str(o.site), lang: str(o.lang),
    enabled: o.enabled !== false, auto: o.auto === true, docId: typeof o.docId === 'string' ? o.docId : null, note: str(o.note).slice(0, 500),
    position: Number.isFinite(o.position) ? Number(o.position) : 0, createdAt: str(o.createdAt, now), updatedAt: str(o.updatedAt, now),
  }
}

const COLS = 'id, site_id, lang, source, destination, status, match, enabled, auto, doc_id, note, position, created_at, updated_at'
const toRow = (r: Record<string, unknown>): RedirectRow => ({
  id: String(r.id), from: String(r.source), to: String(r.destination), status: Number(r.status) as RedirectStatus, match: r.match === 'regex' ? 'regex' : 'exact',
  site: String(r.site_id ?? ''), lang: String(r.lang ?? ''), enabled: Number(r.enabled) === 1, auto: Number(r.auto) === 1, docId: (r.doc_id as string | null) ?? null,
  note: String(r.note ?? ''), position: Number(r.position ?? 0), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
})

/** Public shape for the routing snapshot and the Next proxy (no ids of documents, no notes). */
const publicRedirect = (r: RedirectRow) => ({ id: r.id, from: r.from, to: r.to, status: r.status, match: r.match, ...(r.site ? { site: r.site } : {}), ...(r.lang ? { lang: r.lang } : {}) })

function invalid(problems: { field: string; message: string }[], line?: number): SepareError {
  const p = problems[0]
  return new SepareError(422, 'invalid_redirect', `${p.field ? `${p.field}: ` : ''}${p.message}`, {
    details: problems.map((x) => ({ ...(line !== undefined ? { line } : {}), ...x })),
    hint: 'A redirect is { "from": "/old-page", "to": "/new-page", "status": 301 | 302 | 307 | 308, "match": "exact" | "regex", "site"?: "<site id>", "lang"?: "<language id>" }',
  })
}

export class RedirectService {
  db: DatabaseSync
  /** The activity log (set by the App): writes that name their `actor` are recorded (redirect.created, …). */
  activity?: { record(e: ActivityInput): unknown }
  #compiled = new Map<string, { stamp: string; c: CompiledRedirects; rows: RedirectRow[] }>()
  #version = 0

  constructor(db: DatabaseSync) { this.db = db }

  /** Bumped on every change; part of the routing ETag. */
  get version(): number { return this.#version }

  list(projectId: string, datasetId: string, f: { site?: string; q?: string; auto?: boolean; enabled?: boolean } = {}): RedirectRow[] {
    const rows = (this.db.prepare(`SELECT ${COLS} FROM redirects WHERE project_id = ? AND dataset = ? ORDER BY match = 'regex', position, source`).all(projectId, datasetId) as Record<string, unknown>[]).map(toRow)
    const q = f.q?.toLowerCase()
    return rows.filter((r) => (f.site === undefined || !r.site || r.site === f.site) && (f.auto === undefined || r.auto === f.auto) && (f.enabled === undefined || r.enabled === f.enabled) &&
      (!q || r.from.toLowerCase().includes(q) || r.to.toLowerCase().includes(q) || r.note.toLowerCase().includes(q)))
  }

  get(projectId: string, datasetId: string, id: string): RedirectRow | undefined {
    const r = this.db.prepare(`SELECT ${COLS} FROM redirects WHERE project_id = ? AND dataset = ? AND id = ?`).get(projectId, datasetId, id) as Record<string, unknown> | undefined
    return r ? toRow(r) : undefined
  }

  #changed(projectId: string, datasetId: string) { this.#compiled.delete(`${projectId}|${datasetId}`); this.#version++ }

  #enabled(projectId: string, datasetId: string) {
    const key = `${projectId}|${datasetId}`
    let hit = this.#compiled.get(key)
    if (!hit) {
      const rows = this.list(projectId, datasetId, { enabled: true })
      hit = { stamp: createHash('sha1').update(JSON.stringify(rows.map(publicRedirect))).digest('hex').slice(0, 12), rows, c: compileRedirects(rows) }
      this.#compiled.set(key, hit)
    }
    return hit
  }

  /** Hash of the enabled redirects (part of the routing ETags). */
  stamp(projectId: string, datasetId: string): string { return this.#enabled(projectId, datasetId).stamp }

  /** The resolver's lookup (undefined when the dataset has no enabled redirects). */
  lookup(projectId: string, datasetId: string): RedirectLookup | undefined {
    const { c, rows } = this.#enabled(projectId, datasetId)
    if (!rows.length) return undefined
    return (req) => matchRedirect(c, req) ?? undefined
  }

  /** Enabled redirects for a site (site-scoped ones and those for every site), in matching order. */
  forSite(projectId: string, datasetId: string, site: string) {
    return this.#enabled(projectId, datasetId).rows.filter((r) => !r.site || r.site === site).map(publicRedirect)
  }

  // ---------------------------------------------------------------- validation

  /** Normalized definition + problems (scope checked against the project's sites and languages). */
  normalize(project: Project, input: RedirectInput, prev?: RedirectRow): { def: Omit<RedirectRow, 'id' | 'auto' | 'docId' | 'createdAt' | 'updatedAt'>; problems: { field: string; message: string }[] } {
    const pick = <T>(k: keyof RedirectInput, d: T): T => (input[k] === undefined ? d : input[k] as T)
    const statusRaw = pick<unknown>('status', prev?.status ?? 308)
    const def = {
      from: String(pick('from', prev?.from ?? '')).trim(), to: String(pick('to', prev?.to ?? '')).trim(),
      status: (typeof statusRaw === 'string' && /^\d+$/.test(statusRaw) ? Number(statusRaw) : statusRaw) as RedirectStatus,
      match: pick<string>('match', prev?.match ?? 'exact') as 'exact' | 'regex',
      site: String(pick('site', prev?.site ?? '') ?? ''), lang: String(pick('lang', prev?.lang ?? '') ?? ''),
      enabled: pick<unknown>('enabled', prev?.enabled ?? true) !== false, note: String(pick('note', prev?.note ?? '') ?? '').slice(0, 500),
      position: Number(pick('position', prev?.position ?? 0)) || 0,
    }
    const problems = checkRedirect(def)
    const sites = (project.settings.sites ?? []).map((s) => s.id)
    if (def.site && !sites.includes(def.site)) problems.push({ field: 'site', message: `Unknown site "${def.site}"${sites.length ? ` (sites: ${sites.join(', ')})` : ' (the project has no sites)'}` })
    const langs = (project.settings.i18n?.languages ?? project.settings.i18n.languages ?? []).map((l) => l.id)
    if (def.lang && !langs.includes(def.lang)) problems.push({ field: 'lang', message: `Unknown language "${def.lang}" (languages: ${langs.join(', ')})` })
    return { def, problems }
  }

  /** 409 redirect_loop when `next` (the full list after a change) loops; chains come back as warnings. */
  #checkGraph(next: RedirectDef[], touched: Set<string>): RedirectWarning[] {
    const { loops, chains } = redirectLoops(next)
    const bad = loops.find((l) => l.ids.some((id) => touched.has(id))) ?? loops[0]
    if (bad && loops.some((l) => l.ids.some((id) => touched.has(id)))) {
      throw new SepareError(409, 'redirect_loop', `Redirect loop: ${bad.paths.join(' → ')}`, {
        details: { loops }, hint: 'Change the destination so the chain ends at a page, or disable one of the redirects in the loop',
      })
    }
    return chains.filter((c) => touched.has(c.id)).map((c) => ({ code: 'redirect_chain' as const, id: c.id, message: `${c.paths.join(' → ')} takes ${c.hops} redirects; point the first one at the final URL` }))
  }

  #duplicate(projectId: string, datasetId: string, d: { from: string; site: string; lang: string; match: string }, exceptId?: string): RedirectRow | undefined {
    return this.list(projectId, datasetId).find((r) => r.id !== exceptId && r.site === d.site && r.lang === d.lang && r.match === d.match &&
      (d.match === 'regex' ? r.from === d.from : redirectSourceKey(r.from) === redirectSourceKey(d.from))) // TES-744: /?p=1 and / differ
  }

  // ---------------------------------------------------------------- writes

  create(project: Project, ds: Dataset, input: RedirectInput, opts: { dryRun?: boolean; actor?: Actor } = {}): { redirect: RedirectRow; warnings: RedirectWarning[]; dryRun: boolean } {
    const { def, problems } = this.normalize(project, input)
    if (problems.length) throw invalid(problems)
    const dup = this.#duplicate(project.id, ds.id, def)
    if (dup) throw new SepareError(409, 'redirect_exists', `A redirect from ${def.from} already exists (${dup.id})`, { details: { id: dup.id }, hint: 'Update that redirect instead: update_redirects { upsert: [{ id, … }] }, or PATCH …/redirects/:dataset/:id' })
    const now = nowIso()
    const row: RedirectRow = { ...def, id: newId('rdr'), auto: false, docId: null, createdAt: now, updatedAt: now }
    const warnings = def.enabled ? this.#checkGraph([...this.list(project.id, ds.id), row], new Set([row.id])) : []
    if (!opts.dryRun) {
      this.#insert(project.id, ds.id, row)
      this.#record(project, ds, opts.actor, 'redirect.created', { type: 'redirect', id: row.id, label: row.from }, { from: row.from, to: row.to, status: row.status })
    }
    return { redirect: row, warnings, dryRun: !!opts.dryRun }
  }

  update(project: Project, ds: Dataset, id: string, input: RedirectInput, opts: { dryRun?: boolean; actor?: Actor } = {}): { redirect: RedirectRow; warnings: RedirectWarning[]; dryRun: boolean } {
    const prev = this.get(project.id, ds.id, id)
    if (!prev) throw new SepareError(404, 'not_found', `Redirect ${id} not found`, { hint: 'List redirects with GET /v1/projects/:pid/redirects/:dataset' })
    const { def, problems } = this.normalize(project, input, prev)
    if (problems.length) throw invalid(problems)
    const dup = this.#duplicate(project.id, ds.id, def, id)
    if (dup) throw new SepareError(409, 'redirect_exists', `A redirect from ${def.from} already exists (${dup.id})`, { details: { id: dup.id }, hint: 'Each source is one redirect: change or delete the existing one first' })
    // An edited automatic redirect becomes a manual one (it is no longer re-pointed or removed by URL changes).
    const row: RedirectRow = { ...prev, ...def, auto: prev.auto && def.from === prev.from && def.to === prev.to, updatedAt: nowIso() }
    const warnings = row.enabled ? this.#checkGraph(this.list(project.id, ds.id).map((r) => (r.id === id ? row : r)), new Set([id])) : []
    if (!opts.dryRun) {
      this.db.prepare(`UPDATE redirects SET source = ?, destination = ?, status = ?, match = ?, site_id = ?, lang = ?, enabled = ?, auto = ?, note = ?, position = ?, updated_at = ? WHERE id = ? AND project_id = ?`)
        .run(row.from, row.to, row.status, row.match, row.site, row.lang, row.enabled ? 1 : 0, row.auto ? 1 : 0, row.note, row.position, row.updatedAt, id, project.id)
      this.#changed(project.id, ds.id)
      const fields = (Object.keys(prev) as (keyof RedirectRow)[]).filter((k) => k !== 'updatedAt' && prev[k] !== row[k])
      this.#record(project, ds, opts.actor, 'redirect.updated', { type: 'redirect', id, label: row.from }, { fields })
    }
    return { redirect: row, warnings, dryRun: !!opts.dryRun }
  }

  delete(project: Project, ds: Dataset, ids: string[], opts: { dryRun?: boolean; actor?: Actor } = {}): { deleted: string[]; missing: string[]; dryRun: boolean } {
    const existing = new Set(this.list(project.id, ds.id).map((r) => r.id))
    const deleted = ids.filter((id) => existing.has(id))
    const missing = ids.filter((id) => !existing.has(id))
    if (!opts.dryRun && deleted.length) {
      const del = this.db.prepare('DELETE FROM redirects WHERE project_id = ? AND dataset = ? AND id = ?')
      for (const id of deleted) del.run(project.id, ds.id, id)
      this.#changed(project.id, ds.id)
      this.#record(project, ds, opts.actor, 'redirect.deleted', { type: 'redirects', id: ds.name }, { ids: deleted.slice(0, 100), deleted: deleted.length })
    }
    return { deleted, missing, dryRun: !!opts.dryRun }
  }

  /** One activity event of a write that named its actor (automatic redirects of URL changes are not events). */
  #record(project: Project, ds: Dataset, actor: Actor, action: ActivityAction, target: { type: string; id: string; label?: string }, details: Record<string, unknown>) {
    if (actor) this.activity?.record({ action, projectId: project.id, dataset: ds.name, actor, target, details })
  }

  #insert(projectId: string, datasetId: string, r: RedirectRow) {
    this.db.prepare(`INSERT INTO redirects (id, project_id, dataset, site_id, lang, source, destination, status, match, enabled, auto, doc_id, note, position, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.id, projectId, datasetId, r.site, r.lang, r.from, r.to, r.status, r.match, r.enabled ? 1 : 0, r.auto ? 1 : 0, r.docId, r.note, r.position, r.createdAt, r.updatedAt)
    this.#changed(projectId, datasetId)
  }

  /**
   * Bulk import (CSV rows or objects). `merge` updates redirects with the same source and scope and adds the rest;
   * `replace` also deletes manual redirects that are not in the input (automatic ones are kept). All or nothing:
   * any invalid row or a loop fails the whole import (the report lists every problem).
   */
  import(project: Project, ds: Dataset, rows: RedirectInput[], opts: { mode?: 'merge' | 'replace'; dryRun?: boolean; lineOffset?: number; actor?: Actor } = {}): ImportReport & { dryRun: boolean } {
    const mode = opts.mode === 'replace' ? 'replace' : 'merge'
    const report: ImportReport = { created: 0, updated: 0, deleted: 0, unchanged: 0, errors: [], warnings: [] }
    const current = this.list(project.id, ds.id)
    const next = new Map(current.map((r) => [r.id, r]))
    const touched = new Set<string>()
    const keyOf = (r: { from: string; site: string; lang: string; match: string }) => `${r.site}|${r.lang}|${r.match}|${r.match === 'regex' ? r.from : redirectSourceKey(r.from)}`
    const byKey = new Map(current.map((r) => [keyOf(r), r]))
    const seen = new Set<string>()
    const now = nowIso()
    const writes: { kind: 'insert' | 'update'; row: RedirectRow }[] = []
    rows.forEach((input, i) => {
      const line = i + 1 + (opts.lineOffset ?? 0)
      const { def, problems } = this.normalize(project, input)
      if (problems.length) { report.errors.push(...problems.map((p) => ({ line, ...p }))); return }
      const k = keyOf(def)
      if (seen.has(k)) { report.errors.push({ line, field: 'from', message: `Duplicate source ${def.from} in the input` }); return }
      seen.add(k)
      const old = byKey.get(k)
      if (old) {
        touched.add(old.id)
        const row: RedirectRow = { ...old, ...def, auto: false, updatedAt: now }
        if (old.to === row.to && old.status === row.status && old.enabled === row.enabled && old.note === row.note && !old.auto) { report.unchanged++; return }
        next.set(old.id, row); writes.push({ kind: 'update', row }); report.updated++
      } else {
        const row: RedirectRow = { ...def, id: newId('rdr'), auto: false, docId: null, createdAt: now, updatedAt: now }
        touched.add(row.id); next.set(row.id, row); writes.push({ kind: 'insert', row }); report.created++
      }
    })
    const removed = mode === 'replace' ? current.filter((r) => !r.auto && !touched.has(r.id)).map((r) => r.id) : []
    for (const id of removed) next.delete(id)
    report.deleted = removed.length
    if (report.errors.length) {
      throw new SepareError(422, 'invalid_redirect', `${report.errors.length} row(s) are invalid; nothing was imported (line ${report.errors[0].line}: ${report.errors[0].message})`,
        { details: report.errors, hint: 'CSV columns: from,to,status,match,site,lang,note (a header row is required). Fix the listed lines and import again.' })
    }
    report.warnings = this.#checkGraph([...next.values()].filter((r) => r.enabled), touched)
    if (!opts.dryRun) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const upd = this.db.prepare(`UPDATE redirects SET destination = ?, status = ?, enabled = ?, auto = 0, note = ?, position = ?, updated_at = ? WHERE id = ?`)
        for (const w of writes) {
          if (w.kind === 'update') upd.run(w.row.to, w.row.status, w.row.enabled ? 1 : 0, w.row.note, w.row.position, w.row.updatedAt, w.row.id)
          else this.db.prepare(`INSERT INTO redirects (id, project_id, dataset, site_id, lang, source, destination, status, match, enabled, auto, doc_id, note, position, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(w.row.id, project.id, ds.id, w.row.site, w.row.lang, w.row.from, w.row.to, w.row.status, w.row.match, w.row.enabled ? 1 : 0, 0, null, w.row.note, w.row.position, w.row.createdAt, w.row.updatedAt)
        }
        const del = this.db.prepare('DELETE FROM redirects WHERE id = ?')
        for (const id of removed) del.run(id)
        this.db.exec('COMMIT')
      } catch (e) { this.db.exec('ROLLBACK'); throw e }
      this.#changed(project.id, ds.id)
      this.#record(project, ds, opts.actor, 'redirect.imported', { type: 'redirects', id: ds.name }, { mode, created: report.created, updated: report.updated, deleted: report.deleted, unchanged: report.unchanged })
    }
    return { ...report, dryRun: !!opts.dryRun }
  }

  /**
   * TES-744: a dataset promotion carries the manual redirects of the source into the target (merge): a source the
   * target lacks is added, the same source with another destination is updated (source wins, as documents do; each one
   * is listed in `conflicts`), and the target's own redirects stay (`kept`). Automatic redirects are not carried (the
   * target makes its own when its URLs change). A loop fails like an import (409 redirect_loop), in dry runs too.
   */
  promote(project: Project, from: Dataset, to: Dataset, opts: { dryRun?: boolean } = {}): PromoteRedirectsReport {
    const incoming = this.list(project.id, from.id).filter((r) => !r.auto)
    const current = this.list(project.id, to.id)
    const keyOf = (r: { from: string; site: string; lang: string; match: string }) => `${r.site}|${r.lang}|${r.match}|${r.match === 'regex' ? r.from : redirectSourceKey(r.from)}`
    const byKey = new Map(current.map((r) => [keyOf(r), r]))
    const inKeys = new Set(incoming.map(keyOf))
    const conflicts = incoming.flatMap((r) => {
      const t = byKey.get(keyOf(r))
      return t && (t.to !== r.to || t.status !== r.status || t.enabled !== r.enabled) ? [{ from: r.from, ...(r.site ? { site: r.site } : {}), ...(r.lang ? { lang: r.lang } : {}), target: { to: t.to, status: t.status, enabled: t.enabled, auto: t.auto }, source: { to: r.to, status: r.status, enabled: r.enabled } }] : []
    })
    const kept = current.filter((r) => !inKeys.has(keyOf(r))).length
    if (!incoming.length) return { carried: true, created: 0, updated: 0, unchanged: 0, kept, conflicts: [], warnings: [] }
    const r = this.import(project, to, incoming.map((x) => ({ from: x.from, to: x.to, status: x.status, match: x.match, site: x.site, lang: x.lang, enabled: x.enabled, note: x.note, position: x.position })), { mode: 'merge', dryRun: opts.dryRun })
    return { carried: true, created: r.created, updated: r.updated, unchanged: r.unchanged, kept, conflicts, warnings: r.warnings }
  }

  /**
   * TES-750: a snapshot puts a dataset's redirects back as they were (manual and automatic, with their ids when no
   * other dataset uses them). Every redirect of the dataset that the snapshot does not hold is removed. Rows that are
   * not redirects (a damaged or hand-edited manifest) are skipped and counted. No loop check: the rows were valid when
   * they were captured, and a restore brings back a state, not a change.
   */
  restoreSnapshot(projectId: string, datasetId: string, rows: unknown[], opts: { dryRun?: boolean } = {}): RedirectRestoreReport {
    const current = new Map(this.list(projectId, datasetId).map((r) => [r.id, r]))
    const valid: RedirectRow[] = []
    let skipped = 0
    for (const x of rows) { const r = portableRedirect(x); if (r) valid.push(r); else skipped++ }
    const same = (a: RedirectRow, b: RedirectRow) => a.from === b.from && a.to === b.to && a.status === b.status && a.match === b.match && a.site === b.site && a.lang === b.lang && a.enabled === b.enabled && a.auto === b.auto && a.note === b.note && a.position === b.position
    const ids = new Set(valid.map((r) => r.id))
    const report: RedirectRestoreReport = { restored: valid.filter((r) => { const c = current.get(r.id); return !c || !same(c, r) }).length, removed: [...current.keys()].filter((id) => !ids.has(id)).length, unchanged: 0, ...(skipped ? { skipped } : {}) }
    report.unchanged = valid.length - report.restored
    if (opts.dryRun || (!report.restored && !report.removed)) return report
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM redirects WHERE project_id = ? AND dataset = ?').run(projectId, datasetId)
      const taken = this.db.prepare('SELECT 1 AS x FROM redirects WHERE id = ?')
      const ins = this.db.prepare(`INSERT INTO redirects (id, project_id, dataset, site_id, lang, source, destination, status, match, enabled, auto, doc_id, note, position, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      for (const r of valid) {
        const id = taken.get(r.id) ? newId('rdr') : r.id // the id is another dataset's (a snapshot restored into another dataset)
        ins.run(id, projectId, datasetId, r.site, r.lang, r.from, r.to, r.status, r.match, r.enabled ? 1 : 0, r.auto ? 1 : 0, r.docId, r.note, r.position, r.createdAt, r.updatedAt)
      }
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    this.#changed(projectId, datasetId)
    return report
  }

  // ---------------------------------------------------------------- automatic redirects (RouteService.sync)

  /**
   * After a route sync: `moves` are published URLs that changed (old path → new path of the same document and
   * language); `claimed(site, redirectKey(path))` tells whether a path is a current URL of the fresh index on the
   * site's primary origin. Runs inside the sync's transaction when there is one.
   */
  afterSync(project: Project, ds: Dataset, moves: { site: string; lang: string; docId: string; from: string; to: string }[], claimed: (site: string, key: string) => boolean) {
    const s = project.settings.redirects
    const existing = this.list(project.id, ds.id).filter((r) => r.match === 'exact')
    if (!existing.length && !(s?.auto && moves.length)) return
    let changed = false
    // A page published at a path removes the automatic redirect from that path (like a previous path).
    const del = this.db.prepare('DELETE FROM redirects WHERE id = ?')
    for (const r of existing) if (r.auto && claimed(r.site, redirectKey(r.from))) { del.run(r.id); changed = true }
    if (s?.auto) {
      const status = s.autoStatus === 301 ? 301 : 308
      const now = nowIso()
      const repoint = this.db.prepare('UPDATE redirects SET destination = ?, updated_at = ? WHERE id = ?')
      for (const m of moves) {
        if (redirectKey(m.from) === redirectKey(m.to) || claimed(m.site, redirectKey(m.from))) continue
        for (const r of existing) if (r.auto && r.site === m.site && redirectKey(r.to) === redirectKey(m.from)) { repoint.run(m.to, now, r.id); changed = true }
        const same = existing.find((r) => r.site === m.site && r.lang === '' && redirectSourceKey(r.from) === redirectKey(m.from))
        if (same) {
          if (same.auto && same.to !== m.to) { repoint.run(m.to, now, same.id); changed = true }
          continue // a manual redirect from that path wins
        }
        const row: RedirectRow = { id: newId('rdr'), from: m.from, to: m.to, status, match: 'exact', site: m.site, lang: '', enabled: true, auto: true, docId: m.docId,
          note: `Automatic: ${m.docId} (${m.lang}) moved`, position: 0, createdAt: now, updatedAt: now }
        this.db.prepare(`INSERT OR IGNORE INTO redirects (id, project_id, dataset, site_id, lang, source, destination, status, match, enabled, auto, doc_id, note, position, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, project.id, ds.id, row.site, row.lang, row.from, row.to, row.status, row.match, 1, 1, row.docId, row.note, 0, now, now)
        existing.push(row)
        changed = true
      }
    }
    if (changed) this.#changed(project.id, ds.id)
  }

  /**
   * TES-960: the automatic redirects of a project's one website belong to that website when it becomes the first of
   * several (and back): RouteService.carrySite. Manual ones without a site stay for every site.
   */
  carrySite(projectId: string, from: string, to: string) {
    // A redirect that is there already for the same source wins.
    this.db.prepare(`DELETE FROM redirects WHERE project_id = ? AND site_id = ? AND auto = 1 AND EXISTS (SELECT 1 FROM redirects o WHERE o.project_id = redirects.project_id
      AND o.dataset = redirects.dataset AND o.site_id = ? AND o.lang = redirects.lang AND o.match = redirects.match AND o.source = redirects.source)`).run(projectId, from, to)
    this.db.prepare('UPDATE redirects SET site_id = ? WHERE project_id = ? AND site_id = ? AND auto = 1').run(to, projectId, from)
    this.#compiled.clear()
    this.#version++
  }

  /** Redirects whose exact source is a live page (the redirect wins; editors should know). */
  shadowed(rows: RedirectRow[], isPage: (site: string, path: string) => boolean): RedirectWarning[] {
    return rows.filter((r) => r.enabled && r.match === 'exact' && isPage(r.site, r.from))
      .map((r) => ({ code: 'redirect_shadows_page' as const, id: r.id, message: `${r.from} is also a published page; the redirect wins` }))
  }

  dropProject(projectId: string) { this.db.prepare('DELETE FROM redirects WHERE project_id = ?').run(projectId); this.#compiled.clear(); this.#version++ }
  dropDataset(projectId: string, datasetId: string) { this.db.prepare('DELETE FROM redirects WHERE project_id = ? AND dataset = ?').run(projectId, datasetId); this.#changed(projectId, datasetId) }
}

export function checkRedirectSettings(input: unknown): RedirectSettings {
  const o = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const problems: { field: string; message: string }[] = []
  for (const k of Object.keys(o)) if (k !== 'auto' && k !== 'autoStatus') problems.push({ field: k, message: `Unknown option "${k}" (auto, autoStatus)` })
  if (o.auto !== undefined && typeof o.auto !== 'boolean') problems.push({ field: 'auto', message: 'auto is a boolean' })
  if (o.autoStatus !== undefined && o.autoStatus !== 301 && o.autoStatus !== 308) problems.push({ field: 'autoStatus', message: 'autoStatus is 301 or 308' })
  if (problems.length) throw new SepareError(422, 'invalid_settings', `${problems[0].field}: ${problems[0].message}`, { details: problems.map((p) => ({ path: `redirects.${p.field}`, message: p.message })), hint: '{ "auto": true, "autoStatus": 308 }' })
  return { ...(o.auto !== undefined ? { auto: o.auto as boolean } : {}), ...(o.autoStatus !== undefined ? { autoStatus: o.autoStatus as 301 | 308 } : {}) }
}

// ---------------------------------------------------------------- CSV

/** CSV text (comma-separated, header row) → records keyed by the lowercased header. */
function csvRows(text: string): { rows: Record<string, string>[]; header: string[] } {
  const records = parseCsv(text, ',')
  const header = (records.shift() ?? []).map((h) => h.trim().toLowerCase())
  return { header, rows: records.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()]))) }
}

const ALIASES: Record<string, keyof RedirectInput> = { from: 'from', source: 'from', old: 'from', to: 'to', destination: 'to', target: 'to', new: 'to', status: 'status', code: 'status', type: 'status',
  match: 'match', site: 'site', lang: 'lang', language: 'lang', locale: 'lang', note: 'note', enabled: 'enabled', regex: 'match', permanent: 'status' }

/** CSV text → redirect inputs (header aliases: source/destination, permanent=true|false, regex=true|false). */
export function redirectsFromCsv(text: string): RedirectInput[] {
  const { header, rows } = csvRows(text)
  if (!header.some((h) => ALIASES[h] === 'from') || !header.some((h) => ALIASES[h] === 'to')) {
    throw new SepareError(422, 'invalid_csv', 'The CSV needs a header row with "from" and "to" columns', { hint: 'from,to,status,match,site,lang,note\n/old-page,/new-page,301,exact,,,' })
  }
  return rows.map((r) => {
    const out: Record<string, unknown> = {}
    for (const [h, v] of Object.entries(r)) {
      const k = ALIASES[h]
      if (!k || v === '') continue
      if (h === 'permanent') out.status = /^(true|1|yes)$/i.test(v) ? 301 : 302
      else if (h === 'regex') out.match = /^(true|1|yes)$/i.test(v) ? 'regex' : 'exact'
      else if (k === 'status') out.status = /^\d+$/.test(v) ? Number(v) : v
      else if (k === 'enabled') out.enabled = !/^(false|0|no)$/i.test(v)
      else out[k] = v
    }
    return out as RedirectInput
  })
}

const CSV_COLUMNS = ['from', 'to', 'status', 'match', 'site', 'lang', 'enabled', 'note']
/** The redirects as CSV (the import format plus `enabled`), written by the shared writer (src/lib/csv.ts). */
export const redirectsToCsv = (rows: RedirectRow[]): string => toCsv(CSV_COLUMNS, rows.map((r) => ({ ...r, enabled: r.enabled ? 'true' : 'false' })))

export { REDIRECT_STATUSES }
