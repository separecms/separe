// Review of TES-518: a project dashboard belongs to its project, so the project's firewall applies to it: the
// dashboard and its widget data. A rule that blocks a person from the project's content and
// management routes blocks them from /v1/dashboards/project/<pid>/… too, and the data of a widget never goes around it.
// The organization and instance dashboards have no firewall of their own: the instance firewall covers every path.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import './all-modules.ts'

process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
const { securityHarness } = await import('./security-helpers.ts')
const { classifyPath } = await import('../src/firewall/classify.ts')
const h = await securityHarness()
after(() => h.cleanup())
const { call, pid } = h
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'
const P = `/v1/dashboards/project/${pid}`

test('the dashboard paths are classified with their project', () => {
  assert.deepEqual(classifyPath(`${P}/widgets/recently-edited/data`, 'GET'), { pid, group: 'management' })
  assert.deepEqual(classifyPath(P, 'GET'), { pid, group: 'management' })
  assert.deepEqual(classifyPath('/v1/dashboards/organization/org_1', 'GET'), { pid: null, group: 'management' })
  assert.deepEqual(classifyPath('/v1/dashboards/instance/server', 'GET'), { pid: null, group: 'management' })
})

test('a project firewall rule that blocks a person blocks their dashboard and widget data', async () => {
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.ok(r.status < 300, r.text)
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'Secret draft' } }] } })
  const editor = await h.member('fw@dash.test', 'editor')
  const set = await call('PATCH', `/v1/projects/${pid}/firewall`, { headers: { 'x-forwarded-for': '198.51.100.1', 'user-agent': UA },
    body: { mode: 'enforce', rules: [{ id: 'no-users', action: 'block', match: { principal: ['user'], ip: ['198.51.100.7'] } }] } })
  assert.equal(set.status, 200, set.text)
  const as = { cookie: editor.cookie, csrf: editor.csrf, headers: { 'x-forwarded-for': '198.51.100.7', 'user-agent': UA } }
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type=="post"]._id')}`, as)).status, 403, 'the rule applies to content')
  for (const [method, path] of [['GET', P], ['GET', `${P}/widgets/recently-edited/data`]] as const) {
    const res = await call(method, path, as)
    assert.equal(res.status, 403, `${method} ${path}: ${res.text}`)
    assert.ok(!res.text.includes('Secret draft'))
  }
  // From another address the same person reads the dashboard.
  const other = await call('GET', `${P}/widgets/recently-edited/data`, { cookie: editor.cookie, csrf: editor.csrf, headers: { 'x-forwarded-for': '198.51.100.8', 'user-agent': UA } })
  assert.equal(other.status, 200, other.text)
})
