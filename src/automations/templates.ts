// TES-774: automation templates. A template is a workflow recipe (src/ai/recipes.ts, the one catalog and installer)
// without agents: a ready automation built from a few parameters (the document type, a field, who gets the email),
// whose defaults come from the project's own schema and settings, so the preview is the automation this project
// would get. Installing one saves a draft (off) through the automation service like any other save. The definitions
// are the examples of the separe-automations skill, made runnable.
import type { AutomationDefinition } from './definition/types.ts'
import type { Project } from '../store/types.ts'
import type { TypeDef } from '../schema/types.ts'
import { isFormType } from '../schema/type-options.ts'
import { isEmail } from '../email/mailer.ts'
import { parseDuration, checkZone } from './time.ts'

export type TemplateParamKind = 'type' | 'formType' | 'field' | 'emails' | 'role' | 'duration' | 'locale' | 'locales' | 'secret' | 'text'
/** One parameter of a template, as the gallery and agents fill it in. */
export interface TemplateParam {
  name: string
  title: string
  kind: TemplateParamKind
  description?: string
  /** field: the parameter that names its document type. */
  of?: string
  /** field: the field types it may be; type: the type must have a field of one of these types. */
  fieldTypes?: string[]
  /** Names tried first for the default (types, fields, forms). */
  prefer?: string[]
  default?: unknown
}
export interface AutomationTemplate {
  id: string
  title: string
  description: string
  category: 'publishing' | 'content' | 'forms' | 'schedules' | 'ai'
  /** Modules it needs besides automations (forms, ai). */
  modules?: string[]
  /** What it does, in steps a person reads before using it. */
  steps: string[]
  params: TemplateParam[]
  build: (p: Record<string, any>) => AutomationDefinition
}

const def = (d: unknown) => d as AutomationDefinition
// TES-857: values in text are placeholders, conditions are rules: the Studio shows them as chips and a condition builder.
const DOC = '{{ $trigger.documentId }}'
const DOC_TITLE = '{{ coalesce($trigger.document.title, $trigger.document.name, $trigger.documentId) }}'
const SUB_NAME = '{{ coalesce($trigger.submission.name, $trigger.submission.email, "Someone") }}'

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: 'notify-on-publish', title: 'Tell the team when something is published', category: 'publishing',
    description: 'When a document of a type is published, the people of a role get a notification in their Studio Inbox (and an email, as their settings say).',
    steps: ['A document is published', 'Notify the people of a role'],
    params: [
      { name: 'type', title: 'Document type', kind: 'type', prefer: ['post', 'article', 'news', 'page'] },
      { name: 'role', title: 'Who is notified', kind: 'role', default: 'editor' },
    ],
    build: (p) => def({
      id: 'notify-on-publish', title: 'Tell the team when something is published',
      trigger: { type: 'content.changed', events: ['published'], types: [p.type] },
      steps: [{ id: 'notify', type: 'notify', title: 'Notify the team', with: { to: { roles: [p.role] }, title: `Published: ${DOC_TITLE}` } }],
    }),
  },
  {
    id: 'post-to-webhook-on-publish', title: 'Post to Slack when something is published', category: 'publishing',
    description: 'Posts the title to a Slack, Teams or Google Chat incoming webhook (or Zapier, Make, n8n) when a document of a type is published.',
    steps: ['A document is published', 'Post its title to the webhook (3 retries)'],
    params: [
      { name: 'type', title: 'Document type', kind: 'type', prefer: ['post', 'article', 'news', 'page'] },
      { name: 'secret', title: 'Webhook secret', kind: 'secret', default: 'SLACK_WEBHOOK_URL', description: 'The secret that holds the webhook URL (Automations › Secrets, with the webhook\'s host).' },
    ],
    build: (p) => def({
      id: 'post-to-webhook-on-publish', title: 'Post to Slack when something is published',
      trigger: { type: 'content.changed', events: ['published'], types: [p.type] },
      steps: [{ id: 'announce', type: 'http.request', title: 'Post to the webhook', retry: { attempts: 3, backoffSeconds: 30 },
        with: { method: 'POST', url: { secret: p.secret }, json: { text: `Published: ${DOC_TITLE}` } } }],
    }),
  },
  {
    id: 'approve-before-publishing', title: 'Approve before publishing', category: 'publishing',
    description: 'A Publish request button on documents: a person approves or rejects it in the Inbox, and an approved document is published. Silence until the deadline counts as rejected.',
    steps: ['Someone asks to publish a document', 'A person decides in the Inbox', 'Approved: the document is published'],
    params: [
      { name: 'type', title: 'Document type', kind: 'type', prefer: ['post', 'article', 'page'] },
      { name: 'role', title: 'Who approves', kind: 'role', default: 'admin' },
      { name: 'timeout', title: 'Time to decide', kind: 'duration', default: 'P3D', description: 'An ISO 8601 duration: P3D is three days.' },
    ],
    build: (p) => def({
      id: 'approve-before-publishing', title: 'Approve before publishing', description: 'Publishes a document only after a person approved it.',
      trigger: { type: 'manual', on: ['document'], types: [p.type] },
      steps: [
        { id: 'approve', type: 'approval', title: 'Ask for approval', with: { title: `Publish “${DOC_TITLE}”?`, description: 'Open the document to review the draft, then approve or reject.',
          assignees: { roles: [p.role] }, timeout: p.timeout, onTimeout: 'reject' } },
        { id: 'approved', type: 'if', title: 'Approved?', with: { condition: { all: [{ field: '$steps.approve.decision', op: '==', value: 'approved' }] } }, then: ['publish'] },
        { id: 'publish', type: 'content.publish', title: 'Publish the document', with: { id: DOC } },
      ],
    }),
  },
  {
    id: 'unpublish-after-date', title: 'Unpublish after a date', category: 'content',
    description: 'Takes a document offline a while after a date field (an event the day after it ends, an offer when it expires). The time follows the field when it changes.',
    steps: ['The date in the field passes (plus the offset)', 'The document is unpublished'],
    params: [
      { name: 'type', title: 'Document type', kind: 'type', fieldTypes: ['date', 'datetime'], prefer: ['event', 'offer', 'listing', 'job'] },
      { name: 'field', title: 'Date field', kind: 'field', of: 'type', fieldTypes: ['date', 'datetime'], prefer: ['endDate', 'endsAt', 'eventDate', 'date', 'expiresAt'] },
      { name: 'offset', title: 'After the date', kind: 'duration', default: 'P1D', description: 'An ISO 8601 duration after the date (P1D), or before it (-P7D).' },
    ],
    build: (p) => def({
      id: 'unpublish-after-date', title: 'Unpublish after a date',
      trigger: { type: 'date.relative', types: [p.type], field: p.field, offset: p.offset },
      steps: [{ id: 'unpublish', type: 'content.unpublish', title: 'Unpublish the document', with: { id: DOC } }],
    }),
  },
  {
    id: 'stale-content-review', title: 'Review old content', category: 'content',
    description: 'Every Monday, finds the documents nobody has changed for six months and asks the people of a role to review them, with a comment on each.',
    steps: ['Every Monday', 'Find documents not changed for 6 months', 'Stop when there are none', 'Comment on each and notify the role'],
    params: [
      { name: 'type', title: 'Document type', kind: 'type', prefer: ['page', 'post', 'article'] },
      { name: 'role', title: 'Who reviews', kind: 'role', default: 'editor' },
    ],
    build: (p) => def({
      id: 'stale-content-review', title: 'Review old content',
      trigger: { type: 'schedule', cron: '0 8 * * 1', timezone: 'UTC' },
      steps: [
        { id: 'old', type: 'content.find', title: 'Find old documents', with: { type: p.type, where: { all: [{ field: '_updatedAt', op: 'olderThan', value: 'P180D' }] }, orderBy: '_updatedAt', order: 'asc', limit: 20 } },
        { id: 'any', type: 'filter', title: 'Anything to review?', with: { condition: { all: [{ field: '$steps.old.count', op: '>', value: 0 }] } } },
        { id: 'each', type: 'forEach', title: 'For each old document', with: { items: '{{ $steps.old.documents }}' }, body: ['comment'] },
        { id: 'comment', type: 'comment.add', title: 'Ask for a review', with: { document: '{{ $item._id }}', text: 'Nobody has changed this for six months. Is it still right?' } },
        { id: 'notify', type: 'notify', title: 'Notify the reviewers', with: { to: { roles: [p.role] }, title: '{{ $steps.old.count }} documents wait for a review', message: '{{ $steps.old.documents }}' } },
      ],
    }),
  },
  {
    id: 'weekly-digest', title: 'Weekly digest email', category: 'schedules',
    description: 'Every week, emails the titles of the documents changed in the last seven days. No email when nothing is new.',
    steps: ['Every week at the time you pick', 'Find the documents changed this week', 'Stop when there are none', 'Email their titles'],
    params: [
      { name: 'type', title: 'Document type', kind: 'type', prefer: ['post', 'article', 'news'] },
      { name: 'to', title: 'Send to', kind: 'emails' },
      { name: 'cron', title: 'When (cron)', kind: 'text', default: '0 7 * * 1', description: 'Minute, hour, day of month, month, weekday: 0 7 * * 1 is Mondays at 07:00.' },
      { name: 'timezone', title: 'Time zone', kind: 'text', default: 'UTC', description: 'An IANA time zone, e.g. Europe/Bratislava.' },
    ],
    build: (p) => def({
      id: 'weekly-digest', title: 'Weekly digest',
      trigger: { type: 'schedule', cron: p.cron, timezone: p.timezone },
      steps: [
        { id: 'recent', type: 'content.find', title: 'Changed this week', with: { type: p.type, where: { all: [{ field: '_updatedAt', op: 'newerThan', value: 'P7D' }] }, orderBy: '_updatedAt', order: 'desc', limit: 20 } },
        { id: 'anything', type: 'filter', title: 'Anything new?', with: { condition: { all: [{ field: '$steps.recent.count', op: '>', value: 0 }] } } },
        { id: 'mail', type: 'email.send', title: 'Send the digest', with: { to: { emails: p.to }, subject: 'Weekly digest: {{ $steps.recent.count }} changed',
          text: 'Changed this week: {{ $steps.recent.documents }}' } },
      ],
    }),
  },
  {
    id: 'translate-on-flag', title: 'Translate on a flag', category: 'ai', modules: ['ai'],
    description: 'When an editor ticks a yes/no field, AI translates the document into drafts of the other languages and clears the flag.',
    steps: ['The flag is ticked', 'AI translates the document into drafts', 'The flag is cleared'],
    params: [
      { name: 'type', title: 'Document type', kind: 'type', fieldTypes: ['boolean'], prefer: ['post', 'article', 'page'] },
      { name: 'field', title: 'Flag field', kind: 'field', of: 'type', fieldTypes: ['boolean'], prefer: ['needsTranslation', 'translate'] },
      { name: 'from', title: 'From', kind: 'locale' },
      { name: 'to', title: 'Into', kind: 'locales' },
    ],
    build: (p) => def({
      id: 'translate-on-flag', title: 'Translate on a flag',
      trigger: { type: 'content.matches', types: [p.type], condition: { all: [{ field: p.field, op: '==', value: true }] } },
      steps: [
        { id: 'translate', type: 'ai.action', title: 'Translate', with: { action: 'translate', documentId: DOC, from: p.from, to: p.to } },
        { id: 'clearFlag', type: 'content.patch', title: 'Clear the flag', with: { id: DOC, set: { [p.field]: false } } },
      ],
    }),
  },
  {
    id: 'alt-text-for-images', title: 'Alt text for new images', category: 'ai', modules: ['ai'],
    description: 'When an image is uploaded, AI describes it and saves the description as its alt text. Images that have alt text are left alone.',
    steps: ['An image is uploaded', 'AI writes its alt text'],
    params: [{ name: 'locale', title: 'Language', kind: 'locale' }],
    build: (p) => def({
      id: 'alt-text-for-images', title: 'Alt text for new images',
      trigger: { type: 'asset.uploaded', filter: { all: [{ field: '$trigger.asset.mimeType', op: 'startsWith', value: 'image/' }] } },
      steps: [{ id: 'alt', type: 'ai.action', title: 'Describe the image', with: { action: 'altText', assetId: '{{ $trigger.assetId }}', ...(p.locale ? { locale: p.locale } : {}) } }],
    }),
  },
  {
    id: 'form-notify', title: 'Email new form submissions', category: 'forms', modules: ['forms'],
    description: 'Emails people when a form is submitted, with the sender\'s name and message.',
    steps: ['A form is submitted', 'Email the people you pick'],
    params: [
      { name: 'form', title: 'Form', kind: 'formType', prefer: ['contact', 'enquiry', 'newsletter'] },
      { name: 'to', title: 'Send to', kind: 'emails' },
    ],
    build: (p) => def({
      id: 'form-notify', title: 'Email new form submissions',
      trigger: { type: 'form.submitted', form: p.form },
      steps: [{ id: 'mail', type: 'email.send', title: 'Email the team', with: { to: { emails: p.to }, subject: `New submission: ${SUB_NAME}`,
        text: `${SUB_NAME} sent the form. Open Submissions in the Studio to answer.` } }],
    }),
  },
  {
    id: 'thank-you-email', title: 'Thank people who send a form', category: 'forms', modules: ['forms'],
    description: 'Sends the person who submitted a form a short thank-you email (when the form asks for an email address).',
    steps: ['A form is submitted', 'Email the sender a thank-you'],
    params: [
      { name: 'form', title: 'Form', kind: 'formType', prefer: ['contact', 'newsletter', 'enquiry'] },
      { name: 'subject', title: 'Subject', kind: 'text', default: 'Thank you, we got your message' },
    ],
    build: (p) => def({
      id: 'thank-you-email', title: 'Thank people who send a form',
      trigger: { type: 'form.submitted', form: p.form, filter: { all: [{ field: '$trigger.submission.email', op: 'notEmpty' }] } },
      steps: [{ id: 'thanks', type: 'email.send', title: 'Say thank you', with: { to: { emails: ['{{ $trigger.submission.email }}'] }, subject: p.subject,
        text: `Hello ${SUB_NAME},\n\nthank you for your message. We will get back to you soon.` } }],
    }),
  },
  {
    id: 'lead-reminder', title: 'Remind about unanswered submissions', category: 'forms', modules: ['forms'],
    description: 'Waits for someone to change a new submission\'s status. When nobody did in time, it emails a reminder.',
    steps: ['A form is submitted', 'Wait for its status to change', 'Nobody answered in time: email a reminder'],
    params: [
      { name: 'form', title: 'Form', kind: 'formType', prefer: ['contact', 'enquiry'] },
      { name: 'to', title: 'Remind', kind: 'emails' },
      { name: 'timeout', title: 'Wait at most', kind: 'duration', default: 'P2D', description: 'An ISO 8601 duration: P2D is two days.' },
    ],
    build: (p) => def({
      id: 'lead-reminder', title: 'Remind about unanswered submissions',
      trigger: { type: 'form.submitted', form: p.form },
      steps: [
        { id: 'answered', type: 'waitFor', title: 'Wait for an answer', with: { event: { type: 'submission.status', form: p.form }, filter: { all: [{ field: '$event.documentId', op: '==', value: DOC }] }, timeout: p.timeout } },
        { id: 'unanswered', type: 'if', title: 'Still unanswered?', with: { condition: { all: [{ field: '$steps.answered.timedOut', op: '==', value: true }] } }, then: ['remind'] },
        { id: 'remind', type: 'email.send', title: 'Send a reminder', with: { to: { emails: p.to }, subject: `Unanswered: ${SUB_NAME}`,
          text: 'Nobody has answered this submission yet. Open Submissions to answer it.' } },
      ],
    }),
  },
]

// ------------------------------------------------------------------ parameters
export interface ParamOption { value: string; label: string }
/** A parameter as the gallery shows it: its value for this project and the choices it has. */
export type ResolvedParam = TemplateParam & { value: unknown; options?: ParamOption[] }
export interface ParamIssue { param: string; message: string; hint?: string }

const ROLES = ['admin', 'editor', 'developer', 'contributor', 'owner']
const SECRET = /^[A-Z][A-Z0-9_]{0,63}$/

interface ParamEnv { project: Project; types: TypeDef[]; email?: string | null
  /** TES-845: how many documents of a type the project has (the most used type is the default when nothing is preferred). */
  count?: (type: string) => number }

const typeLabel = (t: TypeDef) => t.title ? `${t.title} (${t.name})` : t.name
const pick = (options: ParamOption[], prefer: string[] = []) => (prefer.find((x) => options.some((o) => o.value === x)) ?? options[0]?.value ?? null)
/**
 * TES-845: the default of a field: a preferred name, the only option of a parameter that prefers none, else nothing: a
 * guess (a post's publish date for "unpublish after a date") could do harm, so the person or the agent picks it.
 */
const pickField = (options: ParamOption[], prefer?: string[]) => {
  const hit = prefer?.find((x) => options.some((o) => o.value === x))
  return hit ?? (!prefer?.length && options.length ? options[0].value : null)
}
/**
 * TES-845: the default document type, the one that fits the template best: a type with a preferred field (when the
 * template's field depends on it), then a type the template prefers, then the type with the most documents. When none of
 * that tells the types apart, the only type, else nothing (the person or the agent picks one: no silent first type).
 */
function pickType(options: ParamOption[], prefer: string[] = [], hasPreferredField: ((type: string) => boolean) | null, count: (type: string) => number): string | null {
  if (!options.length) return null
  const rank = (v: string) => [hasPreferredField?.(v) ? 1 : 0, prefer.includes(v) ? prefer.length - prefer.indexOf(v) : 0, count(v)] as const
  const scored = options.map((o) => ({ v: o.value, r: rank(o.value) })).sort((a, b) => b.r[0] - a.r[0] || b.r[1] - a.r[1] || b.r[2] - a.r[2])
  const best = scored[0]
  // With a field that has preferred names, a type is a fit only when it has one of them (else its field is not known).
  if (hasPreferredField && !best.r[0]) return options.length === 1 ? best.v : null
  if (!best.r[0] && !best.r[1] && !best.r[2]) return options.length === 1 ? best.v : null
  return best.v
}

/**
 * The parameters of a template for this project: each with its options and value (the one given, else the default
 * from the project), plus what is wrong with them. Values are checked here; the built automation is validated by
 * the automation service like any definition.
 */
export function resolveParams(t: Pick<AutomationTemplate, 'params'>, env: ParamEnv, given: Record<string, unknown> = {}): { params: ResolvedParam[]; values: Record<string, unknown>; issues: ParamIssue[] } {
  const values: Record<string, unknown> = {}
  const issues: ParamIssue[] = []
  const params: ResolvedParam[] = []
  const docTypes = env.types.filter((x) => x.type === 'document' && !x.singleton && !isFormType(x as { form?: unknown }))
  const langs = env.project.settings.i18n?.languages ?? []
  const fieldsOf = (name: unknown, kinds?: string[]) => (env.types.find((x) => x.name === name)?.fields ?? []).filter((f) => !kinds || kinds.includes(f.type))
  for (const p of t.params) {
    let options: ParamOption[] | undefined
    let fallback: unknown = p.default
    switch (p.kind) {
      case 'type': {
        options = docTypes.filter((x) => !p.fieldTypes || fieldsOf(x.name, p.fieldTypes).length).map((x) => ({ value: x.name, label: typeLabel(x) }))
        const field = t.params.find((x) => x.kind === 'field' && (x.of ?? 'type') === p.name && x.prefer?.length)
        fallback = pickType(options, p.prefer, field ? (type) => fieldsOf(type, field.fieldTypes).some((f) => field.prefer!.includes(f.name)) : null, env.count ?? (() => 0))
        break
      }
      case 'formType': options = env.types.filter((x) => isFormType(x as { form?: unknown })).map((x) => ({ value: x.name, label: typeLabel(x) })); fallback = pick(options, p.prefer); break
      case 'field': options = fieldsOf(values[p.of ?? 'type'], p.fieldTypes).map((f) => ({ value: f.name, label: f.title ? `${f.title} (${f.name})` : f.name })); fallback = pickField(options, p.prefer); break
      case 'role': options = ROLES.map((r) => ({ value: r, label: r[0].toUpperCase() + r.slice(1) })); break
      case 'locale': options = langs.map((l) => ({ value: l.id, label: l.id })); fallback = env.project.settings.i18n?.defaultLanguage ?? options[0]?.value ?? null; break
      case 'locales': { options = langs.map((l) => ({ value: l.id, label: l.id })); const from = values.from ?? env.project.settings.i18n?.defaultLanguage; fallback = options.map((o) => o.value).filter((x) => x !== from); break }
      case 'emails': fallback = [env.email && isEmail(env.email) ? env.email : 'team@example.com']; break
      default: break
    }
    const has = Object.hasOwn(given, p.name) && given[p.name] !== undefined && given[p.name] !== null && given[p.name] !== ''
    const value = has ? given[p.name] : fallback ?? null
    values[p.name] = value
    params.push({ ...p, value, ...(options ? { options } : {}) })
    const bad = (message: string, hint?: string) => issues.push({ param: p.name, message, ...(hint ? { hint } : {}) })
    const inOptions = (v: unknown) => !!options?.some((o) => o.value === v)
    switch (p.kind) {
      case 'type': case 'formType': case 'field':
        if (value === null && p.kind === 'field' && (values[p.of ?? 'type'] === null || values[p.of ?? 'type'] === undefined)) bad(`${p.title}: pick the document type first`)
        else if (value === null) bad(`${p.title}: ${options?.length ? 'pick one' : p.kind === 'formType' ? 'the project has no forms' : p.kind === 'field' ? `the type has no ${p.fieldTypes?.join(' or ') ?? ''} field` : p.fieldTypes ? `no document type has a ${p.fieldTypes.join(' or ')} field` : 'the project has no document types'}`,
          options?.length ? `One of: ${options.map((o) => o.value).join(', ')}` : p.kind === 'formType' ? 'Create a form first (Forms › New form)' : 'Add the field to a type in the schema first')
        else if (!inOptions(value)) bad(`${p.title}: ${String(value)} is not one of ${options!.map((o) => o.value).join(', ') || '(none)'}`)
        break
      case 'role': if (!inOptions(value)) bad(`${p.title}: one of ${ROLES.join(', ')}`); break
      case 'locale': if (options!.length && !inOptions(value)) bad(`${p.title}: one of the project's languages (${options!.map((o) => o.value).join(', ')})`); break
      case 'locales':
        if (!Array.isArray(value) || !value.length) bad(`${p.title}: at least one language`, 'Add a second language to the project (Settings › Languages & URLs)')
        else if (value.some((v) => !inOptions(v))) bad(`${p.title}: only the project's languages (${options!.map((o) => o.value).join(', ')})`)
        break
      case 'emails': if (!Array.isArray(value) || !value.length || value.length > 20 || !value.every(isEmail)) bad(`${p.title}: one to 20 email addresses`); break
      case 'secret': if (typeof value !== 'string' || !SECRET.test(value)) bad(`${p.title}: an upper-case secret name, e.g. SLACK_WEBHOOK_URL`); break
      case 'duration': try { parseDuration(value, p.name) } catch { bad(`${p.title}: an ISO 8601 duration such as P1D or PT12H`) } break
      case 'text':
        if (typeof value !== 'string' || !value.trim() || value.length > 200) bad(`${p.title}: a value of at most 200 characters`)
        else if (p.name === 'timezone') { try { checkZone(value) } catch { bad(`${p.title}: an IANA time zone such as Europe/Bratislava`) } }
        break
    }
  }
  const unknown = Object.keys(given).filter((k) => !t.params.some((p) => p.name === k))
  if (unknown.length) issues.push({ param: unknown[0], message: `Unknown parameter${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`, hint: `The parameters: ${t.params.map((p) => p.name).join(', ') || '(none)'}` })
  return { params, values, issues }
}
