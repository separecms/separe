// 0.12.1: POST /p/:pid/v1/preview/:dataset/check and the MCP tool check_preview. A fake website on a loopback port
// plays the draft-mode route (the real separe/next handler), so a wrong secret, a missing route, a GET-only route
// and a stopped site each get their own status and hint. Denials: anonymous, no content:read, a type-scoped role.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { securityHarness } from './security-helpers.ts'
import { defineEnableDraftMode } from '../sdk/next/index.js'

import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
const P = `/p/${h.pid}/v1`
await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } })
const prevEnv = process.env.SEPARE_ALLOW_PRIVATE_NETWORK
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' // the fake site is on 127.0.0.1

/** A site whose /ok route checks `siteSecret`, /get-only exports only GET, and everything else is a 404. */
let siteSecret = 'site-secret'
const seen: string[] = []
const site: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const url = new URL(req.url!, 'http://127.0.0.1')
  seen.push(`${req.method} ${url.pathname}`)
  if (url.pathname === '/api/draft-mode/enable') {
    const enable = defineEnableDraftMode({ secret: siteSecret, projectId: h.pid, dataset: 'production', draftMode: async () => ({ enable() {}, disable() {} }) as any })
    const r = await enable.POST(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers as any, body: Buffer.concat(chunks) }))
    res.writeHead(r.status, Object.fromEntries(r.headers))
    res.end(await r.text())
  } else if (url.pathname === '/get-only') { res.writeHead(405); res.end('Method Not Allowed') } else { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<h1>Not found</h1>') }
})
await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
const port = (site.address() as { port: number }).port
const origin = `http://127.0.0.1:${port}`

test.after(() => { site.close(); h.cleanup(); if (prevEnv === undefined) delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK; else process.env.SEPARE_ALLOW_PRIVATE_NETWORK = prevEnv })

const setPreview = (preview: Record<string, unknown> | null) => h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview } } })
const check = (opts: { token?: string; anonymous?: boolean; cookie?: string; csrf?: string } = {}, body: Record<string, unknown> = {}) =>
  h.call('POST', `${P}/preview/production/check`, { ...opts, body })

test('preview check: ok, wrong secret, missing route, GET-only route, stopped site', async () => {
  siteSecret = 'shared-secret-1'
  assert.equal((await setPreview({ url: `${origin}/api/draft-mode/enable?redirect={path}`, secret: 'shared-secret-1' })).status, 200)
  const ok = await check({}, { path: '/blog' })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.headers.get('cache-control'), 'private, no-store')
  assert.equal(ok.json.ok, true)
  assert.equal(ok.json.checks[0].status, 'ok')
  assert.equal(ok.json.checks[0].url, `${origin}/api/draft-mode/enable?redirect=%2Fblog`)
  assert.ok(seen.includes('POST /api/draft-mode/enable'), 'the check POSTs like the Studio')
  assert.equal(JSON.stringify(ok.json).includes('shared-secret-1'), false, 'never returns the secret')

  siteSecret = 'something-else'
  const bad = await check()
  assert.equal(bad.json.ok, false)
  assert.equal(bad.json.checks[0].status, 'invalid_secret')
  assert.equal(bad.json.checks[0].httpStatus, 401)
  assert.match(bad.json.checks[0].response, /invalid_secret/)
  assert.match(bad.json.checks[0].hint, /SEPARE_PREVIEW_SECRET/)
  assert.match(bad.json.docs, /visual-editing\.md#check-the-preview-connection/)

  await setPreview({ url: `${origin}/wrong/path?redirect={path}`, secret: 'shared-secret-1' })
  const missing = await check()
  assert.equal(missing.json.checks[0].status, 'not_found')
  assert.equal(missing.json.checks[0].response, 'Not found')

  await setPreview({ url: `${origin}/get-only?redirect={path}`, secret: 'shared-secret-1' })
  assert.equal((await check()).json.checks[0].status, 'method_not_allowed')

  const closed = createServer()
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', () => r()))
  const deadPort = (closed.address() as { port: number }).port
  await new Promise<void>((r) => closed.close(() => r()))
  await setPreview({ url: `http://127.0.0.1:${deadPort}/api/draft-mode/enable?redirect={path}`, secret: 'shared-secret-1' })
  const dead = (await check()).json.checks[0]
  assert.equal(dead.status, 'unreachable')
  // TES-748: a loopback address that refuses the connection: the website is not running (the demo's example site).
  assert.equal(dead.notRunning, true)
  assert.match(dead.message, /not running/)
})

test('preview check: private addresses follow the webhook policy; no secret and no URL are reported, not thrown', async () => {
  await setPreview({ url: `${origin}/api/draft-mode/enable?redirect={path}`, secret: 'shared-secret-1' })
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '0'
  try { assert.equal((await check()).json.checks[0].status, 'blocked') } finally { process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' }

  await setPreview({ url: `${origin}/api/draft-mode/enable?redirect={path}`, secret: null })
  const noSecret = await check()
  assert.equal(noSecret.status, 200)
  assert.equal(noSecret.json.checks[0].status, 'no_secret')
  await setPreview(null)
  const none = await check()
  assert.equal(none.json.checks[0].status, 'no_preview_url')
  assert.equal(none.json.ok, false)
})

test('preview check denials: anonymous, no content:read, a role limited to some types', async () => {
  await setPreview({ url: `${origin}/api/draft-mode/enable?redirect={path}`, secret: 'shared-secret-1' })
  assert.equal((await check({ anonymous: true })).status, 401)
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  assert.equal((await check({ token: writeOnly })).status, 403)
  const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Authors only', permissions: ['content:read'], types: { read: ['author'], write: ['author'] } } })
  assert.equal(role.status, 201, role.text)
  const scoped = await h.member('scoped@check.test', role.json.role.id)
  const r = await check({ cookie: scoped.cookie, csrf: scoped.csrf })
  assert.equal(r.status, 403)
  assert.equal(r.json.error?.code ?? r.json.code, 'preview_not_allowed')
  const reader = await h.token(['content:read'])
  assert.equal((await check({ token: reader })).status, 200)
})

test('MCP: check_preview for readers, annotated as read-only and open-world; denied without content:read', async () => {
  siteSecret = 'shared-secret-1'
  await setPreview({ url: `${origin}/api/draft-mode/enable?redirect={path}`, secret: 'shared-secret-1' })
  const rpc = (token: string, method: string, params?: unknown) => h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })
  const reader = await h.token(['content:read'])
  const tool = (await rpc(reader, 'tools/list')).json.result.tools.find((t: any) => t.name === 'check_preview')
  assert.ok(tool, 'listed for readers')
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool.annotations.openWorldHint, true)
  const r = await rpc(reader, 'tools/call', { name: 'check_preview', arguments: {} })
  assert.equal(r.json.result.isError, false, r.text)
  assert.equal(r.json.result.structuredContent.checks[0].status, 'ok')
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  const denied = await rpc(writeOnly, 'tools/call', { name: 'check_preview', arguments: {} })
  assert.ok(denied.json.error || denied.json.result?.isError, 'a token without content:read cannot use check_preview')
})
