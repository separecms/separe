// TES-587 (security review D2, D4): every place outside the live document store that can still name a stored file.
// A private asset that no live document uses may still be needed: a release version waiting to publish, the history of
// a document (a revision restore brings the reference back), the Trash, an AI run's undo, a change waiting for approval
// or an AI proposal, the project settings and member profiles. Other files and the orphans scan both ask here, so a
// file one of them holds is never "unused" and never an orphan.
//
// Holders by kind:
//   waiting   release versions of active or scheduled releases, pending agent and AI-run approvals, open AI proposals,
//             project settings, member profiles: the file is in use
//   trash     a document in the Trash (published, draft or its release versions)
//   history   revisions of a document, versions of published or archived releases, an AI run's saved "before"
// Every query is a LIKE on the stored JSON for the asset id (or, for the orphans scan, the content hash), so a
// reference anywhere in a document counts. Tables a mode does not have are skipped.
import type { App } from '../server/context.ts'
import { stmt } from '../store/sqlite/db.ts'

export type HolderKind = 'waiting' | 'trash' | 'history'
export interface Holder {
  kind: HolderKind
  /** Where: release, revision, trash, ai-run, approval, proposal, settings, profile. */
  place: 'release' | 'revision' | 'trash' | 'ai-run' | 'approval' | 'proposal' | 'settings' | 'profile'
  /** The document that holds it, when there is one. */
  documentId?: string
  documentType?: string
  datasetId?: string
  /** A label without personal data: "Release “Spring”", "Project settings". */
  label: string
}

/** Private asset ids in a JSON text. */
export const PRIVATE_ASSET_ID = /private-(?:image|file)-[a-f0-9]{40}(?:-\d{1,6}x\d{1,6})?-[a-z0-9]{1,8}/g
/** A document id without its `drafts.` or `versions.<release>.` prefix (not `baseOf`: release versions count too). */
const rootId = (id: string) => id.replace(/^drafts\./, '').replace(/^versions\.[^.]+\./, '')

/** The private file ids a stored JSON text references: `_ref` values only, never an id written as text. */
export function referencedPrivateIds(text: string): Set<string> {
  const out = new Set<string>()
  let v: unknown
  try { v = JSON.parse(text) } catch { return out }
  const walk = (x: unknown, depth: number) => {
    if (depth > 40 || x === null || typeof x !== 'object') return
    if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return }
    const o = x as Record<string, unknown>
    if (typeof o._ref === 'string' && o._ref.startsWith('private-')) out.add(o._ref)
    for (const k in o) if (k !== '_ref') walk(o[k], depth + 1)
  }
  walk(v, 0)
  return out
}

type Row = Record<string, unknown>
function rows(app: App, sql: string, ...args: unknown[]): Row[] {
  try { return stmt(app.admin.db, sql).all(...(args as never[])) as Row[] } catch { return [] } // a table this mode has not
}
const like = (needle: string) => `%${needle.replace(/[%_\\]/g, (c) => `\\${c}`)}%`
const ESC = " ESCAPE '\\'"

/**
 * The holders of every private asset of one dataset (and of its project's settings and profiles), by asset id: one pass
 * per table. `own` maps a holder's document id to itself: a document never holds itself (an asset's own history).
 */
export function privateAssetHolders(app: App, projectId: string, datasetId: string): Map<string, Holder[]> {
  const out = new Map<string, Holder[]>()
  // Stored documents (releases, revisions, the Trash, AI-run undos) hold a file through a real reference only: a file
  // id typed as text holds nothing (security review of notes as pages: it would keep another person's file from being
  // deleted, as a file nothing uses that every reader of all content may open). Waiting changes (tool arguments,
  // proposals) and settings may name a file by its id alone, so their text counts.
  const DOCS = new Set<Holder['place']>(['release', 'revision', 'trash', 'ai-run'])
  const add = (text: unknown, h: Holder) => {
    if (typeof text !== 'string' || !text.includes('private-')) return
    for (const id of DOCS.has(h.place) ? referencedPrivateIds(text) : new Set(text.match(PRIVATE_ASSET_ID) ?? [])) {
      if (h.documentId && rootId(h.documentId) === id) continue
      const l = out.get(id) ?? []
      if (!l.some((x) => x.place === h.place && x.documentId === h.documentId && x.kind === h.kind)) l.push(h)
      out.set(id, l)
    }
  }
  const P = like('private-')
  for (const r of rows(app, `SELECT d.document_id, d.doc_type, d.doc, r.state, r.title FROM release_documents d JOIN releases r ON r.dataset_id = d.dataset_id AND r.id = d.release_id WHERE d.dataset_id = ? AND d.doc LIKE ?${ESC}`, datasetId, P)) {
    const waiting = r.state === 'active' || r.state === 'scheduled'
    add(r.doc, { kind: waiting ? 'waiting' : 'history', place: 'release', documentId: String(r.document_id), documentType: String(r.doc_type), datasetId, label: `Release “${String(r.title ?? '').slice(0, 80)}”` })
  }
  for (const r of rows(app, `SELECT document_id, snapshot FROM revisions WHERE dataset_id = ? AND snapshot LIKE ?${ESC}`, datasetId, P)) {
    const type = /"_type"\s*:\s*"([^"]+)"/.exec(String(r.snapshot ?? ''))?.[1]
    add(r.snapshot, { kind: 'history', place: 'revision', documentId: rootId(String(r.document_id)), ...(type ? { documentType: type } : {}), datasetId, label: 'An earlier version' })
  }
  for (const r of rows(app, `SELECT document_id, type, published, draft, release_versions FROM trash WHERE dataset_id = ?`, datasetId)) {
    const h: Holder = { kind: 'trash', place: 'trash', documentId: String(r.document_id), documentType: String(r.type), datasetId, label: 'A document in the Trash' }
    add(r.published, h); add(r.draft, h); add(r.release_versions, h)
  }
  const ds = app.admin.datasets(projectId).find((d) => d.id === datasetId)
  if (ds) {
    for (const r of rows(app, `SELECT document_id, doc_type, before FROM ai_run_writes WHERE project_id = ? AND dataset = ? AND before LIKE ?${ESC}`, projectId, ds.name, P)) {
      add(r.before, { kind: 'history', place: 'ai-run', documentId: String(r.document_id), ...(r.doc_type ? { documentType: String(r.doc_type) } : {}), datasetId, label: 'The undo of an AI run' })
    }
    for (const r of rows(app, `SELECT args FROM ai_run_approvals WHERE project_id = ? AND dataset = ? AND status = 'pending' AND args LIKE ?${ESC}`, projectId, ds.name, P)) add(r.args, { kind: 'waiting', place: 'approval', label: 'An AI change waiting for approval' })
    for (const r of rows(app, `SELECT actions FROM ai_proposals WHERE project_id = ? AND dataset = ? AND status = 'pending' AND actions LIKE ?${ESC}`, projectId, ds.name, P)) add(r.actions, { kind: 'waiting', place: 'proposal', label: 'An AI proposal' })
  }
  for (const r of rows(app, `SELECT args FROM agent_approvals WHERE project_id = ? AND status = 'pending' AND args LIKE ?${ESC}`, projectId, P)) add(r.args, { kind: 'waiting', place: 'approval', label: 'An agent change waiting for approval' })
  for (const r of rows(app, `SELECT settings FROM projects WHERE id = ?`, projectId)) add(r.settings, { kind: 'waiting', place: 'settings', label: 'Project settings' })
  for (const r of rows(app, `SELECT fields FROM project_profiles WHERE project_id = ? AND fields LIKE ?${ESC}`, projectId, P)) add(r.fields, { kind: 'waiting', place: 'profile', label: 'A member profile' })
  return out
}

/**
 * Is `needle` (an asset id or a content hash) named anywhere outside the live store of the project, or by any stored
 * document at all (the orphans scan's last check, made just before a delete)? Fresh from the database every time.
 */
export function heldAnywhere(app: App, projectId: string, needle: string): string | null {
  const L = like(needle)
  const datasets = app.admin.datasets(projectId).map((d) => d.id)
  const inSets = (col: string) => `${col} IN (${datasets.map(() => '?').join(',') || "''"})`
  const hit = (sql: string, ...args: unknown[]) => rows(app, sql, ...args).length > 0
  if (hit(`SELECT 1 AS x FROM documents WHERE ${inSets('dataset_id')} AND doc LIKE ?${ESC} LIMIT 1`, ...datasets, L)) return 'a document'
  if (hit(`SELECT 1 AS x FROM release_documents WHERE ${inSets('dataset_id')} AND doc LIKE ?${ESC} LIMIT 1`, ...datasets, L)) return 'a release version'
  if (hit(`SELECT 1 AS x FROM revisions WHERE ${inSets('dataset_id')} AND snapshot LIKE ?${ESC} LIMIT 1`, ...datasets, L)) return 'the history'
  if (hit(`SELECT 1 AS x FROM trash WHERE ${inSets('dataset_id')} AND (published LIKE ?${ESC} OR draft LIKE ?${ESC} OR release_versions LIKE ?${ESC}) LIMIT 1`, ...datasets, L, L, L)) return 'the Trash'
  if (hit(`SELECT 1 AS x FROM ai_run_writes WHERE project_id = ? AND before LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'an AI run'
  if (hit(`SELECT 1 AS x FROM ai_run_approvals WHERE project_id = ? AND status = 'pending' AND args LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'an approval'
  if (hit(`SELECT 1 AS x FROM agent_approvals WHERE project_id = ? AND status = 'pending' AND args LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'an approval'
  if (hit(`SELECT 1 AS x FROM ai_proposals WHERE project_id = ? AND status = 'pending' AND actions LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'an AI proposal'
  if (hit(`SELECT 1 AS x FROM projects WHERE id = ? AND settings LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'the project settings'
  if (hit(`SELECT 1 AS x FROM project_profiles WHERE project_id = ? AND fields LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'a member profile'
  if (hit(`SELECT 1 AS x FROM comment_attachments WHERE project_id = ? AND file LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'a comment attachment'
  return null
}
