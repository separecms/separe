// WS-S TES-212: outbound requests (imports, OAuth metadata, webhooks) never reach private addresses unless allowed,
// including IPv6 forms that embed IPv4, redirects and names that resolve to loopback at connect time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { isPrivateAddress, outboundRequest, allowPrivateNetwork } from '../src/lib/outbound.ts'
import { fetchUrl } from '../src/media/media.ts'
import { deliver } from '../src/webhooks/worker.ts'
import { securityHarness } from './security-helpers.ts'

const hits: string[] = []
const server = createServer((req, res) => {
  hits.push(req.url ?? '')
  if (req.url === '/redirect') { res.writeHead(302, { location: `http://127.0.0.1:${port}/secret` }); return res.end() }
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.end('internal secret')
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const port = (server.address() as AddressInfo).port
const h = await securityHarness()
test.after(() => { server.close(); h.cleanup() })

test('address classification covers embedded IPv4 forms and reserved ranges', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '100.64.0.1', '192.168.1.1', '172.16.0.1', '0.0.0.0', '224.0.0.1', '::1', '::',
    '::ffff:7f00:1', '::ffff:127.0.0.1', '::7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', 'fd00::1', 'fe80::1', 'fec0::1', '2001::1', 'not-an-ip']) {
    assert.equal(isPrivateAddress(ip), true, ip)
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '100.128.0.1', '172.32.0.1', '::ffff:8.8.8.8', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip)
})

test('imports refuse loopback by name, by IPv4-mapped IPv6 literal and after a redirect', async () => {
  // Reachable without the guard: the server is really there.
  assert.equal((await outboundRequest(`http://127.0.0.1:${port}/ok`, { allowPrivate: true })).status, 200)
  for (const url of [`http://localhost:${port}/a`, `http://[::ffff:7f00:1]:${port}/b`, `http://127.1:${port}/c`, `http://[::ffff:127.0.0.1]:${port}/d`]) {
    await assert.rejects(fetchUrl(url, 1024), (e: any) => e.code === 'private_address', url)
  }
  assert.ok(!hits.some((u) => ['/a', '/b', '/c', '/d'].includes(u)), 'no request reached the server')
  // A redirect hop is checked like the first request.
  await assert.rejects(outboundRequest(`http://127.0.0.1:${port}/redirect`, { allowPrivate: false }), (e: any) => e.code === 'private_address')
})

test('the asset import route and MCP tool refuse private URLs', async () => {
  const tok = await h.token(['content:read', 'content:write', 'assets:write'])
  const r = await h.call('POST', `/p/${h.pid}/v1/assets/import/production`, { token: tok, body: { url: `http://[::ffff:7f00:1]:${port}/x.png` } })
  assert.equal(r.status, 400)
  assert.equal(r.json.error.code, 'private_address')
  const mcp = await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upload_asset', arguments: { url: `http://localhost:${port}/y.png` } } } })
  assert.equal(mcp.json.result.isError, true)
  assert.match(mcp.json.result.content[0].text, /private_address/)
})

test('webhooks: private URLs are refused when saved and when delivered (unless allowed)', async () => {
  assert.equal(allowPrivateNetwork('http://cms.test'), false)
  assert.equal(allowPrivateNetwork('http://localhost:4400'), true)
  const bad = await h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { url: `http://127.0.0.1:${port}/hook` } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'private_address')
  const ok = await h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { url: 'https://hooks.example.com/x' } })
  assert.equal(ok.status, 201)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/hooks/${ok.json.hook.id}`, { body: { url: 'http://169.254.169.254/latest/meta-data/' } })).status, 400)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/hooks/${ok.json.hook.id}`, { body: { url: 'file:///etc/passwd' } })).status, 400)
  // A hook stored before this check (or whose DNS changed later) is still refused at delivery time.
  h.app.admin.db.prepare('UPDATE webhooks SET url = ? WHERE id = ?').run(`http://localhost:${port}/late`, ok.json.hook.id)
  const test1 = await h.call('POST', `/v1/projects/${h.pid}/hooks/${ok.json.hook.id}/test`, { body: {} })
  assert.equal(test1.json.status, 0)
  assert.match(test1.json.error, /private/)
  const hook = h.app.admin.hook(h.pid, ok.json.hook.id)!
  h.app.admin.enqueueDelivery({ webhookId: hook.id, transactionId: 't1', documentId: 'd1', operation: 'published', body: '{}' })
  const due = h.app.admin.dueDeliveries().find((d) => d.webhook_id === hook.id)!
  await deliver(h.app.admin, due, { allowPrivate: false })
  const log = h.app.admin.deliveries(hook.id)[0]
  assert.match(log.lastError ?? '', /private/)
  assert.ok(!hits.includes('/late'))
})
