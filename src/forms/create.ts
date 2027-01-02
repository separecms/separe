// 0.12 contract (owner: WS-C, used by the project setup). Forms are defined by the website: an agent (or a
// person in the Studio) passes the fields and rules of the site's form, and Separe creates a private, validated type
// with the form enabled, so nobody has to know about private types, `visibility` or `form.enabled` to collect leads
// safely. TES-517 C6: there are no built-in templates; examples an agent adapts are in the separe-admin skill
// (skills/separe-admin/references/form-examples.md).
import type { App } from '../server/context.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import type { SchemaChange } from '../schema/diff.ts'
import type { FormOptions, FormStatus } from './types.ts'
import { DEFAULT_STATUSES } from './types.ts'
import { SepareError } from '../lib/errors.ts'
import { formSnippets, type FormSnippets } from './snippets.ts'
import { checkFieldSpecs, fieldFromSpec, specFromField, formPreview, HONEYPOTS } from './spec.ts'
import { envReferenceForbidden } from '../lib/env-refs.ts' // TES-1027
import { checkFormSettings, FORM_SETTING_KEYS, formSettings, namesCaptchaSecret, saveFormSettings, type FormSettings } from './settings.ts' // 0.17
import { checkReferenceSpecs } from './references.ts' // TES-566

/** One form field as the website's form defines it; validation mirrors the frontend's rules. */
export interface FormFieldSpec {
  name: string
  title?: string
  type: 'string' | 'text' | 'email' | 'phone' | 'url' | 'number' | 'boolean' | 'date' | 'select' | 'file' | 'reference'
  required?: boolean
  /** Length for text, value for numbers, the number of documents for a reference with `multiple`. */
  min?: number
  max?: number
  /** A regular expression the whole value must match, like the HTML `pattern` attribute. */
  pattern?: string
  /** Choices for select. */
  options?: string[]
  /** A consent checkbox that must be ticked (GDPR). Its title is the consent text stored with each submission. */
  consent?: boolean
  /** Help text shown in the Studio. */
  description?: string
  /** TES-566, reference: the public document type(s) it points to, e.g. "listing" or ["post", "event"]. */
  to?: string | string[]
  /** TES-566, reference: several documents (a list of ids, at most `max`: default 10, up to 20). */
  multiple?: boolean
}

/** A form to create. The website defines the form: an agent reads the frontend's form and passes its fields and rules. */
export interface FormInput {
  fields?: FormFieldSpec[]
  /** Override the type name (must be a free, valid type name). */
  typeName?: string
  title?: string
  /** Who gets an email for each submission (uses the project's email settings); TES-532: or the stored shape. */
  notify?: NotifyInput
  /** TES-324: false sends notification emails without the field values (only a link to Submissions); true or null restores the default (values included). */
  notifyIncludeData?: boolean | null
  /** TES-324: false turns the "submitted" webhook event off for this form; true or null restores the default (on). */
  notifyWebhook?: boolean | null
  /** Website origins allowed to post from the browser. */
  origins?: string[]
  /** Erase submissions after this many days; null keeps them until someone deletes them. Default 365. */
  retentionDays?: number | null
}

export interface AddFormsResult {
  /** The private types that were (or, with dryRun, would be) added to the schema. */
  types: TypeDef[]
  /** 0.17: the operational settings of each new form (project settings, not schema). */
  settings: Record<string, FormSettings>
  /** Public submission endpoints, one per form type and dataset. */
  endpoints: { type: string; dataset: string; url: string; snippets?: FormSnippets }[]
  dryRun: boolean
  /** True when the schema was saved (false for a dry run). */
  saved: boolean
  /** Schema version after the save (the current version for a dry run). */
  version: number
  /** The schema changes, as `PUT /schema` reports them. */
  changes: SchemaChange[]
  /** Plain-language notes for the person setting the form up (e.g. "email delivery is not configured"). */
  warnings: { code: string; message: string }[]
}

// ------------------------------------------------------------------------------------------------ create

const TYPE_NAME = /^[a-z][a-zA-Z0-9]{0,63}$/
const DEFAULT_RATE = { perMinute: 5, perHour: 50 }
const DEFAULT_RETENTION = 365
const UPLOADS = { accept: 'image/*,application/pdf', maxFileMb: 10 }

/** "Contact form" → "contactForm"; falls back to "lead". */
function typeNameFromTitle(title: string | undefined): string {
  const words = String(title ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-zA-Z0-9]+/).filter(Boolean)
  const n = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join('').replace(/^[0-9]+/, '').slice(0, 64)
  return TYPE_NAME.test(n) ? n : 'lead'
}

function invalidFields(issues: { path: string; message: string }[]): SepareError {
  return new SepareError(400, 'invalid_form_fields', `The form has ${issues.length} problem(s) in its fields`, {
    details: issues,
    hint: 'Fix the listed fields. Each field: { name (the input\'s name attribute), type: string|text|email|phone|url|number|boolean|date|select|file|reference, title?, required?, min?, max?, pattern?, options? (select), consent? (checkbox), to? and multiple? (reference: the public document type(s) it points to, from get_schema) }',
  })
}

/** The schema's `form` block for a field list: enabled, the honeypot and the upload limits (0.17: settings live apart). */
function formBlock(fields: FieldDef[], prev?: FormOptions): FormOptions {
  const names = new Set(fields.map((x) => x.name))
  const form: FormOptions = { ...(prev ?? {}), enabled: prev?.enabled ?? true }
  if (!form.honeypot || names.has(form.honeypot)) form.honeypot = HONEYPOTS.find((h) => !names.has(h)) ?? `hp${Date.now().toString(36)}`
  const files = fields.filter((x) => x.type === 'file' || x.type === 'image').length
  if (files) { form.accept ??= UPLOADS.accept; form.maxFileMb ??= UPLOADS.maxFileMb; form.maxFiles ??= Math.max(files, 1) }
  return form
}

/** `notify` of a create or update: a list of emails, or (TES-532) the stored shape that get_form returns. */
export type NotifyInput = string[] | { emails?: string[]; includeData?: boolean | null; webhook?: boolean | null } | null
const NOTIFY_KEYS = ['emails', 'includeData', 'webhook']

/** The settings patch of a create or update (null removes a setting). */
function settingsPatch(f: { notify?: NotifyInput; notifyIncludeData?: boolean | null; notifyWebhook?: boolean | null; origins?: string[]; retentionDays?: number | null }, prev: FormSettings): Partial<Record<keyof FormSettings, unknown>> {
  const patch: Partial<Record<keyof FormSettings, unknown>> = {}
  if (f.retentionDays !== undefined) patch.retentionDays = f.retentionDays
  if (f.origins !== undefined) { const o = clean(f.origins)!.map((x) => x.replace(/\/+$/, '')); patch.origins = o.length ? o : null }
  if (f.notify !== undefined || f.notifyIncludeData !== undefined || f.notifyWebhook !== undefined) {
    // `notify` is stored as { emails?, webhook?, includeData? }; the two flags default to true and are stored only when false.
    const next: Record<string, unknown> = { ...(prev.notify ?? {}) }
    let emailsIn: unknown = f.notify
    let includeData: unknown = f.notifyIncludeData
    let webhook: unknown = f.notifyWebhook
    // TES-532: the shape get_form returns ({ emails?, includeData?, webhook? }), so an agent can send back what it read.
    // Keys left out keep their value; the flat notifyIncludeData and notifyWebhook win over the object's keys.
    if (f.notify && typeof f.notify === 'object' && !Array.isArray(f.notify)) {
      const o = f.notify as Record<string, unknown>
      for (const k of Object.keys(o)) if (!NOTIFY_KEYS.includes(k)) next[k] = o[k] // refused by checkFormSettings with its path
      emailsIn = o.emails
      if (includeData === undefined) includeData = o.includeData
      if (webhook === undefined) webhook = o.webhook
    }
    if (emailsIn === null) delete next.emails // null removes the addresses, like []
    else if (emailsIn !== undefined) { const emails = clean(emailsIn); if (!emails) next.emails = emailsIn; else if (emails.length) next.emails = emails; else delete next.emails }
    for (const [k, v] of [['includeData', includeData], ['webhook', webhook]] as const) {
      if (v === undefined) continue
      if (v === false) next[k] = false
      else if (v === true || v === null) delete next[k]
      else next[k] = v // anything else is refused by checkFormSettings with its path
    }
    patch.notify = Object.keys(next).length ? next : null
  }
  return patch
}

const previewOf = (fields: FieldDef[]) => formPreview(fields)

/** The settings a new form starts with (the default statuses, rate limit and retention, plus notify and origins). */
export function initialFormSettings(f: FormInput): FormSettings {
  const out: Record<string, unknown> = { statuses: DEFAULT_STATUSES.map((s) => ({ ...s })), rateLimit: { ...DEFAULT_RATE } }
  const retention = f.retentionDays === undefined ? DEFAULT_RETENTION : f.retentionDays
  if (retention != null) out.retentionDays = retention
  for (const [k, v] of Object.entries(settingsPatch(f, {}))) if (v !== null && v !== undefined) out[k] = v
  return out as FormSettings
}

/** Pure: the private, form-enabled type a field list produces (its settings: initialFormSettings). */
export function formTypeFromInput(f: FormInput): TypeDef {
  if (!f || typeof f !== 'object') throw new SepareError(400, 'bad_request', 'Expected a form: { fields, title?, typeName?, notify?, notifyIncludeData?, notifyWebhook?, origins?, retentionDays? }')
  const specs = f.fields
  if (!specs) {
    throw new SepareError(400, 'invalid_form_fields', 'Pass the form\'s fields', {
      details: [{ path: 'fields', message: 'Missing' }],
      hint: 'Read the website\'s <form> and pass one entry per input: [{ "name": "email", "type": "email", "required": true }, …], or pass html (the form\'s markup)',
    })
  }
  const issues = checkFieldSpecs(specs)
  if (issues.length) throw invalidFields(issues)
  if (f.retentionDays != null && !(Number.isInteger(f.retentionDays) && f.retentionDays >= 1 && f.retentionDays <= 3650)) {
    throw invalidFields([{ path: 'retentionDays', message: 'retentionDays must be a whole number of days from 1 to 3650, or null to keep submissions' }])
  }
  const fields = specs.map(fieldFromSpec)
  const title = f.title?.trim() || 'Form submissions'
  const form = formBlock(fields)
  const preview = previewOf(fields)
  return {
    name: f.typeName?.trim() || (f.title?.trim() ? typeNameFromTitle(f.title) : 'lead'), type: 'document', title, icon: 'inbox',
    description: `Submissions of the website form "${title}" (personal data).`, visibility: 'private',
    ...(preview ? { preview } : {}), fields, form,
  } as TypeDef
}

const clean = (list: unknown): string[] | undefined => Array.isArray(list) ? [...new Set(list.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))] : undefined

/** A free type name based on `base` ("lead" → "lead2", "lead3", …). */
function freeTypeName(taken: (name: string) => boolean, base: string): string {
  if (!taken(base)) return base
  for (let i = 2; i < 1000; i++) if (!taken(`${base}${i}`)) return `${base}${i}`
  return `${base}${Date.now().toString(36)}`
}

function warningsFor(app: App, projectId: string, settings: FormSettings[]): AddFormsResult['warnings'] {
  const warnings: AddFormsResult['warnings'] = []
  if (settings.some((s) => s.notify?.emails?.length) && !emailConfigured(app, projectId)) {
    warnings.push({ code: 'email_not_configured', message: 'Email delivery is not set up yet, so notification emails stay on the server. Set it up under Settings › Email › Delivery.' })
  }
  if (settings.some((s) => !s.origins?.length) && !app.admin.cors(projectId).length) {
    warnings.push({ code: 'no_origins', message: 'No website may post from the browser yet. Add your site\'s origin (https://www.example.com) to the form, or submit from your server with a write-only token.' })
  }
  return warnings
}

/** Adds the form types to the project's schema through the normal schema write path (validation, history, events). */
export async function addForms(app: App, projectId: string, forms: FormInput[], opts: { userId: string | null; dataset?: string; dryRun?: boolean; via?: 'live' | 'system'; /** May the caller name a variable of the server (an instance admin)? */ envRefs?: boolean }): Promise<AddFormsResult> {
  if (!Array.isArray(forms) || forms.length === 0 || forms.length > 10) {
    throw new SepareError(400, 'bad_request', 'forms must be a non-empty array of up to 10 { fields, title?, typeName?, notify?, notifyIncludeData?, notifyWebhook?, origins?, retentionDays? }', {
      hint: 'Each form: the website form\'s fields, e.g. { "title": "Contact", "fields": [{ "name": "email", "type": "email", "required": true }] }' })
  }
  const project = app.project(projectId)
  const schema = app.schemas.get(projectId)
  const types = forms.map((f) => formTypeFromInput(f))
  // TES-566: reference fields point to public document types of this schema.
  const refIssues = forms.flatMap((f, i) => checkReferenceSpecs(f.fields, forms.length > 1 ? `forms[${i}].fields` : 'fields', (n) => schema.get(n)))
  if (refIssues.length) throw invalidFields(refIssues)
  const inBatch = new Set<string>()
  const taken = (n: string) => !!schema.get(n) || inBatch.has(n) || n.startsWith('separe')
  for (const t of types) {
    if (!TYPE_NAME.test(t.name)) {
      throw new SepareError(400, 'invalid_type_name', `"${t.name}" is not a valid type name`, {
        details: { typeName: t.name }, hint: 'Use camelCase letters and digits, starting with a lowercase letter, e.g. "contactLead"' })
    }
    if (taken(t.name)) {
      const suggestion = freeTypeName(taken, t.name)
      throw new SepareError(409, 'form_type_exists', `The project already has a type named "${t.name}"`, {
        details: { typeName: t.name, suggestion },
        hint: `Pass typeName: "${suggestion}" (or another free name) for a new form, or change the existing form with update_form (PATCH /v1/projects/:id/forms/${t.name})`,
      })
    }
    inBatch.add(t.name)
  }
  const ds = app.dataset(project, opts.dataset)
  const settings = forms.map((f) => initialFormSettings(f))
  // Validate the settings before the schema saves (a bad email address must not leave a form without its settings).
  const settingIssues = settings.flatMap((s, i) => checkFormSettings(s, forms.length > 1 ? `forms[${i}]` : 'form'))
  if (settingIssues.length) throw new SepareError(400, 'invalid_form_settings', `The form settings have ${settingIssues.length} problem(s)`, { details: settingIssues, hint: 'notify: email addresses; notifyIncludeData and notifyWebhook: true or false; origins: https://example.com' })
  if (!opts.envRefs) settings.forEach((s, i) => { if (namesCaptchaSecret(undefined, s)) throw envReferenceForbidden([`forms.${types[i].name}.captcha.secretEnv`]) })
  const saved = app.schemas.save(projectId, { types: [...schema.def.types, ...types] }, { author: opts.userId ?? 'system', dryRun: !!opts.dryRun, via: opts.via ?? 'live' })
  if (saved.saved) types.forEach((t, i) => saveFormSettings(app, projectId, t.name, settings[i], { envRefs: !!opts.envRefs }))
  const base = `${app.config.publicUrl}/p/${projectId}/v1/forms/${ds.name}`
  return {
    types, settings: Object.fromEntries(types.map((t, i) => [t.name, settings[i]])), dryRun: !!opts.dryRun, saved: saved.saved, version: saved.version, changes: saved.changes,
    warnings: warningsFor(app, projectId, settings),
    endpoints: types.map((t, i) => {
      const url = `${base}/${t.name}`
      return { type: t.name, dataset: ds.name, url, snippets: formSnippets({ endpoint: url, type: { ...t, form: { ...t.form!, ...settings[i] } } }) }
    }),
  }
}

// ------------------------------------------------------------------------------------------------ change a form

interface FormUpdate {
  /**
   * The whole field list (the website's form as it is now, in the shape get_form returns): a field left out is removed
   * (stored submissions keep its values), a new name is added, a known name is changed. The one way to change fields.
   */
  fields?: FormFieldSpec[]
  title?: string
  /** A list of emails, or (TES-532) the shape get_form returns: { emails?, includeData?, webhook? } (keys left out keep their value). */
  notify?: NotifyInput
  /** TES-324: false emails only a link to the submission; true or null includes the field values again (the default). */
  notifyIncludeData?: boolean | null
  /** TES-324: false turns the "submitted" webhook event off for this form; true or null turns it on again (the default). */
  notifyWebhook?: boolean | null
  origins?: string[]
  retentionDays?: number | null
  /** false closes the endpoint (submissions are kept). */
  enabled?: boolean
  /** TES-826: project admins may add a submission by hand in the Studio (`form.studioCreate`); a schema change. */
  studioCreate?: boolean
  /** 0.15: submission statuses (the first is given to new submissions). */
  statuses?: FormStatus[]
  /** 0.15: captcha provider and the environment variable with its secret; null removes it. */
  captcha?: FormOptions['captcha'] | null
  /** 0.17: submissions per minute / hour from one client; null restores the default. */
  rateLimit?: FormOptions['rateLimit'] | null
  successRedirect?: string | null
  errorRedirect?: string | null
}

export interface FormUpdateResult {
  /** The form type with its settings merged into `form` (as the server reads it). */
  type: TypeDef
  /** 0.17: the operational settings after the change. */
  settings: FormSettings
  /** The form's fields after the change, as a field list. */
  fields: FormFieldSpec[]
  dryRun: boolean
  saved: boolean
  version: number
  changes: SchemaChange[]
  breaking: boolean
  forceRequired: boolean
  impact: Record<string, { documents: number; wouldFail: number; sample: string[] }>
  warnings: { code: string; message: string }[]
  endpoint: { type: string; dataset: string; url: string; snippets: FormSnippets }
}

/** The form's fields as a field list (fields Separe cannot express as website inputs are left out). */
export function formFieldSpecs(t: TypeDef): FormFieldSpec[] {
  return t.fields.filter((f) => !f.readOnly && !f.hidden).map(specFromField).filter((s): s is FormFieldSpec => !!s)
}

const STRUCTURAL = ['fields', 'title', 'enabled', 'studioCreate'] as const

/**
 * Change a form. Fields, title, enabled and studioCreate are schema changes (the normal schema write path: dry run, impact, force,
 * and 0.17 the schema owner: 409 schema_managed_in_code while the code owns the schema). The operational settings
 * (notify, origins, retentionDays, statuses, captcha, rateLimit, redirects) are project settings and can always change.
 */
export function updateForm(app: App, projectId: string, typeName: string, u: FormUpdate, opts: { userId: string | null; dataset?: string; dryRun?: boolean; force?: boolean; /** May the caller name a variable of the server (an instance admin)? */ envRefs?: boolean }): FormUpdateResult {
  const schema = app.schemas.get(projectId)
  const cur = schema.def.types.find((t) => t.name === typeName)
  if (!cur || cur.type !== 'document' || cur.visibility !== 'private' || !cur.form) {
    throw new SepareError(404, 'form_not_found', `No form "${typeName}"`, { hint: 'List forms with list_submissions (no type) or GET /p/:id/v1/forms/:dataset; create one with create_form' })
  }
  if (cur.plugin) throw new SepareError(409, 'plugin_type', `Form "${typeName}" is provided by the plugin "${cur.plugin}" and cannot be edited`, { hint: `Change it in the plugin "${cur.plugin}" (its settings or a new version); the form's settings still change with update_form` })
  if (!u || typeof u !== 'object') throw new SepareError(400, 'bad_request', `Expected { ${[...STRUCTURAL, ...FORM_SETTING_KEYS, 'notifyIncludeData', 'notifyWebhook'].join('?, ')}? }`)
  const known: string[] = [...STRUCTURAL, ...FORM_SETTING_KEYS, 'notifyIncludeData', 'notifyWebhook']
  const unknown = Object.keys(u).filter((k) => !known.includes(k))
  if (unknown.length) {
    throw new SepareError(400, 'bad_request', `Unknown form change: ${unknown.join(', ')}`, { details: { unknown, known },
      hint: 'Fields change with fields, the whole list as get_form returns it (a field left out is removed, a new name is added); the other keys are listed in details.known' })
  }
  const structural = STRUCTURAL.some((k) => u[k] !== undefined)
  let fields: FieldDef[] = structuredClone(cur.fields)
  const issues: { path: string; message: string }[] = []
  issues.push(...checkReferenceSpecs(u.fields, 'fields', (n) => schema.get(n))) // TES-566
  if (u.fields) {
    issues.push(...checkFieldSpecs(u.fields))
    if (!issues.length) {
      // Keep fields the website does not send (internal notes, readOnly), hand-written fields the list cannot express
      // (such as a multi-select) and the hand-written details of unchanged fields.
      const kept = fields.filter((f) => f.readOnly || f.hidden || !specFromField(f))
      fields = [...u.fields.map((s) => mergeField(fields.find((f) => f.name === s.name), s)), ...kept.filter((k) => !u.fields!.some((s) => s.name === k.name))]
    }
  }
  if (u.retentionDays != null && !(Number.isInteger(u.retentionDays) && u.retentionDays >= 1 && u.retentionDays <= 3650)) {
    issues.push({ path: 'retentionDays', message: 'retentionDays must be a whole number of days from 1 to 3650, or null to keep submissions' })
  }
  if (!fields.some((f) => !f.readOnly && !f.hidden)) issues.push({ path: 'fields', message: 'A form needs at least one field' })
  if (issues.length) throw invalidFields(issues)
  if (u.studioCreate !== undefined && typeof u.studioCreate !== 'boolean') {
    throw new SepareError(400, 'bad_request', 'studioCreate must be true or false', { hint: 'Send studioCreate: true (project admins can add a submission by hand in the Studio) or false (only the form adds them)' })
  }
  // Settings first (validated even on a dry run), then the schema.
  const prevSettings = formSettings(app, projectId, typeName)
  const patch: Partial<Record<keyof FormSettings, unknown>> = settingsPatch(u, prevSettings)
  for (const k of ['statuses', 'captcha', 'rateLimit', 'successRedirect', 'errorRedirect'] as const) if (u[k] !== undefined) patch[k] = u[k]
  let next: TypeDef = cur
  let r = { saved: false, version: schema.version, changes: [] as SchemaChange[], breaking: false, forceRequired: false, impact: {} as FormUpdateResult['impact'], warnings: [] as { code: string; message: string }[] }
  if (structural) {
    const prev = structuredClone(cur.form)
    // A narrowed allow-list (hand-written types) keeps its fields that still exist and admits the new ones.
    if (prev.fields) prev.fields = fields.filter((f) => prev.fields!.includes(f.name) || !cur.fields.some((c) => c.name === f.name)).map((f) => f.name)
    const form = formBlock(fields, prev)
    if (u.enabled === false) form.enabled = false
    if (u.enabled === true) form.enabled = true
    if (u.studioCreate === true) form.studioCreate = true
    if (u.studioCreate === false) delete form.studioCreate
    next = { ...cur, ...(u.title?.trim() ? { title: u.title.trim() } : {}), fields, form }
    if (!cur.preview) { const p = previewOf(fields); if (p) next.preview = p }
    else if (cur.preview.select && Object.values(cur.preview.select).some((n) => !fields.some((f) => f.name === n))) { const p = previewOf(fields); if (p) next.preview = p }
    const saved = app.schemas.upsertType(projectId, next, { author: opts.userId ?? 'system', dryRun: true, force: !!opts.force })
    saveFormSettings(app, projectId, typeName, patch, { dryRun: true, envRefs: !!opts.envRefs }) // validate the settings before the schema saves
    r = opts.dryRun ? saved : app.schemas.upsertType(projectId, next, { author: opts.userId ?? 'system', force: !!opts.force })
  }
  const settings = saveFormSettings(app, projectId, typeName, patch, { dryRun: !!opts.dryRun, envRefs: !!opts.envRefs })
  const ds = app.dataset(app.project(projectId), opts.dataset)
  const url = `${app.config.publicUrl}/p/${projectId}/v1/forms/${ds.name}/${typeName}`
  const shown: TypeDef = { ...next, form: { ...next.form!, ...settings } }
  return {
    type: shown, settings, fields: formFieldSpecs(next), dryRun: !!opts.dryRun, saved: r.saved || (!opts.dryRun && Object.keys(patch).length > 0), version: r.version, changes: r.changes, breaking: r.breaking,
    forceRequired: r.forceRequired, impact: r.impact, warnings: [...r.warnings.map((w) => ({ code: w.code, message: w.message })), ...warningsFor(app, projectId, [settings])],
    endpoint: { type: typeName, dataset: ds.name, url, snippets: formSnippets({ endpoint: url, type: shown }) },
  }
}

/** A spec applied to an existing field: the spec decides type and rules; the field keeps its description and extras. */
function mergeField(prev: FieldDef | undefined, s: FormFieldSpec): FieldDef {
  const f = fieldFromSpec(s)
  if (!prev) return f
  const keep: Partial<FieldDef> = {}
  if (prev.description && !s.description) keep.description = prev.description
  if (prev.initialValue !== undefined && f.type === prev.type) keep.initialValue = prev.initialValue
  return { ...f, ...keep }
}

/** True when the project's notification emails reach real inboxes (TES-298 delivery status). */
function emailConfigured(app: App, projectId: string): boolean {
  try { return app.email.deliveryStatus(projectId).delivers } catch { return true } // no email tables: say nothing
}
