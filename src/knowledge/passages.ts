// TES-763 (M1): passages and file text, a derived index (tables search_passages and search_files, migration 059).
// Never a second source of truth: everything here is cut again from the documents and files.
//
//   documents  a commit listener (every write, quiet ones included, after the commit) cuts the passages of the
//              document versions a write touched (./split.ts) and drops those of deleted versions. A write of more
//              than INLINE_WRITE documents only drops their passages: a read cuts them again. Every read compares the
//              stored revision with the document's, so a passage never shows text the document no longer has.
//   files      a new or changed file asset (PDF, DOCX, HTML, Markdown, text) is read in the background, one at a time
//              (./file-text.ts), and its text is stored as passages with their page; search_files records how it
//              went. Files uploaded before this existed are read when someone searches the dataset's file text.
//   reads      every read is with the caller's own access: a document or file the caller may not read (a private type,
//              a dataset outside its scope, a private asset) never gives a passage.
import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { Dataset, PreparedWrite, Project } from '../store/types.ts'
import { stmt, tx, runQueued } from '../store/sqlite/db.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { blobLocalPath } from '../media/media.ts'
import { privateBlobKey } from '../forms/signed.ts'
import { fold, words, snippet, type WordMatcher } from '../search/text.ts'
import { likeWord, LIKE_ESCAPE } from '../search/engine.ts'
import { documentTitle } from '../schema/title.ts'
import { splitDocument, splitPages, type Passage } from './split.ts'
import { extractFileText, fileTextKind, type FileTextStatus } from './file-text.ts'

export const FILE_TYPE = 'separe.fileAsset'
/** A write of more documents than this drops their passages; a read cuts them again. */
const INLINE_WRITE = 100
/** Files one search of the file text queues for reading (the rest on the next searches). */
const QUEUE_PER_SEARCH = 200
export const PASSAGE_LIMITS = {
  /** Words of a file text query. */
  words: 8,
  /** Passages one file text search returns at most. */
  hits: 50,
  /** Passages scanned per file text search. */
  scan: 2000,
} as const

export interface StoredPassage extends Passage { sourceId: string; rev: string }
export interface FileTextInfo { status: FileTextStatus | 'pending'; pages: number | null; chars: number; truncated: boolean; error: string | null; extractedAt: string | null }
export interface PassagesAnswer {
  id: string; type: string; title: string; dataset: string; version: 'draft' | 'published'
  /** The source's revision now (a file: its content hash). */
  rev: string
  /** The revision asked for (rev) is not the current one. */
  changed?: boolean
  /** TES-763 (M3): the key asked for is a block joined into the passage returned: cite that passage's key. */
  joinedKey?: string
  file?: FileTextInfo
  passages: { key: string; path: string; heading: string; lang: string; page: number | null; start: number; end: number; text: string; snippet?: string }[]
  total: number; page: number; pageSize: number; pages: number
}
export interface FileHit { id: string; title: string; mimeType: string; passage: { key: string; page: number | null; heading: string; snippet: string; text: string }; score: number }

type Row = Record<string, unknown>
const passageOf = (r: Row): StoredPassage => ({
  sourceId: String(r.source_id), rev: String(r.rev), seq: Number(r.seq), key: String(r.passage_key), lang: String(r.lang ?? ''), path: String(r.path),
  heading: String(r.heading ?? ''), page: r.page === null || r.page === undefined ? null : Number(r.page), start: Number(r.char_start), end: Number(r.char_end), text: String(r.text),
})
const baseOf = (id: string) => (id.startsWith('drafts.') ? id.slice(7) : id)
const revOf = (d: Doc) => String(d._rev ?? '')
const fileRev = (d: Doc) => String(d.sha1hash ?? d._rev ?? '')
/** The revision a passage of this source is cut from: a document's _rev, a file's content hash. */
export const currentRev = (d: Doc) => (d._type === FILE_TYPE ? fileRev(d) : revOf(d))
const isFile = (d: Doc | null | undefined): boolean => !!d && d._type === FILE_TYPE

const INSERT = 'INSERT INTO search_passages (dataset_id, source_id, seq, rev, passage_key, lang, path, heading, page, char_start, char_end, text, folded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'

export class PassageService {
  readonly app: App
  #queue: { project: Project; ds: Dataset; id: string }[] = []
  #queued = new Set<string>()
  #running: Promise<void> | null = null
  constructor(app: App) { this.app = app }
  #db() { return this.app.admin.db as DatabaseSync }
  /** A transaction of its own, or the caller's when one is open. */
  #tx(fn: () => void) { if (this.#db().isTransaction) fn(); else tx(this.#db(), fn) }

  // ------------------------------------------------------------------------------------------------ store

  #rows(dsId: string, sourceId: string): StoredPassage[] {
    return (stmt(this.#db(), 'SELECT * FROM search_passages WHERE dataset_id = ? AND source_id = ? ORDER BY seq').all(dsId, sourceId) as Row[]).map(passageOf)
  }
  #write(dsId: string, items: { sourceId: string; rev: string; passages: Passage[] }[], drop: string[] = []) {
    const run = () => {
      const q: [string, unknown[]][] = []
      for (const id of [...drop, ...items.map((i) => i.sourceId)]) q.push(['DELETE FROM search_passages WHERE dataset_id = ? AND source_id = ?', [dsId, id]])
      for (const it of items) for (const p of it.passages) q.push([INSERT, [dsId, it.sourceId, p.seq, it.rev, p.key, p.lang, p.path, p.heading, p.page, p.start, p.end, p.text, fold(p.text)]])
      runQueued(this.#db(), q)
    }
    this.#tx(run)
  }

  /**
   * The passages of a stored document version, cut again when the stored ones are of another revision. A file asset's
   * passages are its text (empty until it is read).
   */
  ensure(project: Project, ds: Dataset, doc: Doc): StoredPassage[] {
    const rows = this.#rows(ds.id, doc._id)
    if (isFile(doc)) return rows
    const rev = revOf(doc)
    if (rows.length && rows.every((r) => r.rev === rev)) return rows
    const cut = splitDocument(this.app.schemas.get(project.id), project.settings.i18n.languages.map((l) => l.id), doc) ?? []
    try { this.#write(ds.id, [{ sourceId: doc._id, rev, passages: cut }]) } catch (e) { console.error(`[separe] passages: storing ${doc._id} failed`, e) }
    return cut.map((p) => ({ ...p, sourceId: doc._id, rev }))
  }

  /** The commit listener: passages of the versions the write touched; new files are queued for reading. */
  onCommit(ctx: Ctx, w: PreparedWrite) {
    const schema = this.app.schemas.get(ctx.project.id)
    const languages = ctx.project.settings.i18n.languages.map((l) => l.id)
    const upserts = w.upserts.filter((d) => !isFile(d))
    const drop = [...w.deletes]
    const changedFiles = w.upserts.filter((f) => isFile(f) && (!w.previous?.get(f._id) || fileRev(w.previous.get(f._id)!) !== fileRev(f)))
    drop.push(...changedFiles.map((f) => f._id))
    const goneFiles = [...w.deletes, ...changedFiles.map((f) => f._id)]
    const many = upserts.length > INLINE_WRITE
    // TES-854: a version without passages is written only over a stored one (whose passages it removes): a new document
    // without text has nothing stored, and its write no transaction of its own.
    const items = many ? [] : upserts.map((d) => ({ sourceId: d._id, rev: revOf(d), passages: splitDocument(schema, languages, d) ?? [] }))
      .filter((it) => it.passages.length || w.previous?.get(it.sourceId))
    if (many) drop.push(...upserts.map((d) => d._id))
    if (items.length || drop.length) {
      this.#tx(() => {
        this.#write(ctx.ds.id, items, drop)
        runQueued(this.#db(), goneFiles.map((id) => ['DELETE FROM search_files WHERE dataset_id = ? AND asset_id = ?', [ctx.ds.id, id]]))
      })
    }
    for (const f of changedFiles) this.enqueue(ctx.project, ctx.ds, f._id)
  }

  /** Forget a dataset's passages and file text (the dataset is dropped; the foreign keys do it on most paths). */
  forget(ds: Dataset) {
    this.#tx(() => runQueued(this.#db(), [['DELETE FROM search_passages WHERE dataset_id = ?', [ds.id]], ['DELETE FROM search_files WHERE dataset_id = ?', [ds.id]]]))
  }

  // ------------------------------------------------------------------------------------------------ reads

  /**
   * The stored version a caller reads: published (the published version) or drafts (the draft when there is one), and
   * only when the caller may read it; 404 not_found otherwise (an id the caller may not read looks like a missing one).
   */
  source(ctx: Ctx, id: string, perspective: 'drafts' | 'published' = 'drafts'): Doc {
    const base = baseOf(String(id ?? ''))
    const raw = this.app.store.load(ctx.ds)
    const doc = perspective === 'published' ? raw.get(base) : (raw.get(`drafts.${base}`) ?? raw.get(base))
    if (!doc || !this.app.content.canRead(ctx, doc, perspective)) {
      throw new SepareError(404, 'not_found', `No document or file ${base} in dataset ${ctx.ds.name}`, { hint: 'Check the id and the dataset; search_documents finds documents, search_documents { knowledge: true } passages and files' })
    }
    return doc
  }

  /** The passages of a document or file the caller may read, with the version they were cut from. */
  of(ctx: Ctx, id: string, perspective: 'drafts' | 'published' = 'drafts'): { doc: Doc; passages: StoredPassage[]; file: FileTextInfo | null } {
    const doc = this.source(ctx, id, perspective)
    const passages = this.ensure(ctx.project, ctx.ds, doc)
    if (!isFile(doc)) return { doc, passages, file: null }
    const info = this.fileInfo(ctx.ds, doc)
    if (info.status === 'pending') this.enqueue(ctx.project, ctx.ds, doc._id)
    return { doc, passages, file: info }
  }

  /**
   * TES-763 (M3): the key of the passage that holds `key`: itself when a passage starts with it, else the passage a
   * later block (`body#<block key>`) was joined into; null when the document has no such block (any more).
   */
  keyFor(project: Project, doc: Doc, stored: StoredPassage[], key: string): string | null {
    if (stored.some((p) => p.key === key)) return key
    if (isFile(doc)) return null
    const cut = splitDocument(this.app.schemas.get(project.id), project.settings.i18n.languages.map((l) => l.id), doc) ?? []
    return cut.find((p) => p.joined?.includes(key))?.key ?? null
  }

  /** The best passage of a document for a word matcher (a search hit's highlights): the one with the most matching words. */
  best(passages: StoredPassage[], matches: WordMatcher, lang?: string): { passage: StoredPassage; snippet: string } | null {
    let top: { passage: StoredPassage; snippet: string; marks: number } | null = null
    for (const p of passages) {
      if (lang && p.lang && p.lang !== lang) continue
      const s = snippet(p.text, matches, 240)
      if (!s) continue
      const marks = s.match(/<mark>/g)?.length ?? 0
      if (!top || marks > top.marks) top = { passage: p, snippet: s, marks }
    }
    return top ? { passage: top.passage, snippet: top.snippet } : null
  }

  /**
   * The passages of a document or file, for agents and citations: all of them paged, one by its key (a citation), a
   * file's page, or those holding every word of q. `rev`: the revision a citation names; `changed` says the source moved
   * on since (the passage's text is the current one, when its key still exists).
   */
  read(ctx: Ctx, id: string, o: { perspective?: 'drafts' | 'published'; key?: string; filePage?: number; q?: string; rev?: string; page?: number; pageSize?: number } = {}): PassagesAnswer {
    const { doc, passages: all, file } = this.of(ctx, id, o.perspective ?? 'drafts')
    let list = all
    let joinedKey: string | undefined
    if (o.key) {
      // TES-763 (M3): a later block joined into an earlier passage is cited by the passage that holds it.
      const key = this.keyFor(ctx.project, doc, all, o.key)
      if (key && key !== o.key) joinedKey = o.key
      list = key ? all.filter((p) => p.key === key) : []
      if (!list.length) {
        throw new SepareError(404, 'passage_not_found', `${baseOf(doc._id)} has no passage ${o.key}${o.rev && o.rev !== currentRev(doc) ? ' any more: it changed since that revision' : ''}`, {
          details: { id: baseOf(doc._id), key: o.key, rev: currentRev(doc) },
          hint: 'Read the passages without key (get_passages { id }) and cite the one that holds the text now',
        })
      }
    }
    if (o.filePage !== undefined) list = list.filter((p) => p.page === o.filePage)
    const tokens = o.q ? [...new Set(words(o.q))].filter((w) => w.length >= 2).slice(0, PASSAGE_LIMITS.words) : []
    const last = tokens[tokens.length - 1]
    const matches: WordMatcher = (w) => tokens.some((t) => (t === last ? w.startsWith(t) : w === t || (t.length >= 4 && w.startsWith(t))))
    if (tokens.length) list = list.filter((p) => { const ws = words(p.text); return tokens.every((t) => ws.some((w) => (t === last ? w.startsWith(t) : w === t || (t.length >= 4 && w.startsWith(t))))) })
    const pageSize = Math.min(Math.max(1, o.pageSize ?? 20), PASSAGE_LIMITS.hits), page = Math.max(1, o.page ?? 1), offset = (page - 1) * pageSize
    const t = this.app.schemas.get(ctx.project.id).get(doc._type)
    return {
      id: baseOf(doc._id), type: doc._type, title: isFile(doc) ? String(doc.title || doc.originalFilename || baseOf(doc._id)) : (documentTitle(t, doc) || baseOf(doc._id)),
      dataset: ctx.ds.name, version: doc._id.startsWith('drafts.') ? 'draft' : 'published', rev: currentRev(doc), ...(o.rev ? { changed: o.rev !== currentRev(doc) } : {}), ...(joinedKey ? { joinedKey } : {}),
      ...(file ? { file } : {}),
      passages: list.slice(offset, offset + pageSize).map((p) => ({ key: p.key, path: p.path, heading: p.heading, lang: p.lang, page: p.page, start: p.start, end: p.end, text: p.text, ...(tokens.length ? { snippet: snippet(p.text, matches, 240) ?? undefined } : {}) })),
      total: list.length, page, pageSize, pages: Math.max(1, Math.ceil(list.length / pageSize)),
    }
  }

  // ------------------------------------------------------------------------------------------------ files

  fileInfo(ds: Dataset, doc: Doc): FileTextInfo {
    if (!fileTextKind(String(doc.mimeType ?? ''), String(doc.extension ?? ''))) return { status: 'unsupported', pages: null, chars: 0, truncated: false, error: null, extractedAt: null }
    const r = stmt(this.#db(), 'SELECT * FROM search_files WHERE dataset_id = ? AND asset_id = ?').get(ds.id, doc._id) as Row | undefined
    if (!r || String(r.sha1) !== fileRev(doc)) return { status: 'pending', pages: null, chars: 0, truncated: false, error: null, extractedAt: null }
    return { status: String(r.status) as FileTextStatus, pages: r.pages === null || r.pages === undefined ? null : Number(r.pages), chars: Number(r.chars ?? 0), truncated: Number(r.truncated) === 1, error: (r.error as string | null) ?? null, extractedAt: String(r.extracted_at) }
  }

  /** Queue a file asset for reading (in the background, one file at a time). */
  enqueue(project: Project, ds: Dataset, id: string) {
    const key = `${ds.id}\u0000${id}`
    if (this.#queued.has(key)) return
    this.#queued.add(key)
    this.#queue.push({ project, ds, id })
    if (!this.#running) this.#running = this.#drain().finally(() => { this.#running = null })
  }

  /** Resolves when no file waits to be read (tests, the CLI). */
  async idle(): Promise<void> { while (this.#running) await this.#running }

  async #drain() {
    await new Promise((r) => setImmediate(r))
    while (this.#queue.length) {
      const job = this.#queue.shift()!
      this.#queued.delete(`${job.ds.id}\u0000${job.id}`)
      try { await this.readFile(job.project, job.ds, job.id) } catch (e) { console.error(`[separe] file text: reading ${job.id} failed`, e) }
      await new Promise((r) => setImmediate(r))
    }
  }

  /** Read one file's text now and store it (its passages and its search_files row). */
  async readFile(project: Project, ds: Dataset, id: string): Promise<FileTextInfo | null> {
    const doc = this.app.store.load(ds).get(id)
    if (!doc || !isFile(doc)) return null
    const kind = fileTextKind(String(doc.mimeType ?? ''), String(doc.extension ?? ''))
    if (!kind) return this.fileInfo(ds, doc)
    const bytes = await this.#bytes(project, doc)
    const t = bytes ? extractFileText(bytes, String(doc.mimeType ?? ''), String(doc.extension ?? '')) : { status: 'failed' as const, pages: [], truncated: false, error: 'The file is no longer stored' }
    // The asset may have changed or gone while its file was read.
    const now = this.app.store.load(ds).get(id)
    if (!now || !isFile(now) || fileRev(now) !== fileRev(doc)) return null
    const passages = t.status === 'ok' ? splitPages(t.pages) : []
    const chars = t.pages.reduce((n, p) => n + p.length, 0)
    this.#tx(() => {
      this.#write(ds.id, [{ sourceId: id, rev: fileRev(doc), passages }])
      runQueued(this.#db(), [
        ['DELETE FROM search_files WHERE dataset_id = ? AND asset_id = ?', [ds.id, id]],
        ['INSERT INTO search_files (dataset_id, asset_id, sha1, status, pages, chars, truncated, error, extracted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [ds.id, id, fileRev(doc), t.status, t.status === 'ok' ? t.pages.length : null, chars, t.truncated ? 1 : 0, t.error ?? null, nowIso()]],
      ])
    })
    return this.fileInfo(ds, doc)
  }

  async #bytes(project: Project, doc: Doc): Promise<Uint8Array | null> {
    const path = typeof doc.path === 'string' ? doc.path : ''
    if (!path) return null
    const local = path.startsWith('private/')
      ? await blobLocalPath(this.app.privateBlobs, privateBlobKey(project.id, path.slice('private/'.length)))
      : await blobLocalPath(this.app.blobs, this.app.blobKey(project.id, path))
    return local ? readFileSync(local) : null
  }

  /**
   * Search the text of the dataset's files the caller may read: every word must appear in a passage (the last one as
   * a prefix). Exact words, not similarity. Files not read yet are queued, and `pending` counts them.
   */
  searchFiles(ctx: Ctx, q: string, o: { limit?: number } = {}): { hits: FileHit[]; pending: number } {
    const tokens = [...new Set(words(String(q ?? '')))].filter((w) => w.length >= 2).slice(0, PASSAGE_LIMITS.words)
    const limit = Math.min(Math.max(1, Math.floor(o.limit ?? 10)), PASSAGE_LIMITS.hits)
    const raw = this.app.store.load(ctx.ds)
    let pending = 0
    for (const d of raw.values()) {
      if (!isFile(d) || !fileTextKind(String(d.mimeType ?? ''), String(d.extension ?? ''))) continue
      if (this.fileInfo(ctx.ds, d).status !== 'pending') continue
      if (!this.app.content.canRead(ctx, d)) continue
      pending++
      if (pending <= QUEUE_PER_SEARCH) this.enqueue(ctx.project, ctx.ds, d._id)
    }
    if (!tokens.length) return { hits: [], pending }
    const where = tokens.map(() => `p.folded LIKE ? ${LIKE_ESCAPE}`).join(' AND ')
    const rows = stmt(this.#db(), `SELECT p.* FROM search_passages p JOIN search_files f ON f.dataset_id = p.dataset_id AND f.asset_id = p.source_id AND f.sha1 = p.rev
      WHERE p.dataset_id = ? AND ${where} ORDER BY p.source_id, p.seq LIMIT ${PASSAGE_LIMITS.scan}`).all(ctx.ds.id, ...tokens.map(likeWord)) as Row[]
    const last = tokens[tokens.length - 1]
    const matches: WordMatcher = (w) => tokens.some((t) => (t === last ? w.startsWith(t) : w === t || (t.length >= 4 && w.startsWith(t))))
    const readable = new Map<string, Doc | null>()
    const hits: FileHit[] = []
    const perFile = new Map<string, number>()
    for (const r of rows) {
      const p = passageOf(r)
      if (!readable.has(p.sourceId)) { const d = raw.get(p.sourceId); readable.set(p.sourceId, d && isFile(d) && this.app.content.canRead(ctx, d) ? d : null) }
      const doc = readable.get(p.sourceId)
      if (!doc) continue
      const s = snippet(p.text, matches, 240)
      if (!s) continue
      const found = new Set(words(p.text).filter((w) => matches(w)))
      if (!tokens.every((t) => [...found].some((w) => (t === last ? w.startsWith(t) : w === t || w.startsWith(t))))) continue
      const score = (s.match(/<mark>/g)?.length ?? 0) + found.size
      hits.push({ id: doc._id, title: String(doc.title || doc.originalFilename || doc._id), mimeType: String(doc.mimeType ?? ''), score,
        passage: { key: p.key, page: p.page, heading: p.heading, snippet: s, text: p.text } })
      perFile.set(doc._id, (perFile.get(doc._id) ?? 0) + 1)
    }
    // The best passages first, at most three per file.
    hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    const seen = new Map<string, number>()
    const out = hits.filter((h) => { const n = (seen.get(h.id) ?? 0) + 1; seen.set(h.id, n); return n <= 3 }).slice(0, limit)
    return { hits: out, pending }
  }
}

const services = new WeakMap<App, PassageService>()
export function passages(app: App): PassageService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new PassageService(app)))
  return s
}

/** Wire passages to the app (App constructor): the commit listener and dropped datasets. */
export function installPassages(app: App) {
  const svc = passages(app)
  app.content.listen({ name: 'passages', drafts: true, quiet: true, inTransaction: false, run: (ctx, w) => svc.onCommit(ctx, w) })
  const drop = app.store.dropDataset.bind(app.store)
  app.store.dropDataset = (ds) => { drop(ds); try { svc.forget(ds) } catch (e) { console.error('[separe] passages cleanup failed', e) } }
}
