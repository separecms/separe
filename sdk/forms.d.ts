// separe/forms: website forms defined in code (defineForm), the same validation in the browser (validateForm).
import type { FieldDef, TypeDef } from './schema.js'

export type FormFieldType = 'string' | 'text' | 'email' | 'phone' | 'url' | 'number' | 'boolean' | 'date' | 'select' | 'file' | 'reference'

/** One input of a website form, in the website's terms; validation mirrors the frontend's rules. */
export interface FormFieldSpec {
  /** The input's name attribute (what the website sends): letters, digits, `_`. */
  name: string
  type: FormFieldType
  /** Label for people; for a consent checkbox, the consent text stored with each submission. */
  title?: string
  required?: boolean
  /** Length for text, value for numbers, the number of documents for a reference with `multiple`. */
  min?: number
  max?: number
  /** A regular expression the whole value must match, like the HTML `pattern` attribute. */
  pattern?: string
  /** Choices for select. */
  options?: string[]
  /** A checkbox that must be ticked (GDPR). */
  consent?: boolean
  /** Help text for editors. */
  description?: string
  /**
   * reference: the document type(s) the field points to, e.g. 'listing' or ['post', 'event'] (Sanity's
   * [{ type: 'listing' }] works too). Each must be a public document type; the server checks on submit that the id names a
   * published document of one of them that anonymous visitors can read.
   */
  to?: string | readonly string[] | readonly { type: string }[]
  /** reference: a list of documents (several ids) instead of one. `max` caps it (default 10, at most 20). */
  multiple?: boolean
}

export interface FormStatus { value: string; title?: string | Record<string, string>; color?: string }

/**
 * What a form accepts besides its fields (the schema's `form` block). How it is run day to day (notify, origins,
 * retentionDays, captcha, statuses, rateLimit, redirects) is not code: those are per-form settings in the project
 * (Studio's Submissions screen → form settings, update_form, PATCH /v1/projects/<project>/forms/<type>).
 */
export interface FormSchemaOptions {
  /** false closes the endpoint (submissions are kept). Default true. */
  enabled?: boolean
  /** Spam trap input name. Default: the first of website, homepage, url2, fax that is not a field. */
  honeypot?: string
  maxFileMb?: number
  /** Accepted upload MIME patterns, e.g. "image/*,application/pdf". */
  accept?: string
  maxFiles?: number
  publishOnSubmit?: boolean
  /** Only a token with content:create may submit (server-side submissions). */
  requireToken?: boolean
  /** Project admins may add a submission by hand in the Studio (New in Submissions). Default false. */
  studioCreate?: boolean
}

/** A form's operational settings (project settings, never in the schema). */
export interface FormSettings {
  notify?: { emails?: string[]; webhook?: boolean; includeData?: boolean }
  /** Browser origins allowed to post, e.g. ["https://www.example.com"]. Default: the project's CORS origins. */
  origins?: string[]
  /** Erase submissions after this many days (1-3650). */
  retentionDays?: number
  captcha?: { provider: 'turnstile' | 'hcaptcha' | 'recaptcha'; secretEnv: string; minScore?: number }
  /** Submission statuses; the first one is given to every new submission. Default new, in_progress, resolved, spam. */
  statuses?: FormStatus[]
  rateLimit?: { perMinute?: number; perHour?: number }
  successRedirect?: string
  errorRedirect?: string
}

/** A field of defineForm: website shorthand, or a full schema field (e.g. an internal note with `readOnly: true`). */
export type FormFieldInput = FormFieldSpec | (FieldDef & { validation?: unknown })

export interface FormDefinition extends FormSchemaOptions {
  /** Type name and endpoint segment (camelCase), e.g. "contact" → POST /p/<project>/v1/forms/<dataset>/contact. */
  name: string
  title?: string
  description?: string
  icon?: string
  fields: readonly FormFieldInput[]
  preview?: { select: { title: string; subtitle?: string; media?: string } }
  /** The site the form was on is stored in `_sites` (send `_site`). */
  siteScoped?: boolean
  i18n?: 'field' | 'document'
  groups?: { name: string; title: string; default?: boolean }[]
  fieldsets?: { name: string; title: string; description?: string; collapsible?: boolean; collapsed?: boolean; columns?: number }[]
  orderings?: { name: string; title: string; by: { field: string; direction: 'asc' | 'desc' }[] }[]
}

type SpecValue<F> =
  F extends { type: 'reference'; multiple: true } ? Array<string | { _ref: string }>
  : F extends { type: 'reference' } ? string | { _ref: string }
  : F extends { type: 'number' } ? number
  : F extends { type: 'boolean' } ? boolean
  : F extends { type: 'file' } ? Blob
  : F extends { type: 'select'; options: readonly (infer O)[] } ? O
  : string
type IsInput<F> = F extends { readOnly: true } | { hidden: true } ? false : true
type IsRequired<F> = F extends { required: true } | { consent: true } ? true : false
type FieldsOf<D> = D extends { fields: readonly (infer F)[] } ? F : never

/** The values a form accepts, inferred from a defineForm() definition (or use the `<Name>Submission` types from typegen). */
export type InferFormValues<D> = {
  [F in FieldsOf<D> as IsInput<F> extends true ? (IsRequired<F> extends true ? F extends { name: infer N extends string } ? N : never : never) : never]: SpecValue<F>
} & {
  [F in FieldsOf<D> as IsInput<F> extends true ? (IsRequired<F> extends true ? never : F extends { name: infer N extends string } ? N : never) : never]?: SpecValue<F>
}

/** What defineForm returns: a private document type with the form enabled (plain JSON, deployable as is). */
export type FormType<D extends FormDefinition = FormDefinition> = TypeDef & {
  name: D['name']
  type: 'document'
  visibility: 'private'
  form: FormSchemaOptions & { enabled: boolean }
  /** Type-level only: the values the form accepts. */
  readonly __values?: InferFormValues<D>
}

/**
 * A website form as a private document type: sugar over defineType. Put it in `defineSchema({ types: [...] })` next to
 * the other types; `separe schema deploy` creates or updates it.
 *
 * ```ts
 * export const contact = defineForm({
 *   name: 'contact', title: 'Contact requests',
 *   fields: [
 *     { name: 'email', type: 'email', required: true },
 *     { name: 'message', type: 'text', required: true, max: 5000 },
 *     { name: 'consent', type: 'boolean', consent: true, title: 'I agree that my details are stored.' },
 *   ],
 *   notify: ['office@example.com'], retentionDays: 365,
 * })
 * ```
 */
export function defineForm<const D extends FormDefinition>(def: D): FormType<D>

export interface FormFieldError {
  /** The field name (the server's `path`). */
  path: string
  /** The server's code: required, consent_required, invalid_email, invalid_url, invalid_date, not_in_list, min, max, length, regex, integer, type_mismatch, duplicate_reference, unknown_field. */
  code: string
  message: string
  /** The field's title, so a page can show "Email: Invalid email address" as is. null for unknown inputs. */
  field: string | null
}

export interface FormValidationResult<V = Record<string, unknown>> {
  valid: boolean
  errors: FormFieldError[]
  /** The first message per field name. */
  fieldErrors: Partial<Record<keyof V & string, string>> & Record<string, string>
  /** The values as the server would store them (numbers and checkboxes converted, emails trimmed). */
  values: Partial<V>
}

/**
 * Check a submission in the browser or a server action with the same rules and codes as the server. `def` is a
 * defineForm() result or the form type from the schema API; `values` a plain object or a FormData.
 */
export function validateForm<D extends { fields: readonly unknown[] }>(def: D, values?: Record<string, unknown> | FormData): FormValidationResult<D extends FormType<infer X> ? InferFormValues<X> : Record<string, unknown>>

/** Problems of a field list (empty when usable). */
export function checkFieldSpecs(fields: unknown, path?: string): { path: string; message: string }[]
export function checkFieldSpec(field: unknown, path: string): { path: string; message: string }[]
/** The schema field for one website field. */
export function fieldFromSpec(spec: FormFieldSpec): FieldDef
/** The website field of a schema field (null when a website form cannot express it). */
export function specFromField(field: FieldDef): FormFieldSpec | null
/** A preview that shows who sent a submission. */
export function formPreview(fields: FieldDef[]): { select: { title: string; subtitle?: string } } | undefined
/** The fields a form accepts from the website. */
export function formInputFields(type: { fields?: FieldDef[]; form?: any }): FieldDef[]
/** An HTML-style pattern anchored to the whole value. */
export function anchored(pattern: string): string
/** The document types of a reference field's `to` (a name, a list of names or [{ type }]); null when it is none of these. */
export function referenceTargets(to: unknown): string[] | null

export const SPEC_TYPES: FormFieldType[]
export const RESERVED_INPUTS: string[]
/** TES-700: the `_screen` value ("<width>x<height>") of `true` (window.screen), a string or { width, height }; throws TypeError on anything else. */
export function screenSize(value: true | string | { width: number; height: number } | false | null | undefined): string | undefined
export const CAPTCHA_INPUTS: string[]
export const PHONE_REGEX: string
export const HONEYPOTS: string[]
/** A reference field with `multiple: true` holds at most this many documents unless `max` says otherwise (10). */
export const REFERENCE_MAX_DEFAULT: number
/** The highest `max` of a reference field with `multiple: true` (20). */
export const REFERENCE_MAX_LIMIT: number
/** The operational settings of a form (project settings, not defineForm): notify, origins, retentionDays, captcha, statuses, rateLimit, successRedirect, errorRedirect. */
export const FORM_SETTING_KEYS: string[]
