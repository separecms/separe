// The one way a signed or plain HTTP message leaves the server for someone else's endpoint: channels (./kinds/), content
// webhooks (src/webhooks/worker.ts), the automations' webhook.send step and the automation alert webhook. It always
// goes through the outbound guard (src/lib/outbound.ts: no private address unless the server allows it, no redirect), with a
// time budget and a capped answer, and it never throws: the caller stores the attempt and decides about a retry.
import { createHmac } from 'node:crypto'
import { outboundRequest } from '../lib/outbound.ts'
import { SepareError } from '../lib/errors.ts'
import type { Attempt } from './types.ts'

export const TIMEOUT_MS = 10_000
const MAX_RESPONSE = 64 * 1024

/** The `separe-signature` header: a timestamp and the HMAC-SHA256 of `<timestamp>.<body>`. */
export function signBody(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
}

/** 4xx answers are permanent, except a timeout (408) and a rate limit (429). */
const permanentStatus = (s: number) => s >= 400 && s < 500 && s !== 408 && s !== 429

/** An error's text without the path of a URL in it: a chat's webhook URL is its key. */
export function errorText(e: unknown): string {
  const m = (e as Error)?.message ?? String(e)
  return m.replace(/https?:\/\/\S+/g, (u) => { try { return `${new URL(u).origin}/…` } catch { return '…' } })
}

export interface PostOptions {
  /** Sign the body with this secret (`separe-signature`). */
  secret?: string | null
  headers?: Record<string, string>
  allowPrivate: boolean | undefined
  userAgent?: string
}
/** An attempt over HTTP: without an answer, `code` and `httpStatus` are the error the guard refused it with. */
export type HttpAttempt = Attempt & { code?: string; httpStatus?: number }

/** One POST: the answer's status and body (64 KB at most), or why there is none. */
export async function post(url: string, body: string, o: PostOptions): Promise<HttpAttempt> {
  const headers = { ...o.headers, 'content-type': o.headers?.['content-type'] ?? 'application/json', 'user-agent': o.userAgent ?? 'Separe-Webhooks/1', ...(o.secret ? { 'separe-signature': signBody(o.secret, body) } : {}) }
  try {
    const res = await outboundRequest(url, { method: 'POST', headers, body, timeoutMs: TIMEOUT_MS, maxBytes: MAX_RESPONSE, maxRedirects: 0, allowPrivate: o.allowPrivate })
    const ok = res.status >= 200 && res.status < 300
    return { ok, status: res.status, response: res.body.toString('utf8'), ...(ok ? {} : { error: `HTTP ${res.status}`, permanent: permanentStatus(res.status) }) }
  } catch (e) {
    return { ok: false, error: errorText(e), ...(e instanceof SepareError ? { code: e.code, httpStatus: e.status } : {}) }
  }
}
