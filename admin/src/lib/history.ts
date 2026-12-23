// TES-950: what the History screen says about a revision, without React: the timeline's entries (consecutive edits as
// one, by day), who made a change and through what, and the words of each kind. test/studio-history.test.ts runs it
// under Node.
import { dayIn, longDay } from './time.ts'

// The parts of lib/types.ts' Revision and lib/agent.ts' AgentTag it reads, on their own so Node's typecheck stays here.
interface AgentTag { kind: 'token' | 'llm'; label?: string; client?: string; via?: string; model?: string; userId?: string; automation?: string }
export interface Revision { rev: string; author: string; kind: string; createdAt: string; deleted: boolean; agent?: AgentTag | null; version?: 'draft' | 'published'; previous?: string | null }

/** The rows one request returns (the server's maximum). */
export const HISTORY_LIMIT = 200

export type HistoryTone = 'ok' | 'warn' | 'bad' | 'info'
/** What a kind of revision did, in the past tense; a tone only where it changes what visitors see or what exists. */
const KINDS: Record<string, { label: string; tone?: HistoryTone; /** when no field changed */ note?: string; /** what a removal means */ removed?: string }> = {
  edit: { label: 'Edited' },
  publish: { label: 'Published', tone: 'ok', note: 'The same content went live again' },
  unpublish: { label: 'Unpublished', tone: 'warn', note: 'Taken off the website', removed: 'The published version was taken off the website.' },
  restore: { label: 'Restored', tone: 'info', note: 'The restored version was the same' },
  discard: { label: 'Draft discarded', removed: 'The draft was discarded.' },
  delete: { label: 'Deleted', tone: 'bad', removed: 'The document was deleted.' },
  cleanup: { label: 'Cleaned up', note: 'Stray data was removed' },
  review: { label: 'Reviewed', note: 'A person reviewed the content' },
  import: { label: 'Imported' }, translate: { label: 'Translated' }, duplicate: { label: 'Duplicated' }, submit: { label: 'Submitted' },
  visibility: { label: 'Visibility changed', note: 'Who can see the document changed' },
  sites: { label: 'Websites changed', note: 'Given to a website when the project got another one' },
  sync: { label: 'Synced' },
}
export const kindOfRevision = (kind: string) => KINDS[kind] ?? { label: kind.charAt(0).toUpperCase() + kind.slice(1) }

/** One row of the timeline: a revision, or consecutive edits by one author as one. */
export interface HistoryEntry {
  head: Revision
  /** The earlier edits of the group, newest first. */
  rest: Revision[]
  from: string; to: string
  /** The version before the whole entry; null when none is kept. */
  previous: string | null
}
export interface HistoryDay { day: string; title: string; entries: HistoryEntry[] }

/**
 * The entries of the timeline. A write can leave two rows with one revision id (TES-748: a publish stores the published
 * version and removes the draft): the row that holds content stands for both.
 */
export function historyEntries(groups: readonly { revisions: Revision[] }[]): HistoryEntry[] {
  const live = new Set(groups.flatMap((g) => g.revisions.filter((r) => !r.deleted).map((r) => r.rev)))
  const seen = new Set<string>()
  const out: HistoryEntry[] = []
  for (const g of groups) {
    const list = g.revisions.filter((r) => { if (seen.has(r.rev) || (r.deleted && live.has(r.rev))) return false; seen.add(r.rev); return true })
    if (!list.length) continue
    out.push({ head: list[0], rest: list.slice(1), from: list[list.length - 1].createdAt, to: list[0].createdAt, previous: list[list.length - 1].previous ?? null })
  }
  return out
}

/** The entries by day in the reader's time zone, newest first. */
export function historyDays(entries: readonly HistoryEntry[], now: Date = new Date()): HistoryDay[] {
  const today = dayIn(undefined, now), yesterday = dayIn(undefined, new Date(now.getTime() - 864e5))
  const out: HistoryDay[] = []
  for (const e of entries) {
    const day = dayIn(undefined, e.head.createdAt)
    if (out.at(-1)?.day !== day) out.push({ day, title: day === today ? 'Today' : day === yesterday ? 'Yesterday' : longDay(day), entries: [] })
    out.at(-1)!.entries.push(e)
  }
  return out
}

/** What the timeline compares to name an entry's changed fields: "<the version before>~<this one>"; null: nothing to compare. */
export const entryPair = (e: HistoryEntry): string | null => (e.head.deleted || (!e.previous && e.head.kind !== 'publish') ? null : `${e.previous ?? ''}~${e.head.rev}`)

/** A document written within this time of its creation was created by that write (quick edits after it merge into it). */
const CREATED_MS = 2 * 60_000
/** The entry in which the document was created: nothing is before it, and it starts at the document's creation. */
export const isCreation = (e: HistoryEntry, createdAt: unknown): boolean =>
  !e.previous && !e.head.deleted && e.head.kind !== 'publish' && typeof createdAt === 'string' && Math.abs(Date.parse(e.from) - Date.parse(createdAt)) < CREATED_MS

export type WriterKind = 'person' | 'agent' | 'token' | 'automation' | 'system'
export interface Writer {
  kind: WriterKind
  /** The one name of who made the change. */
  name: string
  /** Short labelled facts: through which client or channel, for whom. */
  facts: { label: string; value: string }[]
}
const CHANNEL: Record<string, string> = { mcp: 'MCP', api: 'API', studio: 'Studio', cli: 'Command line' }

/**
 * Who made a change. The name is said once: a person's, an agent's, a token's or an automation's; how it was made and
 * for whom are facts next to it. `members` undefined: not loaded, or not readable by this person.
 */
export function writerOf(r: Pick<Revision, 'author'> & { agent?: AgentTag | null }, members?: readonly { id: string; name?: string; email?: string }[], automations?: ReadonlyMap<string, string>): Writer {
  const nameOf = (id?: string) => { const m = id ? members?.find((x) => x.id === id) : undefined; return m ? m.name || m.email || null : null }
  const a: AgentTag | null | undefined = r.agent
  const person = nameOf(r.author)
  if (!a) {
    if (person) return { kind: 'person', name: person, facts: [] }
    if (/^(tok|pat)_/.test(r.author)) return { kind: 'token', name: 'API token', facts: [] }
    if (r.author === 'cli') return { kind: 'system', name: 'Command line', facts: [] }
    if (!r.author || r.author === 'system') return { kind: 'system', name: 'System', facts: [] }
    return /^usr_/.test(r.author) ? { kind: 'person', name: members ? 'Someone outside the project' : 'A member', facts: [] } : { kind: 'system', name: r.author, facts: [] }
  }
  const via = a.via?.startsWith('chat') ? 'Team chat' : CHANNEL[a.via ?? '']
  // An AI action a person ran in the Studio is the person's change, made with AI.
  if (a.kind === 'llm' && person) return { kind: 'person', name: person, facts: [{ label: 'Made with', value: a.model ? `AI (${a.model})` : 'AI' }] }
  if (a.via === 'automation') return { kind: 'automation', name: automations?.get(a.automation ?? '') ?? a.label ?? 'Automation', facts: [{ label: 'Through', value: 'Automation' }] }
  const agent = a.kind === 'llm' || a.via === 'mcp' || !!a.client
  const name = a.label ?? a.client ?? person ?? (agent ? 'AI agent' : 'API token')
  const client = a.client && a.client !== name ? a.client : null
  const facts: Writer['facts'] = []
  if (client || via) facts.push({ label: 'Through', value: client && via ? `${client} over ${via}` : client ?? via! })
  const behalf = nameOf(a.userId) ?? person
  if (behalf && behalf !== name) facts.push({ label: 'For', value: behalf })
  return { kind: agent ? 'agent' : 'token', name, facts }
}
