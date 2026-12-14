// The notifications module: what a message says (a rule's template over activity entries) and how each channel
// format carries it. Text from activity (labels, names) is user-written: every format neutralizes the markup that
// would ping or link (Slack's <!channel>, Google Chat's <users/all>, Discord's @everyone, Teams' markdown links).
import { clip } from '../activity/actions.ts'
import type { ActivityEvent } from '../activity/types.ts'
import type { DeliveryEvent, Message, RuleTemplate, WebhookFormat } from './types.ts'

/** The placeholders of a template, with what they stand for (the Studio's editor and the docs list them). */
export const PLACEHOLDERS: Record<string, string> = {
  summary: 'The activity entry\'s sentence (“Published “Spring sale” (post)”)',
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
  [/^automation\.run\.failed$/, { title: 'Automation failed: {target}', text: '{summary}. In {where}.' }],
  [/^ai\.agent\.escalated$/, { title: 'An AI agent asks for a person: {target}', text: '{summary}. In {where}.' }],
  [/^ai\.goal\.issues_found$/, { title: 'An AI agent found issues: {target}', text: '{summary}. In {where}.' }],
  [/^(auth|security)\./, { title: 'Security: {summary}', text: '{actor}, {where}.' }],
  [/^request\.denied$/, { title: 'Refused request: {summary}', text: 'In {where}.' }],
  [/^(form|forms|submission|submissions)\./, { title: 'Form: {summary}', text: 'In {where}.' }],
]
export const DEFAULT_TEMPLATE: Required<RuleTemplate> = { title: '{summary}', text: 'By {actor} in {where}.' }
/** The template an action reads when its rule has none. */
export const defaultTemplate = (action: string): Required<RuleTemplate> => ({ ...DEFAULT_TEMPLATE, ...(DEFAULTS.find(([re]) => re.test(action))?.[1] ?? {}) })

/** What a template can say about an entry and its place. */
export interface RenderContext { project: string | null; organization: string | null; rule: string }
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
  return {
    id: e.id, ts: e.ts, action: e.action, summary: maskEmails(e.summary), actor: actorName(e), target: e.target.label ? maskEmails(e.target.label) : null,
    docType: e.docType, dataset: e.dataset, projectId: e.projectId, organizationId: e.organizationId, url,
  }
}

/** Fill a template with an entry (unknown placeholders stay as they are). */
export function fill(template: string, e: DeliveryEvent, ctx: RenderContext, count = 1): string {
  const where = ctx.project ?? ctx.organization ?? 'the server'
  const values: Record<string, string> = {
    summary: e.summary, action: e.action, actor: e.actor ?? 'Someone', target: e.target ?? e.summary, type: e.docType ?? '', dataset: e.dataset ?? '',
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
  if (!first) return { title: ctx.rule, text: '', url: null, lines: [], more: 0 }
  if (count <= 1) {
    const t = { ...defaultTemplate(first.action), ...stripEmpty(template) }
    return { title: clip(fill(t.title, first, ctx), 200), text: clip(fill(t.text, first, ctx), 1000), url: first.url, lines: [], more: 0 }
  }
  const shown = events.slice(0, MAX_LINES)
  return {
    title: clip(`${count} activity entries: ${ctx.rule}`, 200),
    text: `In ${ctx.project ?? ctx.organization ?? 'the server'}, newest last.`,
    url: first.url,
    lines: shown.map((e) => ({ text: clip(`${e.summary}${e.actor ? ` (${e.actor})` : ''}`, 300), url: e.url })),
    more: Math.max(0, count - shown.length),
  }
}
const stripEmpty = (t: RuleTemplate | null): RuleTemplate => Object.fromEntries(Object.entries(t ?? {}).filter(([, v]) => typeof v === 'string' && v.trim())) as RuleTemplate

// ------------------------------------------------------------------------------------------------ formats
/** Slack's three control characters. */
const slackEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** Google Chat has no escapes: angle brackets (links, <users/all>) become look-alikes. */
const chatEsc = (s: string) => s.replace(/</g, '‹').replace(/>/g, '›')
/** Markdown links and images in Teams and Discord text: the brackets become look-alikes. */
const mdEsc = (s: string) => s.replace(/\[/g, '［').replace(/\]/g, '］')
const OPEN = 'Open in Separe'

/** The JSON a chat or the signed JSON format posts. `meta` goes into the signed JSON only. */
export function webhookPayload(format: WebhookFormat, m: Message, meta: { id: string; test: boolean; channelId: string; rule: { id: string; name: string } | null; count: number; events: DeliveryEvent[] }): Record<string, unknown> {
  switch (format) {
    case 'google_chat': {
      const lines = m.lines.map((l) => `- ${l.url ? `<${l.url}|${chatEsc(l.text)}>` : chatEsc(l.text)}`)
      const text = [`*${chatEsc(m.title)}*`, m.text ? chatEsc(m.text) : '', ...lines, m.more ? `And ${m.more} more.` : '', m.url ? `<${m.url}|${OPEN}>` : ''].filter(Boolean).join('\n')
      return { text: clip(text, 4000) }
    }
    case 'slack': {
      const lines = m.lines.map((l) => `• ${l.url ? `<${l.url}|${slackEsc(l.text)}>` : slackEsc(l.text)}`)
      const body = [`*${slackEsc(m.title)}*`, m.text ? slackEsc(m.text) : '', ...lines, m.more ? `And ${m.more} more.` : ''].filter(Boolean).join('\n')
      return {
        text: clip(`${m.title}${m.text ? `: ${m.text}` : ''}`, 300).replace(/[<>&]/g, (c) => slackEsc(c)),
        blocks: [
          { type: 'section', text: { type: 'mrkdwn', text: clip(body, 2900) } },
          ...(m.url ? [{ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: OPEN }, url: m.url }] }] : []),
        ],
      }
    }
    case 'teams': {
      const body: Record<string, unknown>[] = [
        { type: 'TextBlock', text: mdEsc(m.title), weight: 'Bolder', size: 'Medium', wrap: true },
        ...(m.text ? [{ type: 'TextBlock', text: mdEsc(m.text), wrap: true }] : []),
        ...m.lines.map((l) => ({ type: 'TextBlock', text: `- ${mdEsc(l.text)}`, wrap: true, spacing: 'Small' })),
        ...(m.more ? [{ type: 'TextBlock', text: `And ${m.more} more.`, wrap: true, isSubtle: true }] : []),
      ]
      return {
        type: 'message',
        attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body,
          ...(m.url ? { actions: [{ type: 'Action.OpenUrl', title: OPEN, url: m.url }] } : {}),
        } }],
      }
    }
    case 'discord': {
      const lines = m.lines.map((l) => `- ${l.url ? `[${mdEsc(l.text)}](<${l.url}>)` : mdEsc(l.text)}`)
      const content = [`**${mdEsc(m.title)}**`, m.text ? mdEsc(m.text) : '', ...lines, m.more ? `And ${m.more} more.` : '', m.url ? `[${OPEN}](<${m.url}>)` : ''].filter(Boolean).join('\n')
      return { content: clip(content, 2000), allowed_mentions: { parse: [] } }
    }
    case 'json':
      return {
        type: 'separe.notification', id: meta.id, test: meta.test, channel: { id: meta.channelId }, rule: meta.rule,
        title: m.title, text: m.text, url: m.url, count: meta.count, lines: m.lines, more: m.more, events: meta.events,
      }
  }
}

/** An SMS: the title and the link, within two segments. */
export function smsText(m: Message): string {
  const link = m.url ? ` ${m.url}` : ''
  return `${clip(m.title, Math.max(40, 300 - link.length))}${link}`
}
