// TES-699, TES-933: what a held tool call would do, for the person who decides it. One description for every place that
// shows a held call (the assistant's card, the Inbox, a run's page, the approvals outside projects, chat channels), made
// here from the tool and its arguments and drawn by one Studio component. Universal: the tool's title, what it does, how
// strong it is and its arguments as labelled values come from the tool registry, so every tool has one without code of
// its own; the document tools have words in ./call-words.ts, and a tool adds what only it knows with `explain`
// (src/mcp/registry.ts). Computed when it is read, for the reader, never stored: titles are the ones the reader may read
// now. What a value or an argument leaves out is said in `notes`; the raw call stays one click away.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import type { ApprovalRequest } from './credentials.ts'
import { approvalTool } from '../mcp/server.ts'
import type { Tool, ToolExplain } from '../mcp/registry.ts'
import { isSecretName, redact, REDACTED } from '../lib/redact.ts'
import { pathTitle } from '../schema/builtins.ts'
import { documentReader } from './review.ts'
import type { CallCheck, CallProblem } from './call-check.ts'
import { argLabel, callDocuments, callWords, plainLine, quoted, readable, writtenFields } from './call-words.ts'

export { argLabel, quoted } from './call-words.ts'

export interface CallFact { name: string; label: string; value: string }
/** A document the call acts on. `title` null: it is gone, or not the reader's to read. */
export interface CallDocument { id: string; dataset: string; title: string | null; type: string | null; typeTitle: string | null }
export interface CallPreview extends Omit<ToolExplain, 'covers' | 'cut'> {
  /** The tool's title ("Enable or disable automation"). */
  title: string
  /** What the tool does: the first sentence of its description. */
  about: string
  /** read: changes nothing; change: writes; destructive: deletes, overwrites or switches something on or off. */
  effect: 'read' | 'change' | 'destructive'
  /** It can reach outside Separe (email, HTTP, an AI provider). */
  external: boolean
  /** The call itself is a dry run. */
  dryRun?: true
  /** The documents it acts on (the first ones; `notes` says how many more). */
  documents?: CallDocument[]
  /** The arguments as labelled values, in the order of the tool's input schema. */
  facts: CallFact[]
  /** What this description leaves out: shortened values, arguments the tool does not know, documents not listed. */
  notes?: string[]
  /** The dry run Separe made before it asked (src/agent/call-check.ts): one line, and its problems. */
  check?: { ok: boolean; text: string; problems: string[] }
}

/** Arguments that say nothing to an approver: the project is the page they are on, confirm is the agent's own tick, a dry run has its badge. */
const SKIP = new Set(['project', 'confirm', 'dryRun'])
const MAX_VALUE = 200
const MAX_DOCUMENTS = 10
const MAX_FACTS = 20
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** The tool as the description needs it (a project tool, a global tool or an agent's own). */
export type PreviewTool = Pick<Tool, 'name' | 'title' | 'description' | 'annotations' | 'inputSchema' | 'sensitiveArgs'> & { explain?: Tool['explain'] }
export interface DescribeInput {
  app: App
  tool: PreviewTool
  /** The call's arguments as made; null when the reader may not read what the call changes. */
  args: Record<string, unknown> | null
  /** Whose eyes: titles are the ones they may read. null: nobody's, so ids only. */
  reader: Access | null
  /** The dataset the call runs in when its arguments name none. */
  dataset?: string | null
  /** The organization whose name and projects may be named (TES-791). */
  organizationId?: string | null
  /** The dry run made before the hold; `own`: the reader is who it ran as. */
  check?: { result: CallCheck; own: boolean } | null
}

/**
 * TES-791: an id an approver knows by its name: "Organization: Demo organization", not "Organization id: org_default".
 * Only the organization the request belongs to (where it waits, or the organization of its project) and that
 * organization's projects are named, so a preview never reveals the name of something outside it. The raw arguments
 * keep the id.
 */
function knownName(app: App, orgId: string | null | undefined, key: string, v: unknown): CallFact | null {
  if (typeof v !== 'string' || !orgId) return null
  if (key === 'organizationId' || key === 'organization') {
    const o = v === orgId ? app.identity.orgs.get(v) : undefined
    return o ? { name: key, label: 'Organization', value: plainLine(o.name, MAX_VALUE).text } : null
  }
  if (key === 'projectId') {
    const p = app.admin.project(v)
    return p && p.organizationId === orgId ? { name: key, label: 'Project', value: plainLine(p.name, MAX_VALUE).text } : null
  }
  return null
}

/** The first sentence of a tool description, without the instructions to the agent that follow it. */
function firstSentence(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  const end = one.search(/[.!?](\s|$)/)
  const s = end < 0 ? one : one.slice(0, end + 1)
  return s.length > 240 ? `${s.slice(0, 239)}…` : s
}

/** A type's title inside a sentence ("post"): plain words only, else "document" (a title could read as a sentence). */
const typeWord = (title: string | null) => { const t = title?.trim() ?? ''; return /^[\p{L}\p{N}]+(?:[ -][\p{L}\p{N}]+){0,2}$/u.test(t) && t.length <= 30 ? t.toLowerCase() : 'document' }

/** The description of one call, for one reader. */
export function describeCall(i: DescribeInput): CallPreview {
  const { app, tool: t, args } = i
  const ann = t.annotations
  const base: CallPreview = {
    title: plainLine(t.title ?? t.name, 80).text, about: firstSentence(t.description),
    effect: ann.readOnlyHint ? 'read' : ann.destructiveHint ? 'destructive' : 'change', external: !!ann.openWorldHint, facts: [],
  }
  if (!args) return base
  const notes: string[] = []
  let cut = false
  const project = i.reader ? app.admin.project(i.reader.projectId) : null
  const schema = project ? app.schemas.get(project.id) : null
  const dataset = typeof args.dataset === 'string' && args.dataset ? args.dataset : i.dataset ?? project?.settings.defaultDataset ?? ''
  const reads = i.reader && project ? documentReader(app, i.reader) : null
  const read = (id: string) => reads?.(dataset, id) ?? null
  const title = (id: string) => read(id)?.title || null
  const say = (v: unknown, max = MAX_VALUE) => { const r = readable(v, { max, title }); cut ||= r.cut; return r.text }

  // The documents it acts on, by title.
  const docs = callDocuments(t.name, args)
  const found = docs.ids.map((id) => ({ id, doc: read(id) }))
  const typeTitle = (type: string | null) => (type ? plainLine(schema?.get(type)?.title ?? type, 40).text : null)
  if (docs.ids.length) {
    base.documents = found.slice(0, MAX_DOCUMENTS).map(({ id, doc }) => ({ id: plainLine(id, 80).text, dataset, title: doc ? plainLine(doc.title || 'Untitled', 120).text : null, type: doc?.type ?? null, typeTitle: typeTitle(doc?.type ?? null) }))
    if (found.length > MAX_DOCUMENTS) notes.push(`${plural(found.length - MAX_DOCUMENTS, 'more document')} not listed here.`)
  }
  const created = t.name === 'create_document' && typeof args.type === 'string' ? args.type : null
  const n = (count: number) => (count === 1 ? `1 ${typeWord(created ? typeTitle(created) : typeTitle(found[0]?.doc?.type ?? null))}` : `${count} documents`)
  const ds = project ? app.admin.dataset(project.id, dataset) : undefined
  const raw = ds ? app.store.load(ds) : null
  let words: ReturnType<typeof callWords>
  try {
    words = t.explain?.(redact(args) as Record<string, unknown>) ?? callWords(t.name, args, { n, count: docs.ids.length, unpublished: raw ? found.filter((x) => x.doc && !raw.has(x.id)).length : 0 })
  } catch { /* a description never breaks the queue */ }
  if (words) {
    if (words.headline) base.headline = words.headline
    if (words.consequence) base.consequence = words.consequence
    if (words.subject) base.subject = words.subject
    if (words.points?.length) { base.points = words.points.slice(0, 20); if (words.points.length > 20) cut = true }
    cut ||= !!words.cut
  }
  if (args.dryRun === true) base.dryRun = true, base.consequence = 'A dry run: it checks the call and is not the change itself.'

  // The arguments as labelled values: fields by their titles, everything else by the argument's name.
  const props = Object.keys((t.inputSchema as { properties?: Record<string, unknown> }).properties ?? {})
  const names = [...props.filter((k) => k in args), ...Object.keys(args).filter((k) => !props.includes(k))].filter((k) => !SKIP.has(k) && args[k] !== undefined)
  const covered = new Set([...docs.args, ...(words?.covers ?? [])])
  const secret = new Set(t.sensitiveArgs ?? [])
  const fields = writtenFields(t.name, args)
  const type = schema?.get(created ?? found[0]?.doc?.type ?? '')
  const facts: CallFact[] = []
  for (const k of names) {
    if (secret.has(k) || isSecretName(k)) { facts.push({ name: k, label: argLabel(k), value: secret.has(k) ? '(hidden)' : REDACTED }); continue }
    const written = fields.find((f) => f.arg === k)
    if (written) {
      for (const [path, v] of Object.entries(written.values)) if (!path.startsWith('_')) facts.push({ name: `${k}.${path}`, label: plainLine(type && schema ? pathTitle(schema, type.fields, path) : path, 80).text, value: k === 'unset' ? 'Cleared' : isSecretName(path) ? REDACTED : say(v) })
      continue
    }
    if (covered.has(k)) continue
    const v = masked(args[k], k, secret)
    facts.push(knownName(app, i.organizationId, k, v) ?? { name: k, label: argLabel(k), value: k === 'type' && typeof v === 'string' && schema?.get(v) ? typeTitle(v)! : say(v) })
  }
  if (words?.values?.length) facts.push({ name: 'values', label: 'Values', value: say(words.values, 400) })
  base.facts = facts.slice(0, MAX_FACTS)
  if (facts.length > MAX_FACTS) notes.push(`${plural(facts.length - MAX_FACTS, 'more value')} not listed here.`)
  const unknown = names.filter((k) => !props.includes(k))
  if (unknown.length) notes.push(`The call also sends ${unknown.slice(0, 3).map((k) => quoted(k, 40)).join(', ')}${unknown.length > 3 ? ` and ${unknown.length - 3} more` : ''}, which this tool does not describe.`)
  if (cut) notes.push('Some values are shortened or left out here. Open the whole call to read all of it.')
  if (notes.length) base.notes = notes
  if (i.check) base.check = checkWords(i.check.result, { own: i.check.own || readsAll(app, i.reader, dataset, i.check.result), read, label: (id, path) => { const ty = schema?.get(read(id ?? '')?.type ?? created ?? ''); return ty && schema ? pathTitle(schema, ty.fields, path) : path } })
  return base
}

/** May this reader read every value a dry run's messages can quote: private fields, and no document hidden from them named? */
function readsAll(app: App, reader: Access | null, dataset: string, c: CallCheck): boolean {
  const project = reader ? app.admin.project(reader.projectId) : null
  const ds = project ? app.admin.dataset(project.id, dataset) : null
  if (!reader || !project || !ds || !can(reader, 'content:private-fields', dataset)) return false
  const json = JSON.stringify(c)
  for (const id of app.content.hiddenIn({ project, ds, access: reader })) if (json.includes(id)) return false
  return true
}

/** An argument with the keys its tool marks sensitive ("value.apiKey") masked. */
function masked(v: unknown, arg: string, secret: ReadonlySet<string>): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, secret.has(`${arg}.${k}`) ? '(hidden)' : x]))
}

/**
 * The dry run's result as this reader may read it. A problem of a document they cannot read is counted, not described;
 * its text only for who could have made the same dry run (`own`): a message may quote a private value.
 */
function checkWords(c: CallCheck, o: { own: boolean; read: (id: string) => { title: string } | null; label: (id: string | undefined, path: string) => string }): NonNullable<CallPreview['check']> {
  const line = (p: CallProblem): string => {
    const doc = p.id ? o.read(p.id) : null
    if (p.id && !doc && !o.own) return 'A document you cannot read has a problem.'
    const where = [doc?.title ? quoted(doc.title) : null, p.path ? plainLine(o.label(p.id, p.path), 80).text : null].filter(Boolean).join(', ')
    const what = o.own ? plainLine(p.message, 200).text : 'not valid'
    return where ? `${where}: ${what}` : what
  }
  if (c.refused) {
    const related = (c.refused.related ?? []).map((id) => o.read(id)).filter((x) => !!x).map((x) => quoted(x!.title || 'Untitled'))
    const why = c.refused.code === 'reference_integrity' ? (related.length ? `Published documents still refer to it: ${related.join(', ')}.` : 'Published documents you cannot read still refer to it.') : o.own ? plainLine(c.refused.message, 300).text : 'The details need read access to what it changes.'
    return { ok: false, text: 'Checked: Separe would refuse this call now.', problems: [why] }
  }
  const count = c.documents ? plural(c.documents, 'document') : 'the change'
  const total = c.problems.length + (c.more ?? 0)
  return { ok: c.ok, text: `Checked: ${count}, ${total ? plural(total, 'problem') : 'no errors'}.`, problems: [...c.problems.map(line), ...(c.more ? [`${plural(c.more, 'more problem')}.`] : [])] }
}

/**
 * The preview of a held call of a connection (Tasks › Requests, the approvals outside projects). `args`: null when the
 * reader may not read what the call changes: the preview then says what the tool is, never what it was called with.
 */
export function callPreview(app: App, r: ApprovalRequest, args: Record<string, unknown> | null, reader: Access | null): CallPreview | null {
  let found: ReturnType<typeof approvalTool>
  try { found = approvalTool(app, r) } catch { return null }
  if (!found) return null
  const organizationId = r.organizationId ?? (r.projectId ? app.admin.project(r.projectId)?.organizationId ?? null : null)
  return describeCall({ app, tool: found.tool as PreviewTool, args, reader, organizationId })
}
