// 0.17: operational form settings live in the project settings (`settings.forms[<type>]`), not in the schema. The
// schema (defineForm in code, or a live type) says what a form accepts: its fields and rules, `form.enabled`, the
// honeypot, uploads and `requireToken`. The settings say how people run it day to day: who is notified, which
// websites may post, how long submissions are kept, the captcha, the statuses, the rate limit and the redirects.
// They are edited in the Studio (Submissions → form settings), with update_form or PATCH /v1/projects/:pid/forms/:type,
// and never need a schema deploy. The schema index merges them into `type.form` on read.
import type { App } from '../server/context.ts'
import type { FormOptions } from './types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { ENV, OTHER_ENV } from '../config.ts'
import { envReferenceForbidden } from '../lib/env-refs.ts'

/** TES-450: notification recipients per form (the email pipeline refuses more than 50 per message, MAX_EMAIL_RECIPIENTS in src/email/mailer.ts). */
const MAX_EMAIL_RECIPIENTS = 50

/** Keys of `settings.forms[<type>]`. */
export const FORM_SETTING_KEYS = ['notify', 'origins', 'retentionDays', 'captcha', 'statuses', 'rateLimit', 'successRedirect', 'errorRedirect'] as const
type FormSettingKey = (typeof FORM_SETTING_KEYS)[number]
export type FormSettings = Partial<Pick<FormOptions, FormSettingKey>>

/** Keys of the schema's `form` block. */
export const FORM_SCHEMA_KEYS = ['enabled', 'fields', 'honeypot', 'maxFileMb', 'accept', 'maxFiles', 'publishOnSubmit', 'requireToken', 'studioCreate'] as const

interface SettingIssue { path: string; message: string }

const STATUS_RE = /^[a-z][a-z0-9_-]{0,31}$/
const ENV_RE = /^[A-Z_][A-Z0-9_]{0,63}$/

/** TES-1027: never a captcha's secret: the server's own variables, whose values would go to the captcha provider. */
export const OWN_ENV = (name: string) => name.startsWith('SEPARE_') || name in ENV || name in OTHER_ENV

/** Does `next` name another variable for the captcha secret than `prev`? Only an instance admin may (it names a variable of the server). */
export const namesCaptchaSecret = (prev: FormSettings | undefined, next: FormSettings | undefined): boolean => !!next?.captcha?.secretEnv && next.captcha.secretEnv !== prev?.captcha?.secretEnv

/** Problems of one form's settings, with paths like `forms.lead.retentionDays`. */
export function checkFormSettings(v: unknown, p: string): SettingIssue[] {
  const issues: SettingIssue[] = []
  if (!isObj(v)) return [{ path: p, message: 'Form settings must be an object' }]
  for (const k of Object.keys(v)) if (!(FORM_SETTING_KEYS as readonly string[]).includes(k)) issues.push({ path: `${p}.${k}`, message: `Unknown form setting "${k}" (settings: ${FORM_SETTING_KEYS.join(', ')})` })
  if (v.statuses !== undefined) {
    if (!Array.isArray(v.statuses) || v.statuses.length === 0) issues.push({ path: `${p}.statuses`, message: 'statuses must be a non-empty array of { value, title }' })
    else {
      const seen = new Set<string>()
      v.statuses.forEach((s: any, i: number) => {
        if (!isObj(s) || typeof s.value !== 'string' || !STATUS_RE.test(s.value)) return issues.push({ path: `${p}.statuses[${i}].value`, message: 'Status value must match ^[a-z][a-z0-9_-]{0,31}$' })
        if (seen.has(s.value)) issues.push({ path: `${p}.statuses[${i}].value`, message: `Duplicate status "${s.value}"` })
        seen.add(s.value)
      })
    }
  }
  if (v.captcha !== undefined) {
    const c = v.captcha as any
    if (!isObj(c) || typeof c.provider !== 'string' || !['turnstile', 'hcaptcha', 'recaptcha'].includes(c.provider)) issues.push({ path: `${p}.captcha.provider`, message: 'captcha.provider must be turnstile, hcaptcha or recaptcha' })
    if (!isObj(c) || typeof c.secretEnv !== 'string' || !ENV_RE.test(c.secretEnv)) issues.push({ path: `${p}.captcha.secretEnv`, message: 'captcha.secretEnv must name an environment variable holding the secret (e.g. "TURNSTILE_SECRET"); never store the secret itself' })
    else if (OWN_ENV(c.secretEnv)) issues.push({ path: `${p}.captcha.secretEnv`, message: `${c.secretEnv} is a variable of Separe itself: its value would be sent to the captcha provider. Name the variable that holds the captcha secret` })
    if (isObj(c) && c.minScore !== undefined && (typeof c.minScore !== 'number' || c.minScore < 0 || c.minScore > 1)) issues.push({ path: `${p}.captcha.minScore`, message: 'minScore must be between 0 and 1' })
  }
  if (v.rateLimit !== undefined) {
    const r = v.rateLimit as any
    if (!isObj(r)) issues.push({ path: `${p}.rateLimit`, message: 'rateLimit must be { perMinute?, perHour? }' })
    else for (const k of ['perMinute', 'perHour']) if (r[k] !== undefined && !(Number.isInteger(r[k]) && (r[k] as number) > 0 && (r[k] as number) <= 10000)) issues.push({ path: `${p}.rateLimit.${k}`, message: `${k} must be an integer between 1 and 10000` })
  }
  if (v.origins !== undefined) {
    if (!Array.isArray(v.origins)) issues.push({ path: `${p}.origins`, message: 'origins must be an array like ["https://example.com"]' })
    else v.origins.forEach((o: unknown, i: number) => {
      if (typeof o !== 'string' || !/^https?:\/\/[^/\s]+$/.test(o)) issues.push({ path: `${p}.origins[${i}]`, message: 'Origin must look like https://example.com (scheme + host, no path)' })
    })
  }
  if (v.retentionDays !== undefined && !(Number.isInteger(v.retentionDays) && (v.retentionDays as number) >= 1 && (v.retentionDays as number) <= 3650)) issues.push({ path: `${p}.retentionDays`, message: 'retentionDays must be an integer between 1 and 3650' })
  for (const k of ['successRedirect', 'errorRedirect']) {
    if (v[k] !== undefined && (typeof v[k] !== 'string' || !/^(https?:\/\/[^\s]+|\/[^\s]*)$/.test(v[k] as string))) issues.push({ path: `${p}.${k}`, message: `${k} must be an absolute http(s) URL or a path starting with /` })
  }
  if (v.notify !== undefined) {
    const n = v.notify as any
    if (!isObj(n)) issues.push({ path: `${p}.notify`, message: 'notify must be { emails?, webhook?, includeData? }' })
    else {
      if (n.emails !== undefined && (!Array.isArray(n.emails) || n.emails.some((e: unknown) => typeof e !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))) issues.push({ path: `${p}.notify.emails`, message: 'notify.emails must be an array of email addresses' })
      else if (Array.isArray(n.emails) && n.emails.length > MAX_EMAIL_RECIPIENTS) issues.push({ path: `${p}.notify.emails`, message: `notify.emails holds at most ${MAX_EMAIL_RECIPIENTS} addresses (email providers refuse more recipients per message); use a mailing list address` })
      // TES-324: both flags default to true (values in the email, the "submitted" webhook event on).
      for (const k of ['webhook', 'includeData']) if (n[k] !== undefined && typeof n[k] !== 'boolean') issues.push({ path: `${p}.notify.${k}`, message: `notify.${k} must be true or false` })
      for (const k of Object.keys(n)) if (!['emails', 'webhook', 'includeData'].includes(k)) issues.push({ path: `${p}.notify.${k}`, message: `Unknown notify key "${k}" (keys: emails, webhook, includeData)` })
    }
  }
  return issues
}

/** The stored settings of one form (empty when none). */
export function formSettings(app: App, projectId: string, type: string): FormSettings {
  return structuredClone(app.admin.project(projectId)?.settings.forms?.[type] ?? {})
}

/**
 * Applies a settings patch to one form: a key set to a value replaces it, `null` removes it, `undefined` keeps it.
 * Validated; nothing is saved on a dry run. Returns the settings after the change.
 */
export function saveFormSettings(app: App, projectId: string, type: string, patch: Partial<Record<FormSettingKey, unknown>>, opts: { dryRun?: boolean; /** May the caller name a variable of the server (an instance admin)? */ envRefs?: boolean } = {}): FormSettings {
  const prev = formSettings(app, projectId, type)
  const next: Record<string, unknown> = { ...prev }
  for (const k of FORM_SETTING_KEYS) {
    if (!(k in patch) || patch[k] === undefined) continue
    if (patch[k] === null) delete next[k]
    else next[k] = patch[k]
  }
  const issues = checkFormSettings(next, `forms.${type}`)
  if (issues.length) throw new SepareError(400, 'invalid_form_settings', `The form settings have ${issues.length} problem(s)`, { details: issues, hint: `Settings: ${FORM_SETTING_KEYS.join(', ')}; null removes one` })
  if (!opts.envRefs && namesCaptchaSecret(prev, next as FormSettings)) throw envReferenceForbidden([`forms.${type}.captcha.secretEnv`])
  if (!opts.dryRun) {
    const all = { ...(app.admin.project(projectId)!.settings.forms ?? {}) }
    if (Object.keys(next).length) all[type] = next as FormSettings
    else delete all[type]
    app.admin.updateProject(projectId, { settings: { forms: all } })
  }
  return next as FormSettings
}

/** `type.form` with the project's settings for that form merged in (the schema index does this on read). */
export function withFormSettings(form: FormOptions, settings: FormSettings | undefined): FormOptions {
  return settings ? { ...form, ...settings } : form
}
