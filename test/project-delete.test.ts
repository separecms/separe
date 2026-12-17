// Deleting a project: the project's owners and admins, administrators of its organization and
// instance admins may delete it; developers and below may not, and agents and tokens never do (TES-856: studio_only,
// with the Studio address).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })

async function project(name: string): Promise<string> {
  const r = await call('POST', '/v1/projects', { body: { name } })
  assert.equal(r.status, 201, r.text)
  return r.json.project.id
}

test('a project admin deletes the project; developers, tokens and missing confirmation are refused', async () => {
  const pid = await project('Doomed')
  const admin = await h.member('padmin@sec.test', 'admin', pid)
  const dev = await h.member('pdev@sec.test', 'developer', pid)

  const byDev = await call('DELETE', `/v1/projects/${pid}?confirm=${pid}`, as(dev))
  assert.equal(byDev.status, 403)
  assert.equal(byDev.json.error.code, 'forbidden')

  const token = await h.token(['admin'], {}, pid)
  const byToken = await call('DELETE', `/v1/projects/${pid}?confirm=${pid}`, { token })
  assert.equal(byToken.status, 403)
  assert.equal(byToken.json.error.code, 'studio_only')
  assert.match(byToken.json.error.details.url, new RegExp(`/admin/p/${pid}/production/settings/general$`))
  assert.ok(app.admin.project(pid), 'still there')

  assert.equal((await call('DELETE', `/v1/projects/${pid}`, as(admin))).status, 400)
  assert.equal((await call('DELETE', `/v1/projects/${pid}?confirm=${pid}`, as(admin))).status, 200)
  assert.equal(app.admin.project(pid), undefined)
})

test('the instance admin (superadmin) deletes any project', async () => {
  const pid = await project('Also doomed')
  assert.equal((await call('DELETE', `/v1/projects/${pid}?confirm=${pid}`)).status, 200)
  assert.equal(app.admin.project(pid), undefined)
})
