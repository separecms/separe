// The notifications module: what a message says (a rule's template over activity entries) and how each channel
// format carries it. Text from activity (labels, names) is user-written: every format neutralizes the markup that
// would ping or link (Slack's <!channel>, Google Chat's <users/all>, Discord's @everyone, Teams' markdown links).
import { createHash } from 'node:crypto'
import { clip } from '../activity/actions.ts'
import type { ActivityEvent } from '../activity/types.ts'
import type { DeliveryEvent, Message, RuleTemplate, WebhookFormat } from './types.ts'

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

// ------------------------------------------------------------------------------------------------ formats
/** Slack's three control characters. */
const slackEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** Google Chat has no escapes: angle brackets (links, <users/all>) become look-alikes. */
export const chatEsc = (s: string) => s.replace(/</g, '‹').replace(/>/g, '›')
/** Markdown links and images in Teams and Discord text: the brackets become look-alikes. */
const mdEsc = (s: string) => s.replace(/\[/g, '［').replace(/\]/g, '］')
const OPEN = 'Open in Separe'

/** Google Chat card text is a small HTML subset: user text is escaped. */
export const htmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** What a format needs beyond the message: the delivery's ids, and for chats the card's image and threading. */
export interface PayloadMeta {
  id: string; test: boolean; channelId: string; rule: { id: string; name: string } | null; count: number; events: DeliveryEvent[]
  /** A public image for a chat card's header (the Separe mark on this server), when the server is reachable. */
  imageUrl?: string | null
  /** Google Chat: reply in the message's thread. */
  threads?: boolean
}

/** The JSON a chat or the signed JSON format posts. `meta` goes into the signed JSON only. */
export function webhookPayload(format: WebhookFormat, m: Message, meta: PayloadMeta): Record<string, unknown> {
  const facts = m.facts ?? []
  switch (format) {
    case 'google_chat': {
      // A card (header, facts as rows, an Open in Separe button); fallbackText is what a phone's notification shows.
      const lines = m.lines.map((l) => `- ${chatEsc(l.text)}`)
      const fallback = [`${chatEsc(m.title)}`, m.subtitle ? chatEsc(m.subtitle) : '', ...lines.slice(0, 3)].filter(Boolean).join('\n')
      const widgets: Record<string, unknown>[] = [
        ...(m.text ? [{ textParagraph: { text: htmlEsc(clip(m.text, 1000)) } }] : []),
        ...facts.map((f) => ({ decoratedText: { topLabel: f.label, text: htmlEsc(f.value), wrapText: true } })),
        ...m.lines.map((l) => ({ decoratedText: { text: htmlEsc(l.text), wrapText: true, ...(l.url ? { onClick: { openLink: { url: l.url } } } : {}) } })),
        ...(m.more ? [{ textParagraph: { text: `And ${m.more} more.` } }] : []),
        ...(m.url ? [{ buttonList: { buttons: [{ text: OPEN, onClick: { openLink: { url: m.url } } }] } }] : []),
      ]
      const card = {
        header: { title: clip(m.title, 200), ...(m.subtitle ? { subtitle: clip(m.subtitle, 200) } : {}), ...(meta.imageUrl ? { imageUrl: meta.imageUrl, imageType: 'CIRCLE', imageAltText: 'Separe' } : {}) },
        ...(widgets.length ? { sections: [{ widgets }] } : {}),
      }
      return {
        fallbackText: clip(fallback, 1000),
        cardsV2: [{ cardId: 'separe-notification', card }],
        ...(meta.threads && m.thread ? { thread: { threadKey: m.thread } } : {}),
      }
    }
    case 'slack': {
      const lines = m.lines.map((l) => `• ${l.url ? `<${l.url}|${slackEsc(l.text)}>` : slackEsc(l.text)}`)
      const body = [`*${slackEsc(m.title)}*`, m.text ? slackEsc(m.text) : '', ...lines, m.more ? `And ${m.more} more.` : ''].filter(Boolean).join('\n')
      return {
        text: clip(`${m.title}${m.text ? `: ${m.text}` : ''}`, 300).replace(/[<>&]/g, (c) => slackEsc(c)),
        blocks: [
          { type: 'section', text: { type: 'mrkdwn', text: clip(body, 2900) } },
          ...(m.subtitle ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: slackEsc(m.subtitle) }] }] : []),
          ...(facts.length ? [{ type: 'section', fields: facts.slice(0, 10).map((f) => ({ type: 'mrkdwn', text: clip(`*${f.label}*\n${slackEsc(f.value)}`, 2000) })) }] : []),
          ...(m.url ? [{ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: OPEN }, url: m.url }] }] : []),
        ],
      }
    }
    case 'teams': {
      const body: Record<string, unknown>[] = [
        { type: 'TextBlock', text: mdEsc(m.title), weight: 'Bolder', size: 'Medium', wrap: true },
        ...(m.subtitle ? [{ type: 'TextBlock', text: mdEsc(m.subtitle), isSubtle: true, spacing: 'None', wrap: true }] : []),
        ...(m.text ? [{ type: 'TextBlock', text: mdEsc(m.text), wrap: true }] : []),
        ...(facts.length ? [{ type: 'FactSet', facts: facts.map((f) => ({ title: f.label, value: mdEsc(f.value) })) }] : []),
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
      // TES-819: a digest's Markdown (its user text escaped, its links checked: src/digest/blocks.ts digestMarkdown).
      const content = m.markdown ? `${m.markdown.trim()}${m.url ? `\n\n[${OPEN}](<${m.url}>)` : ''}`
        : [`**${mdEsc(m.title)}**`, m.subtitle ? `-# ${mdEsc(m.subtitle)}` : '', m.text ? mdEsc(m.text) : '', ...facts.map((f) => `**${f.label}:** ${mdEsc(f.value)}`), ...lines, m.more ? `And ${m.more} more.` : '', m.url ? `[${OPEN}](<${m.url}>)` : ''].filter(Boolean).join('\n')
      return { content: clip(content, 2000), allowed_mentions: { parse: [] } }
    }
    case 'json':
      return {
        type: 'separe.notification', id: meta.id, test: meta.test, channel: { id: meta.channelId }, rule: meta.rule,
        title: m.title, subtitle: m.subtitle ?? null, text: m.text, url: m.url, facts, count: meta.count, lines: m.lines, more: m.more, thread: m.thread ?? null, events: meta.events,
        ...(m.markdown ? { markdown: m.markdown } : {}),
      }
  }
}

/**
 * An SMS: the title and the link, within two segments. `shortUrl`: TES-847: the channel's short link in place of the
 * Studio link (the server's /n/<code>, which redirects to it).
 */
export function smsText(m: Message, shortUrl?: string | null): string {
  const link = m.url ? ` ${shortUrl ?? m.url}` : ''
  return `${clip(m.title, Math.max(40, 300 - link.length))}${link}`
}

/**
 * TES-847: SMS short links. A delivery's link becomes `<public URL>/n/<code>`, the code being the delivery id without
 * its `ndl_` prefix (20 random characters, about 100 bits): GET /n/:code (src/server/routes/notification-channels.ts)
 * redirects to the delivery's Studio link while the delivery is kept (30 days), and answers 404 after that.
 */
export const SHORT_LINK_PATH = '/n/'
export const shortLinkOf = (publicUrl: string, deliveryId: string) => `${publicUrl.replace(/\/$/, '')}${SHORT_LINK_PATH}${deliveryId.replace(/^ndl_/, '')}`
