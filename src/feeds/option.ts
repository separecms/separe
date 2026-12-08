// 0.99 (TES-557): `options.feed` on a document type (the schema's part of the feed configuration, src/feeds/config.ts).
// No imports beyond types and lib/json: the schema's meta-validation (src/schema/dates.ts) loads it.
import type { TypeDef } from '../schema/types.ts'
import type { MetaIssue } from '../schema/fields/index.ts'
import { isObj, type Obj } from '../lib/json.ts'

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100
const MAX_TITLE = 200
const MAX_DESCRIPTION = 1000

/** The parts of an item and the fields they come from (`options.feed.fields`; defaults from the type). */
export interface FeedFields { title?: string; summary?: string; content?: string; image?: string; author?: string; categories?: string[]; published?: string; updated?: string }
export interface FeedOption extends FeedOptionValues { enabled?: boolean; fields?: FeedFields }

const FIELD_KEYS = ['title', 'summary', 'content', 'image', 'author', 'categories', 'published', 'updated'] as const
const OPTION_KEYS = ['enabled', 'limit', 'fullContent', 'title', 'description', 'fields']

interface FeedOptionValues { limit?: number; fullContent?: boolean; title?: string; description?: string }

/** `options.feed` of a type: false (locked off), an option object (on, with defaults) or undefined (not set). */
export function feedOption(t: TypeDef | undefined): false | FeedOption | undefined {
  const o = isObj(t?.options) ? (t!.options as Obj).feed : undefined
  if (o === false) return false
  if (o === true) return {}
  return isObj(o) ? (o as FeedOption) : undefined
}

/** Meta-validation of `options.feed` (path: `types[i].options.feed`). */
export function checkFeedOption(t: TypeDef, path: string): MetaIssue[] {
  const o = isObj(t.options) ? (t.options as Obj).feed : undefined
  if (o === undefined || o === true || o === false) return []
  const p = `${path}.options.feed`
  const example = 'feed: true, false (no feed, locked) or { limit?: 1–100, fullContent?: boolean, title?, description?, fields?: { title?, summary?, content?, image?, author?, categories?: [fields], published?, updated? } }'
  if (!isObj(o)) return [{ path: p, message: `options.feed must be ${example}` }]
  const out: MetaIssue[] = []
  for (const k of Object.keys(o)) if (!OPTION_KEYS.includes(k)) out.push({ path: `${p}.${k}`, message: `Unknown feed option "${k}". ${example}` })
  for (const m of valueIssues(o, '')) out.push({ path: `${p}.${m.field}`, message: m.message })
  if (o.enabled !== undefined && typeof o.enabled !== 'boolean') out.push({ path: `${p}.enabled`, message: 'enabled must be true or false (false: the type has no feed until Settings › Feeds switches it on; use feed: false to lock it off)' })
  if (o.fields !== undefined) {
    if (!isObj(o.fields)) out.push({ path: `${p}.fields`, message: 'fields must be an object: { title?, summary?, content?, image?, author?, categories?, published?, updated? } (field names; dotted paths for summary)' })
    else {
      const names = new Set((t.fields ?? []).map((f) => f?.name))
      for (const [k, v] of Object.entries(o.fields)) {
        if (!(FIELD_KEYS as readonly string[]).includes(k)) { out.push({ path: `${p}.fields.${k}`, message: `Unknown feed field "${k}". fields takes ${FIELD_KEYS.join(', ')}` }); continue }
        const list = k === 'categories' ? (Array.isArray(v) ? v : [v]) : [v]
        for (const name of list) {
          if (typeof name !== 'string' || !name) { out.push({ path: `${p}.fields.${k}`, message: k === 'categories' ? 'categories must be a list of field names' : `${k} must name a field of the type` }); continue }
          if (!names.has(name.split('.')[0])) out.push({ path: `${p}.fields.${k}`, message: `"${name}" is not a field of ${t.name} (fields: ${[...names].filter(Boolean).join(', ')})` })
        }
      }
    }
  }
  return out
}

/** Problems with the values of a feed (limit, fullContent, title, description) at `at`. */
export function valueIssues(v: Obj, at: string): { field: string; message: string }[] {
  const out: { field: string; message: string }[] = []
  const f = (k: string) => (at ? `${at}.${k}` : k)
  if (v.limit !== undefined && v.limit !== null && (typeof v.limit !== 'number' || !Number.isInteger(v.limit) || v.limit < 1 || v.limit > MAX_LIMIT)) out.push({ field: f('limit'), message: `limit must be a whole number from 1 to ${MAX_LIMIT} (items per feed; default ${DEFAULT_LIMIT})` })
  if (v.fullContent !== undefined && v.fullContent !== null && typeof v.fullContent !== 'boolean') out.push({ field: f('fullContent'), message: 'fullContent must be true or false (true: items carry the full text as HTML)' })
  if (v.title !== undefined && v.title !== null && (typeof v.title !== 'string' || v.title.length > MAX_TITLE)) out.push({ field: f('title'), message: `title must be text of at most ${MAX_TITLE} characters` })
  if (v.description !== undefined && v.description !== null && (typeof v.description !== 'string' || v.description.length > MAX_DESCRIPTION)) out.push({ field: f('description'), message: `description must be text of at most ${MAX_DESCRIPTION} characters` })
  return out
}

