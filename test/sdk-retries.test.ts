// TES-704: the client sends a read again when it failed on the way (no connection, 502/503/504, a short 429), and
// never repeats a write.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from '../sdk/index.js'
import { withRetries } from '../sdk/retry.js'
import { createSeo } from '../plugins/seo/next.js'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const fast = { retryDelay: () => 1 }
/** A fetch that plays the given answers in order (an Error is thrown), then repeats the last one. */
function script(...steps: (Response | Error | (() => Response))[]) {
  const calls: { url: string; method: string }[] = []
  const fetch = async (url: string, init?: any) => {
    calls.push({ url, method: String(init?.method ?? 'GET') })
    const s = steps[Math.min(calls.length - 1, steps.length - 1)]
    if (s instanceof Error) throw s
    return typeof s === 'function' ? s() : s.clone()
  }
  return { fetch, calls }
}
const cfg = { apiHost: 'https://cms.test', projectId: 'p1', dataset: 'production' }

test('a query is sent again after a dropped connection and after a 503', async () => {
  const s = script(new TypeError('fetch failed'), json({ error: { code: 'unavailable' } }, 503), json({ result: { ok: true } }))
  const client = createClient({ ...cfg, fetch: s.fetch, ...fast })
  assert.deepEqual(await client.fetch('*[0]'), { ok: true })
  assert.equal(s.calls.length, 3)
})

test('it gives up after maxRetries and reports the last failure', async () => {
  const s = script(new TypeError('fetch failed'))
  const client = createClient({ ...cfg, fetch: s.fetch, maxRetries: 2, ...fast })
  await assert.rejects(client.fetch('*[0]'), /fetch failed/)
  assert.equal(s.calls.length, 3) // the first try and two retries
})

test('maxRetries: 0 sends once', async () => {
  const s = script(new TypeError('fetch failed'))
  const client = createClient({ ...cfg, fetch: s.fetch, maxRetries: 0 })
  await assert.rejects(client.fetch('*[0]'))
  assert.equal(s.calls.length, 1)
})

test('answers that will not get better are not retried: 400, 401, 404, 500', async () => {
  for (const status of [400, 401, 404, 500]) {
    const s = script(json({ error: { code: 'x', message: 'no' } }, status))
    const client = createClient({ ...cfg, fetch: s.fetch, ...fast })
    await assert.rejects(client.fetch('*[0]'))
    assert.equal(s.calls.length, 1, String(status))
  }
})

test('429: a short Retry-After is honoured, a long one is returned to the caller', async () => {
  const short = script(json({ error: { code: 'rate_limited' } }, 429, { 'retry-after': '0' }), json({ result: 1 }))
  assert.equal(await createClient({ ...cfg, fetch: short.fetch, ...fast }).fetch('*[0]'), 1)
  assert.equal(short.calls.length, 2)
  const long = script(json({ error: { code: 'rate_limited', message: 'slow down' } }, 429, { 'retry-after': '60' }))
  await assert.rejects(createClient({ ...cfg, fetch: long.fetch, ...fast }).fetch('*[0]'))
  assert.equal(long.calls.length, 1)
})

test('a write is never sent twice', async () => {
  const s = script(new TypeError('fetch failed'))
  const client = createClient({ ...cfg, token: 't', fetch: s.fetch, ...fast })
  await assert.rejects(client.create({ _type: 'post', title: 'x' }))
  assert.equal(s.calls.length, 1)
  assert.equal(s.calls[0].method, 'POST')
})

test('an aborted read is not retried', async () => {
  const ac = new AbortController()
  let n = 0
  const f = withRetries(async (_url: string, _init?: any) => { n++; ac.abort(); const e = new Error('aborted'); e.name = 'AbortError'; throw e }, fast)
  await assert.rejects(f('https://cms.test/x', { signal: ac.signal }))
  assert.equal(n, 1)
})

test('the SEO helper retries its reads too', async () => {
  const s = script(new TypeError('fetch failed'), json({ title: 'Home', description: '', jsonLd: [] }))
  const seo = createSeo({ ...cfg, fetch: s.fetch, ...fast })
  assert.equal((await seo.meta({ path: '/' }))?.title, 'Home')
  assert.equal(s.calls.length, 2)
})
