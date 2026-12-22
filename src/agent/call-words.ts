// TES-933: what a held call of a document tool does, in one line and one sentence, and how values read on a card
// (src/agent/call-preview.ts uses both). The words are Separe's own. A name that comes from data (a title, a value) is
// never mixed into them bare: it goes in quotes through `quoted`, which it cannot close, or into a labelled value.
import { isSecretName, isCredentialValue, redactText, REDACTED } from '../lib/redact.ts'
import { isObj } from '../lib/json.ts'
import { readerDate } from '../lib/time-zone.ts'
import type { ToolExplain } from '../mcp/registry.ts'

/** Characters that change how the text around them reads: controls, zero-width and text-direction marks. */
const UNSEEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g
/** Text from data as one plain line, at most `max` characters; `cut` tells that some of it is missing. */
export function plainLine(s: string, max: number): { text: string; cut: boolean } {
  const one = s.slice(0, max * 8).replace(UNSEEN, '').replace(/\s+/g, ' ').trim()
  return one.length > max || s.length > max * 8 ? { text: `${one.slice(0, max - 1).trimEnd()}…`, cut: true } : { text: one, cut: false }
}
/** A name from data inside a sentence of the card: “…”, with its own double quotes made single so it cannot end early. */
export const quoted = (s: string, max = 80) => `“${plainLine(s, max).text.replace(/["“”„‟«»]/g, "'")}”`

/** "ifVersion" → "If version", "project_ids" → "Project ids". */
export function argLabel(name: string): string {
  const words = plainLine(name, 60).text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export interface Readable { text: string; cut: boolean }
/**
 * A value as a person reads it: text, Yes or No, a slug's text, rich text as its words, a reference by its title, an
 * object as "Label: value; Label: value". Never JSON. Secrets are masked. `cut` when something is left out.
 */
export function readable(v: unknown, o: { max: number; title?: (id: string) => string | null }, depth = 0): Readable {
  if (v === true) return { text: 'Yes', cut: false }
  if (v === false) return { text: 'No', cut: false }
  if (v === null || v === undefined || v === '') return { text: 'Empty', cut: false }
  if (typeof v === 'number') return { text: String(v), cut: false }
  if (typeof v === 'string') return isCredentialValue(v) ? { text: REDACTED, cut: false } : plainLine(redactText(v), o.max)
  if (depth > 4) return { text: '…', cut: true }
  const join = (parts: Readable[], by: string): Readable => { const all = plainLine(parts.map((p) => p.text).join(by), o.max); return { text: all.text, cut: all.cut || parts.some((p) => p.cut) } }
  if (Array.isArray(v)) {
    if (!v.length) return { text: 'None', cut: false }
    const some = v.slice(0, 20).map((x) => readable(x, o, depth + 1))
    const r = join(some, v.some((x) => isObj(x)) ? ' · ' : ', ')
    return { text: r.text, cut: r.cut || v.length > 20 }
  }
  if (!isObj(v)) return plainLine(String(v), o.max)
  if (v._type === 'block' && Array.isArray(v.children)) return plainLine(redactText(v.children.map((c) => (isObj(c) && typeof c.text === 'string' ? c.text : '')).join('')), o.max)
  if (typeof v.current === 'string' && Object.keys(v).every((k) => k === 'current' || k === '_type')) return readable(v.current, o, depth)
  if (typeof v._ref === 'string') { const id = v._ref.replace(/^drafts\./, ''); return plainLine(o.title?.(id) || id, o.max) }
  if (isObj(v.asset) && typeof v.asset._ref === 'string') return readable(v.asset, o, depth)
  const entries = Object.entries(v).filter(([k]) => k !== '_key' && k !== '_type')
  if (!entries.length) return { text: 'Empty', cut: false }
  return join(entries.slice(0, 20).map(([k, x]) => { const r = isSecretName(k) ? { text: REDACTED, cut: false } : readable(x, o, depth + 1); return { text: `${argLabel(k)}: ${r.text}`, cut: r.cut } }).concat(entries.length > 20 ? [{ text: '…', cut: true }] : []), '; ')
}

// ---------------------------------------------------------------- what each document tool does

const base = (id: unknown) => (typeof id === 'string' && id ? id.replace(/^drafts\./, '') : null)
const list = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).map(base).filter((x): x is string => !!x))]
const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : [])

/** Arguments that name documents in every tool. */
const DOC_ARGS = ['documentId', 'documentIds', 'publishedId', 'draftId', 'pageId']
/** Tools whose `id` or `ids` are documents (elsewhere an id may be an automation, a release, a comment, …). */
const ID_IS_DOCUMENT = new Set(['publish', 'unpublish', 'discard_draft', 'delete_document', 'edit_document', 'run_bulk_action', 'restore_revision', 'move_page', 'sync_page_structure',
  'copy_locale_values', 'set_translation_sync', 'add_correction', 'share_document', 'unshare_document', 'start_translation_job', 'seo_card_regenerate', 'update_note', 'delete_note', 'set_note_reminder', 'clean_up_document_data'])
const mutationId = (m: Record<string, unknown>) => { const x = Object.values(m).find(isObj); return x ? base(x.id ?? x._id) : null }

/** The documents a call names, each once, and the arguments that name nothing else (the card lists the documents instead). */
export function callDocuments(tool: string, args: Record<string, unknown>): { ids: string[]; args: string[] } {
  const named = [...DOC_ARGS, ...(ID_IS_DOCUMENT.has(tool) ? ['id', 'ids'] : [])].filter((k) => list(args[k]).length)
  const ids = named.flatMap((k) => list(args[k]))
  if (tool === 'run_document_actions') ids.push(...objects(args.actions).flatMap((a) => list(a.publishedId ?? a.draftId ?? a.id)))
  if (tool === 'mutate') ids.push(...objects(args.mutations).flatMap((m) => list(mutationId(m))))
  if (tool === 'add_to_release') ids.push(...objects(args.documents).flatMap((d) => list(d.documentId)))
  return { ids: [...new Set(ids)], args: named }
}

/** The fields a create or an edit writes, by path; undefined for other tools. */
export function writtenFields(tool: string, args: Record<string, unknown>): { arg: string; values: Record<string, unknown> }[] {
  if (tool === 'create_document' && isObj(args.attributes)) return [{ arg: 'attributes', values: args.attributes }]
  if (tool !== 'edit_document') return []
  return [...(isObj(args.set) ? [{ arg: 'set', values: args.set }] : []), ...(Array.isArray(args.unset) ? [{ arg: 'unset', values: Object.fromEntries(args.unset.filter((p) => typeof p === 'string').map((p) => [p, null])) }] : [])]
}

export interface Words { /** "1 post", "3 documents" */ n: (count: number) => string; count: number; /** Documents of the call without a published version (a discard deletes them); null: unknown to the viewer. */ unpublished: number }
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** One action of run_document_actions, said as an order; null for one this table does not know. */
const ACTIONS: Record<string, string> = {
  create: 'Create a draft', edit: 'Change a draft', publish: 'Publish a document', unpublish: 'Take a document off the website', discard: 'Throw away the unpublished changes of a document', delete: 'Delete a document (it goes to the Trash)',
  'version.create': 'Add a document to a release', 'version.replace': 'Replace a document in a release', 'version.discard': 'Remove a document from a release', 'version.unpublish': 'Plan to take a document off the website with a release',
  'release.create': 'Create a release', 'release.edit': 'Change a release', 'release.publish': 'Publish a release: all of its documents go live', 'release.schedule': 'Schedule a release to publish on its own', 'release.unschedule': 'Unschedule a release',
  'release.archive': 'Archive a release', 'release.unarchive': 'Bring back an archived release', 'release.delete': 'Delete a release', 'release.revert': 'Undo a published release',
  restore: 'Restore an older version into a draft', translate: 'Create a translation as a draft', duplicate: 'Duplicate a document as a draft',
  visibility: 'Change who can read a document', correction: 'Add a note for readers to a document',
}
const shortAction = (t: unknown) => String(t ?? '').replace(/^(sanity|separe)\.action\.(document\.)?/, '')

/** An action list in one line per kind: "Publish a document (3 times)"; an unknown one by its own name, in quotes. */
function actionPoints(actions: Record<string, unknown>[]): string[] {
  const counts = new Map<string, number>()
  for (const a of actions) { const k = shortAction(a.actionType); counts.set(k, (counts.get(k) ?? 0) + 1) }
  return [...counts].slice(0, 12).map(([k, n]) => `${Object.hasOwn(ACTIONS, k) ? ACTIONS[k] : `Run the action ${quoted(k, 60)}`}${n > 1 ? ` (${n} times)` : ''}`)
}
const MUTATIONS: Record<string, string> = { create: 'Create a document', createOrReplace: 'Create a document, or replace the whole stored one', createIfNotExists: 'Create a document if it does not exist', patch: 'Change a document', delete: 'Delete a document' }

/** A tool's words; `values`: what its nested arguments write, shown as one labelled value. */
export type CallWords = ToolExplain & { values?: unknown[] }
const without = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))
const filled = (l: Record<string, unknown>[]) => l.filter((o) => Object.keys(o).length)
/** Tools with words of their own; every other tool has its title, its description and its labelled values. */
const WORDS: Record<string, (a: Record<string, unknown>, w: Words) => CallWords | undefined> = {
  publish: (_a, w) => ({ headline: `Publish ${w.n(w.count)} now`, consequence: 'What readers see changes at once.' }),
  unpublish: (_a, w) => ({ headline: `Take ${w.n(w.count)} off the website`, consequence: `Readers cannot open ${w.count === 1 ? 'it' : 'them'} any more. The content stays as a draft.` }),
  discard_draft: (_a, w) => ({ headline: `Throw away the unpublished changes of ${w.n(w.count)}`, consequence: w.unpublished ? `${w.unpublished === w.count ? (w.count === 1 ? 'It was' : 'They were') : `${w.unpublished} of them ${w.unpublished === 1 ? 'was' : 'were'}`} never published: the whole document goes to the Trash.` : 'What is published stays as it is.' }),
  delete_document: (a, w) => ({ headline: `Delete ${w.n(w.count)}`, consequence: `${w.count === 1 ? 'It goes' : 'They go'} off the website and to the Trash.${a.force === true ? ' Published documents that refer to it keep a broken link.' : ''}` }),
  create_document: (_a, w) => ({ headline: `Create ${w.n(1)} as a draft`, consequence: 'Nothing is published.' }),
  edit_document: (_a, w) => ({ headline: `Change the draft of ${w.n(1)}`, consequence: 'What is published stays as it is.' }),
  schedule_document: (a, w) => {
    const at = typeof a.at === 'string' && Number.isFinite(Date.parse(a.at)) ? readerDate(a.at, { locale: 'en', timeZone: zone(a.timezone), time: true }) : null
    return { headline: `${a.action === 'unpublish' ? `Take ${w.n(1)} off the website` : `Publish ${w.n(1)}`} later`, ...(at ? { points: [`On ${at}, on its own.`] } : {}), consequence: a.action === 'unpublish' ? 'Readers cannot open it from then on.' : 'The draft goes live as it is at that time.' }
  },
  add_to_release: (_a, w) => ({ headline: `Add ${w.n(w.count)} to a release`, consequence: 'Nothing goes live until the release is published.' }),
  run_document_actions: (a) => { const list = objects(a.actions); return list.length ? { headline: `Run ${many(list.length, 'action')}`, points: actionPoints(list), covers: ['actions'], values: filled(list.map((x) => without(x, ['actionType', 'publishedId', 'draftId']))) } : undefined },
  mutate: (a) => {
    const list = objects(a.mutations), counts = new Map<string, number>()
    for (const m of list) { const k = Object.keys(m)[0] ?? ''; counts.set(k, (counts.get(k) ?? 0) + 1) }
    return list.length ? { headline: `Write ${many(list.length, 'change')} straight to the content`, points: [...counts].slice(0, 12).map(([k, n]) => `${Object.hasOwn(MUTATIONS, k) ? MUTATIONS[k] : `Run ${quoted(k, 60)}`}${n > 1 ? ` (${n} times)` : ''}`), consequence: 'A change to a published document is live at once.', covers: ['mutations'],
      values: filled(list.filter((m) => !('delete' in m)).map((m) => { const x = Object.values(m).find(isObj); return x ? without(x, ['id', '_id']) : {} })) } : undefined
  },
  run_bulk_action: (a, w) => {
    if (a.action === 'publish') return { ...WORDS.publish(a, w), covers: ['action'] }
    if (a.action === 'unpublish') return { ...WORDS.unpublish(a, w), covers: ['action'] }
    if (a.action === 'trash') return { ...WORDS.delete_document(a, w), covers: ['action'] }
    if (a.action === 'addToRelease') return { ...WORDS.add_to_release(a, w), covers: ['action'] }
    if (a.action === 'setField') return { headline: `Set a field in the drafts of ${w.n(w.count)}`, consequence: 'What is published stays as it is.', covers: ['action'] }
    if (a.action === 'runAction') return { headline: `Run a saved AI action on ${w.n(w.count)}`, consequence: 'It uses the AI budget and writes into the drafts.', covers: ['action'] }
    return undefined
  },
  restore_revision: (_a, w) => ({ headline: `Restore an older version of ${w.n(1)}`, consequence: 'It replaces the draft. What is published stays as it is.' }),
}
const zone = (z: unknown): string => { try { new Intl.DateTimeFormat('en', { timeZone: String(z ?? 'UTC') }); return String(z ?? 'UTC') } catch { return 'UTC' } }

/** The words of a call, or undefined for a tool without any here. */
export const callWords = (tool: string, args: Record<string, unknown>, w: Words): CallWords | undefined => (Object.hasOwn(WORDS, tool) ? WORDS[tool](args, w) : undefined)

// ---------------------------------------------------------------- what the assistant is doing now

/** The words a search looks for, in quotes: `for “pricing”`. */
const searched = (a: Record<string, unknown>) => { const q = a.q ?? a.query ?? a.text; return typeof q === 'string' && q.trim() ? ` for ${quoted(readable(q, { max: 60 }).text, 60)}` : '' }
const DOING: Record<string, (a: Record<string, unknown>) => string> = {
  get_schema: () => 'Reading the content model', query: () => 'Looking through the content', load_tools: () => 'Getting the tools it needs', read_result: () => 'Reading a long result',
  get_documents: (a) => (list(a.ids).length > 1 ? `Reading ${many(list(a.ids).length, 'document')}` : 'Reading a document'), get_document: () => 'Reading a document',
  search_documents: (a) => `Searching the content${searched(a)}`, search_knowledge: (a) => `Searching the knowledge base${searched(a)}`, search_docs: (a) => `Searching the Separe documentation${searched(a)}`,
  read_docs: () => 'Reading the Separe documentation', read_page: () => 'Reading a page', list_child_pages: () => 'Looking at the pages below', read_instruction: () => 'Reading an instruction',
  propose_edit: () => 'Writing a change for you to check', propose_create: () => 'Writing a new document for you to check', propose_schema_change: () => 'Preparing a schema change for you to check',
  propose_instruction: () => 'Offering to remember something', delegate_to_agent: () => 'Asking another agent',
}
/**
 * TES-934: what a call does while it runs, as one line a person reads in the chat: "Searching the content for “pricing”".
 * A call with a card's headline (WORDS) is being prepared: the assistant holds it for the person. Any other tool is named
 * by its title, never by its id.
 */
export function doingWords(t: { name: string; title?: string }, args: Record<string, unknown>): string {
  if (Object.hasOwn(DOING, t.name)) return DOING[t.name](args)
  const count = Math.max(1, callDocuments(t.name, args).ids.length)
  const headline = callWords(t.name, args, { count, unpublished: 0, n: (n) => many(n, 'document') })?.headline
  return headline ? `Preparing: ${headline}` : `Using ${quoted(t.title ?? argLabel(t.name), 60)}`
}
