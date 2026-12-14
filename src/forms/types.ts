// WS-I: private types and public form intake. Type-level options (docs/guides/forms.md).

export type Visibility = 'public' | 'private'
export type CaptchaProvider = 'turnstile' | 'hcaptcha' | 'recaptcha'

/** A status a submission can be in. `title` may be a plain string or a locale map ({ en, sk, ... }). */
export interface FormStatus { value: string; title?: string | Record<string, string>; color?: string }

/**
 * The `form` block of a type as the server reads it: the schema keys (enabled, fields, honeypot, uploads, publishOnSubmit,
 * requireToken) plus, 0.17, the operational settings stored per form in the project settings (src/forms/settings.ts).
 */
export interface FormOptions {
  enabled: boolean
  /** Allow-list of accepted fields. Default: every top-level field that is not readOnly or hidden. */
  fields?: string[]
  /** Submission statuses. Default: new, in_progress, resolved, spam. The first one is assigned on submit. */
  statuses?: FormStatus[]
  captcha?: { provider: CaptchaProvider; secretEnv: string; minScore?: number }
  /** Honeypot field name (e.g. "website"); a filled-in value silently drops the submission. */
  honeypot?: string
  rateLimit?: { perMinute?: number; perHour?: number }
  /** Allowed browser origins. Default: the project's CORS origins. */
  origins?: string[]
  maxFileMb?: number
  /** Accepted upload MIME patterns, e.g. "image/*,application/pdf" (checked against the sniffed bytes). */
  accept?: string
  maxFiles?: number
  notify?: { emails?: string[]; webhook?: boolean; includeData?: boolean }
  retentionDays?: number
  successRedirect?: string
  errorRedirect?: string
  /** Store submissions as published documents (default true) or as drafts. */
  publishOnSubmit?: boolean
  /** Refuse anonymous submissions: only a token with `content:create` (or write + publish) may submit. */
  requireToken?: boolean
  /**
   * TES-826: project admins may add a submission by hand in the Studio (New in Submissions and in the editor). Default
   * false. Outside the form, only project admins create documents of a form type (src/content/write.ts), whatever this says.
   */
  studioCreate?: boolean
}

/** System metadata stored on every submission document. Plain JSON, queryable with GROQ (`_submission.status == "new"`). */
export interface SubmissionMeta {
  status: string
  receivedAt: string
  /** Title of the website form (the `_formTitle` input), e.g. when one page has several. */
  formTitle: string | null
  page: string | null
  origin: string | null
  userAgent: string | null
  /** HMAC-SHA256 of the client IP keyed with SEPARE_SECRET_KEY (never the raw IP). */
  ip: string | null
  /** anonymous = public form post · token = server/write-only token · api = created by an editor or agent */
  via: 'anonymous' | 'token' | 'api'
  consents?: { field: string; text: string; acceptedAt: string }[]
  files?: string[]
  /** WS-C (0.12): a test submission sent from the Studio, MCP or the API (not from a visitor). */
  test?: boolean
}

export const DEFAULT_STATUSES: FormStatus[] = [
  { value: 'new', title: 'New', color: 'blue' },
  { value: 'in_progress', title: 'In progress', color: 'amber' },
  { value: 'resolved', title: 'Resolved', color: 'green' },
  { value: 'spam', title: 'Spam', color: 'gray' },
]
