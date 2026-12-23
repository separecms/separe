// 2026-11-16 (owner): the narrow side sheets of Activity, the email logs and the AI log and
// conversations became detail pages with their own addresses. The pure helpers those pages share: list ↔ detail
// addresses that keep the list's search, the before/after pairs of an activity event, its one-sentence header and the
// readable names of its changed fields, an email's delivery timeline and
// a conversation's totals. Only import-free imports (lib/labels.ts): node's test runner and the server typecheck load
// it (test/detail-pages.test.ts), so the shapes it reads are spelled out here (lib/email.ts, lib/ai-governance.ts).
import { sentenceCase } from './labels.ts'

/** The parts of an email log entry (lib/email.ts EmailMessage) and its delivery events the timeline reads. */
export interface TimelineMessage {
  id: string; createdAt: string; sentAt: string | null; status: string; error: { message: string } | null
  attempts: number; nextAttemptAt: string | null; provider: string
}
export interface TimelineEvent { id: string; type: string; provider?: string; recipient: string | null; detail: string | null; occurredAt: string }
/** The parts of an assistant message (lib/ai-governance.ts ConversationMessage) the totals read. */
export interface StatsMessage {
  role: string; steps: { status: string }[]; proposals: { status: string }[]; model: string | null; error: unknown; createdAt: string
}

// ------------------------------------------------------------------------------------------------ addresses
/** The query string without some keys, with its "?" (or '' when nothing is left). */
export function searchWithout(search: string, keys: string[] = []): string {
  const q = new URLSearchParams(search)
  for (const k of keys) q.delete(k)
  const s = q.toString()
  return s ? `?${s}` : ''
}

/** A detail page's address under a list: `<list>/<id>` with the list's search (its filters and page), so the back link returns to the same list. */
export const detailHref = (list: string, id: string, search = '') => `${list.replace(/\/+$/, '')}/${encodeURIComponent(id)}${searchWithout(search)}`

/**
 * AI › Calls (Settings › AI › Calls and Server admin › AI › Calls) lists runs, calls and conversations under one
 * address (`?show=runs|calls|conversations`); a detail page lives at `<calls>/<id>` and its id prefix says what it is.
 * The back link of a detail page returns to the list it belongs to, with the filters it came with.
 */
export type AiActivityKind = 'runs' | 'calls' | 'conversations'
export const aiActivityKindOf = (id: string): AiActivityKind | null => (id.startsWith('run_') ? 'runs' : id.startsWith('aic_') ? 'calls' : id.startsWith('conv_') ? 'conversations' : null)
export function aiActivityList(base: string, search: string, show: AiActivityKind): string {
  const q = new URLSearchParams(search)
  q.set('show', show)
  return `${base.replace(/\/+$/, '')}?${q.toString()}`
}

/** The Activity page's tabs; any other segment after /activity/ is an event id (`aud_…`). */
export const ACTIVITY_TABS = ['events', 'archive', 'settings', 'limits'] as const
export const isActivityTab = (seg: string | undefined) => !!seg && (ACTIVITY_TABS as readonly string[]).includes(seg)

// ------------------------------------------------------------------------------------------------ activity
export interface ChangePair { field: string; before: unknown; after: unknown }
const PAIRS: [string, string][] = [['before', 'after'], ['from', 'to'], ['old', 'new'], ['previous', 'next']]
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * The before/after values an event's details carry: `{ from, to }` (an email change, the site address), `{ before,
 * after }`, or a map of fields each with such a pair (`{ changes: { title: { from, to } } }`). Document edits keep field
 * paths only, never values; their diff is the document's history.
 */
export function eventChanges(details: Record<string, unknown> | null | undefined): ChangePair[] {
  if (!isObj(details)) return []
  const out: ChangePair[] = []
  const pairOf = (o: Record<string, unknown>) => PAIRS.find(([a, b]) => a in o && b in o)
  const top = pairOf(details)
  if (top) out.push({ field: '', before: details[top[0]], after: details[top[1]] })
  for (const key of ['changes', 'diff', 'fields']) {
    const m = details[key]
    if (!isObj(m)) continue
    for (const [field, v] of Object.entries(m)) {
      if (!isObj(v)) continue
      const p = pairOf(v)
      if (p) out.push({ field, before: v[p[0]], after: v[p[1]] })
    }
  }
  return out
}

/** A value of a before/after pair as one line of text ('' for nothing). */
export function changeText(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return JSON.stringify(v)
}

/** One piece of an event's sentence: the actor, plain text, the target (linked when the page can open it) or the channel. */
export interface SentencePart { kind: 'actor' | 'text' | 'target' | 'channel' | 'person'; text: string }
export interface SentenceInput {
  /** Who acted ("Demo agent", "Jan Horecny", the automation's name). */
  actor: string
  /** The server's sentence without the actor ("Created “An alt text checklist” (post) with create_document"). */
  summary: string
  targetLabel: string | null
  docType: string | null
  tool: string | null
  via: string
  /** 0.121 (H): the person an agent acted for: "Claude Code for Jan Horecny". */
  behalf?: string | null
}
/** How the actor acted, after the sentence ("via MCP"); nothing for the server itself. */
export const CHANNEL_PHRASE: Record<string, string> = {
  studio: 'in the Studio', mcp: 'via MCP', api: 'via the API', cli: 'via the CLI', automation: 'via an automation', plugin: 'via a plugin', webhook: 'via a webhook', chat: 'via chat',
}
/** First words of the server's sentences that are a verb the actor did (src/activity/summary.ts). */
const VERBS = new Set(['Added', 'Approved', 'Archived', 'Asked', 'Called', 'Changed', 'Checked', 'Created', 'Tried', 'Read', 'Deleted', 'Disabled', 'Discarded', 'Downloaded', 'Duplicated', 'Edited', 'Enabled',
  'Exported', 'Invited', 'Permanently', 'Published', 'Ran', 'Rejected', 'Removed', 'Replaced', 'Restored', 'Saved', 'Scheduled', 'Set', 'Signed', 'Unpublished',
  'Updated', 'Uploaded', 'Viewed', 'Was'])
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The event as one plain sentence: "Demo agent created *An alt text checklist for editors* via MCP". The actor leads
 * when the server's sentence starts with a verb ("Published …", "Ran create_document"); otherwise it follows ("Project
 * archived: Acme, by Jan"), and it is left out when the sentence already names it (an automation's run). The document
 * type and the MCP tool the server appends are left to the chips and facts; the target's label becomes its own part
 * (without the quotes) so the page can link it.
 */
export function eventSentence(e: SentenceInput): SentencePart[] {
  let text = e.summary.trim()
  if (e.tool) text = text.replace(new RegExp(` with ${esc(e.tool)}$`), '')
  if (e.docType) text = text.replace(new RegExp(` \\(${esc(e.docType)}\\)$`), '')
  const first = text.split(/\s/)[0] ?? ''
  const verbLed = VERBS.has(first) || (first === 'Failed' && /^Failed to /.test(text))
  const body: SentencePart[] = []
  const label = e.targetLabel
  const quoted = label ? [`“${label}”`, `“${label.slice(0, 120)}…”`, label].find((x) => text.includes(x)) : undefined
  const sentence = verbLed ? text.charAt(0).toLowerCase() + text.slice(1) : text
  if (quoted && label) {
    const i = sentence.indexOf(quoted)
    if (i > 0) body.push({ kind: 'text', text: sentence.slice(0, i) })
    body.push({ kind: 'target', text: quoted.startsWith('“') ? quoted.slice(1, -1) : quoted })
    if (i + quoted.length < sentence.length) body.push({ kind: 'text', text: sentence.slice(i + quoted.length) })
  } else body.push({ kind: 'text', text: sentence })
  const named = !verbLed && !!e.actor && text.includes(e.actor)
  const who: SentencePart[] = [{ kind: 'actor', text: e.actor }, ...(e.behalf ? [{ kind: 'text' as const, text: ' for ' }, { kind: 'person' as const, text: e.behalf }] : [])]
  const parts: SentencePart[] = verbLed ? [...who, { kind: 'text', text: ' ' }, ...body]
    : named ? body : [...body, { kind: 'text', text: ', by ' }, ...who]
  const channel = CHANNEL_PHRASE[e.via]
  // "Jan signed in to the Studio", not "signed in in the Studio".
  if (channel) parts.push({ kind: 'text', text: ' ' }, { kind: 'channel', text: / in$/.test(text) && channel.startsWith('in ') ? `to ${channel.slice(3)}` : channel })
  return parts
}
/** The sentence as plain text (for titles and tests). */
export const sentenceText = (parts: SentencePart[]) => parts.map((p) => p.text).join('')

/** The parts of a schema (lib/schema-types.ts SchemaDef) a field label reads. */
export interface LabelField { name?: string; type: string; title?: string; fields?: LabelField[]; of?: LabelField[] }
export interface LabelSchema { types: { name: string; title?: string; fields?: LabelField[] }[] }
/** Readable names of the system fields a document carries. */
export const SYSTEM_FIELD_LABEL: Record<string, string> = {
  _id: 'ID', _type: 'Type', _rev: 'Revision', _key: 'Key', _createdAt: 'Created at', _updatedAt: 'Updated at', _lang: 'Language', _sites: 'Sites', _ai: 'AI content',
  _translationOf: 'Translation of', _visibleFrom: 'Visible from', _visibleUntil: 'Visible until', _hidden: 'Hidden', _ref: 'Reference', _weak: 'Weak reference',
  _originalId: 'Original ID', _submission: 'Submission', _syncUnlinked: 'Unlinked from sync', _status: 'Status',
}

/**
 * A changed field's name as the editor shows it: the schema titles along the path ("Body › Text" for `body[3].text`,
 * "SEO › Description" for `seo.description`), readable names for system fields (`_lang` → "Language"), and the field
 * name made readable where the schema does not say (another type, a removed field).
 */
export function fieldLabel(path: string, type: string | null, schema?: LabelSchema | null): string {
  const named = (t: string) => schema?.types.find((x) => x.name === t)
  const fieldsOf = (f: LabelField): LabelField[] => {
    if (f.fields?.length) return f.fields
    if (f.of?.length) return f.of.flatMap((m) => fieldsOf(m))
    return named(f.type)?.fields ?? []
  }
  let fields: LabelField[] = (type && named(type)?.fields) || []
  const out: string[] = []
  for (const raw of path.split('.')) {
    const seg = raw.replace(/\[.*?\]/g, '')
    if (!seg) continue
    if (seg.startsWith('_')) { out.push(SYSTEM_FIELD_LABEL[seg] ?? sentenceCase(seg.slice(1))); fields = []; continue }
    const f = fields.find((x) => x.name === seg)
    out.push(f?.title || sentenceCase(seg))
    fields = f ? fieldsOf(f) : []
  }
  return out.join(' › ') || path
}

/**
 * TES-472: a validation issue's field as people read it: the schema titles along the path, the language of a
 * localized value in brackets (`title.sk` → "Title (SK)"), "Document" for issues about the whole document.
 */
export function issueFieldLabel(path: string, type: string | null, schema: LabelSchema | null | undefined, locales: string[]): string {
  if (!path) return 'Document'
  const segs = path.split('.')
  const last = segs.length > 1 ? segs[segs.length - 1] : ''
  if (last && locales.includes(last)) return `${fieldLabel(segs.slice(0, -1).join('.'), type, schema)} (${last.toUpperCase()})`
  return fieldLabel(path, type, schema)
}

/**
 * TES-884: an issue's message in plain words. A required field without a message of its own reads "<Title> is required"
 * ("Byline is required"), with the label issueFieldLabel gives; other issues keep their message.
 */
export function issueText(i: { code: string; message?: string | null }, label: string): string {
  if (i.code === 'required' && (!i.message || i.message === 'Required')) return `${label} is required`
  return i.message || label
}

export interface ChangedField { label: string; /** The path with array positions and keys left out (`body[].text`). */ path: string; paths: string[] }
/**
 * The changed fields of an event, one row per field: the paths of the same field (`body[_key=="a"]`, `body[_key=="b"]`)
 * share a row with all their paths, in the order they first appear.
 */
export function changedFields(paths: string[], label: (path: string) => string): ChangedField[] {
  const rows = new Map<string, ChangedField>()
  for (const p of paths) {
    const path = p.replace(/\[[^\]]*\]/g, '[]')
    const row = rows.get(path)
    if (row) row.paths.push(p)
    else rows.set(path, { label: label(p), path, paths: [p] })
  }
  return [...rows.values()]
}

// ------------------------------------------------------------------------------------------------ email
export interface TimelineEntry { id: string; at: string; kind: 'created' | 'sent' | 'event' | 'failed' | 'retry'; label: string; detail?: string | null; tone: 'ok' | 'bad' | 'warn' | 'muted' }
const BAD_EVENTS = new Set(['bounced', 'bounce', 'complained', 'complaint', 'failed', 'dropped', 'rejected'])
const OK_EVENTS = new Set(['delivered', 'opened', 'clicked', 'sent', 'accepted'])

/**
 * An email's life, oldest first: logged, sent (or failed), each delivery event the provider reported, and the next
 * retry while it waits. Events with the same time keep the provider's order.
 */
export function emailTimeline(m: TimelineMessage, events: TimelineEvent[]): TimelineEntry[] {
  const out: TimelineEntry[] = [{ id: `${m.id}:created`, at: m.createdAt, kind: 'created', label: 'Logged', detail: m.provider ? `through ${m.provider}` : null, tone: 'muted' }]
  if (m.sentAt) out.push({ id: `${m.id}:sent`, at: m.sentAt, kind: 'sent', label: m.status === 'captured' ? 'Kept in the dev inbox' : 'Handed to the transport', detail: m.attempts > 1 ? `after ${m.attempts} attempts` : null, tone: 'ok' })
  for (const e of events) {
    const t = e.type.toLowerCase()
    out.push({ id: e.id, at: e.occurredAt, kind: 'event', label: e.type.charAt(0).toUpperCase() + e.type.slice(1), detail: [e.recipient, e.detail].filter(Boolean).join(' · ') || null, tone: BAD_EVENTS.has(t) ? 'bad' : OK_EVENTS.has(t) ? 'ok' : 'muted' })
  }
  if (m.status === 'failed' || m.status === 'suppressed') out.push({ id: `${m.id}:failed`, at: m.sentAt ?? m.createdAt, kind: 'failed', label: m.status === 'suppressed' ? 'Suppressed' : 'Failed', detail: m.error?.message ?? null, tone: m.status === 'suppressed' ? 'warn' : 'bad' })
  const sorted = out.map((e, i) => ({ e, i })).sort((a, b) => Date.parse(a.e.at) - Date.parse(b.e.at) || a.i - b.i).map((x) => x.e)
  if (m.status === 'queued' && m.nextAttemptAt) sorted.push({ id: `${m.id}:retry`, at: m.nextAttemptAt, kind: 'retry', label: 'Next attempt', detail: m.error?.message ?? null, tone: 'warn' })
  return sorted
}

/** TES-941: the timeline of a channel message (a notification delivery): queued, how it ended, the next attempt. */
export function deliveryTimeline(d: { id: string; status: string; createdAt: string; completedAt?: string | null; attempts: number; nextAttemptAt: string | null; lastError: string | null; lastResponse: string | null }): TimelineEntry[] {
  const out: TimelineEntry[] = [{ id: `${d.id}:created`, at: d.createdAt, kind: 'created', label: 'Queued', detail: null, tone: 'muted' }]
  const attempts = d.attempts > 1 ? `after ${d.attempts} attempts` : null
  if (d.status === 'sent') out.push({ id: `${d.id}:sent`, at: d.completedAt ?? d.createdAt, kind: 'sent', label: 'Sent', detail: [attempts, d.lastResponse].filter(Boolean).join(' · ') || null, tone: 'ok' })
  if (d.status === 'failed') out.push({ id: `${d.id}:failed`, at: d.completedAt ?? d.createdAt, kind: 'failed', label: 'Failed', detail: [attempts, d.lastError].filter(Boolean).join(' · ') || null, tone: 'bad' })
  if (d.status === 'skipped') out.push({ id: `${d.id}:skipped`, at: d.completedAt ?? d.createdAt, kind: 'failed', label: 'Skipped', detail: d.lastError, tone: 'warn' })
  if (d.status === 'pending' && d.nextAttemptAt) out.push({ id: `${d.id}:retry`, at: d.nextAttemptAt, kind: 'retry', label: 'Next attempt', detail: d.lastError, tone: 'warn' })
  return out
}

// ------------------------------------------------------------------------------------------------ AI conversations
export interface ConversationStats { turns: number; steps: number; failedSteps: number; proposals: Record<string, number>; models: string[]; errors: number; firstAt: string | null; lastAt: string | null }

/** Totals a transcript shows above its messages: turns, tool steps, proposals by status, models and errors. */
export function conversationStats(messages: StatsMessage[]): ConversationStats {
  const proposals: Record<string, number> = {}
  const models: string[] = []
  let steps = 0, failedSteps = 0, errors = 0, turns = 0
  for (const m of messages) {
    if (m.role === 'user') turns++
    steps += m.steps.length
    failedSteps += m.steps.filter((s) => s.status === 'error').length
    for (const p of m.proposals) proposals[p.status] = (proposals[p.status] ?? 0) + 1
    if (m.model && !models.includes(m.model)) models.push(m.model)
    if (m.error) errors++
  }
  const times = messages.map((m) => m.createdAt).filter(Boolean).sort()
  return { turns, steps, failedSteps, proposals, models, errors, firstAt: times[0] ?? null, lastAt: times.at(-1) ?? null }
}
