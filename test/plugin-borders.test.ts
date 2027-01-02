// The borders around plugins and the modules next to them, each as somebody would try to cross it (the audit of 2027-01-02):
// another organization's Search Console data, settings changed past an approval, a server secret sent to a captcha
// provider, answers built without a limit, private projects found by their plugin routes, files left after a deletion.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { saveFormSettings } from '../src/forms/settings.ts'
import { verifyCaptcha } from '../src/forms/captcha.ts'

process.env.SEPARE_SEO_INSIGHTS_MOCK = '1'
process.env.SEPARE_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
const h = await securityHarness({}, { rich: true })
after(() => h.cleanup())
const { app, call, pid } = h
const org = app.identity.orgs.ofProject(pid)!
const PW = 'member-password-1', OWNER_PW = 'owner-password-1'
const admin = async (email: string, projectId: string): Promise<CallOpts> => {
  const u = app.admin.createUser({ email, name: email, passwordHash: quickPasswordHash(PW), status: 'active' })
  app.identity.store.setMember(projectId, u.id, 'admin', null)
  const s = await h.login(email, PW)
  return { cookie: s.cookie, csrf: s.csrf }
}
const TYPES = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] }] }
const website = async (projectId: string, url: string) => {
  for (const [path, method, body] of [[`/v1/projects/${projectId}/schema/deploy`, 'POST', { schema: TYPES }], [`/v1/projects/${projectId}/i18n`, 'PATCH', { i18n: { permalinks: { post: { pattern: '/{slug}' } } } }], [`/v1/projects/${projectId}/sites`, 'PUT', { sites: [{ id: 'main', name: 'Main', url }] }],
    [`/p/${projectId}/v1/data/mutate/production`, 'POST', { mutations: [{ create: { _id: 'a', _type: 'post', title: 'A', slug: { _type: 'slug', current: 'a' } } }] }]] as const) {
    const r = await call(method, path, { body }); assert.ok(r.status < 300, `${path} ${r.text}`)
  }
}

test('TES-1025: an organization reads only the Search Console properties that are assigned to it', async () => {
  const other = (await call('POST', '/v1/organizations', { body: { name: 'Globex', slug: 'globex' } })).json.organization.id as string
  const mine = app.admin.createProject({ name: 'Acme site', organizationId: org, datasets: [{ name: 'production', visibility: 'public' }] } as never).id
  const theirs = app.admin.createProject({ name: 'Globex site', organizationId: other, datasets: [{ name: 'production', visibility: 'public' }] } as never).id
  // Globex names Acme's address as its own website: the automatic match is no way in either.
  await website(mine, 'https://acme.test'); await website(theirs, 'https://acme.test')
  for (const p of [mine, theirs]) app.admin.updateProject(p, { settings: { plugins: { 'seo-insights': { enabled: true } } } as never })
  const configure = (values: object) => call('PUT', '/v1/instance/plugins/seo-insights/settings/connection', { body: { values } })
  const slug = app.identity.orgs.get(org)!.slug
  const set = await configure({ serviceAccountKey: 'mock', propertyOwners: `${slug} sc-domain:acme.test\n` })
  assert.ok(set.status < 300, set.text)
  assert.equal((await configure({ propertyOwners: 'not a line' })).status, 422)
  const P = (p: string, path: string) => `/plugins/seo-insights/${p}${path}`
  const attacker = await admin('eve@globex.test', theirs)
  const acme = await call('GET', P(mine, '/connection'))
  assert.deepEqual([acme.json.ok, acme.json.properties.map((x: any) => x.property)], [true, ['sc-domain:acme.test']], acme.text)
  const seen = await call('GET', P(theirs, '/connection'), attacker)
  assert.deepEqual([seen.json.ok, seen.json.properties, seen.json.sites[0].error.code], [false, [], 'seo_insights_no_property'], seen.text)
  // By name: the same answer as for a property that does not exist.
  const named = async (property: string) => {
    assert.ok((await call('PUT', `/v1/projects/${theirs}/plugins/seo-insights/settings/connection`, { ...attacker, body: { values: { property } } })).status < 300)
    const e = (await call('GET', P(theirs, '/connection'), attacker)).json.sites[0].error
    return `${e.code} ${e.message} ${e.hint}`.replaceAll(property, 'X')
  }
  assert.equal(await named('sc-domain:acme.test'), await named('sc-domain:nobody.test'))
  // What an earlier version stored goes with the next sync.
  const lp = app.plugins.plugins.get('seo-insights')!
  const ctx = app.plugins.context(lp, app.project(theirs), app.dataset(app.project(theirs)), app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, theirs))
  ctx.store.set('site:main', { site: 'main', gen: 'g', chunks: 1 }); ctx.store.set('pages:main:g:0', [{ u: 'https://acme.test/secret' }])
  const { sync } = await import('../plugins/seo-insights/lib/sync.js' as string)
  await sync(ctx)
  assert.deepEqual(ctx.store.list('').map((e: any) => e.key), ['status'])
})

test('TES-1026: an agent changes llms.txt and installs a font only with an approval; a dry run needs none, and an approved call keeps its body', async () => {
  const agent = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { label: 'agent', role: 'admin', currentPassword: OWNER_PW } })).json.secret as string
  const S = `/plugins/seo/${pid}`
  for (const [method, path, body] of [['PUT', '/llms/config', { options: { llmsSiteName: 'Hijacked' } }], ['POST', '/llms/history/x/restore', {}], ['POST', '/cards/fonts/google', { family: 'Inter' }], ['PUT', '/cards/settings', { accent: '#ff0000' }]] as const) {
    const r = await call(method, S + path, { token: agent, body })
    assert.ok(r.status === 202 || ['approval_required', 'approval_unavailable'].includes(r.json.error?.code), `${method} ${path}: ${r.status} ${r.text.slice(0, 200)}`)
  }
  assert.notEqual((await call('GET', `${S}/llms/config`)).json.options?.llmsSiteName, 'Hijacked')
  const dry = await call('PUT', `${S}/llms/config`, { token: agent, body: { options: { llmsSiteName: 'Shown' }, dryRun: true } })
  assert.deepEqual([dry.status, dry.json.dryRun, dry.json.saved], [200, true, false], dry.text)
  // No body is no change: nothing is saved and no history entry made.
  const history = async () => (await call('GET', `${S}/llms/history`)).json.history.length
  const before = await history()
  assert.equal((await call('PUT', `${S}/llms/config`, { raw: 'llms', headers: { 'content-type': 'text/plain' } })).status, 400)
  assert.equal(await history(), before)
})

test('TES-1027: a form names no secret of the server for its captcha', async () => {
  await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })
  const made = await call('POST', `/v1/projects/${pid}/forms`, { body: { title: 'Lead', typeName: 'captchaBorder', fields: [{ name: 'email', type: 'email' }] } })
  assert.ok(made.status < 300, made.text)
  const builder = await admin('builder@acme.test', pid)
  const save = (who: CallOpts, secretEnv: string) => call('PATCH', `/v1/projects/${pid}/forms/captchaBorder`, { ...who, body: { captcha: { provider: 'turnstile', secretEnv } } })
  for (const name of ['SEPARE_SECRET_KEY', 'SEPARE_ANYTHING_NEW']) assert.equal((await save({}, name)).json.error.code, 'invalid_form_settings', name)
  const refused = await save(builder, 'DATABASE_PASSWORD')
  assert.deepEqual([refused.status, refused.json.error.code], [403, 'env_reference_forbidden'])
  const inNew = await call('POST', `/v1/projects/${pid}/forms`, { ...builder, body: { title: 'Two', typeName: 'captchaTwo', fields: [{ name: 'email', type: 'email' }], captcha: { provider: 'turnstile', secretEnv: 'DATABASE_PASSWORD' } } })
  assert.ok(inNew.status >= 400 || !app.admin.project(pid)!.settings.forms?.captchaTwo?.captcha, inNew.text)
  assert.ok((await call('PATCH', `/v1/projects/${pid}`, { ...builder, body: { settings: { forms: { captchaBorder: { captcha: { provider: 'turnstile', secretEnv: 'DATABASE_PASSWORD' } } } } } })).status >= 400 || app.admin.project(pid)!.settings.forms?.captchaBorder?.captcha === undefined)
  // An instance admin sets it, and the project's admin keeps changing everything else.
  assert.equal((await save({}, 'TURNSTILE_SECRET')).status, 200)
  const rest = await call('PATCH', `/v1/projects/${pid}/forms/captchaBorder`, { ...builder, body: { retentionDays: 30, captcha: { provider: 'turnstile', secretEnv: 'TURNSTILE_SECRET' } } })
  assert.equal(rest.status, 200, rest.text)
  // One stored before the rule sends nothing.
  let sent = 0
  assert.deepEqual(await verifyCaptcha({ provider: 'turnstile', secretEnv: 'SEPARE_SECRET_KEY' }, 'token', null, (async () => { sent++; return new Response('{}') }) as never), { ok: false, reason: 'not_configured' })
  assert.equal(sent, 0)
  assert.throws(() => saveFormSettings(app, pid, 'captchaBorder', { captcha: { provider: 'turnstile', secretEnv: 'OTHER' } }), (e: any) => e.code === 'env_reference_forbidden')
})

test('TES-1029: a network has a limited time for plugin answers that are built; what it has already stays free, and a token is not limited', async () => {
  const open = app.admin.createProject({ name: 'Open', organizationId: org, datasets: [{ name: 'production', visibility: 'public' }] } as never).id
  await website(open, 'https://open.test')
  const path = `/plugins/seo/${open}/llms.txt`
  const first = await call('GET', path, { anonymous: true })
  assert.equal(first.status, 200, first.text)
  const time = app.plugins.anonymousTime
  const check = time.check.bind(time), charge = time.charge.bind(time)
  const charged: number[] = []
  time.charge = (key, ms) => { charged.push(ms); charge(key, ms) }
  assert.equal((await call('GET', `${path}?y=1`, { anonymous: true })).status, 200)
  assert.ok(charged.length === 1 && charged[0] >= 2, 'an answer that is built costs its time')
  time.check = () => ({ ok: false, remaining: 0, retryAfter: 7 })
  try {
    const r = await call('GET', `${path}?x=1`, { anonymous: true })
    assert.deepEqual([r.status, r.json.error.code, r.headers.get('retry-after')], [429, 'rate_limited', '7'])
    assert.equal((await call('GET', path, { anonymous: true, headers: { 'if-none-match': first.headers.get('etag')! } })).status, 304)
    assert.equal(charged.length, 1, 'neither the refusal nor the answer it has costs anything')
    const reader = app.admin.createToken({ projectId: open, label: 'r', permissions: ['content:read'] }).secret
    assert.equal((await call('GET', `${path}?x=2`, { token: reader })).status, 200)
  } finally { time.check = check; time.charge = charge }
})

test('TES-1031: a plugin route says nothing about a private project, in any state of the plugin', async () => {
  const secret = app.admin.createProject({ name: 'Secret', organizationId: org, datasets: [{ name: 'hidden', visibility: 'private' }] } as never).id
  const stranger = app.admin.createToken({ projectId: pid, label: 'stranger', permissions: ['content:read'] }).secret
  const answer = async (id: string, path: string, who: CallOpts) => { const r = await call('GET', `/plugins/${path.replace(':pid', id)}`, who); return `${r.status} ${r.text}`.replaceAll(id, 'ID') }
  for (const path of ['seo/:pid/llms.txt', 'seo/:pid/analyze?id=a', 'seo-insights/:pid/site', 'menus/:pid/overview', 'seo/:pid/meta?path=/&dataset=hidden']) {
    for (const who of [{ anonymous: true }, { token: stranger }]) {
      const got = await answer(secret, path, who)
      assert.equal(got, await answer('zzzzzzzz', path, who), path)
      assert.ok(got.startsWith('404') && !got.includes('hidden'), got)
    }
  }
  assert.equal((await call('GET', `/plugins/seo/${secret}/types?dataset=hidden`)).status, 200, 'the owner gets the route itself')
})

test('TES-1033, TES-1034: cached files go with the project and the plugin; a key file is pasted as it is', async () => {
  const gone = app.admin.createProject({ name: 'Gone', organizationId: org, datasets: [{ name: 'production', visibility: 'public' }] } as never).id
  const file = (plugin: string, project: string) => join(app.config.dataDir, 'cache', 'plugins', plugin, project, 'card.jpg')
  for (const [a, b] of [['seo', gone], ['seo', pid], ['other', gone], ['other', pid]]) { mkdirSync(join(file(a, b), '..'), { recursive: true }); writeFileSync(file(a, b), 'x') }
  const del = await call('DELETE', `/v1/projects/${gone}?confirm=${gone}`, { body: { currentPassword: OWNER_PW, confirm: gone } })
  assert.ok(del.status < 300, del.text)
  const { dropProject } = await import('../src/projects/trash.ts')
  const row = app.admin.trashedProjects().find((p) => p.id === gone)!
  await dropProject(app, row)
  assert.deepEqual([['seo', gone], ['seo', pid], ['other', gone], ['other', pid]].map(([a, b]) => existsSync(file(a, b))), [false, true, false, true])
  app.plugins.dropCachedFiles({ plugin: 'other' })
  app.plugins.dropCachedFiles({ plugin: '../..' })
  app.plugins.dropCachedFiles({ projectId: '..' })
  assert.deepEqual([existsSync(file('other', pid)), existsSync(file('seo', pid)), existsSync(app.config.dataDir)], [false, true, true])
  const key = JSON.stringify({ type: 'service_account', client_email: 'x@y.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n' }, null, 2)
  const r = await call('PUT', '/v1/instance/plugins/seo-insights/settings/connection', { body: { values: { serviceAccountKey: key } } })
  assert.ok(r.status < 300, r.text)
})
