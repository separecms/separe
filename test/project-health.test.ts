// TES-791: the honest health of a project and one attention row per document.
//  - A project without a content model or without anything published is "setup" (the Studio says "Not set up"), never
//    "ok" ("Healthy"); failures and warnings still come first; the organization overview counts it apart.
//  - The organization home's "Needs your attention" shows one row per document: an agent's draft and an automation's
//    approval step of the same document are one row that says what each needs.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { projectHealth, ESSENTIAL_SETUP } from '../src/setup/onboarding.ts'
import { taskRowsOf } from '../src/organizations/overview.ts'
import type { Task } from '../src/agent/tasks.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const status = async () => (await call('GET', '/v1/projects?include=status')).json.projects.find((x: { id: string }) => x.id === pid).status

test('the essential setup steps are the content model and the first publish', () => {
  assert.deepEqual(ESSENTIAL_SETUP, ['content_model', 'first_publish'])
  assert.equal(projectHealth(app, pid, null, false).status, 'setup')
  assert.equal(projectHealth(app, pid, null, true).status, 'ok')
})

test('a project is "setup" until it has a content model and published content; then "ok"', async () => {
  assert.equal(app.schemas.get(pid).def.types.length, 0)
  assert.equal((await status()).health.status, 'setup', 'no content model')
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const s = await call('PUT', `/v1/projects/${pid}/schema`, { body: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } })
  assert.equal(s.status, 200, s.text)
  assert.equal((await status()).health.status, 'setup', 'a content model, nothing published')
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'first-post', _type: 'post', title: 'Hello' } }] } })
  assert.equal(m.status, 200, m.text)
  const st = await status()
  assert.equal(st.health.status, 'ok', JSON.stringify(st))
  assert.ok(st.done < st.total, 'the other steps (team, email, backups…) are not needed for "ok"')
})

test('failures and warnings outrank "setup"; the overview counts projects that are not set up', async () => {
  // A second, empty project in the same organization.
  const oid = app.admin.project(pid)!.organizationId!
  const created = await call('POST', `/v1/organizations/${oid}/projects`, { body: { name: 'Empty one' } })
  assert.equal(created.status, 201, created.text)
  const empty = created.json.project.id
  const o = (await call('GET', `/v1/organizations/${oid}/overview`)).json
  const byId = new Map(o.projects.items.map((x: any) => [x.id, x.status.health.status]))
  assert.equal(byId.get(pid), 'ok')
  assert.equal(byId.get(empty), 'setup')
  assert.equal(o.projects.health.setup, 1)
  assert.equal(o.projects.health.healthy, 1)
  assert.equal(o.projects.health.healthy + o.projects.health.warning + o.projects.health.error + o.projects.health.setup + o.projects.health.unknown, o.projects.items.length)
  // A failing webhook in the empty project: a warning, not "setup".
  const hook = await call('POST', `/v1/projects/${empty}/hooks`, { body: { name: 'Deploy', url: 'https://example.com/hook', dataset: 'production' } })
  assert.equal(hook.status, 201, hook.text)
  app.admin.db.prepare('UPDATE webhooks SET consecutive_failures = 2 WHERE id = ?').run(hook.json.hook.id)
  const again = (await call('GET', `/v1/organizations/${oid}/overview`)).json
  assert.equal(again.projects.items.find((x: any) => x.id === empty).status.health.status, 'warning')
  assert.equal(again.projects.health.setup, 0)
})

const task = (over: Partial<Task> & Pick<Task, 'id' | 'kind' | 'createdAt'>): Task => ({ status: 'open', title: over.id, summary: '', requestedBy: null, canDecide: true, details: {}, ...over })

test('"Needs your attention": one row per document, saying what each task needs', () => {
  const doc = { id: 'alt-text', type: 'post', dataset: 'production', title: 'An alt text checklist' }
  const rows = taskRowsOf([
    task({ id: 'step:1', kind: 'automation_step', createdAt: '2026-12-11T10:05:00Z', title: 'Review “An alt text checklist”', document: { ...doc, id: 'drafts.alt-text' } }),
    task({ id: 'review:production:alt-text', kind: 'draft_review', createdAt: '2026-12-11T10:00:00Z', title: 'An alt text checklist', summary: 'New Blog post: Title, Published at', document: doc }),
    task({ id: 'call:9', kind: 'tool_call', createdAt: '2026-12-11T09:00:00Z', title: 'delete_document', summary: 'Delete 1 document' }),
    task({ id: 'review:staging:alt-text', kind: 'draft_review', createdAt: '2026-12-11T08:00:00Z', title: 'An alt text checklist', summary: 'Changed Blog post: Title', document: { ...doc, dataset: 'staging' } }),
  ])
  assert.equal(rows.length, 3, 'the two tasks about one document in one dataset share a row')
  assert.deepEqual(rows[0], {
    id: 'step:1', kind: 'automation_step', kinds: ['automation_step', 'draft_review'], count: 2, createdAt: '2026-12-11T10:05:00Z',
    document: { ...doc, id: 'drafts.alt-text' }, title: 'An alt text checklist', summary: 'Approval step · Agent draft to approve',
  })
  assert.deepEqual([rows[1].title, rows[1].summary, rows[1].count], ['delete_document', 'Delete 1 document', 1], 'a task without a document keeps its own row')
  assert.deepEqual([rows[2].summary, rows[2].count], ['Changed Blog post: Title', 1], 'the same id in another dataset is another document')
})
