// The bearer a chat platform signs its requests with (Google Chat, the Bot Framework): an RS256 JWT checked against the
// platform's published keys. One verifier, so every platform fails closed the same way.
import { verify as verifySig, type KeyObject } from 'node:crypto'

export interface SigningKey { kid: string; key: KeyObject; /** Bot Framework: the channels this key may sign for. */ endorsements?: string[] }
/** An unknown key id reads the keys again at most this often: forged tokens must not make the server call out for each request. */
const REFRESH_MS = 60_000

/** A platform's published keys, cached; a key id not seen yet (a rotation) reads them again. */
export class KeySet {
  #keys: Map<string, SigningKey> | null = null
  #at = 0
  #loading: Promise<void> | null = null
  readonly ttlMs: number
  readonly load: (allowPrivate: boolean) => Promise<SigningKey[]>
  constructor(ttlMs: number, load: (allowPrivate: boolean) => Promise<SigningKey[]>) { this.ttlMs = ttlMs; this.load = load }
  clear() { this.#keys = null; this.#at = 0; this.#loading = null }
  async get(kid: string, allowPrivate: boolean): Promise<SigningKey | undefined> {
    const age = Date.now() - this.#at
    if (!this.#keys || age > this.ttlMs || (!this.#keys.has(kid) && age > REFRESH_MS)) {
      // Many requests at once make one call.
      this.#loading ??= this.load(allowPrivate).then((keys) => { this.#keys = new Map(keys.map((k) => [k.kid, k])); this.#at = Date.now() }).finally(() => { this.#loading = null })
      await this.#loading
    }
    return this.#keys?.get(kid)
  }
}

export interface Verified { claims: Record<string, unknown>; key: SigningKey }
const json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>

/**
 * The claims of a request's bearer, or null: RS256 only, a published key, the issuer, the audience and the validity
 * period (`skewS` seconds of clock difference). Anything unexpected is null, never an exception.
 */
export async function verifyBearer(authorization: string | undefined, keys: KeySet, o: { issuer: string; audience: string; skewS: number; allowPrivate: boolean; now?: number }): Promise<Verified | null> {
  if (!authorization?.startsWith('Bearer ') || authorization.length > 16_384) return null
  const [h, p, s, extra] = authorization.slice(7).trim().split('.')
  if (!h || !p || !s || extra !== undefined) return null
  try {
    const head = json(h)
    if (head.alg !== 'RS256' || typeof head.kid !== 'string') return null
    // The cheap claims first: a token for somebody else costs no signature check and no key read.
    const c = json(p)
    const now = Math.floor((o.now ?? Date.now()) / 1000)
    if (c.iss !== o.issuer || c.aud !== o.audience || typeof c.exp !== 'number' || c.exp <= now - o.skewS) return null
    if ((typeof c.iat === 'number' && c.iat > now + 300) || (typeof c.nbf === 'number' && c.nbf > now + 300)) return null
    const key = await keys.get(head.kid, o.allowPrivate)
    if (!key || !verifySig('RSA-SHA256', Buffer.from(`${h}.${p}`), key.key, Buffer.from(s, 'base64url'))) return null
    return { claims: c, key }
  } catch { return null }
}
