// TES-587 (security review D2, D4): every place outside the live document store that can still name a stored file.
// A private asset that no live document uses may still be needed: a release version waiting to publish, the history of
// a document (a revision restore brings the reference back), the Trash, an AI run's undo, a change waiting for approval
// or an AI proposal, the project settings and member profiles. Attachments and the orphans scan both ask here, so a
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
import type { Dataset } from '../store/types.ts'
import { inJson, stmt } from '../store/sqlite/db.ts'
import { baseOf } from '../lib/names.ts'
import { isObj } from '../lib/json.ts'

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

/**
 * What a stored JSON text holds: the private file ids it references (`_ref` values only, never an id written as text)
 * and the type of the document itself. The first `_type` of the text is often that of a file field: keys keep the order
 * they were written in.
 */
function readStored(text: string): { ids: Set<string>; type?: string } {
  const out = new Set<string>()
  let v: unknown
  try { v = JSON.parse(text) } catch { return { ids: out } }
  const walk = (x: unknown, depth: number) => {
    if (depth > 40 || x === null || typeof x !== 'object') return
    if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return }
    const o = x as Record<string, unknown>
    if (typeof o._ref === 'string' && o._ref.startsWith('private-')) out.add(o._ref)
    for (const k in o) if (k !== '_ref') walk(o[k], depth + 1)
  }
  walk(v, 0)
  return { ids: out, ...(isObj(v) && typeof v._type === 'string' ? { type: v._type } : {}) }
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
    hold(DOCS.has(h.place) ? readStored(text).ids : new Set(text.match(PRIVATE_ASSET_ID) ?? []), h)
  }
  const hold = (ids: Iterable<string>, h: Holder) => {
    for (const id of ids) {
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
    // A revision stores no type of its own. Its text is read for the references anyway, so the type comes from the same
    // read: a json_extract in the statement would parse every snapshot once more, and be written once per engine.
    const { ids, type } = readStored(String(r.snapshot))
    hold(ids, { kind: 'history', place: 'revision', documentId: rootId(String(r.document_id)), ...(type ? { documentType: type } : {}), datasetId, label: 'An earlier version' })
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
 * Which of these private assets a document of one of `types` holds outside the live store: what privateAssetHolders
 * answers about these types, without reading every revision of the dataset. The history is read by document: those of
 * these types now, those no longer live, and those that may have been of another type: deleted once and made again, or
 * replaced by a restore, a promotion or an import (every other write refuses to change a type). Which documents have a
 * history at all comes from an index.
 */
export function assetsHeldByTypes(app: App, projectId: string, ds: Dataset, types: ReadonlySet<string>, ids: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  if (!ids.size || !types.size) return out
  const add = (text: unknown, of?: ReadonlySet<string>) => {
    if (typeof text !== 'string' || !text.includes('private-')) return
    const stored = readStored(text)
    if (!of || of.has(stored.type ?? '')) for (const id of stored.ids) if (ids.has(id)) out.add(id)
  }
  const db = app.admin.db, T = JSON.stringify([...types]), P = like('private-')
  for (const r of rows(app, `SELECT published, draft, release_versions FROM trash WHERE dataset_id = ? AND ${inJson(db, 'type')}`, ds.id, T)) { add(r.published); add(r.draft); add(r.release_versions) }
  for (const r of rows(app, `SELECT doc FROM release_documents WHERE dataset_id = ? AND ${inJson(db, 'doc_type')} AND doc LIKE ?${ESC}`, ds.id, T, P)) add(r.doc)
  for (const r of rows(app, `SELECT before FROM ai_run_writes WHERE project_id = ? AND dataset = ? AND ${inJson(db, 'doc_type')} AND before LIKE ?${ESC}`, projectId, ds.name, T, P)) add(r.before)
  if (out.size === ids.size) return out
  const raw = app.store.load(ds)
  const changed = new Set(rows(app, `SELECT DISTINCT document_id FROM revisions WHERE dataset_id = ? AND ((snapshot IS NULL AND kind NOT IN ('publish', 'unpublish')) OR kind IN ('restore', 'promote', 'import'))`, ds.id).map((r) => baseOf(String(r.document_id))))
  const read: string[] = []
  for (const r of rows(app, 'SELECT DISTINCT document_id FROM revisions WHERE dataset_id = ?', ds.id)) {
    const id = String(r.document_id), base = baseOf(id), live = raw.get(base) ?? raw.get(`drafts.${base}`)
    if (!live || types.has(live._type) || changed.has(base)) read.push(id)
  }
  for (let i = 0; i < read.length && out.size < ids.size; i += 500) {
    for (const r of rows(app, `SELECT snapshot FROM revisions WHERE dataset_id = ? AND ${inJson(db, 'document_id')} AND snapshot LIKE ?${ESC}`, ds.id, JSON.stringify(read.slice(i, i + 500)), P)) {
      add(r.snapshot, types)
    }
  }
  return out
}

/**
 * Is `needle` (an asset id or a content hash) named anywhere outside the live store of the project, or by any stored
 * document at all (the orphans scan's last check, made just before a delete)? Fresh from the database every time.
 */
export function heldAnywhere(app: App, projectId: string, needle: string, o: { stored?: boolean } = {}): string | null {
  const L = like(needle)
  const hit = (sql: string, ...args: unknown[]) => rows(app, sql, ...args).length > 0
  if (o.stored !== false) {
    const datasets = app.admin.datasets(projectId).map((d) => d.id)
    const inSets = (col: string) => `${col} IN (${datasets.map(() => '?').join(',') || "''"})`
    if (hit(`SELECT 1 AS x FROM documents WHERE ${inSets('dataset_id')} AND doc LIKE ?${ESC} LIMIT 1`, ...datasets, L)) return 'a document'
    if (hit(`SELECT 1 AS x FROM release_documents WHERE ${inSets('dataset_id')} AND doc LIKE ?${ESC} LIMIT 1`, ...datasets, L)) return 'a release version'
    if (hit(`SELECT 1 AS x FROM revisions WHERE ${inSets('dataset_id')} AND snapshot LIKE ?${ESC} LIMIT 1`, ...datasets, L)) return 'the history'
    if (hit(`SELECT 1 AS x FROM trash WHERE ${inSets('dataset_id')} AND (published LIKE ?${ESC} OR draft LIKE ?${ESC} OR release_versions LIKE ?${ESC}) LIMIT 1`, ...datasets, L, L, L)) return 'the Trash'
    if (hit(`SELECT 1 AS x FROM ai_run_writes WHERE project_id = ? AND before LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'an AI run'
  }
  if (hit(`SELECT 1 AS x FROM ai_run_approvals WHERE project_id = ? AND status = 'pending' AND args LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'an approval'
  if (hit(`SELECT 1 AS x FROM agent_approvals WHERE project_id = ? AND status = 'pending' AND args LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'an approval'
  if (hit(`SELECT 1 AS x FROM ai_proposals WHERE project_id = ? AND status = 'pending' AND actions LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'an AI proposal'
  if (hit(`SELECT 1 AS x FROM projects WHERE id = ? AND settings LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'the project settings'
  if (hit(`SELECT 1 AS x FROM project_profiles WHERE project_id = ? AND fields LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'a member profile'
  if (hit(`SELECT 1 AS x FROM comment_attachments WHERE project_id = ? AND file LIKE ?${ESC} LIMIT 1`, projectId, L)) return 'a comment attachment'
  return null
}

const HASH = 40
/** 1 for the character codes of hex digits, in both cases. */
const HEX = new Uint8Array(128)
for (const c of '0123456789abcdefABCDEF') HEX[c.charCodeAt(0)] = 1
const isHex = (code: number) => code < 128 && HEX[code] === 1

/**
 * Where a text has 40 or more hex digits in a row ([from, to)). A run that long covers one of any 40 positions in a
 * row, so only every 40th is looked at first: several times faster than a regular expression, which counts over a long history.
 */
function hexRuns(text: string): [from: number, to: number][] {
  const out: [number, number][] = []
  for (let i = HASH - 1; i < text.length; i += HASH) {
    if (!isHex(text.charCodeAt(i))) continue
    let from = i, to = i + 1
    while (from > 0 && isHex(text.charCodeAt(from - 1))) from--
    while (to < text.length && isHex(text.charCodeAt(to))) to++
    if (to - from >= HASH) out.push([from, to])
    i = to // no hex digit there: the next run starts after it
  }
  return out
}
/** Let other requests run. */
export const nextTurn = () => new Promise<void>((done) => { setImmediate(done) })
/** Characters of stored text one page of holdersOfHashes reads before other requests run. */
const PAGE_CHARS = 1_000_000

/**
 * heldAnywhere for many content hashes (40 hex characters) at once: where each is named, the first place in the same
 * order; a hash that is named nowhere is left out. Each table is read once, whatever the number of hashes, a page at a
 * time with a turn of the event loop between the pages, so what is written meanwhile may be missed: a report uses it,
 * never the check right before a delete.
 */
export async function holdersOfHashes(app: App, projectId: string, hashes: Iterable<string>): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  const open = new Set(hashes)
  const search = (text: unknown, place: string) => {
    if (typeof text !== 'string') return
    // A hash inside a longer run of hex digits is named too, and LIKE ignores the case of letters.
    for (const [from, to] of hexRuns(text)) {
      for (let i = from; i + HASH <= to; i++) {
        const h = text.slice(i, i + HASH).toLowerCase()
        if (open.delete(h)) found.set(h, place)
      }
    }
  }
  /** One table in the order of `keys` (a unique key with an index): `sql` ends with its WHERE conditions. */
  const read = async (place: string, sql: string, args: unknown[], keys: string[], cols: string[]) => {
    const order = keys.join(', '), after = ` AND (${order}) > (${keys.map(() => '?').join(', ')})`
    let last: unknown[] | null = null
    let size = 50
    while (open.size) {
      const page: Row[] = rows(app, `${sql}${last ? after : ''} ORDER BY ${order} LIMIT ?`, ...args, ...(last ?? []), size)
      let chars = 0
      for (const r of page) for (const c of cols) { if (typeof r[c] === 'string') chars += r[c].length; search(r[c], place) }
      await nextTurn()
      if (page.length < size) return
      last = keys.map((k) => page[page.length - 1][k])
      // The next page by the size of this one's rows: small rows many at a time, large ones few.
      size = Math.min(1000, Math.max(1, Math.floor(PAGE_CHARS / Math.max(1, chars / page.length))))
    }
  }
  const datasets = app.admin.datasets(projectId).map((d) => d.id)
  const each = async (place: string, sql: string, keys: string[], cols: string[]) => { for (const d of datasets) await read(place, sql, [d], keys, cols) }
  await each('a document', 'SELECT id, doc FROM documents WHERE dataset_id = ?', ['id'], ['doc'])
  await each('a release version', 'SELECT release_id, document_id, doc FROM release_documents WHERE dataset_id = ?', ['release_id', 'document_id'], ['doc'])
  await each('the history', 'SELECT document_id, rev, snapshot FROM revisions WHERE dataset_id = ?', ['document_id', 'rev'], ['snapshot'])
  await each('the Trash', 'SELECT document_id, published, draft, release_versions FROM trash WHERE dataset_id = ?', ['document_id'], ['published', 'draft', 'release_versions'])
  await read('an AI run', 'SELECT run_id, dataset, document_id, before FROM ai_run_writes WHERE project_id = ?', [projectId], ['run_id', 'dataset', 'document_id'], ['before'])
  // The places without a history of their own are small: heldAnywhere's own statements name the place.
  for (const h of [...open]) {
    const where = heldAnywhere(app, projectId, h, { stored: false })
    if (where) { open.delete(h); found.set(h, where) }
    await nextTurn()
  }
  return found
}
