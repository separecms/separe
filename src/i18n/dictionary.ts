// WS-K 0.5 (TES-247): dictionary of site UI strings ("Read more", "{count} items"). One entry per key with a message
// per language: a string with `{name}` placeholders, or plural forms `{ one, few, other }` picked with
// Intl.PluralRules. Stored per project in `i18n_dictionary` (000_baseline.sql); served resolved per language with the
// project's fallback chains by GET /p/:pid/:ver/i18n/dictionary (cached and ETagged like other delivery endpoints).
// WS-I 0.15: `register()` adds keys a website or `separe deploy` (i18n.extract) reports as missing (i18next `saveMissing`):
// new keys only, never an existing value, marked `status: 'new'` until an editor reviews them (000_baseline.sql).
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ActivityInput, Actor } from '../activity/log.ts'
import type { Project } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { DICTIONARY_KEY_RE, PLURAL_CATEGORIES, placeholdersOf, type DictionaryMessage } from '../../sdk/i18n.js'
import { isObj } from '../lib/json.ts'

/** WS-I 0.15: 'new' until an editor reviews an auto-registered key. */
type DictionaryStatus = 'new' | 'reviewed'
/** WS-I 0.15: how a key was created. */
type DictionarySource = 'manual' | 'auto' | 'extract'
export interface DictionaryEntry {
  key: string; description: string; messages: Record<string, DictionaryMessage>; updatedAt: string; updatedBy: string | null
  status: DictionaryStatus; source: DictionarySource; createdAt: string | null
}
interface EntryInput { messages?: Record<string, DictionaryMessage | null>; description?: string; status?: DictionaryStatus }
/** WS-I 0.15: one missing key reported by a website or found in source code. */
interface MissingKey { key: string; defaultValue?: DictionaryMessage; description?: string; params?: string[] }
export interface DictionaryIssue { key: string; lang?: string; code: 'missing_translation' | 'placeholder_mismatch' | 'unknown_locale'; message: string }

const MAX_KEYS = 5000
const MAX_MESSAGE = 10_000
/** WS-I 0.15: limits of POST …/i18n/dictionary/missing (a dev token in a browser bundle must not flood the dictionary). */
export const REGISTER_LIMITS = { batch: 100, pendingNew: 1000, defaultValue: 2000, description: 500, params: 20 } as const
const STATUSES: readonly string[] = ['new', 'reviewed']
const SOURCES: readonly string[] = ['manual', 'auto', 'extract']

const languagesOf = (project: Project) => (project.settings.i18n?.languages ?? project.settings.i18n.languages ?? []).map((l) => l.id)
const defaultOf = (project: Project) => project.settings.i18n?.defaultLanguage ?? project.settings.i18n.defaultLanguage ?? 'en'

/** `lang`, its fallback chain, then the default language. */
function chainOf(project: Project, lang: string): string[] {
  const out: string[] = []
  const fb = project.settings.i18n?.fallbacks ?? project.settings.i18n.fallbacks ?? {}
  for (const l of [lang, ...(fb[lang] ?? []), defaultOf(project)]) if (!out.includes(l)) out.push(l)
  return out
}

function checkMessage(v: unknown, path: string): { path: string; message: string }[] {
  if (typeof v === 'string') return v.length > MAX_MESSAGE ? [{ path, message: `A message is at most ${MAX_MESSAGE} characters` }] : []
  if (!isObj(v)) return [{ path, message: 'A message is a string, or plural forms { "one": "…", "other": "…" }' }]
  const out: { path: string; message: string }[] = []
  for (const [k, x] of Object.entries(v)) {
    if (!(PLURAL_CATEGORIES as readonly string[]).includes(k)) out.push({ path: `${path}.${k}`, message: `Plural forms are ${PLURAL_CATEGORIES.join(', ')}` })
    else if (typeof x !== 'string') out.push({ path: `${path}.${k}`, message: 'A plural form is a string' })
    else if (x.length > MAX_MESSAGE) out.push({ path: `${path}.${k}`, message: `A message is at most ${MAX_MESSAGE} characters` })
  }
  if (typeof v.other !== 'string') out.push({ path: `${path}.other`, message: 'Plural messages need an "other" form' })
  return out
}

export class DictionaryService {
  db: DatabaseSync
  /** The activity log (set by the App): writes that name their `actor` are recorded (dictionary.updated, dictionary.deleted). */
  activity?: { record(e: ActivityInput): unknown }
  #cache = new Map<string, { entries: DictionaryEntry[]; etag: string }>()

  constructor(db: DatabaseSync) { this.db = db }

  #load(projectId: string) {
    let hit = this.#cache.get(projectId)
    if (!hit) {
      const rows = this.db.prepare('SELECT key, description, messages, updated_at, updated_by, status, source, created_at FROM i18n_dictionary WHERE project_id = ? ORDER BY key').all(projectId) as Record<string, string | null>[]
      const entries = rows.map((r): DictionaryEntry => ({
        key: String(r.key), description: String(r.description ?? ''), messages: JSON.parse(String(r.messages ?? '{}')) as Record<string, DictionaryMessage>, updatedAt: String(r.updated_at), updatedBy: r.updated_by ?? null,
        status: r.status === 'new' ? 'new' : 'reviewed', source: SOURCES.includes(String(r.source)) ? r.source as DictionarySource : 'manual', createdAt: r.created_at ?? null,
      }))
      const etag = createHash('sha1').update(JSON.stringify(entries.map((e) => [e.key, e.messages]))).digest('hex').slice(0, 16)
      hit = { entries, etag }
      this.#cache.set(projectId, hit)
    }
    return hit
  }

  /** Content hash of the dictionary (ETag part). */
  etag(projectId: string): string { return this.#load(projectId).etag }

  entries(projectId: string, f: { prefix?: string; q?: string; status?: DictionaryStatus } = {}): DictionaryEntry[] {
    const q = f.q?.toLowerCase()
    return this.#load(projectId).entries.filter((e) => (!f.prefix || e.key.startsWith(f.prefix)) && (!f.status || e.status === f.status) &&
      (!q || e.key.toLowerCase().includes(q) || e.description.toLowerCase().includes(q) || Object.values(e.messages).some((m) => JSON.stringify(m).toLowerCase().includes(q))))
  }

  /** Missing languages, placeholder mismatches and messages in languages the project no longer has. */
  issues(project: Project, entries = this.entries(project.id)): DictionaryIssue[] {
    const langs = languagesOf(project)
    const def = defaultOf(project)
    const out: DictionaryIssue[] = []
    for (const e of entries) {
      const base = e.messages[def] ?? Object.values(e.messages)[0]
      const want = base === undefined ? [] : placeholdersOf(base)
      for (const l of langs) {
        const m = e.messages[l]
        if (m === undefined || m === '') { out.push({ key: e.key, lang: l, code: 'missing_translation', message: `"${e.key}" has no ${l} text` }); continue }
        const got = placeholdersOf(m)
        if (got.join() !== want.join()) out.push({ key: e.key, lang: l, code: 'placeholder_mismatch', message: `"${e.key}" (${l}) uses {${got.join('}, {')}}; the ${def} text uses {${want.join('}, {')}}` })
      }
      for (const l of Object.keys(e.messages)) if (!langs.includes(l)) out.push({ key: e.key, lang: l, code: 'unknown_locale', message: `"${e.key}" has text in "${l}", which is not a project language` })
    }
    return out
  }

  /**
   * Upsert entries. Messages merge per language (`null` removes a language); `description` replaces. With
   * `replace: true` keys that are not in the input are deleted. All or nothing: any invalid entry fails the call.
   */
  set(project: Project, input: Record<string, EntryInput | null>, opts: { replace?: boolean; dryRun?: boolean; author?: string | null; actor?: Actor } = {}) {
    if (!isObj(input)) throw new SepareError(400, 'bad_request', 'Body must be { "entries": { "<key>": { "messages": { "<lang>": "text" }, "description"?: "…", "status"?: "reviewed" } } }')
    const langs = languagesOf(project)
    const current = new Map(this.entries(project.id).map((e) => [e.key, e]))
    const problems: { path: string; message: string }[] = []
    const next = new Map<string, DictionaryEntry | null>()
    const missing: string[] = [] // 0.121: keys to delete that do not exist (as delete_redirects reports ids)
    const now = nowIso()
    for (const [key, v] of Object.entries(input)) {
      const p = `entries.${key}`
      if (!DICTIONARY_KEY_RE.test(key) || key.length > 200) { problems.push({ path: p, message: 'Keys are letters, digits and "_", grouped with "." or "-" (e.g. "nav.contact", "cart.items"), at most 200 characters' }); continue }
      if (v === null) { if (current.has(key)) next.set(key, null); else missing.push(key); continue }
      if (!isObj(v)) { problems.push({ path: p, message: 'An entry is { messages: { <lang>: text }, description?, status? }' }); continue }
      for (const k of Object.keys(v)) if (k !== 'messages' && k !== 'description' && k !== 'status') problems.push({ path: `${p}.${k}`, message: `Unknown key "${k}" (messages, description, status)` })
      if (v.description !== undefined && typeof v.description !== 'string') problems.push({ path: `${p}.description`, message: 'description is a string' })
      if (v.status !== undefined && !STATUSES.includes(v.status as string)) problems.push({ path: `${p}.status`, message: 'status is "new" or "reviewed" ("reviewed" clears the "new" mark of an auto-registered key)' })
      const old = current.get(key)
      const messages: Record<string, DictionaryMessage> = { ...(old?.messages ?? {}) }
      if (v.messages !== undefined) {
        if (!isObj(v.messages)) { problems.push({ path: `${p}.messages`, message: 'messages maps a language to a text, e.g. { "en": "Read more", "sk": "Čítať ďalej" }' }); continue }
        for (const [l, m] of Object.entries(v.messages)) {
          if (!langs.includes(l)) { problems.push({ path: `${p}.messages.${l}`, message: `Unknown language "${l}" (languages: ${langs.join(', ')})` }); continue }
          if (m === null || m === '') { delete messages[l]; continue }
          const issues = checkMessage(m, `${p}.messages.${l}`)
          if (issues.length) problems.push(...issues)
          else messages[l] = m as DictionaryMessage
        }
      }
      const entry: DictionaryEntry = {
        key, description: typeof v.description === 'string' ? v.description.slice(0, 1000) : old?.description ?? '', messages, updatedAt: now, updatedBy: opts.author ?? null,
        status: v.status === 'new' || v.status === 'reviewed' ? v.status : old?.status ?? 'reviewed', source: old?.source ?? 'manual', createdAt: old?.createdAt ?? now,
      }
      if (old && JSON.stringify(old.messages) === JSON.stringify(entry.messages) && old.description === entry.description && old.status === entry.status) continue
      next.set(key, entry)
    }
    if (opts.replace) for (const key of current.keys()) if (!(key in input)) next.set(key, null)
    if (problems.length) {
      throw new SepareError(422, 'invalid_dictionary', `${problems.length} problem(s): ${problems[0].path}: ${problems[0].message}`, {
        details: problems, hint: '{ "entries": { "cart.items": { "messages": { "en": { "one": "{count} item", "other": "{count} items" }, "sk": { "one": "{count} položka", "few": "{count} položky", "other": "{count} položiek" } } } } }',
      })
    }
    const total = current.size + [...next].filter(([k, v]) => v && !current.has(k)).length - [...next].filter(([k, v]) => !v && current.has(k)).length
    if (total > MAX_KEYS) throw new SepareError(413, 'too_large', `A dictionary has at most ${MAX_KEYS} keys`)
    const created = [...next].filter(([k, v]) => v && !current.has(k)).map(([k]) => k)
    const updated = [...next].filter(([k, v]) => v && current.has(k)).map(([k]) => k)
    const deleted = [...next].filter(([, v]) => !v).map(([k]) => k)
    if (!opts.dryRun && next.size) {
      this.#write(project.id, next)
      // Keys only (never the texts); a call that only removes keys is dictionary.deleted.
      const removal = !created.length && !updated.length
      if (opts.actor) this.activity?.record({ action: removal ? 'dictionary.deleted' : 'dictionary.updated', projectId: project.id, actor: opts.actor,
        target: { type: 'dictionary', id: removal && deleted.length === 1 ? deleted[0] : 'dictionary' }, details: { created: created.slice(0, 100), updated: updated.slice(0, 100), deleted: deleted.slice(0, 100) } })
    }
    const changed = [...next.values()].filter((e): e is DictionaryEntry => !!e)
    return { dryRun: !!opts.dryRun, created, updated, deleted, ...(missing.length ? { missing } : {}), issues: this.issues(project, changed) }
  }

  #write(projectId: string, next: Map<string, DictionaryEntry | null>) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const up = this.db.prepare(`INSERT INTO i18n_dictionary (project_id, key, description, messages, updated_at, updated_by, status, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT (project_id, key) DO UPDATE SET description = excluded.description, messages = excluded.messages, updated_at = excluded.updated_at, updated_by = excluded.updated_by, status = excluded.status`)
      const del = this.db.prepare('DELETE FROM i18n_dictionary WHERE project_id = ? AND key = ?')
      for (const [key, e] of next) {
        if (e) up.run(projectId, key, e.description, JSON.stringify(e.messages), e.updatedAt, e.updatedBy, e.status, e.source, e.createdAt)
        else del.run(projectId, key)
      }
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    this.#cache.delete(projectId)
  }

  /**
   * WS-I 0.15: register keys a website or the code extractor reports as missing. Creates only keys that do not exist
   * (marked `status: 'new'` with `source`), with `defaultValue` as the text in `lang` (default: the project's default
   * language); existing keys are left alone and listed in `existing`. All or nothing: an invalid item fails the batch.
   * Idempotent: sending the same batch again creates nothing.
   */
  register(project: Project, keys: unknown, opts: { source?: 'auto' | 'extract'; lang?: string; dryRun?: boolean; author?: string | null; batch?: number } = {}) {
    const example = '{ "keys": [{ "key": "nav.contact", "defaultValue": "Contact", "description"?: "Main menu", "params"?: ["name"] }] }'
    if (!Array.isArray(keys)) throw new SepareError(400, 'bad_request', `Body must be ${example}`)
    const L = REGISTER_LIMITS
    const max = opts.batch ?? L.batch
    if (keys.length > max) throw new SepareError(413, 'too_large', `At most ${max} keys per request (got ${keys.length})`, { hint: `Split the keys into batches of ${max}; the SDK reporter and separe deploy do this for you` })
    const langs = languagesOf(project)
    const lang = opts.lang || defaultOf(project)
    if (!langs.includes(lang)) throw new SepareError(422, 'unknown_locale', `Unknown language "${lang}"`, { hint: `Languages: ${langs.join(', ')}` })
    const current = new Map(this.entries(project.id).map((e) => [e.key, e]))
    const problems: { path: string; message: string }[] = []
    const items = new Map<string, MissingKey>()
    keys.forEach((raw, i) => {
      const p = `keys[${i}]`
      const it = typeof raw === 'string' ? { key: raw } : raw
      if (!isObj(it)) { problems.push({ path: p, message: 'A key is "nav.contact" or { key, defaultValue?, description?, params? }' }); return }
      for (const k of Object.keys(it)) if (!['key', 'defaultValue', 'description', 'params'].includes(k)) problems.push({ path: `${p}.${k}`, message: `Unknown field "${k}" (key, defaultValue, description, params)` })
      const key = it.key
      if (typeof key !== 'string' || !DICTIONARY_KEY_RE.test(key) || key.length > 200) { problems.push({ path: `${p}.key`, message: 'Keys are letters, digits and "_", grouped with "." or "-" (e.g. "nav.contact"), at most 200 characters' }); return }
      const dv = it.defaultValue
      if (dv !== undefined && dv !== null) {
        const issues = checkMessage(dv, `${p}.defaultValue`)
        if (issues.length) problems.push(...issues)
        else if (JSON.stringify(dv).length > L.defaultValue) problems.push({ path: `${p}.defaultValue`, message: `A default value is at most ${L.defaultValue} characters` })
      }
      if (it.description !== undefined && (typeof it.description !== 'string' || it.description.length > L.description)) problems.push({ path: `${p}.description`, message: `description is a string of at most ${L.description} characters` })
      const params = it.params
      if (params !== undefined && (!Array.isArray(params) || params.length > L.params || params.some((x) => typeof x !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(x)))) {
        problems.push({ path: `${p}.params`, message: `params lists at most ${L.params} placeholder names, e.g. ["name", "count"]` })
      }
      if (!items.has(key)) items.set(key, { key, defaultValue: dv === null ? undefined : dv as DictionaryMessage | undefined, description: it.description as string | undefined, params: params as string[] | undefined })
    })
    if (problems.length) {
      throw new SepareError(422, 'invalid_dictionary', `${problems.length} problem(s): ${problems[0].path}: ${problems[0].message}`, { details: problems, hint: example })
    }
    const created: string[] = []
    const existing: string[] = []
    const next = new Map<string, DictionaryEntry | null>()
    const now = nowIso()
    for (const it of items.values()) {
      if (current.has(it.key)) { existing.push(it.key); continue }
      // Without a description, the params the code passes tell translators which placeholders they can use.
      const params = [...new Set(it.params ?? [])].sort()
      const description = it.description?.trim() || (params.length ? `Placeholders: ${params.map((x) => `{${x}}`).join(', ')}` : '')
      next.set(it.key, {
        key: it.key, description, messages: it.defaultValue !== undefined && it.defaultValue !== '' ? { [lang]: it.defaultValue } : {},
        updatedAt: now, updatedBy: opts.author ?? null, status: 'new', source: opts.source === 'extract' ? 'extract' : 'auto', createdAt: now,
      })
      created.push(it.key)
    }
    if (created.length) {
      const pending = [...current.values()].filter((e) => e.status === 'new').length
      if (pending + created.length > L.pendingNew) {
        throw new SepareError(409, 'dictionary_new_limit', `The dictionary already has ${pending} new, unreviewed keys; at most ${L.pendingNew} may wait for review`, {
          details: { pending, limit: L.pendingNew, requested: created.length }, hint: 'Review the new strings in the Studio (Content → Dictionary → New) or mark them reviewed with set_dictionary_entries { status: "reviewed" }',
        })
      }
      if (current.size + created.length > MAX_KEYS) throw new SepareError(413, 'too_large', `A dictionary has at most ${MAX_KEYS} keys`)
    }
    if (!opts.dryRun && next.size) this.#write(project.id, next)
    return { dryRun: !!opts.dryRun, lang, created, existing }
  }

  /** WS-I 0.15: how many keys wait for review. */
  pendingCount(projectId: string): number { return this.#load(projectId).entries.filter((e) => e.status === 'new').length }

  /**
   * Messages for one language, following the fallback chain (then the default language). `fallbacks` names keys
   * served from another language; `missing` the keys with no text in any language of the chain.
   */
  resolve(project: Project, lang: string, f: { prefix?: string } = {}) {
    const chain = chainOf(project, lang)
    const messages: Record<string, DictionaryMessage> = {}
    const fallbacks: Record<string, string> = {}
    const missing: string[] = []
    for (const e of this.entries(project.id, f)) {
      const from = chain.find((l) => e.messages[l] !== undefined && e.messages[l] !== '')
      if (!from) { missing.push(e.key); continue }
      messages[e.key] = e.messages[from]
      if (from !== lang) fallbacks[e.key] = from
    }
    return { locale: lang, chain, messages, fallbacks, missing }
  }

  /** TypeScript for `separe typegen`: the key union and each key's placeholders (plural messages add `count`). */
  typegen(projectId: string): string {
    const entries = this.entries(projectId)
    const lines = ['// Generated by Separe from the UI dictionary (Content → Dictionary). Do not edit.', '']
    lines.push(`export type DictionaryKey =${entries.length ? entries.map((e) => `\n  | ${JSON.stringify(e.key)}`).join('') : ' never'}`, '')
    lines.push('export interface DictionaryParams {')
    for (const e of entries) {
      const names = new Set<string>()
      let plural = false
      for (const m of Object.values(e.messages)) { for (const n of placeholdersOf(m)) names.add(n); if (isObj(m)) plural = true }
      if (plural) names.add('count')
      const fields = [...names].sort().map((n) => `${JSON.stringify(n)}${n === 'count' && plural ? '' : '?'}: ${n === 'count' ? 'number' : 'string | number'}`)
      lines.push(`  ${JSON.stringify(e.key)}: ${fields.length ? `{ ${fields.join('; ')} }` : 'Record<string, never>'}`)
    }
    lines.push('}', '')
    return lines.join('\n')
  }

  dropProject(projectId: string) { this.db.prepare('DELETE FROM i18n_dictionary WHERE project_id = ?').run(projectId); this.#cache.delete(projectId) }
}
