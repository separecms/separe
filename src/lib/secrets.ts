// TES-517: the one helper for secrets at rest (AES-256-GCM, a key derived from SEPARE_SECRET_KEY).
//   sealSecret / openSecret   credentials a person enters: backup targets, email and LLM provider keys, automation
//                             secrets, embed tokens. Refused without SEPARE_SECRET_KEY; "env:NAME" references pass through.
//   seal / unseal             secrets the server keeps for itself: 2FA secrets, webhook signing secrets and headers,
//                             plugin secrets. They work without a key too (stored as "plain:<value>").
// The encryption of snapshot objects is src/dataops/crypto.ts.
//
// Credential values are stored as one of:
//   "env:NAME"                      a reference resolved from process.env at use time (no key needed)
//   "enc:v1:<iv>:<tag>:<ciphertext>"  encrypted with a key derived from SEPARE_SECRET_KEY (base64url parts)
// Plain-text credentials are never written: without SEPARE_SECRET_KEY, storing one fails with secret_key_missing.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { env, processEnvironment } from '../config.ts'
import { SepareError } from './errors.ts'

const ENC_PREFIX = 'enc:v1:'

export function secretKeyMaterial(): string | undefined {
  return env.secret('SEPARE_SECRET_KEY')
}

/** The AES key for a purpose, derived from SEPARE_SECRET_KEY (or a passphrase). */
export function deriveKey(purpose: 'credentials' | 'snapshots' | 'snapshot-comments', material = secretKeyMaterial(), salt = 'separe'): Buffer {
  if (!material) throw missingKey()
  if (material.length < 16) throw new SepareError(500, 'secret_key_weak', 'SEPARE_SECRET_KEY must be at least 16 characters (use `openssl rand -base64 32`)')
  return Buffer.from(hkdfSync('sha256', material, salt, `separe:${purpose}:v1`, 32))
}

export const missingKey = (o: { envRefs?: boolean } = {}) => new SepareError(400, 'secret_key_missing',
  'Refusing to store a credential: SEPARE_SECRET_KEY is not set on the server', {
    hint: `Set SEPARE_SECRET_KEY (e.g. \`openssl rand -base64 32\`) and restart${o.envRefs === false ? '' : ', or reference an environment variable instead: "env:AWS_SECRET_ACCESS_KEY"'}`,
  })

/** Environment variables that are never resolved for targets (Separe's own credentials). */
const FORBIDDEN_ENV = /^SEPARE_(\w*(PASS|SECRET|KEY|TOKEN)|(EMAIL|S3|DATABASE)_URL$)/ // connection URLs carry credentials
export const isEnvRef = (v: unknown): v is string => typeof v === 'string' && /^env:[A-Za-z_][A-Za-z0-9_]*$/.test(v)
export const isEncrypted = (v: unknown): v is string => typeof v === 'string' && v.startsWith(ENC_PREFIX)

export function encryptSecret(plain: string): string {
  const key = deriveKey('credentials')
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return `${ENC_PREFIX}${iv.toString('base64url')}:${c.getAuthTag().toString('base64url')}:${ct.toString('base64url')}`
}

export function decryptSecret(stored: string): string {
  const [ivs, tags, cts] = stored.slice(ENC_PREFIX.length).split(':')
  try {
    const d = createDecipheriv('aes-256-gcm', deriveKey('credentials'), Buffer.from(ivs, 'base64url'))
    d.setAuthTag(Buffer.from(tags, 'base64url'))
    return Buffer.concat([d.update(Buffer.from(cts, 'base64url')), d.final()]).toString('utf8')
  } catch (e) {
    if (e instanceof SepareError) throw e
    throw new SepareError(500, 'secret_decrypt_failed', 'Could not decrypt a stored credential (was SEPARE_SECRET_KEY changed?)')
  }
}

/** Value to persist for a credential field: env refs pass through, everything else is encrypted (or refused). */
export function sealSecret(value: string): string {
  if (isEnvRef(value) || isEncrypted(value)) return value
  if (!secretKeyMaterial()) throw missingKey()
  return encryptSecret(value)
}

/** Resolve a stored credential to its plaintext for use. */
export function openSecret(stored: unknown, field = 'credential'): string | undefined {
  if (stored === undefined || stored === null || stored === '') return undefined
  if (typeof stored !== 'string') throw new SepareError(400, 'bad_request', `${field} must be a string`)
  if (isEnvRef(stored)) {
    // WS-S (TES-213): Separe's own secrets are never handed to a backup target, whoever configured it.
    const name = stored.slice(4)
    if (FORBIDDEN_ENV.test(name)) throw new SepareError(403, 'secret_env_forbidden', `${field} references ${name}, which is one of Separe's own secrets`)
    const allow = env.list('SEPARE_TARGET_ENV_ALLOW')
    if (allow.length && !allow.some((a) => (a.endsWith('*') ? name.startsWith(a.slice(0, -1)) : a === name))) {
      throw new SepareError(403, 'secret_env_forbidden', `${field} references ${name}, which is not in SEPARE_TARGET_ENV_ALLOW`)
    }
    const v = processEnvironment()[name]
    if (v === undefined) throw new SepareError(400, 'secret_env_missing', `${field} references ${stored.slice(4)}, which is not set in the server environment`)
    return v
  }
  if (isEncrypted(stored)) return decryptSecret(stored)
  return stored // legacy/plain (only possible if written outside the API)
}

/** How a stored credential is shown in API responses: never the value itself. */
export function describeSecret(stored: unknown): { set: boolean; source?: 'env' | 'encrypted'; env?: string } {
  if (typeof stored !== 'string' || !stored) return { set: false }
  if (isEnvRef(stored)) return { set: true, source: 'env', env: stored.slice(4) }
  return { set: true, source: 'encrypted' }
}

// ---------------------------------------------------------------- secrets the server keeps for itself

const PLAIN_PREFIX = 'plain:'

/**
 * Seal a value for storage: encrypted like a credential when SEPARE_SECRET_KEY is set, otherwise "plain:<value>", so
 * two-factor sign-in, webhooks and plugin secrets work on an instance without a key (the documented trade-off).
 */
export function seal(value: string): string {
  return secretKeyMaterial() ? encryptSecret(value) : `${PLAIN_PREFIX}${value}`
}

/** The value `seal` stored, or null when it cannot be read (no key, another key, or not a sealed value). */
export function unseal(stored: string): string | null {
  if (stored.startsWith(PLAIN_PREFIX)) return stored.slice(PLAIN_PREFIX.length)
  if (!isEncrypted(stored) || !secretKeyMaterial()) return null
  try { return decryptSecret(stored) } catch { return null }
}

// ---------------------------------------------------------------- stored credentials (email, AI providers, plugins, embeds)

/** A credential as settings store it: the sealed value, its hint and when it was set. */
export interface StoredSecret { value: string; hint: string | null; updatedAt: string }
export type StoredSecrets = Record<string, StoredSecret>
/** A stored credential as the API shows it: never the value. */
export interface SecretState { set: boolean; hint: string | null; updatedAt: string | null }

/**
 * How a stored secret is shown once saved: the first and last four characters of a long value ("sk-o…9550"), only the
 * last four of a shorter one, nothing below 16 characters. Enough to tell keys apart, never enough to use one.
 */
export function secretHint(v: string): string | null {
  if (v.length >= 20) return `${v.slice(0, 4)}…${v.slice(-4)}`
  return v.length >= 16 ? `…${v.slice(-4)}` : null
}

/** Seal new credential values (null removes one). Needs SEPARE_SECRET_KEY; `envRefs`: the hint without it offers an env: reference. */
export function sealSecrets(stored: StoredSecrets, changes: Record<string, string | null>, now = new Date().toISOString(), o: { envRefs?: boolean } = {}): StoredSecrets {
  const out = { ...stored }
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) { delete out[k]; continue }
    if (!secretKeyMaterial()) throw missingKey({ envRefs: !!o.envRefs })
    out[k] = { value: encryptSecret(v), hint: secretHint(v), updatedAt: now }
  }
  return out
}

/** One stored credential as the API shows it. */
export const secretState = (stored: StoredSecrets, key: string): SecretState =>
  stored[key] ? { set: true, hint: stored[key].hint, updatedAt: stored[key].updatedAt } : { set: false, hint: null, updatedAt: null }
