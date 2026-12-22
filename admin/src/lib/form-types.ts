// The `form` option of a type, as the server reads it (src/forms/types.ts). Import-free: lib/schema-types.ts reads it under node too.
export interface FormStatus { value: string; title?: string | Record<string, string>; color?: string }
/** The `form` block as the server reads it: the schema keys plus (0.17) the settings from the project (merged). */
export type FormOptions = {
  enabled: boolean
  fields?: string[]
  statuses?: FormStatus[]
  captcha?: { provider: 'turnstile' | 'hcaptcha' | 'recaptcha'; secretEnv: string; minScore?: number }
  honeypot?: string
  rateLimit?: { perMinute?: number; perHour?: number }
  origins?: string[]
  maxFileMb?: number
  accept?: string
  maxFiles?: number
  notify?: { emails?: string[]; webhook?: boolean; includeData?: boolean }
  retentionDays?: number
  successRedirect?: string
  errorRedirect?: string
  publishOnSubmit?: boolean
  requireToken?: boolean
  /** TES-826: project admins may add a submission by hand in the Studio. */
  studioCreate?: boolean
}
