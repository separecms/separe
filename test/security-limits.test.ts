// WS-Y (0.6 security audit): request body limits (Y-04), scheduled retention on archived projects (Y-12), LIKE filters
// built from input (Y-13) and the typegen fragment expansion (Y-14).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())

test('Y-04: an anonymous request body above SEPARE_MAX_BODY_MB is refused (declared and chunked)', async () => {
  process.env.SEPARE_MAX_BODY_MB = '1'
  try {
    const big = JSON.stringify({ query: '*[0]', params: { x: 'a'.repeat(2 * 1024 * 1024) } })
    const declared = await h.call('POST', `/p/${h.pid}/v1/data/query/production`, { anonymous: true, raw: big, headers: { 'content-type': 'application/json' } })
    assert.equal(declared.status, 413)
    assert.equal(declared.json.error.code, 'payload_too_large')
    // No Content-Length: the body is counted while it streams.
    const chunk = new TextEncoder().encode('a'.repeat(256 * 1024))
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({ pull(ctl) { if (sent++ < 12) ctl.enqueue(chunk); else ctl.close() } })
    const res = await h.http.request(`http://cms.test/p/${h.pid}/v1/data/query/production`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: stream, duplex: 'half' } as RequestInit)
    assert.equal(res.status, 413)
    assert.ok(sent < 12, 'the server stops reading once the limit is passed')
    // Ordinary requests are unaffected.
    const ok = await h.call('POST', `/p/${h.pid}/v1/data/query/production`, { body: { query: 'count(*)' } })
    assert.equal(ok.status, 200)
  } finally { delete process.env.SEPARE_MAX_BODY_MB }
})

test('Y-04: uploads keep their own (larger) limit', async () => {
  process.env.SEPARE_MAX_BODY_MB = '1'
  try {
    const tok = await h.token(['content:read', 'assets:write'])
    const r = await h.call('POST', `/p/${h.pid}/v1/assets/files/production?filename=a.txt`, { token: tok, raw: new Uint8Array(1.5 * 1024 * 1024).fill(65), headers: { 'content-type': 'text/plain' } })
    assert.equal(r.status, 201, r.text.slice(0, 200))
  } finally { delete process.env.SEPARE_MAX_BODY_MB }
})

test('Y-12: the scheduled retention job skips archived projects (read-only includes their history)', async () => {
  const { runScheduledRetention } = await import('../src/content/retention.ts')
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/archive`, { body: {} })).status, 200)
  try {
    const r = await runScheduledRetention(h.app, Date.now() + 400 * 864e5)
    assert.ok(!r.some((x) => x.projectId === h.pid), 'archived project not processed')
  } finally { assert.equal((await h.call('POST', `/v1/projects/${h.pid}/archive`, { body: { archived: false } })).status, 200) }
  const again = await (await import('../src/content/retention.ts')).runScheduledRetention(h.app, Date.now())
  assert.ok(again.some((x) => x.projectId === h.pid))
})

test('Y-14: typegen fragments that double per level stop at 100 KB instead of exhausting memory', async () => {
  const { scanSource } = await import('../sdk/cli/query-scan.ts')
  let src = 'const A0 = `' + 'x'.repeat(1000) + '`\n'
  for (let i = 1; i <= 16; i++) src += `const A${i} = \`\${A${i - 1}}\${A${i - 1}}\`\n`
  src += 'export const Q = defineQuery(`*[${A16}]`)\n'
  const t = performance.now()
  const r = scanSource(src)
  assert.ok(performance.now() - t < 5000)
  assert.equal(r.queries.length, 0)
  assert.match(r.issues[0].message, /longer than/)
})

test('Y-13: LIKE filters take their input literally (wildcards and a trailing backslash; Postgres treats \\ as an escape)', async () => {
  await h.call('POST', `/v1/projects/${h.pid}/archive`, { body: { dryRun: true } })
  const all = await h.call('GET', `/v1/projects/${h.pid}/activity`)
  assert.equal(all.status, 200)
  for (const action of ['a\\', '%', '_', 'project.*']) {
    const r = await h.call('GET', `/v1/projects/${h.pid}/activity?q=${encodeURIComponent(action)}`)
    assert.equal(r.status, 200, `${action}: ${r.text.slice(0, 200)}`)
  }
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/activity?q=%25`)).json.events?.length ?? 0, 0)
})
