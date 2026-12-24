// TES-517 (B14): GET/PATCH /v1/projects/:pid/retention lists every log with how long it is kept and changes the
// values where they are stored (the activity, analytics, email, AI, history, client details and preview link settings), with each area's limits and
// permissions; denial paths; the MCP settings section "retention".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { analytics } from '../src/analytics/index.ts'

delete process.env.SEPARE_MODULES
const dir = mkdtempSync(join(tmpdir(), 'separe-retention-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-ret'
const http = createHttpApp(app)
test.after(() => { analytics(app).close(); rmSync(dir, { recursive: true, force: true }) })

interface Session { cookie: string; csrf: string }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; session?: Session } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.session) { headers.cookie = opts.session.cookie; headers['x-csrf-token'] = opts.session.csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
async function login(email: string, password: string): Promise<Session> {
  const res = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const body = await res.json() as any
  return { cookie: res.headers.get('set-cookie')!.split(';')[0], csrf: body.csrfToken }
}

let owner: Session
let projectAdmin: Session
let editor: Session
let pid = ''
const R = () => `/v1/projects/${pid}/retention`
const item = (json: any, id: string) => json.items.find((i: { id: string }) => i.id === id)

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-ret', email: 'owner@ret.test', password: 'password1234', projectName: 'Retention' } })
  assert.equal(s.status, 201)
  pid = s.json.project.id
  owner = await login('owner@ret.test', 'password1234')
  const pa = app.admin.createUser({ email: 'padmin@ret.test', name: 'PA', passwordHash: await hashPassword('password1234'), status: 'active' })
  app.admin.setMember(pid, pa.id, 'admin')
  projectAdmin = await login('padmin@ret.test', 'password1234')
  const ed = app.admin.createUser({ email: 'editor@ret.test', name: 'Ed', passwordHash: await hashPassword('password1234'), status: 'active' })
  app.admin.setMember(pid, ed.id, 'editor')
  editor = await login('editor@ret.test', 'password1234')
})

test('the list: every log with its days, limits and where it is stored', async () => {
  const r = await call('GET', R(), { session: owner })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const ids = r.json.items.map((i: { id: string }) => i.id)
  for (const id of ['activity', 'email', 'ai', 'history', 'trash', 'webhooks']) assert.ok(ids.includes(id), `${id} in ${ids}`)
  assert.ok(!ids.includes('analytics'), 'the analytics module is off by default: its log is not listed')
  assert.deepEqual(r.json.keys, ['activity', 'analytics', 'email', 'ai', 'clientDetails', 'previewLinks', 'history', 'historyKeepLast'])
  const a = item(r.json, 'activity')
  assert.deepEqual([a.days, a.kept, a.editable, a.min, a.max, a.setting, a.href], [90, '90 days', true, 7, 3650, 'settings.activity.retentionDays', 'activity'])
  assert.match(a.after, /archive/)
  assert.deepEqual([item(r.json, 'email').days, item(r.json, 'history').days, item(r.json, 'history').nullable], [30, 90, true])
  const hook = item(r.json, 'webhooks')
  assert.deepEqual([hook.days, hook.editable, hook.note], [30, false, 'Fixed'])
  assert.equal(item(r.json, 'trash').note, 'Follows revision history')
})

test('denials: members without admin, tokens without admin and anonymous callers', async () => {
  assert.equal((await call('GET', R())).status, 401)
  const e = await call('GET', R(), { session: editor })
  assert.equal(e.status, 403)
  assert.equal(e.json.error.code, 'forbidden')
  assert.equal((await call('PATCH', R(), { session: editor, body: { activity: 30 } })).status, 403)
  const tok = await call('POST', `/v1/projects/${pid}/tokens`, { session: owner, body: { currentPassword: 'password1234', label: 'reader', role: 'viewer' } })
  assert.equal(tok.status, 201)
  assert.equal((await call('GET', R(), { token: tok.json.secret })).status, 403)
})

test('PATCH saves each value where it is stored; a dry run saves nothing', async () => {
  const dry = await call('PATCH', `${R()}?dryRun=true`, { session: projectAdmin, body: { activity: 30 } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.deepEqual([dry.json.dryRun, dry.json.changed, item(dry.json, 'activity').days], [true, ['activity'], 90])
  const r = await call('PATCH', R(), { session: projectAdmin, body: { activity: 30, email: 14, history: 365 } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.changed, ['activity', 'email', 'history'])
  assert.deepEqual([item(r.json, 'activity').days, item(r.json, 'email').days, item(r.json, 'history').days, item(r.json, 'trash').days], [30, 14, 365, 365])
  const p = app.project(pid).settings
  assert.equal(p.activity?.retentionDays, 30)
  assert.deepEqual([p.history?.retention, p.history?.days], [true, 365])
  assert.equal((await call('GET', `/v1/projects/${pid}/email`, { session: owner })).json.settings.log.retentionDays, 14)
  // History: null keeps every revision; the Trash follows.
  const keep = await call('PATCH', R(), { session: projectAdmin, body: { history: null } })
  assert.deepEqual([item(keep.json, 'history').days, item(keep.json, 'history').kept, item(keep.json, 'trash').kept], [null, 'Everything', 'Until emptied'])
  assert.equal(app.project(pid).settings.history?.retention, false)
})

test('PATCH refuses what it cannot set, with a hint', async () => {
  const range = await call('PATCH', R(), { session: projectAdmin, body: { activity: 3 } })
  assert.equal(range.status, 422)
  assert.equal(range.json.error.code, 'invalid_retention')
  assert.deepEqual([range.json.error.details.min, range.json.error.details.max], [7, 3650])
  assert.equal((await call('PATCH', R(), { session: projectAdmin, body: { email: null } })).json.error.code, 'invalid_retention')
  const fixed = await call('PATCH', R(), { session: projectAdmin, body: { webhooks: 5 } })
  assert.equal(fixed.status, 400)
  assert.ok(fixed.json.error.hint)
  const off = await call('PATCH', R(), { session: projectAdmin, body: { analytics: 7 } })
  assert.equal(off.status, 409)
  assert.equal(off.json.error.code, 'retention_unavailable')
  assert.equal((await call('PATCH', R(), { session: projectAdmin, body: {} })).status, 400)
  // The AI log's retention belongs to instance admins.
  const ai = await call('PATCH', R(), { session: projectAdmin, body: { ai: 30 } })
  assert.equal(ai.status, 403)
  assert.equal(item((await call('GET', R(), { session: projectAdmin })).json, 'ai').note, 'Set by instance admins')
  const ok = await call('PATCH', R(), { session: owner, body: { ai: 30 } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(item(ok.json, 'ai').days, 30)
  // Nothing was half-saved by the refused calls.
  assert.equal(item((await call('GET', R(), { session: owner })).json, 'activity').days, 30)
})

test('one write path: the areas\' own settings routes keep the retention in effect and refuse another value with the way here', async () => {
  const P = `/v1/projects/${pid}`
  const refused = async (method: string, path: string, body: unknown, key: string, as: Session = owner) => {
    const r = await call(method, path, { session: as, body })
    assert.equal(r.status, 400, `${path}: ${JSON.stringify(r.json)}`)
    assert.equal(r.json.error.details.key, key)
    assert.match(r.json.error.hint, new RegExp(`/retention \\{ "${key}": `))
    assert.match(r.json.error.hint, /section: "retention"/)
  }
  await refused('PATCH', `${P}/activity/settings`, { retentionDays: 45 }, 'activity')
  await refused('PATCH', `${P}/activity/settings`, { retentionDays: 45 }, 'activity')
  await refused('PATCH', `${P}/email`, { log: { retentionDays: 45 } }, 'email')
  await refused('PATCH', `${P}/ai`, { logRetentionDays: 45 }, 'ai')
  await refused('PATCH', P, { settings: { activity: { retentionDays: 45 } } }, 'activity')
  await refused('PATCH', P, { settings: { analytics: { retentionDays: 5 } } }, 'analytics')
  // Permission denials stay what they were: a project admin may not touch the AI log's days at all.
  assert.equal((await call('PATCH', `${P}/ai`, { session: projectAdmin, body: { logRetentionDays: 45 } })).status, 403)
  // The value in effect may be repeated (the Studio saves whole objects); a PATCH without it, or a reset of other keys, keeps it.
  assert.equal((await call('PATCH', `${P}/activity/settings`, { session: owner, body: { retentionDays: 30, archiveMonths: 12 } })).status, 200)
  assert.equal((await call('PATCH', `${P}/activity/settings`, { session: owner, body: { archiveMonths: 24 } })).status, 200)
  assert.equal(app.project(pid).settings.activity?.retentionDays, 30)
  assert.equal((await call('PATCH', `${P}/activity/settings`, { session: owner, body: { archiveMonths: null } })).status, 200)
  assert.equal(app.project(pid).settings.activity?.retentionDays, 30)
  assert.equal((await call('PATCH', `${P}/email`, { session: owner, body: { log: { retentionDays: 14, maskRecipients: true } } })).status, 200)
  // Nothing changed through the refused calls; the retention route still sets every one of them.
  const list = (await call('GET', R(), { session: owner })).json
  assert.deepEqual([item(list, 'activity').days, item(list, 'email').days, item(list, 'ai').days], [30, 14, 30])
  const r = await call('PATCH', R(), { session: owner, body: { activity: 60, email: 21, ai: 45 } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual([item(r.json, 'activity').days, item(r.json, 'email').days, item(r.json, 'ai').days], [60, 21, 45])
  // The organization and the instance have no Data retention page: their activity settings keep the days.
  assert.equal((await call('PATCH', '/v1/instance/activity/settings', { session: owner, body: { retentionDays: 120 } })).status, 200)
})

test('TES-823: client details and ended preview links are rows too, with the same one write path', async () => {
  const P = `/v1/projects/${pid}`
  const off = (await call('GET', R(), { session: owner })).json
  assert.equal(item(off, 'clientDetails'), undefined, 'no row while no client details area records')
  assert.equal((await call('PATCH', '/v1/instance/client-details', { session: owner, body: { forms: true, security: true } })).status, 200)
  try {
    const list = (await call('GET', R(), { session: owner })).json
    const cd = item(list, 'clientDetails'), pl = item(list, 'previewLinks')
    assert.deepEqual([cd.days, cd.editable, cd.min, cd.max, cd.href], [90, true, 1, 90, 'settings/client-details'], 'the server keeps client details 90 days at most by default')
    assert.deepEqual([pl.days, pl.editable, pl.min, pl.max, pl.href], [30, true, 1, 365, 'settings/preview-links'])
    assert.ok(list.keys.includes('clientDetails') && list.keys.includes('previewLinks'))
    // The instance's client details cap is the row's maximum.
    assert.equal((await call('PATCH', '/v1/instance/client-details', { session: owner, body: { retentionDays: 60 } })).status, 200)
    const capped = await call('PATCH', R(), { session: owner, body: { clientDetails: 61 } })
    assert.equal(capped.status, 422)
    assert.equal(capped.json.error.details.max, 60)
    const r = await call('PATCH', R(), { session: owner, body: { clientDetails: 14, previewLinks: 7 } })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.deepEqual([item(r.json, 'clientDetails').days, item(r.json, 'previewLinks').days], [14, 7])
    assert.equal((await call('GET', `${P}/client-details`, { session: owner })).json.effective.retentionDays, 14)
    assert.equal((await call('GET', `${P}/preview-links/settings`, { session: owner })).json.effective.retentionDays, 7)
    // Their own routes keep the value in effect and refuse another with the way here; other keys still change there.
    for (const [path, key] of [[`${P}/client-details`, 'clientDetails'], [`${P}/preview-links/settings`, 'previewLinks']]) {
      const x = await call('PATCH', path, { session: owner, body: { retentionDays: 45 } })
      assert.equal(x.status, 400, JSON.stringify(x.json))
      assert.equal(x.json.error.details.key, key)
      assert.match(x.json.error.hint, new RegExp(`/retention \\{ "${key}": 45`))
    }
    assert.equal((await call('PATCH', `${P}/client-details`, { session: owner, body: { retentionDays: 14, forms: false } })).status, 200)
    assert.equal((await call('PATCH', `${P}/preview-links/settings`, { session: owner, body: { releases: false } })).status, 200)
    // The organization and the server keep their client details days on Client details: they are the defaults and the cap.
    assert.equal((await call('PATCH', '/v1/instance/client-details', { session: owner, body: { retentionDays: null } })).status, 200)
    // Denied: a project admin's editor cannot read or change the rows.
    assert.equal((await call('PATCH', R(), { session: editor, body: { previewLinks: 3 } })).status, 403)
  } finally {
    await call('PATCH', `${P}/client-details`, { session: owner, body: { forms: null } })
    await call('PATCH', `${P}/preview-links/settings`, { session: owner, body: { releases: null } })
    assert.equal((await call('PATCH', '/v1/instance/client-details', { session: owner, body: { forms: null, security: null } })).status, 200)
  }
})

test('TES-527: revision history has the same one write path: days and keepLast through …/retention, grouping stays a project setting', async () => {
  const P = `/v1/projects/${pid}`
  assert.equal((await call('PATCH', R(), { session: owner, body: { history: 90 } })).status, 200) // an earlier test kept everything
  const before = item((await call('GET', R(), { session: owner })).json, 'history')
  assert.deepEqual(before.keepLast, { value: 50, min: 1, max: 100000 })
  // PATCH /v1/projects/:pid refuses another retention value with the call to use (days, keepLast, retention, a reset).
  for (const history of [{ days: 30 }, { keepLast: 5 }, { retention: false }]) {
    const r = await call('PATCH', P, { session: owner, body: { settings: { history } } })
    assert.equal(r.status, 400, JSON.stringify(r.json))
    assert.equal(r.json.error.details.key, 'history')
    assert.equal(r.json.error.details.use, `PATCH ${P}/retention`)
    assert.match(r.json.error.hint, /\/retention \{ "history/)
    assert.match(r.json.error.hint, /section: "retention"/)
  }
  assert.match((await call('PATCH', P, { session: owner, body: { settings: { history: { keepLast: 5 } } } })).json.error.hint, /"historyKeepLast": 5/)
  // Invalid values are still named as such first.
  assert.equal((await call('PATCH', P, { session: owner, body: { settings: { history: { keepLast: 0 } } } })).json.error.code, 'invalid_history_settings')
  // The values in effect may be repeated, and the grouping window is not retention: it changes here.
  const same = await call('PATCH', P, { session: owner, body: { settings: { history: { retention: true, days: 90, keepLast: 50, groupWindowMinutes: 3 } } } })
  assert.equal(same.status, 200, JSON.stringify(same.json))
  assert.equal(app.project(pid).settings.history?.groupWindowMinutes, 3)
  // The MCP history section goes through the same check.
  const tok = await call('POST', `${P}/tokens`, { session: owner, body: { label: 'agent', permissions: ['admin'], currentPassword: 'password1234' } })
  const viaTool = (await call('POST', '/mcp?toolsets=all', { token: tok.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: { section: 'history', value: { days: 10 } } } } })).json.result
  assert.equal(viaTool.isError, true, JSON.stringify(viaTool))
  assert.match(JSON.parse(viaTool.content[0].text).error.hint, /section: "retention"/)
  // The retention route sets days and keepLast, together or alone; a dry run saves nothing; out of range is 422.
  const dry = await call('PATCH', `${R()}?dryRun=true`, { session: projectAdmin, body: { historyKeepLast: 7 } })
  assert.deepEqual([dry.status, dry.json.changed, item(dry.json, 'history').keepLast.value], [200, ['historyKeepLast'], 50])
  const both = await call('PATCH', R(), { session: projectAdmin, body: { history: 120, historyKeepLast: 7 } })
  assert.equal(both.status, 200, JSON.stringify(both.json))
  assert.deepEqual(both.json.changed, ['history', 'historyKeepLast'])
  assert.deepEqual([item(both.json, 'history').days, item(both.json, 'history').keepLast.value], [120, 7])
  assert.match(item(both.json, 'history').after, /newest 7 revisions/)
  const alone = await call('PATCH', R(), { session: projectAdmin, body: { historyKeepLast: 9 } })
  assert.equal(alone.status, 200, JSON.stringify(alone.json))
  const h = app.project(pid).settings.history
  assert.deepEqual([h?.retention, h?.days, h?.keepLast, h?.groupWindowMinutes], [true, 120, 9, 3], 'each write keeps the other history keys')
  assert.equal((await call('PATCH', R(), { session: projectAdmin, body: { historyKeepLast: 0 } })).json.error.code, 'invalid_retention')
  assert.equal((await call('PATCH', R(), { session: editor, body: { historyKeepLast: 9 } })).status, 403)
  // Pruning uses what the retention route saved.
  const st = (await call('GET', `${P}/retention`, { session: owner })).json.history.settings
  assert.deepEqual([st.days, st.keepLast], [120, 9])
})

test('personal data never outlives its limit while a module is off: an existing request log is compacted by the idle job', async () => {
  const { Collector } = await import('../src/analytics/collector.ts')
  const { AnalyticsStore } = await import('../src/analytics/sqlite/store.ts')
  const { newBatch } = await import('../src/analytics/batch.ts')
  const { moduleEnabled } = await import('../src/modules.ts')
  assert.equal(moduleEnabled(app, 'analytics', pid), false, 'analytics is off in this file')
  const c = new Collector(app)
  const file = join(app.config.dataDir, 'analytics.db')
  const s = new AnalyticsStore(file)
  const row = (days: number, rid: string) => ({ ts: Date.now() - days * 864e5, project: pid, dataset: 'production', method: 'GET', route: '/x', grp: 'other', status: 200, ms: 1, bytes: 1, cache: null,
    principal: 'anonymous', actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: '192.0.2.0', ua: 'ua', fp: null, params: null, error: null, rid })
  const b = newBatch()
  b.raw.push(row(30, 'old'), row(0, 'new'))
  s.write(b)
  s.close()
  await c.compactIdle() // the request log's default retention is 7 days
  c.close()
  const after = new AnalyticsStore(file)
  const rids = (await after.requests({ project: pid, scope: null }, { limit: 10 })).map((x) => x.requestId)
  after.close()
  assert.deepEqual(rids, ['new'])
  // A server that never recorded has no file, and the idle job creates none.
  const fresh = new App(loadConfig({ dataDir: mkdtempSync(join(tmpdir(), 'separe-retention-none-')), publicUrl: 'http://cms.test' }))
  const none = new Collector(fresh)
  await none.compactIdle()
  assert.equal(existsSync(join(fresh.config.dataDir, 'analytics.db')), false)
  none.close()
})
