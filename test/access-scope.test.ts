// Regression (found by the e2e roles spec): the forms (Inbox) and desk structure routes resolved members through
// the base membership only, so custom-role type scopes were ignored and a member scoped to one type could read
// every form submission and see every type in the desk.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-scope-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
let seeded: { app: App; pid: string } | undefined

test('a custom role scoped to one type sees only that type in the desk and no form submissions', async () => {
  const { app, seeded: { project: { id: pid } } } = await seededDemo({ dataDir: dir })
  seeded = { app, pid }
  const http = createHttpApp(app)

  const role = app.identity.store.createRole(pid, { name: 'Categories only', permissions: ['content:read', 'content:write'], types: { read: ['category'], write: ['category'] } })
  const user = app.admin.createUser({ email: 'scoped@test.dev', name: 'Scoped', passwordHash: await hashPassword('password1234') })
  app.identity.store.setMember(pid, user.id, 'viewer', role.id)
  const login = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'scoped@test.dev', password: 'password1234' }) })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const get = async (path: string) => {
    const r = await http.request(`http://cms.test${path}`, { headers: { cookie } })
    return { status: r.status, json: await r.json() as any }
  }

  // submissions API: the lead submissions (PII) are out of scope.
  const subs = await get(`/p/${pid}/v1/forms/production/lead/submissions`)
  assert.ok(subs.status === 403 || subs.status === 404, `expected 403/404, got ${subs.status}: ${JSON.stringify(subs.json).slice(0, 200)}`)
  assert.ok(!JSON.stringify(subs.json).includes('@'), 'no submission data leaks')

  // Desk: only the readable type shows up.
  const desk = await get(`/p/${pid}/v1/structure/production/resolve`)
  assert.equal(desk.status, 200)
  const text = JSON.stringify(desk.json)
  for (const hidden of ['"post"', '"author"', '"lead"']) assert.ok(!text.includes(`"type":${hidden}`) && !text.includes(`"typeName":${hidden}`), `desk lists ${hidden}`)
  assert.ok(!/leads|inbox/i.test(text), 'no Leads / Inbox entry')
  const folder = await get(`/p/${pid}/v1/structure/production/resolve?path=collections`)
  assert.equal(folder.status, 200)
  assert.match(JSON.stringify(folder.json), /category/)
  assert.doesNotMatch(JSON.stringify(folder.json.panes.at(-1).items.map((i: any) => i.id)), /post|author|page/)
})

test('TES-318: the seed leaves a few website-registered strings under Dictionary → New', () => {
  const { app, pid } = seeded! // the demo seeded above
  const fresh = app.dictionary.entries(pid).filter((e) => e.status === 'new')
  assert.deepEqual(fresh.map((e) => e.key).sort(), ['contact.sent', 'footer.newsletter', 'post.readingTime', 'search.placeholder'])
  assert.deepEqual([...new Set(fresh.map((e) => e.source))].sort(), ['auto', 'extract'])
  assert.equal(fresh.find((e) => e.key === 'post.readingTime')!.description, 'Placeholders: {minutes}')
})
