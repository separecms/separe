// The notifications module: what a message says (a rule's template over activity entries). How each channel kind
// carries it is the kind's own (src/channels/kinds/).
import { createHash } from 'node:crypto'
import { clip } from '../activity/actions.ts'
import type { ActivityEvent } from '../activity/types.ts'
import type { DeliveryEvent, Message } from '../channels/types.ts'
import type { RuleTemplate } from './types.ts'

/** The placeholders of a template, with what they stand for (the Studio's editor and the docs list them). */
export const PLACEHOLDERS: Record<string, string> = {
  summary: 'The activity entry\'s sentence (“Published “Spring sale” (post)”), without the list of changed fields',
  action: 'The action name (document.published)',
  actor: 'Who did it: a person\'s name, an agent or token label, “System”',
  target: 'What it was about: a document title, a name',
  type: 'The document type (content entries)',
  dataset: 'The dataset',
  project: 'The project\'s name',
  organization: 'The organization\'s name',
  where: 'The project, else the organization, else “the server”',
  time: 'When, in UTC (2026-12-14 09:30 UTC)',
  url: 'The entry in the Studio',
  rule: 'The rule\'s name',
  count: 'How many entries the message carries',
}

/** Default templates for some actions (the first matching pattern wins); every other action reads DEFAULT. */
const DEFAULTS: [RegExp, RuleTemplate][] = [
  [/^automation\.run\.failed$/, { title: 'Automation failed: {target}', text: '{summary}.' }],
  [/^ai\.agent\.escalated$/, { title: 'An AI agent asks for a person: {target}', text: '{summary}.' }],
  [/^ai\.goal\.issues_found$/, { title: 'An AI agent found issues: {target}', text: '{summary}.' }],
  [/^(auth|security)\./, { title: 'Security: {summary}' }],
  [/^request\.denied$/, { title: 'Refused request: {summary}' }],
  [/^(form|forms|submission|submissions)\./, { title: 'Form: {summary}' }],
]
/** The title is the entry's sentence; who, what, when and where are facts of the message, so the text is empty. */
export const DEFAULT_TEMPLATE: Required<RuleTemplate> = { title: '{summary}', text: '' }
/** The template an action reads when its rule has none. */
export const defaultTemplate = (action: string): Required<RuleTemplate> => ({ ...DEFAULT_TEMPLATE, ...(DEFAULTS.find(([re]) => re.test(action))?.[1] ?? {}) })

/** What a template can say about an entry and its place. */
export interface RenderContext { project: string | null; organization: string | null; rule: string; /** The rule's id: the thread of a burst. */ ruleId?: string | null }
const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
/** Email addresses in text going outside: masked (personal data stays in the Studio). */
const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g
export const maskEmails = (s: string) => s.replace(EMAIL, '$1…@$2')

/** The person, agent or token of an entry, as a message names them (never an email address). */
export function actorName(e: Pick<ActivityEvent, 'actor'>): string | null {
  const a = e.actor
  if (a.kind === 'system') return 'System'
  if (a.kind === 'anonymous') return 'Someone not signed in'
  const label = a.label ? maskEmails(a.label) : null
  return label || (a.kind === 'user' ? 'A member' : a.kind === 'agent' ? 'An agent' : 'A token')
}

/** An activity entry as a delivery keeps it. */
export function deliveryEvent(e: ActivityEvent, url: string | null): DeliveryEvent {
  const d = e.details ?? {}
  const names = [d.fields, d.changed].find((v) => Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) as string[] | undefined
  return {
    id: e.id, ts: e.ts, action: e.action, summary: maskEmails(e.summary), actor: actorName(e), target: e.target.label ? maskEmails(e.target.label) : null,
    docType: e.docType, dataset: e.dataset, projectId: e.projectId, organizationId: e.organizationId, url,
    subject: e.target.id ? `${e.target.type ?? 'item'}:${e.target.id}` : null, changed: names ? names.slice(0, 20) : null,
  }
}

/**
 * The entry's sentence without the trailing list of changed fields (“Changed the rule “X” (name, channels)”): a
 * message shows them as a fact (Changed: name, channels). The list is the one src/activity/actions.ts appends.
 */
export function cleanSummary(e: Pick<DeliveryEvent, 'summary' | 'changed'>): string {
  const v = e.changed
  if (!v?.length) return e.summary
  const tail = ` (${v.slice(0, 6).join(', ')}${v.length > 6 ? ', …' : ''})`
  return e.summary.endsWith(tail) ? e.summary.slice(0, -tail.length) : e.summary
}

/** Where an entry happened, as a subtitle: “Demo site · Demo organization”, else “the server”. */
const placeOf = (ctx: RenderContext) => [ctx.project, ctx.organization].filter(Boolean).join(' · ') || 'The server'

/** A short, stable chat thread key for a subject (the key itself never leaves ids in a chat's URL). */
export const threadKey = (subject: string) => `separe-${createHash('sha256').update(subject).digest('hex').slice(0, 24)}`

/** The facts of one entry: who, what, when, and the fields it changed. */
export function factsOf(e: DeliveryEvent): { label: string; value: string }[] {
  const what = e.target ? `${e.target}${e.docType ? ` (${e.docType})` : ''}` : e.docType
  return [
    ...(e.actor ? [{ label: 'Who', value: e.actor }] : []),
    ...(what ? [{ label: 'What', value: clip(what, 200) }] : []),
    { label: 'When', value: utc(e.ts) },
    ...(e.changed?.length ? [{ label: 'Changed', value: clip(e.changed.join(', '), 300) }] : []),
  ]
}

/** Fill a template with an entry (unknown placeholders stay as they are). */
export function fill(template: string, e: DeliveryEvent, ctx: RenderContext, count = 1): string {
  const where = ctx.project ?? ctx.organization ?? 'the server'
  const values: Record<string, string> = {
    summary: cleanSummary(e), action: e.action, actor: e.actor ?? 'Someone', target: e.target ?? e.summary, type: e.docType ?? '', dataset: e.dataset ?? '',
    project: ctx.project ?? '', organization: ctx.organization ?? '', where, time: utc(e.ts), url: e.url ?? '', rule: ctx.rule, count: String(count),
  }
  return template.replace(/\{([a-z]+)\}/g, (m, k: string) => (k in values ? values[k] : m)).replace(/[ \t]+/g, ' ').trim()
}

/** The most entries a burst lists by name; the rest are counted. */
export const MAX_LINES = 10

/**
 * The message of one entry or a burst. One entry reads its template; a burst is titled “<n> entries: <rule>” and
 * lists the first MAX_LINES by their sentence. `ctxOf` names the project and organization of each entry.
 */
export function buildMessage(events: DeliveryEvent[], count: number, template: RuleTemplate | null, ctx: RenderContext): Message {
  const first = events[0]
  const ruleThread = ctx.ruleId ? threadKey(`rule:${ctx.ruleId}`) : null
  if (!first) return { title: ctx.rule, text: '', url: null, lines: [], more: 0, subtitle: placeOf(ctx), facts: [], thread: ruleThread }
  if (count <= 1) {
    const t = { ...defaultTemplate(first.action), ...stripEmpty(template) }
    const place = first.projectId ?? first.organizationId ?? 'server'
    return { title: clip(fill(t.title, first, ctx), 200), text: clip(fill(t.text, first, ctx), 1000), url: first.url, lines: [], more: 0,
      subtitle: placeOf(ctx), facts: factsOf(first), thread: first.subject ? threadKey(`${place}:${first.subject}`) : ruleThread }
  }
  const shown = events.slice(0, MAX_LINES)
  return {
    title: clip(`${count} activity entries: ${ctx.rule}`, 200),
    text: 'Newest last.',
    url: first.url,
    lines: shown.map((e) => ({ text: clip(`${cleanSummary(e)}${e.actor ? ` (${e.actor})` : ''}`, 300), url: e.url })),
    more: Math.max(0, count - shown.length),
    subtitle: placeOf(ctx), facts: [], thread: ruleThread,
  }
}
const stripEmpty = (t: RuleTemplate | null): RuleTemplate => Object.fromEntries(Object.entries(t ?? {}).filter(([, v]) => typeof v === 'string' && v.trim())) as RuleTemplate
