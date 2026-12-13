// TES-482 (N4): import a Notion export (Settings › Export, Markdown & CSV, as a .zip) into one dataset.
//
//   pages      → documents of a Notion-style page type with a page tree (default `notionPage`, created when missing),
//                the hierarchy kept (`parent`), the order of the export, the icon from the title's emoji
//   databases  → one Notion-style document type each (`notion<Title>`), its CSV columns as properties: select,
//                multi-select, date, checkbox, number, URL, email, person (a project member, else text), relation (a
//                reference, or an array of them), text; the rows with the body of their row pages
//   links      → between imported pages, mentions and links to documents; a database link becomes a linked view
//   files      → images and files next to the pages, uploaded to the media library (deduplicated by content)
//
// Safety: a dry run first (the default over MCP) with the mapping report (types to create and their fields, counts,
// what falls back and why); the archive is read in memory with zip-slip, symlink and zip-bomb checks (./zip.ts) and
// size limits; Markdown and CSV are untrusted text (HTML tags removed, links filtered after parsing, nothing executed).
// Ids are `notion-<32 hex id>` (rows without a page: a hash of the database and the row's title), so importing the
// same export again finds the same documents. Review (N4): a document is compared with its last imported revision
// (revision kind `import`): unchanged in Notion → left alone (edits made in Separe stay); changed in Notion and not
// edited in Separe → updated; changed on both sides → a conflict, skipped unless `overwrite`. Every check (permissions,
// conflicts, limits) runs before the schema is saved or a file is uploaded. Writes go through ContentService as drafts
// (kind `import`: they notify nobody; publish: true publishes them), in transactions of at most 500 documents; the
// import yields to the event loop between pages and stops after IMPORT_SECONDS.
// Routes: POST /p/:pid/v1/import/:dataset/notion; MCP import_notion; CLI `separe dataset import <notion.zip>`.
import { createHash } from 'node:crypto'
import type { App } from '../../server/context.ts'
import type { Ctx, Mutation } from '../../content/service.ts'
import type { Doc } from '../../query/index.ts'
import type { FieldDef, MemberDef, TypeDef } from '../../schema/types.ts'
import { can, assertCan } from '../../auth/permissions.ts'
import { SepareError, forbidden } from '../../lib/errors.ts'
import { parseCsv } from '../../lib/csv.ts'
import { stableStringify } from '../../lib/json.ts'
import { readZip, type ZipEntry } from './zip.ts'
import { notionToBlocks, stripHtml, type ConvertCtx } from './markdown.ts'

export type ColumnKind = 'string' | 'text' | 'number' | 'boolean' | 'date' | 'datetime' | 'url' | 'email' | 'select' | 'multiSelect' | 'person' | 'relation' | 'skip' | 'formula' | 'rollup'
export const COLUMN_KINDS: ColumnKind[] = ['string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email', 'select', 'multiSelect', 'person', 'relation', 'skip', 'formula', 'rollup']

export interface NotionImportOptions {
  dryRun?: boolean
  /** The type of the wiki pages: an existing tree type with a rich-text body, or the name of the type to create (default notionPage). */
  pageType?: string
  /** Publish the imported documents (needs content:publish). Default: drafts. */
  publish?: boolean
  /** Per database (title or Notion id) and column: the kind to use instead of the guessed one, or "skip". */
  columns?: Record<string, Record<string, ColumnKind>>
  /** Review: replace documents edited in Separe since the last import when Notion changed them too (default: skip them as conflicts). */
  overwrite?: boolean
}

export const NOTION_LIMITS = { documents: 2000, files: 1000, markdownBytes: 2 * 1048576, csvBytes: 20 * 1048576, csvRows: 10_000, columns: 500 } as const
/** Review: one import's wall-clock budget, in seconds (it yields to the event loop between pages, so it never blocks the server). */
export const IMPORT_SECONDS = 300
const yieldNow = () => new Promise<void>((r) => setImmediate(r))
const BATCH = 500

const HEX = /(?<![0-9a-f])([0-9a-f]{32})(?![0-9a-f])/
/** Notion ids in a text (a CSV relation cell, a link): 32 hex digits on their own, after URL decoding ("%20<id>"). */
const idsIn = (s: string) => [...decode(s).matchAll(/(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/g)].map((m) => m[0])
const ID_AT_END = /^(.*?)\s+([0-9a-f]{32})(?:_all)?$/
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|heic|bmp|tiff?)$/i
const RESERVED = new Set(['title', 'body', 'parent', 'order', 'icon', 'cover', 'slug'])
const PERSON_COLUMN = /^(assignees?|owners?|person|people|created by|last edited by|assigned to|authors?|reviewers?|responsible|lead|members?|attendees?)$/i

// ------------------------------------------------------------------------------------------------ the export

interface NPage { id: string; title: string; icon?: string; path: string; dir: string; parent: string | null; db: string | null; md: string }
interface NDb { id: string; title: string; path: string; dir: string; parent: string | null; header: string[]; rows: string[][] }
interface Export { pages: Map<string, NPage>; dbs: Map<string, NDb>; files: Map<string, ZipEntry>; byPath: Map<string, string>; skipped: { path: string; reason: string }[] }

const baseName = (p: string) => p.split('/').pop()!
const dirName = (p: string) => p.split('/').slice(0, -1).join('/')
const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 32)
/** "Name 1a2b…" → { name, id } (the id of a page, database or their folder). */
function split(stem: string, path: string): { name: string; id: string } {
  const m = ID_AT_END.exec(stem)
  return m ? { name: m[1].trim(), id: m[2] } : { name: stem.trim(), id: sha(`path:${path}`) }
}
/** The Notion id of the page or database whose folder holds `dir`, or null at the top. */
function parentIdOf(dir: string, known: Set<string>): string | null {
  const parts = dir.split('/').filter(Boolean)
  for (let i = parts.length - 1; i >= 0; i--) {
    const m = ID_AT_END.exec(parts[i])
    if (m && known.has(m[2])) return m[2]
  }
  return null
}

async function readExport(entries: ZipEntry[], deadline: () => void): Promise<Export> {
  const ex: Export = { pages: new Map(), dbs: new Map(), files: new Map(), byPath: new Map(), skipped: [] }
  const decoder = new TextDecoder('utf-8', { fatal: false })
  const csvs: ZipEntry[] = []
  // Review: the limits that the file list alone decides come before anything is inflated.
  const pageCount = entries.filter((e) => /\.md$/i.test(e.path)).length
  if (pageCount > NOTION_LIMITS.documents) throw new SepareError(413, 'too_large', `The export has ${pageCount} pages; one import takes at most ${NOTION_LIMITS.documents}`, { hint: 'Export one top-level page (with its subpages) at a time and import each' })
  let n = 0
  for (const e of entries) {
    if (++n % 25 === 0) { await yieldNow(); deadline() }
    if (/\.md$/i.test(e.path)) {
      if (e.size > NOTION_LIMITS.markdownBytes) { ex.skipped.push({ path: e.path, reason: 'page_too_large' }); continue }
      const { name, id } = split(baseName(e.path).replace(/\.md$/i, ''), e.path)
      const text = decoder.decode(e.data()).replace(/^﻿/, '')
      const lines = text.replace(/\r\n?/g, '\n').split('\n')
      let title = name, start = 0
      const h1 = /^#\s+(.+)$/.exec(lines[0] ?? '')
      if (h1) { title = stripHtml(h1[1]).trim(); start = 1 }
      // Property lines of a database row page, right after the title ("Key: value"): left out of the text.
      let i = start
      while (i < lines.length && !lines[i].trim()) i++
      const propStart = i
      let props = 0
      while (i < lines.length && lines[i].length < 2000 && /^[^\s:#>*\-|`<][^:]{0,60}:\s/.test(lines[i])) { props++; i++ }
      const md = props && (i >= lines.length || !lines[i].trim()) ? lines.slice(i).join('\n') : lines.slice(propStart).join('\n')
      const icon = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s+(.+)$/u.exec(title)
      ex.pages.set(id, { id, title: icon ? icon[2] : title, ...(icon ? { icon: icon[1] } : {}), path: e.path, dir: `${dirName(e.path) ? `${dirName(e.path)}/` : ''}${baseName(e.path).replace(/\.md$/i, '')}`, parent: null, db: null, md })
      ex.byPath.set(e.path, id)
      continue
    }
    if (/\.csv$/i.test(e.path)) { csvs.push(e); continue }
    ex.files.set(e.path, e)
  }
  // Databases: prefer "Name <id>_all.csv" (every row) over "Name <id>.csv" (the default view).
  for (const e of csvs.sort((a, b) => Number(/_all\.csv$/i.test(b.path)) - Number(/_all\.csv$/i.test(a.path)))) {
    await yieldNow(); deadline()
    const { name, id } = split(baseName(e.path).replace(/\.csv$/i, ''), e.path)
    if (ex.dbs.has(id)) continue
    if (e.size > NOTION_LIMITS.csvBytes) { ex.skipped.push({ path: e.path, reason: 'database_too_large' }); continue }
    const rows = parseCsv(decoder.decode(e.data()).replace(/^﻿/, ''))
    if (rows.length - 1 > NOTION_LIMITS.csvRows) throw new SepareError(413, 'too_large', `${name} has more than ${NOTION_LIMITS.csvRows} rows`, { hint: 'Split the database in Notion, or import it as CSV (separe dataset import) after the pages' })
    const dir = `${dirName(e.path) ? `${dirName(e.path)}/` : ''}${baseName(e.path).replace(/(_all)?\.csv$/i, '')}`
    ex.dbs.set(id, { id, title: name, path: e.path, dir, parent: null, header: (rows[0] ?? []).map((h) => h.replace(/^﻿/, '').trim()), rows: rows.slice(1).filter((r) => r.some((c) => c.trim())) })
    ex.byPath.set(e.path, id)
  }
  const known = new Set([...ex.pages.keys(), ...ex.dbs.keys()])
  for (const p of ex.pages.values()) {
    const up = parentIdOf(dirName(p.path), known)
    if (up && ex.dbs.has(up)) p.db = up
    else p.parent = up
  }
  for (const d of ex.dbs.values()) d.parent = parentIdOf(dirName(d.path), new Set(ex.pages.keys()))
  return ex
}

// ------------------------------------------------------------------------------------------------ columns

const NUMBER = /^-?[$€£¥]?\s?-?\d{1,3}(,\d{3})*(\.\d+)?%?$|^-?[$€£¥]?\s?-?\d+(\.\d+)?%?$/
const toNumber = (v: string) => Number(v.replace(/[$€£¥,%\s]/g, ''))
/** A Notion date ("November 17, 2026", "November 17, 2026 3:00 PM", ISO, "2026/11/17"); a range keeps its start. */
function parseDate(v: string): { date: string; time: boolean } | null {
  const s = v.split(/\s+→\s+/)[0].replace(/\s*\(([A-Z]{2,5}|GMT[^)]*)\)\s*$/, '').trim()
  if (!s || !/\d{4}|\d{1,2}[/.-]\d{1,2}/.test(s)) return null
  const t = Date.parse(s.replace(/\//g, '-').replace(/^(\d{4})-(\d{1,2})-(\d{1,2})$/, (_, y, m, d) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`))
  if (Number.isNaN(t)) return null
  const time = /\d{1,2}:\d{2}/.test(s)
  const d = new Date(t)
  return { date: time ? d.toISOString() : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, time }
}
/** Comma-separated values that may hold parentheses (relations: "A (path/A id.md), B (…)"). */
function splitList(v: string): string[] {
  const out: string[] = []
  let depth = 0, cur = ''
  for (const ch of v) {
    if (ch === '(') depth++
    if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

interface Member { id: string; keys: string[] }

function guessKind(header: string, values: string[], members: Member[]): ColumnKind {
  const vs = values.map((v) => v.trim()).filter(Boolean)
  if (!vs.length) return 'string'
  if (vs.every((v) => /\([^()]+\)/.test(v) && idsIn(v).length > 0)) return 'relation'
  if (vs.every((v) => v === 'Yes' || v === 'No')) return 'boolean'
  if (vs.every((v) => NUMBER.test(v))) return 'number'
  const dates = vs.map(parseDate)
  if (dates.every(Boolean)) return dates.some((d) => d!.time) ? 'datetime' : 'date'
  if (vs.every((v) => /^https?:\/\/\S+$/.test(v))) return 'url'
  if (vs.every((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))) return 'email'
  const isMember = (v: string) => members.some((m) => m.keys.includes(v.toLowerCase()))
  if (PERSON_COLUMN.test(header) || vs.every((v) => splitList(v).every(isMember))) return 'person'
  if (vs.some((v) => v.length > 200 || v.includes('\n'))) return 'text'
  const tokens = vs.flatMap(splitList)
  const distinct = new Set(tokens)
  if (vs.some((v) => splitList(v).length > 1) && distinct.size <= 50 && tokens.every((t) => t.length <= 60)) return 'multiSelect'
  if (distinct.size <= 25 && vs.length >= 3 && distinct.size < vs.length && vs.every((v) => v.length <= 60)) return 'select'
  return 'string'
}

/**
 * Review: unique names in linear time. `take(base)` returns base, else base2, base3 … from a counter per base (the
 * counter never restarts at 2, so many columns with one name cost one step each).
 */
class Names {
  #taken: Set<string>
  #next = new Map<string, number>()
  constructor(taken: Iterable<string> = []) { this.#taken = new Set(taken) }
  has(name: string) { return this.#taken.has(name) }
  take(base: string): string {
    if (!this.#taken.has(base)) { this.#taken.add(base); return base }
    let n = this.#next.get(base) ?? 2
    while (this.#taken.has(`${base}${n}`)) n++
    this.#next.set(base, n + 1)
    this.#taken.add(`${base}${n}`)
    return `${base}${n}`
  }
}

/** The camelCase name a column header asks for (before it is made unique). */
function fieldBase(header: string): string {
  const words = header.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  let base = words.map((w, i) => (i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : w.charAt(0).toUpperCase() + w.slice(1))).join('') || 'property'
  if (!/^[a-z]/.test(base)) base = `p${base.charAt(0).toUpperCase()}${base.slice(1)}`
  base = base.slice(0, 50)
  if (RESERVED.has(base)) base = `${base}Property`
  return base
}
/** The type name a database title asks for: notion + PascalCase title. */
function typeBase(title: string): string {
  const words = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  return `notion${words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('')}`.slice(0, 48) || 'notionDatabase'
}

// ------------------------------------------------------------------------------------------------ the report

export interface NotionTypePlan {
  name: string
  title: string
  source: 'pages' | 'database'
  /** create: a new type; reuse: the type exists (fields it lacks are not added). */
  action: 'create' | 'reuse'
  notionId?: string
  fields: { name: string; type: string; column?: string; kind?: ColumnKind; note?: string }[]
  /** The type definition the import creates (for a schema in code: add it to separe.config.ts). */
  definition?: TypeDef
}

export interface NotionImportReport {
  dryRun: boolean
  dataset: string
  source: { pages: number; databases: number; rows: number; files: number; skipped: { path: string; reason: string }[] }
  types: NotionTypePlan[]
  documents: { total: number; create: number; update: number; unchanged: number; /** Changed in Notion and edited in Separe since the last import: skipped unless overwrite. */ conflict: number
    byType: Record<string, number>; /** The first 50 documents that change. */ changed: string[]; /** The first 50 conflicts. */ conflicts: string[]
    /** Unchanged in Notion since the last import, but edited in Separe: left as they are. */ keptEdits: number }
  assets: { files: number; images: number; bytes: number; uploaded: number }
  links: { rewritten: number; unresolved: number }
  /** What fell back to another block or was left out: kind → count and one example. */
  unsupported: Record<string, { count: number; example: string }>
  warnings: { code: string; message: string; database?: string; column?: string }[]
  /** Documents with validation errors after the import (they are kept as drafts). */
  invalid: { id: string; errors: unknown[] }[]
  /** False for a dry run that would create types: the documents are validated when they are written. */
  validated: boolean
  transactionIds?: string[]
  published?: number
  /** Review: what an import that failed part way had already done (the schema it saved, the files it uploaded). */
  partial?: { typesCreated: string[]; assetsUploaded: number; documentsWritten: number }
}

// ------------------------------------------------------------------------------------------------ the import

// The text first: the Studio's callout preview shows the first text field (the icon is an emoji string).
const CALLOUT: MemberDef = { type: 'object', name: 'callout', title: 'Callout', fields: [
  { name: 'text', type: 'text', title: 'Text' } as FieldDef,
  { name: 'tone', type: 'string', title: 'Tone', options: { list: ['info', 'warning', 'success'] } } as FieldDef,
  { name: 'icon', type: 'string', title: 'Icon' } as FieldDef,
] } as MemberDef
const BODY_MEMBERS: MemberDef[] = [{ type: 'block' }, { type: 'image' }, { type: 'file' }, { type: 'code' }, { type: 'table' }, CALLOUT, { type: 'databaseView' }, { type: 'divider' }, { type: 'toggle' }, { type: 'equation' }] as MemberDef[]

/** The rich-text field of a type (editor.body, else the first one) and what its members allow. */
function bodyOf(t: TypeDef): { name: string; members: Set<string>; mentions: boolean; internalLinks: boolean; todo: boolean } | null {
  const isPt = (f: FieldDef) => f.type === 'array' && (f.of ?? []).some((m) => m.type === 'block')
  const named = (t as { editor?: { body?: string } }).editor?.body
  const f = (named ? t.fields.find((x) => x.name === named && isPt(x)) : undefined) ?? t.fields.find(isPt)
  if (!f) return null
  const members = new Set((f.of ?? []).map((m) => m.name ?? m.type))
  const block = (f.of ?? []).find((m) => m.type === 'block') as (MemberDef & { of?: MemberDef[]; options?: { links?: { internal?: unknown }; lists?: unknown } }) | undefined
  const ed = (t as { editor?: { mode?: string; mentions?: unknown } }).editor
  const mentions = (block?.of ?? []).some((m) => m.type === 'mention' && (m as { to?: unknown[] }).to?.length) || (ed?.mode === 'document' && !!ed.mentions)
  const internalLinks = !!block?.options?.links?.internal || (ed?.mode === 'document' && !!ed.mentions)
  const lists = block?.options?.lists
  const todo = !!block && (!Array.isArray(lists) || lists.includes('todo')) // TES-722: to-dos are a list kind
  return { name: f.name, members, mentions, internalLinks, todo }
}

export async function importNotion(app: App, ctx: Ctx, bytes: Uint8Array, opts: NotionImportOptions = {}): Promise<NotionImportReport> {
  const dryRun = opts.dryRun !== false
  assertCan(ctx.access, 'content:write', ctx.ds.name)
  if (opts.publish && !can(ctx.access, 'content:publish', ctx.ds.name)) throw forbidden('content:publish')
  const started = Date.now()
  const deadline = () => { if (Date.now() - started > IMPORT_SECONDS * 1000) throw new SepareError(413, 'too_large', `The import took longer than ${IMPORT_SECONDS} seconds`, { hint: 'Export a smaller part of the workspace (one top-level page at a time) and import each' }) }
  const ex = await readExport(readZip(bytes), deadline)
  if (!ex.pages.size && !ex.dbs.size) throw new SepareError(422, 'invalid_archive', 'The archive has no Notion pages (.md) or databases (.csv)', { hint: 'Export from Notion with the format Markdown & CSV, with subpages, and upload the .zip as it is' })
  const schema = app.schemas.get(ctx.project.id)
  const report: NotionImportReport = {
    dryRun, dataset: ctx.ds.name,
    source: { pages: [...ex.pages.values()].filter((p) => !p.db).length, databases: ex.dbs.size, rows: 0, files: ex.files.size, skipped: ex.skipped },
    types: [], documents: { total: 0, create: 0, update: 0, unchanged: 0, conflict: 0, keptEdits: 0, byType: {}, changed: [], conflicts: [] }, assets: { files: 0, images: 0, bytes: 0, uploaded: 0 },
    links: { rewritten: 0, unresolved: 0 }, unsupported: {}, warnings: [], invalid: [], validated: true,
  }
  const note = (kind: string, example: string) => { const u = (report.unsupported[kind] ??= { count: 0, example }); u.count++ }
  const usedTypes = new Names(schema.def.types.map((t) => t.name))
  const docId = (notionId: string) => `notion-${notionId}`

  // Members for person columns: by name and email (lower case).
  const members: Member[] = app.identity.store.members(ctx.project.id).map((u) => ({ id: u.id, keys: [u.email.toLowerCase(), ...(u.name ? [u.name.toLowerCase()] : [])] }))

  // ---- the page type
  const pageTypeName = opts.pageType || 'notionPage'
  usedTypes.take(pageTypeName) // review: reserved before the databases are named (a database called "Page")
  const existingPage = schema.get(pageTypeName) as TypeDef | undefined
  if (existingPage && existingPage.type !== 'document') throw new SepareError(422, 'invalid_type', `"${pageTypeName}" is not a document type`, { hint: 'Pass the name of a document type with a page tree and a rich-text body, or a new name' })
  if (existingPage && !bodyOf(existingPage)) throw new SepareError(422, 'invalid_type', `"${pageTypeName}" has no rich-text field for the pages' text`, { hint: 'Pass a type with a Portable Text field (an array with { "type": "block" }), or a new name to create one' })
  const dbType = new Map<string, string>() // db notion id → type name
  for (const d of ex.dbs.values()) {
    const reuse = schema.def.types.find((t) => typeof t.description === 'string' && t.description.includes(`(notion:${d.id})`))
    dbType.set(d.id, reuse && reuse.name !== pageTypeName ? reuse.name : usedTypes.take(typeBase(d.title)))
  }
  const pageDef: TypeDef = existingPage ?? {
    name: pageTypeName, type: 'document', title: 'Notion page', icon: 'file-text',
    description: 'Pages imported from Notion, with their hierarchy (the page tree).',
    tree: { maxDepth: 10 },
    editor: { mode: 'document', icon: true, mentions: true },
    fields: [{ name: 'title', type: 'string', validation: { required: true } } as FieldDef, { name: 'body', type: 'array', of: BODY_MEMBERS } as FieldDef],
  } as TypeDef
  if (ex.pages.size || !existingPage) {
    report.types.push({ name: pageTypeName, title: pageDef.title ?? pageTypeName, source: 'pages', action: existingPage ? 'reuse' : 'create', fields: pageDef.fields.map((f) => ({ name: f.name, type: f.type })), ...(existingPage ? {} : { definition: pageDef }) })
    if (existingPage && !existingPage.tree && !existingPage.fields.some((f) => f.name === 'parent')) report.warnings.push({ code: 'no_tree', message: `"${pageTypeName}" has no page tree: the pages are imported side by side, without their hierarchy` })
  }

  // ---- database types and their columns
  const columnsOf = new Map<string, { header: string; index: number; field: string; kind: ColumnKind; options?: string[]; target?: string[] }[]>()
  const rowIdOf = new Map<string, string[]>() // db id → doc ids per row
  const resolveTarget = (id: string): string | null => {
    if (ex.pages.has(id)) { const p = ex.pages.get(id)!; return p.db ? dbType.get(p.db)! : pageTypeName }
    return null
  }
  for (const d of ex.dbs.values()) {
    const name = dbType.get(d.id)!
    const existing = schema.get(name) as TypeDef | undefined
    // Review: own keys only ("constructor" or "toString" as a database or column name is a name, not a prototype member).
    const own = <T>(o: unknown, k: string): T | undefined => (o && typeof o === 'object' && Object.hasOwn(o, k) ? (o as Record<string, T>)[k] : undefined)
    const overrides = own<Record<string, ColumnKind>>(opts.columns, d.title) ?? own<Record<string, ColumnKind>>(opts.columns, d.id)
    const used = new Names(['title', 'body', ...(existing ? existing.fields.map((f) => f.name) : [])])
    const existingBy = new Map<string, string>() // header or field name → an existing field's name
    for (const f of existing?.fields ?? []) { existingBy.set(`n:${f.name}`, f.name); if (f.title) existingBy.set(`t:${f.title}`, f.name) }
    if (d.header.length - 1 > NOTION_LIMITS.columns) report.warnings.push({ code: 'too_many_columns', database: d.title, message: `${d.title} has ${d.header.length - 1} columns; the first ${NOTION_LIMITS.columns} are imported` })
    const cols: NonNullable<ReturnType<typeof columnsOf.get>> = []
    d.header.forEach((h, index) => {
      if (index === 0 || index > NOTION_LIMITS.columns) return // the title column; columns past the limit
      const values = d.rows.map((r) => r[index] ?? '')
      let kind: ColumnKind = own<ColumnKind>(overrides, h) ?? guessKind(h, values, members)
      if (!COLUMN_KINDS.includes(kind)) throw new SepareError(400, 'bad_request', `Unknown column kind "${kind}" for ${d.title} › ${h}`, { hint: `Kinds: ${COLUMN_KINDS.join(', ')}` })
      if (kind === 'skip') return
      if (kind === 'formula' || kind === 'rollup') {
        report.warnings.push({ code: 'computed_as_value', database: d.title, column: h, message: `${d.title} › ${h}: a Notion ${kind} is imported as its stored values (Notion's expression is not in the export). Recreate it as a ${kind} field to compute it` })
        kind = values.every((v) => !v.trim() || NUMBER.test(v.trim())) ? 'number' : 'string'
      }
      let target: string[] | undefined
      if (kind === 'relation') {
        const ids = values.flatMap(idsIn)
        target = [...new Set(ids.map(resolveTarget).filter((t): t is string => !!t))]
        if (!target.length) { report.warnings.push({ code: 'relation_as_text', database: d.title, column: h, message: `${d.title} › ${h}: the related pages are not in the export, so the titles are kept as text` }); kind = 'string'; target = undefined }
      }
      if (kind === 'person' && !values.filter((v) => v.trim()).every((v) => splitList(v).every((x) => members.some((m) => m.keys.includes(x.toLowerCase()))))) {
        report.warnings.push({ code: 'person_as_text', database: d.title, column: h, message: `${d.title} › ${h}: not every person is a member of this project, so the names are kept as text. Invite them and import again to link the people` })
        kind = 'string'
      }
      const field = existingBy.get(`t:${h}`) ?? existingBy.get(`n:${fieldBase(h)}`) ?? used.take(fieldBase(h))
      const options = kind === 'select' || kind === 'multiSelect' ? [...new Set(values.flatMap((v) => (kind === 'multiSelect' ? splitList(v) : [v.trim()])).filter(Boolean))].slice(0, 200) : undefined
      cols.push({ header: h, index, field, kind, ...(options ? { options } : {}), ...(target ? { target } : {}) })
    })
    columnsOf.set(d.id, cols)
    const fieldDef = (c: (typeof cols)[number]): FieldDef => {
      const base = { name: c.field, title: c.header }
      switch (c.kind) {
        case 'number': return { ...base, type: 'number' } as FieldDef
        case 'boolean': return { ...base, type: 'boolean' } as FieldDef
        case 'date': return { ...base, type: 'date' } as FieldDef
        case 'datetime': return { ...base, type: 'datetime' } as FieldDef
        case 'url': return { ...base, type: 'url' } as FieldDef
        case 'email': return { ...base, type: 'email' } as FieldDef
        case 'text': return { ...base, type: 'text' } as FieldDef
        case 'select': return { ...base, type: 'string', options: { list: c.options } } as FieldDef
        case 'multiSelect': return { ...base, type: 'array', of: [{ type: 'string' }], options: { list: c.options } } as FieldDef
        case 'person': return { ...base, type: 'user' } as FieldDef
        case 'relation': return { ...base, type: 'array', of: [{ type: 'reference', to: c.target!.map((type) => ({ type })) }] } as FieldDef
        default: return { ...base, type: 'string' } as FieldDef
      }
    }
    // A person column with several people per row is an array of users.
    const multiPerson = (c: (typeof cols)[number]) => c.kind === 'person' && d.rows.some((r) => splitList(r[c.index] ?? '').length > 1)
    const def: TypeDef = existing ?? {
      name, type: 'document', title: d.title.slice(0, 80) || name, icon: 'database',
      description: `Imported from the Notion database “${d.title.slice(0, 80)}” (notion:${d.id}).`,
      editor: { mode: 'document', properties: cols.map((c) => c.field), mentions: true },
      fields: [{ name: 'title', type: 'string', title: d.header[0] || 'Name' } as FieldDef, ...cols.map((c) => (multiPerson(c) ? { name: c.field, title: c.header, type: 'array', of: [{ type: 'user' }] } as FieldDef : fieldDef(c))), { name: 'body', type: 'array', of: BODY_MEMBERS } as FieldDef],
    } as TypeDef
    if (existing) for (const c of cols) if (!existing.fields.some((f) => f.name === c.field)) report.warnings.push({ code: 'field_missing', database: d.title, column: c.header, message: `${d.title} › ${c.header}: the existing type "${name}" has no field "${c.field}", so the column is left out. Add the field and import again` })
    const colOf = new Map(cols.map((c) => [c.field, c]))
    report.types.push({ name, title: def.title ?? name, source: 'database', action: existing ? 'reuse' : 'create', notionId: d.id,
      fields: def.fields.map((f) => { const c = colOf.get(f.name); return { name: f.name, type: f.type, ...(c ? { column: c.header, kind: c.kind } : f.name === 'title' ? { column: d.header[0] } : {}) } }),
      ...(existing ? {} : { definition: def }) })
    report.source.rows += d.rows.length
  }

  // ---- the schema (types to create)
  const toCreate = report.types.filter((t) => t.action === 'create').map((t) => t.definition!)
  const typeDefs = new Map<string, TypeDef>([[pageTypeName, pageDef], ...report.types.filter((t) => t.source === 'database').map((t) => [t.name, (t.definition ?? schema.get(t.name)) as TypeDef] as const)])
  // Review: checked here, saved only after every other check passed (below).
  if (toCreate.length && !dryRun && !can(ctx.access, 'schema:write')) throw new SepareError(403, 'forbidden', `The import creates ${toCreate.length} type(s) (${toCreate.map((t) => t.name).join(', ')}): that needs schema:write`, { details: { required: 'schema:write', types: toCreate.map((t) => t.name) }, hint: 'Ask an admin to run the import, or to create the types from the dry run\'s definitions first; then import with content:write' })

  // ---- documents
  const rowDocs = new Map<string, NPage>() // doc id → row page (for links)
  const linkMap = new Map<string, { id: string; title: string }>() // notion id → doc
  for (const p of ex.pages.values()) linkMap.set(p.id, { id: docId(p.id), title: p.title })
  // Rows: each CSV row, matched to its row page by title (Notion's CSV has no ids).
  for (const d of ex.dbs.values()) {
    const pages = [...ex.pages.values()].filter((p) => p.db === d.id)
    const byTitle = new Map<string, NPage[]>()
    for (const p of pages) { const l = byTitle.get(p.title); if (l) l.push(p); else byTitle.set(p.title, [p]) }
    const used = new Set<string>()
    const ids: string[] = []
    const seenTitle = new Map<string, number>()
    for (const r of d.rows) {
      const title = (r[0] ?? '').trim()
      const page = byTitle.get(title)?.shift()
      if (page) used.add(page.id)
      // Review: a row without its own page is keyed by its database and title (the n-th row with that title), never
      // by its position, so a row added above it does not change its id.
      const nth = (seenTitle.get(title) ?? 0) + 1
      seenTitle.set(title, nth)
      const id = page ? docId(page.id) : `notion-${sha(`${d.id}\0${title}\0${nth}`)}`
      if (page) rowDocs.set(id, page)
      ids.push(id)
    }
    for (const p of pages) if (!used.has(p.id)) { report.warnings.push({ code: 'row_without_csv', database: d.title, message: `${d.title}: the page "${p.title}" has no row in the CSV; it is imported with its text only` }); ids.push(docId(p.id)); rowDocs.set(docId(p.id), p) }
    rowIdOf.set(d.id, ids)
  }
  const total = [...ex.pages.values()].filter((p) => !p.db).length + [...rowIdOf.values()].reduce((n, l) => n + l.length, 0)
  if (total > NOTION_LIMITS.documents) throw new SepareError(413, 'too_large', `The export has ${total} pages and rows; one import takes at most ${NOTION_LIMITS.documents}`, { hint: 'Export one top-level page (with its subpages) at a time and import each' })

  // Files: resolved relative to the page; the blocks hold "pending:<path>" until the upload (once per file).
  const files = new Map<string, boolean>() // path → image
  const assetOf = (path: string, image: boolean): string => {
    if (!files.has(path)) {
      if (files.size >= NOTION_LIMITS.files) throw new SepareError(413, 'too_large', `The export links more than ${NOTION_LIMITS.files} files`, { hint: 'Export a smaller part of the workspace' })
      files.set(path, image)
      report.assets.files++; if (image) report.assets.images++
      report.assets.bytes += ex.files.get(path)!.size
    }
    return `${PENDING}${path}`
  }

  const convertCtx = (from: string, t: TypeDef): { cx: ConvertCtx; field: string } => {
    const body = bodyOf(t)!
    const dir = dirName(from)
    return {
      field: body.name,
      cx: {
        members: body.members, mentions: body.mentions, internalLinks: body.internalLinks, todo: body.todo, note,
        resolve: (href) => {
          const path = normalize(`${dir ? `${dir}/` : ''}${decode(href.split('#')[0])}`)
          if (!path) { report.links.unresolved++; return null }
          const id = ex.byPath.get(path) ?? (HEX.exec(baseName(path))?.[1] && /\.(md|csv)$/i.test(path) ? HEX.exec(baseName(path))![1] : undefined)
          if (id && ex.dbs.has(id)) return { database: { type: dbType.get(id)! } }
          if (id && linkMap.has(id)) { report.links.rewritten++; return { doc: linkMap.get(id)! } }
          if (ex.files.has(path)) return { file: { path, image: IMAGE.test(path) } }
          report.links.unresolved++
          return null
        },
        asset: (path, image) => assetOf(path, image),
      },
    }
  }

  const docs: Doc[] = []
  const pageList = [...ex.pages.values()].filter((p) => !p.db).sort((a, b) => a.path.localeCompare(b.path))
  const siblings = new Map<string, number>()
  let converted = 0
  for (const p of pageList) {
    if (++converted % 20 === 0) { await yieldNow(); deadline() }
    const { cx, field } = convertCtx(p.path, pageDef)
    const key = p.parent ?? ''
    const order = ((siblings.get(key) ?? 0) + 1) * 10
    siblings.set(key, order / 10)
    const parent = p.parent && ex.pages.has(p.parent) && !ex.pages.get(p.parent)!.db ? docId(p.parent) : undefined
    const icon = p.icon && (pageDef.fields.some((f) => f.name === 'icon') || (pageDef as { editor?: { icon?: boolean } }).editor?.icon) ? { icon: p.icon } : {}
    docs.push({ _id: docId(p.id), _type: pageTypeName, title: p.title || 'Untitled', ...icon, ...(parent && (pageDef.tree || pageDef.fields.some((f) => f.name === 'parent')) ? { parent: { _type: 'reference', _ref: parent } } : {}),
      ...(pageDef.tree || pageDef.fields.some((f) => f.name === 'order') ? { order } : {}), [field]: notionToBlocks(p.md, cx) } as Doc)
  }
  for (const d of ex.dbs.values()) {
    const t = typeDefs.get(dbType.get(d.id)!)!
    const cols = columnsOf.get(d.id)!
    const ids = rowIdOf.get(d.id)!
    const fieldsOf = new Map(t.fields.map((f) => [f.name, f]))
    for (const [i, id] of ids.entries()) {
      if (++converted % 20 === 0) { await yieldNow(); deadline() }
      const r = d.rows[i]
      const page = rowDocs.get(id)
      const { cx, field } = convertCtx(page?.path ?? d.path, t)
      const values: Record<string, unknown> = Object.create(null)
      for (const c of cols) {
        const f = fieldsOf.get(c.field)
        const raw = (r?.[c.index] ?? '').trim()
        if (!f || !raw) continue
        values[c.field] = cellValue(c.kind, raw, f, members, linkMap, (kind, ex2) => note(kind, ex2))
      }
      docs.push({ _id: id, _type: t.name, title: (r?.[0] ?? page?.title ?? '').trim() || 'Untitled', ...values, [field]: page ? notionToBlocks(page.md, cx) : [] } as Doc)
    }
  }

  // Files already in the library (the same content) keep their id: the comparison below sees them as they will be.
  // New files are uploaded only after every check passed.
  const uploaded = new Map<string, string>()
  if (files.size) {
    const byHash = new Map<string, string>()
    for (const d of app.store.load(ctx.ds).values()) if ((d._type === 'separe.imageAsset' || d._type === 'separe.fileAsset') && typeof d.sha1hash === 'string') byHash.set(d.sha1hash, d._id)
    for (const path of files.keys()) { const id = byHash.get(createHash('sha1').update(ex.files.get(path)!.data()).digest('hex')); if (id) uploaded.set(path, id) }
  }

  // ---- compare with what is there (review): the current version, and the last imported one (history, kind import)
  const raw = app.store.load(ctx.ds)
  const clean = (d: Doc | undefined) => (d ? stableStringify(Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith('_') || k === '_type'))) : '')
  const same = (a: Doc, b: Doc) => clean(a) === clean(withoutKeys(b, a))
  const lastImported = (id: string): Doc | null => {
    const r = app.store.history(ctx.ds, id, 200).find((x) => x.kind === 'import' && !x.deleted)
    return r ? app.store.revision(ctx.ds, id, r.rev) : null
  }
  const toWrite: { doc: Doc; current: Doc | undefined }[] = []
  for (const d of docs) {
    report.documents.total++
    report.documents.byType[d._type] = (report.documents.byType[d._type] ?? 0) + 1
    const current = raw.get(`drafts.${d._id}`) ?? raw.get(d._id)
    if (current) {
      // Review: a document the caller may not read is refused like a missing permission, without its type.
      const versions = [raw.get(`drafts.${d._id}`), raw.get(d._id)].filter((x): x is Doc => !!x)
      if (versions.some((x) => !app.content.canRead(ctx, x))) throw new SepareError(403, 'forbidden', `You may not write ${d._id}`, { details: { required: 'content:write', id: d._id }, hint: 'Import into another dataset, or ask an admin to run the import' })
      if (current._type !== d._type) throw new SepareError(409, 'document_exists', `${d._id} exists as another type`, { details: { id: d._id }, hint: 'An earlier import used another type for this page: import into another dataset, or delete that document first' })
    }
    const probe = structuredClone(d)
    fillAssets(probe, uploaded)
    if (current && same(current, probe)) { report.documents.unchanged++; continue }
    if (current) {
      const last = lastImported(d._id)
      if (last && same(last, probe)) { report.documents.unchanged++; report.documents.keptEdits++; continue } // unchanged in Notion: Separe's edits stay
      if (!last || !same(last, current)) { // edited in Separe (or never imported): Notion changed it too
        report.documents.conflict++
        if (report.documents.conflicts.length < 50) report.documents.conflicts.push(d._id)
        if (!opts.overwrite) continue
      }
      report.documents.update++
    } else report.documents.create++
    if (report.documents.changed.length < 50) report.documents.changed.push(d._id)
    toWrite.push({ doc: d, current })
  }
  if (report.documents.conflict) report.warnings.push({ code: 'import_conflict', message: `${report.documents.conflict} document(s) changed in Notion and were edited in Separe since the last import: ${opts.overwrite ? 'replaced (overwrite)' : 'skipped. Import with overwrite to replace them'}` })
  const needed = new Set<string>()
  for (const w of toWrite) collectPending(w.doc, needed)
  for (const path of [...needed]) if (uploaded.has(path)) needed.delete(path)
  if (!dryRun && needed.size && !can(ctx.access, 'assets:write', ctx.ds.name)) throw forbidden('assets:write')

  // ---- dry run: validate what can be validated, and stop
  const tx: string[] = []
  const mutation = (w: { doc: Doc; current: Doc | undefined }): Mutation => ({ createOrReplace: { ...(w.current ? withoutKeys(w.doc, w.current) : w.doc), _id: `drafts.${w.doc._id}` } } as Mutation)
  report.validated = !(dryRun && toCreate.length)
  if (dryRun) {
    for (const w of toWrite) fillAssets(w.doc, uploaded)
    for (let i = 0; report.validated && i < toWrite.length; i += BATCH) {
      const r = app.content.mutate(ctx, toWrite.slice(i, i + BATCH).map(mutation), { dryRun: true, revisionKind: 'import' })
      for (const v of r.validation) if (!v.valid) report.invalid.push({ id: v.id, errors: v.errors.slice(0, 5) })
    }
    return report
  }

  // ---- the import: the schema, the files, the documents. What happened before a failure is in the error's details.
  const partial = { typesCreated: [] as string[], assetsUploaded: 0, documentsWritten: 0 }
  try {
    if (toCreate.length) {
      const author = ctx.access.principal.kind === 'user' ? ctx.access.principal.user.id : 'import'
      app.schemas.save(ctx.project.id, { types: [...schema.def.types, ...toCreate] }, { author, via: 'live' })
      partial.typesCreated = toCreate.map((t) => t.name)
    }
    for (const path of needed) {
      await yieldNow(); deadline()
      const r = await app.uploadAsset(ctx, ex.files.get(path)!.data(), { kind: files.get(path) ? 'image' : 'file', filename: baseName(path) })
      uploaded.set(path, String(r.document._id))
      partial.assetsUploaded++
    }
    report.assets.uploaded = partial.assetsUploaded
    for (const w of toWrite) fillAssets(w.doc, uploaded)
    for (let i = 0; i < toWrite.length; i += BATCH) {
      await yieldNow()
      const r = app.content.mutate(ctx, toWrite.slice(i, i + BATCH).map(mutation), { revisionKind: 'import' })
      if (r.transactionId) tx.push(r.transactionId)
      partial.documentsWritten += Math.min(BATCH, toWrite.length - i)
      for (const v of r.validation) if (!v.valid) report.invalid.push({ id: v.id, errors: v.errors.slice(0, 5) })
    }
    if (tx.length) report.transactionIds = tx
    if (opts.publish) {
      const written = new Set(toWrite.map((w) => w.doc._id))
      const invalid = new Set(report.invalid.map((x) => x.id.replace(/^drafts\./, '')))
      const now = app.store.load(ctx.ds)
      const ok = docs.map((d) => d._id).filter((id) => (written.has(id) || now.has(`drafts.${id}`)) && now.has(`drafts.${id}`) && !invalid.has(id))
      for (let i = 0; i < ok.length; i += BATCH) app.content.actions(ctx, ok.slice(i, i + BATCH).map((id) => ({ actionType: 'publish' as const, id })))
      report.published = ok.length
    }
  } catch (e) {
    if (partial.typesCreated.length || partial.assetsUploaded || partial.documentsWritten) {
      if (e instanceof SepareError) { e.details = { ...(e.details ?? {}), partial }; e.hint = `${e.hint ? `${e.hint}. ` : ''}Before it failed the import created types ${partial.typesCreated.join(', ') || 'none'}, uploaded ${partial.assetsUploaded} file(s) and wrote ${partial.documentsWritten} document(s); importing the same export again continues from there` }
    }
    throw e
  }
  return report
}

const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
/** A path with "." and ".." resolved; null when it leaves the archive. */
function normalize(p: string): string | null {
  const out: string[] = []
  for (const s of p.split('/')) {
    if (!s || s === '.') continue
    if (s === '..') { if (!out.length) return null; out.pop(); continue }
    out.push(s)
  }
  return out.join('/') || null
}

/** Keep the `_key`s of the blocks the document already has, so an unchanged import compares equal. */
function withoutKeys(d: Doc, current: Doc): Doc {
  const same = (a: unknown, b: unknown): unknown => {
    if (Array.isArray(a) && Array.isArray(b)) return a.map((x, i) => same(x, b[i]))
    if (a && typeof a === 'object' && !Array.isArray(a) && b && typeof b === 'object' && !Array.isArray(b)) {
      const o: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(a)) o[k] = k === '_key' && typeof (b as Record<string, unknown>)._key === 'string' ? (b as Record<string, unknown>)._key : same(v, (b as Record<string, unknown>)[k])
      // A text block's spans name its links by the links' keys: rename them along.
      const ad = (a as { markDefs?: { _key?: string }[] }).markDefs, bd = (b as { markDefs?: { _key?: string }[] }).markDefs
      if (Array.isArray(ad) && Array.isArray(bd) && Array.isArray(o.children)) {
        const map = new Map(ad.map((d, i) => [d?._key, bd[i]?._key] as const).filter(([x, y]) => typeof x === 'string' && typeof y === 'string'))
        for (const c of o.children as { marks?: string[] }[]) if (c && Array.isArray(c.marks)) c.marks = c.marks.map((m) => map.get(m) ?? m)
      }
      return o
    }
    return a
  }
  return same(d, current) as Doc
}

const PENDING = 'pending:'

/** The files a document's blocks still wait for ("pending:<path>"). */
function collectPending(v: unknown, out: Set<string>) {
  if (Array.isArray(v)) { for (const x of v) collectPending(x, out); return }
  if (!v || typeof v !== 'object') return
  const a = (v as Record<string, unknown>).asset as { _ref?: unknown } | undefined
  if (a && typeof a._ref === 'string' && a._ref.startsWith(PENDING)) out.add(a._ref.slice(PENDING.length))
  for (const x of Object.values(v)) collectPending(x, out)
}

/** "pending:<path>" → the uploaded asset's id; without one (a dry run), the block keeps no asset. */
function fillAssets(v: unknown, uploaded: Map<string, string>) {
  if (Array.isArray(v)) { for (const x of v) fillAssets(x, uploaded); return }
  if (!v || typeof v !== 'object') return
  const o = v as Record<string, unknown>
  const a = o.asset as { _ref?: unknown } | undefined
  if (a && typeof a._ref === 'string' && a._ref.startsWith(PENDING)) {
    const id = uploaded.get(a._ref.slice(PENDING.length))
    if (id) a._ref = id
    else delete o.asset
  }
  for (const x of Object.values(o)) fillAssets(x, uploaded)
}

/** One CSV cell → the field's value. */
function cellValue(kind: ColumnKind, raw: string, f: FieldDef, members: Member[], links: Map<string, { id: string }>, note: (kind: string, example: string) => void): unknown {
  const text = stripHtml(raw)
  switch (kind) {
    case 'number': return toNumber(text)
    case 'boolean': return text === 'Yes'
    case 'date': case 'datetime': { const d = parseDate(text); if (text.includes('→')) note('date_range_start', text.slice(0, 60)); return d ? (kind === 'date' ? d.date.slice(0, 10) : d.date) : undefined }
    case 'multiSelect': return splitList(text)
    case 'person': {
      const ids = splitList(text).map((x) => members.find((m) => m.keys.includes(x.toLowerCase()))?.id).filter(Boolean) as string[]
      return f.type === 'array' ? ids.map((id) => ({ _type: 'user', id })) : ids[0] ? { _type: 'user', id: ids[0] } : undefined
    }
    case 'relation': {
      const ids = idsIn(raw).map((x) => links.get(x)?.id).filter(Boolean) as string[]
      return [...new Set(ids)].map((id) => ({ _type: 'reference', _ref: id, _weak: true, _key: id.slice(-12) }))
    }
    default: return text
  }
}
