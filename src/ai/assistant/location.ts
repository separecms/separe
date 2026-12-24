// TES-776: where the person is in the Studio when they send a message to the assistant. The Studio sends a `location`
// with every message (the route, the screen, its parameters and the selected rows); any client of the assistant API may.
// It is checked here (shape and size caps, unknown keys refused), compiled into the context block of the newest message
// as data (src/ai/compiler.ts: never the system prompt, so the cached prefix stays the same on every screen) and stored
// with the person's message, so the transcript shows where each question was asked.
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { wrapData } from './prompt.ts'

export type LocationValue = string | number | boolean | null | string[]
export interface AssistantLocation {
  /** The Studio route with its query, such as /p/<project>/production/trash?type=post. TES-770: left out when the person removed the screen from the context. */
  path?: string
  /** A stable id (trash, content, settings.ai) and the label the person reads (Trash, Content › Posts). TES-770: optional, like path. */
  screen?: { id: string; label: string }
  /** The dataset and type, and the list's filters, search and sort. */
  params?: Record<string, LocationValue>
  /** The selected rows: up to MAX_SELECTED ids and how many are selected in all. */
  selection?: { ids: string[]; count: number }
}
/** The location as stored with the person's message: also the document that was open, and (TES-770) the run it was about. */
export type StoredLocation = AssistantLocation & { documentId?: string; run?: { kind: string; id: string; label: string } }

export const LOCATION_LIMITS = { path: 512, screenId: 64, label: 120, params: 24, paramKey: 40, value: 300, list: 20, selected: 50, id: 200, json: 8_000 } as const
const KEYS = ['path', 'screen', 'params', 'selection'] as const
const SCREEN_ID = /^[a-z][a-z0-9._-]*$/
const PARAM_KEY = /^[A-Za-z][\w.-]*$/
const SHAPE = '{ path?, screen?: { id, label }, params?: { <name>: string | number | boolean | null | string[] }, selection?: { ids, count? } } (at least one of them)'

const invalid = (field: string, problem: string) => new SepareError(400, 'invalid_location', `location${field ? `.${field}` : ''} ${problem}`, {
  details: { field: `location${field ? `.${field}` : ''}` },
  hint: `Send location as ${SHAPE}, or leave it out. Limits: path ${LOCATION_LIMITS.path} characters, ${LOCATION_LIMITS.params} params of up to ${LOCATION_LIMITS.value} characters, ${LOCATION_LIMITS.selected} selected ids.`,
})
const unknownKeys = (o: Record<string, unknown>, allowed: readonly string[], field: string) => {
  const extra = Object.keys(o).filter((k) => !allowed.includes(k))
  if (extra.length) throw invalid(field, `has unknown key${extra.length === 1 ? '' : 's'} ${extra.map((k) => JSON.stringify(k.slice(0, 40))).join(', ')}`)
}
const text = (v: unknown, field: string, max: number, required = true): string => {
  if (typeof v !== 'string' || (required && !v.trim())) throw invalid(field, 'must be a non-empty string')
  if (v.length > max) throw invalid(field, `is over ${max} characters`)
  return v
}

/** The location of a request body: null when left out; 400 invalid_location when its shape or size is wrong. */
export function parseLocation(raw: unknown): AssistantLocation | null {
  if (raw === undefined || raw === null) return null
  if (!isObj(raw)) throw invalid('', 'must be an object')
  if (JSON.stringify(raw).length > LOCATION_LIMITS.json) throw invalid('', `is over ${LOCATION_LIMITS.json} characters as JSON`)
  unknownKeys(raw, KEYS, '')
  // TES-770: every part is optional (the person removes the screen or the selection from the context before sending);
  // an empty location is refused, so a client leaves it out instead.
  if (!KEYS.some((k) => raw[k] !== undefined)) throw invalid('', 'is empty')
  const out: AssistantLocation = {}
  if (raw.path !== undefined) {
    const path = text(raw.path, 'path', LOCATION_LIMITS.path)
    if (!path.startsWith('/')) throw invalid('path', 'must start with /')
    out.path = path
  }
  if (raw.screen !== undefined) {
    if (!isObj(raw.screen)) throw invalid('screen', 'must be an object { id, label }')
    unknownKeys(raw.screen, ['id', 'label'], 'screen')
    const id = text(raw.screen.id, 'screen.id', LOCATION_LIMITS.screenId)
    if (!SCREEN_ID.test(id)) throw invalid('screen.id', 'must be lowercase letters, digits, ".", "_" or "-", starting with a letter')
    out.screen = { id, label: text(raw.screen.label, 'screen.label', LOCATION_LIMITS.label).trim() }
  }
  if (raw.params !== undefined) {
    if (!isObj(raw.params)) throw invalid('params', 'must be an object')
    const entries = Object.entries(raw.params)
    if (entries.length > LOCATION_LIMITS.params) throw invalid('params', `has more than ${LOCATION_LIMITS.params} keys`)
    const params: Record<string, LocationValue> = {}
    for (const [k, v] of entries) {
      if (k.length > LOCATION_LIMITS.paramKey || !PARAM_KEY.test(k)) throw invalid('params', `has a bad key ${JSON.stringify(k.slice(0, 40))} (letters, digits, ".", "_" or "-", at most ${LOCATION_LIMITS.paramKey})`)
      if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) params[k] = v
      else if (typeof v === 'string') params[k] = text(v, `params.${k}`, LOCATION_LIMITS.value, false)
      else if (Array.isArray(v)) {
        if (v.length > LOCATION_LIMITS.list) throw invalid(`params.${k}`, `has more than ${LOCATION_LIMITS.list} items`)
        params[k] = v.map((x, i) => text(x, `params.${k}[${i}]`, LOCATION_LIMITS.value, false))
      } else throw invalid(`params.${k}`, 'must be a string, number, boolean, null or a list of strings')
    }
    if (entries.length) out.params = params
  }
  if (raw.selection !== undefined) {
    if (!isObj(raw.selection)) throw invalid('selection', 'must be an object { ids, count? }')
    unknownKeys(raw.selection, ['ids', 'count'], 'selection')
    const ids = raw.selection.ids
    if (!Array.isArray(ids)) throw invalid('selection.ids', 'must be a list of ids')
    if (ids.length > LOCATION_LIMITS.selected) throw invalid('selection.ids', `has more than ${LOCATION_LIMITS.selected} ids (send the first ${LOCATION_LIMITS.selected} and the total as count)`)
    const list = ids.map((x, i) => text(x, `selection.ids[${i}]`, LOCATION_LIMITS.id))
    const count = raw.selection.count
    if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count < list.length)) throw invalid('selection.count', 'must be a whole number, at least the number of ids')
    out.selection = { ids: list, count: typeof count === 'number' ? count : list.length }
  }
  return out
}

const valueText = (v: LocationValue) => (Array.isArray(v) ? v.join(', ') : v === null ? 'none' : String(v))

/**
 * The location as the model reads it, in the context block of the newest message. Everything the client sent is data;
 * the fixed lines around it say that it replaces any earlier location and whether a document is open.
 */
export function locationText(loc: AssistantLocation, documentOpen: boolean): string {
  // TES-770: the parts the person removed from the context are not sent; the model reads that they were not shared.
  const lines = [loc.screen ? `Screen: ${loc.screen.label} (${loc.screen.id})` : 'Screen: not shared', ...(loc.path ? [`Path: ${loc.path}`] : [])]
  const params = Object.entries(loc.params ?? {}).filter(([, v]) => v !== '' && !(Array.isArray(v) && !v.length))
  if (params.length) lines.push(`Parameters: ${params.map(([k, v]) => `${k}=${valueText(v)}`).join('; ')}`)
  const sel = loc.selection
  lines.push(sel?.count ? `Selected: ${sel.count} (${sel.ids.join(', ')}${sel.count > sel.ids.length ? ', …' : ''})` : 'Selected: none shared')
  return [
    'Where the person is in the Studio now. It replaces any location given earlier in this conversation: answer questions about "this page" or "this screen" from it. Asked what is on it, answer in two or three sentences: the screen, its filters and what stands out. The person sees the rest, so do not list every row or setting.',
    wrapData('location', lines.join('\n')),
    ...(documentOpen ? [] : ['No document is open.']),
  ].join('\n')
}

/** What is stored with the person's message (and shown in the transcript): the location and the open document. */
export const storedLocation = (loc: AssistantLocation | null, documentId: string | null | undefined, run?: { kind: string; id: string; label: string } | null): StoredLocation | null =>
  loc ? { ...loc, ...(documentId ? { documentId } : {}), ...(run ? { run: { kind: run.kind, id: run.id, label: run.label } } : {}) } : null
