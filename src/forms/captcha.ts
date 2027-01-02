// WS-I: server-side captcha verification (Cloudflare Turnstile, hCaptcha, Google reCAPTCHA v2/v3) via fetch.
import { OWN_ENV } from './settings.ts'
import type { CaptchaProvider } from './types.ts'
import { processEnvironment } from '../config.ts'

const CAPTCHA_ENDPOINTS: Record<CaptchaProvider, string> = {
  turnstile: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  hcaptcha: 'https://api.hcaptcha.com/siteverify',
  recaptcha: 'https://www.google.com/recaptcha/api/siteverify',
}

/** The form field each provider's widget writes its token into (plus a generic `_captcha`). */
export const CAPTCHA_FIELDS: Record<CaptchaProvider, string> = {
  turnstile: 'cf-turnstile-response',
  hcaptcha: 'h-captcha-response',
  recaptcha: 'g-recaptcha-response',
}
export const ALL_CAPTCHA_FIELDS = new Set([...Object.values(CAPTCHA_FIELDS), '_captcha'])

type CaptchaResult = { ok: true } | { ok: false; reason: 'missing_token' | 'not_configured' | 'rejected' | 'low_score' | 'unavailable'; codes?: string[] }

export async function verifyCaptcha(cfg: { provider: CaptchaProvider; secretEnv: string; minScore?: number }, token: string | undefined, remoteIp: string | null,
  fetchImpl: typeof fetch = globalThis.fetch): Promise<CaptchaResult> {
  const secret = OWN_ENV(cfg.secretEnv) ? undefined : processEnvironment()[cfg.secretEnv] // the variable the form's captcha settings name
  // Fail closed: a form configured for captcha never accepts submissions while the secret is missing.
  if (!secret) return { ok: false, reason: 'not_configured' }
  if (!token || token.length > 4096) return { ok: false, reason: 'missing_token' }
  const body = new URLSearchParams({ secret, response: token })
  if (remoteIp) body.set('remoteip', remoteIp)
  let json: { success?: boolean; score?: number; 'error-codes'?: string[] }
  try {
    const res = await fetchImpl(CAPTCHA_ENDPOINTS[cfg.provider], { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(8000) })
    if (!res.ok) return { ok: false, reason: 'unavailable' }
    json = await res.json() as typeof json
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
  if (json.success !== true) return { ok: false, reason: 'rejected', codes: json['error-codes'] }
  // reCAPTCHA v3 (and hCaptcha Enterprise) return a score; v2 widgets do not.
  if (typeof json.score === 'number' && json.score < (cfg.minScore ?? 0.5)) return { ok: false, reason: 'low_score' }
  return { ok: true }
}
