// WS-O (onboarding): strength checks and generators for the instance secrets (SEPARE_SECRET_KEY, SEPARE_SETUP_TOKEN,
// SEPARE_METRICS_TOKEN, …). Used by the server start (src/main.ts), `separe init` and `separe doctor`.
// Guide: docs/self-hosting/install-and-configure.md.
import { randomBytes } from 'node:crypto'

export interface SecretAssessment {
  /** True when the value is long and random enough for its purpose. */
  strong: boolean
  /** Rough entropy estimate in bits (length × log2 of the character classes used, minus repeats). */
  bits: number
  /** Why it is weak, for messages ("shorter than 20 characters", "a common word", …). */
  reasons: string[]
}

// Words people type when asked for a token. Matching any of them (case-insensitive) marks a value as guessable.
const COMMON = ['setup', 'quickstart', 'changeme', 'change-me', 'password', 'passw0rd', 'secret', 'admin', 'separe', 'token', 'test', 'demo', 'example', 'letmein', 'qwerty', '123456', 'default', 'local', 'dev']

/** Entropy estimate: character classes used × length, with repeated characters counted once per distinct char beyond the pool. */
export function estimateBits(value: string): number {
  if (!value) return 0
  let pool = 0
  if (/[a-z]/.test(value)) pool += 26
  if (/[A-Z]/.test(value)) pool += 26
  if (/[0-9]/.test(value)) pool += 10
  if (/[^a-zA-Z0-9]/.test(value)) pool += 33
  const distinct = new Set(value).size
  // A long run of few characters ("aaaaaaaa…") is not random: cap the effective length by the distinct characters.
  const effective = Math.min(value.length, distinct * 4)
  return Math.round(effective * Math.log2(Math.max(pool, 2)))
}

/**
 * Is a secret strong enough? `minLength` and `minBits` default to the setup-token rule (20 characters, 96 bits); the
 * secret key uses 32 characters (src/forms/secret.ts warns below that).
 */
export function assessSecret(value: string | undefined | null, opts: { minLength?: number; minBits?: number } = {}): SecretAssessment {
  const v = value ?? ''
  const minLength = opts.minLength ?? 20
  const minBits = opts.minBits ?? 96
  const reasons: string[] = []
  if (!v) return { strong: false, bits: 0, reasons: ['not set'] }
  const bits = estimateBits(v)
  if (v.length < minLength) reasons.push(`shorter than ${minLength} characters`)
  if (bits < minBits) reasons.push(`about ${bits} bits of entropy (needs ${minBits})`)
  const lower = v.toLowerCase()
  const word = COMMON.find((w) => lower.includes(w))
  if (word && v.length < 40) reasons.push(`contains the guessable word "${word}"`)
  if (new Set(v).size < 8) reasons.push('uses fewer than 8 different characters')
  return { strong: reasons.length === 0, bits, reasons }
}

/** Random bytes as base64url, drawn again in the rare case the result trips `assessSecret` (e.g. it happens to contain
 * a guessable word such as "test"), so a generated secret never shows up as weak in `separe doctor`. */
function strongRandom(bytes: number): string {
  for (;;) { const v = randomBytes(bytes).toString('base64url'); if (assessSecret(v).strong) return v }
}
/** A fresh secret: 32 random bytes as base64url (43 characters, 256 bits). For SEPARE_SECRET_KEY. */
export const generateSecretKey = () => strongRandom(32)
/** A setup token: 24 random bytes as base64url (32 characters, 192 bits). Easy to copy, impossible to guess. */
export const generateSetupToken = () => strongRandom(24)
/** A strong password suggestion for generated service accounts (Postgres in docker-compose, S3 root). */
export const generatePassword = () => strongRandom(18)

/** Loopback hosts: a server only reachable from this machine. */
export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h)
}

/** Is a public URL local (http://localhost:4400, http://127.0.0.1)? Invalid URLs count as not local. */
export function isLocalUrl(url: string): boolean {
  try { return isLoopbackHost(new URL(url).hostname) } catch { return false }
}

export interface PasswordScore {
  /** 0 very weak … 4 strong. The Studio's meter (admin/src/lib/password.ts) uses the same rules. */
  score: 0 | 1 | 2 | 3 | 4
  label: 'very weak' | 'weak' | 'fair' | 'good' | 'strong'
  /** What would make it stronger. */
  tips: string[]
}

const COMMON_PASSWORDS = ['password', 'passwort', 'heslo', 'qwerty', 'letmein', 'welcome', 'admin', 'iloveyou', 'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'princess', 'separe', 'changeme', '123456', '12345678', '1234567890', 'abc123', 'trustno1']

/**
 * Password strength for people (setup, `separe init`). The server's hard rule stays 10+ characters
 * (identity/service.ts checkPassword); this score drives the meter and refuses the obviously guessable ones.
 * `context` are words the password must not lean on (email, name, project name).
 */
export function passwordScore(pw: string, context: string[] = []): PasswordScore {
  const tips: string[] = []
  const lower = pw.toLowerCase()
  let bits = estimateBits(pw)
  if (pw.length < 10) tips.push('Use at least 10 characters')
  const common = COMMON_PASSWORDS.find((w) => lower.includes(w))
  if (common) { bits -= 30; tips.push(`Avoid common words like "${common}"`) }
  const ctx = context.flatMap((s) => s.toLowerCase().split(/[^a-z0-9]+/)).filter((s) => s.length >= 3)
  const personal = ctx.find((w) => lower.includes(w))
  if (personal) { bits -= 20; tips.push('Do not use your name, email or the project name') }
  if (/(.)\1{3,}/.test(pw) || /(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|qwer|asdf)/i.test(pw)) { bits -= 15; tips.push('Avoid repeats and sequences') }
  if (pw.length < 16 && !/[^a-zA-Z]/.test(pw)) tips.push('Add digits or symbols, or make it longer (a passphrase of 4 words works well)')
  const score = (pw.length < 10 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4) as PasswordScore['score']
  return { score, label: (['very weak', 'weak', 'fair', 'good', 'strong'] as const)[score], tips }
}
