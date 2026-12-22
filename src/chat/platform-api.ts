// One request to a chat platform's API with JSON in and out (Slack, Teams): through the outbound guard, no redirects,
// and a short wait when the platform says "too many requests" (429 with Retry-After), so the last edit of a streamed
// answer is not lost to a limit.
import { outboundRequest } from '../lib/outbound.ts'

const MAX_WAIT_S = 30
const TRIES = 3

export async function platformRequest(url: string, o: { method?: string; token: string; body: unknown; allowPrivate: boolean }): Promise<{ status: number; json: Record<string, any> }> {
  for (let i = 1; ; i++) {
    const r = await outboundRequest(url, {
      method: o.method ?? 'POST', headers: { authorization: `Bearer ${o.token}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(o.body),
      timeoutMs: 10_000, maxBytes: 512 * 1024, maxRedirects: 0, allowPrivate: o.allowPrivate,
    })
    if (r.status === 429 && i < TRIES) {
      const s = Number(r.headers['retry-after'])
      const wait = Number.isFinite(s) && s >= 0 ? s : 2 ** i
      if (wait <= MAX_WAIT_S) { await new Promise((done) => setTimeout(done, wait * 1000)); continue }
    }
    let json: Record<string, any> = {}
    try { const v = JSON.parse(r.body.toString('utf8') || '{}'); if (v && typeof v === 'object') json = v } catch { /* not JSON: the status says enough */ }
    return { status: r.status, json }
  }
}
