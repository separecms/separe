// The "Publish your first document" number of the Getting started checklist is kept with the caller's view of the
// dataset. It equals canRead of every document, for every kind of caller and right after every change that moves it.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { publishedCount } from '../src/setup/onboarding.ts'
import type { Access } from '../src/auth/permissions.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const project = () => app.project(pid), ds = () => app.dataset(project(), 'production')
const mutate = async (mutations: unknown[]) => { const r = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations } }); assert.equal(r.status, 200, r.text) }
const one = (access?: Access) => {
  let n = 0
  for (const d of app.store.load(ds()).values()) if (!d._id.startsWith('drafts.') && !String(d._type).startsWith('separe.') && !d._id.includes('.') && (!access || app.content.canRead({ project: project(), ds: ds(), access }, d))) n++
  return n
}

test('the kept number equals the check of each document, for every caller, after every change', async () => {
  const schema = (more: object[] = []) => call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { force: true, schema: { types: [
    { name: 'page', type: 'document', perDocumentVisibility: true, options: { templates: true }, fields: [{ name: 'title', type: 'string' }] },
    { name: 'memo', type: 'document', visibility: 'private', options: { templates: true }, fields: [{ name: 'title', type: 'string' }] },
    { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] }, ...more,
  ] } } })
  assert.equal((await schema()).status, 200)
  const role = async (name: string, permissions: string[], types: object) => { const r = await call('POST', `/v1/projects/${pid}/roles`, { body: { name, permissions, types } }); assert.equal(r.status, 201, r.text); return r.json.role.id as string }
  const pages = await role('Pages', ['content:read', 'content:write'], { read: ['page'], write: ['page'] })
  const people = { editor: await h.member('editor@count.test', 'editor'), viewer: await h.member('viewer@count.test', 'viewer'), pages: await h.member('pages@count.test', pages) }
  const accessOf = (id: string) => app.identity.access({ kind: 'user', user: app.admin.userById(id)! } as never, pid)
  const callers = (): Record<string, Access | undefined> => ({
    'no access asked': undefined, owner: accessOf(app.admin.userByEmail('owner@sec.test')!.id),
    ...Object.fromEntries(Object.entries(people).map(([k, p]) => [k, accessOf(p.user.id)])), anonymous: app.identity.access({ kind: 'anonymous' } as never, pid),
  })
  const same = (label: string) => {
    const got: Record<string, number> = {}
    for (const [who, access] of Object.entries(callers())) {
      const want = one(access)
      for (const read of ['first', 'kept']) assert.equal(publishedCount(app, project(), ds(), access), want, `${label}, ${who}, ${read} read`)
      got[who] = want
    }
    return got
  }
  same('empty')
  await mutate([
    ...Array.from({ length: 5 }, (_, i) => ({ create: { _id: `p${i}`, _type: 'page', title: `P${i}` } })), { create: { _id: 'drafts.p9', _type: 'page', title: 'Draft' } },
    { create: { _id: 'hidden', _type: 'page', _visibility: 'private', title: 'Private' } }, { create: { _id: 'm1', _type: 'memo', title: 'M' } }, { create: { _id: 'l1', _type: 'lead', email: 'a@x.test' } },
  ])
  const first = same('content')
  assert.equal(first.owner, 8)
  assert.ok(first.pages < first.viewer && first.viewer < first.owner, JSON.stringify(first))
  await mutate([{ delete: { id: 'p0' } }, { create: { _id: 'p7', _type: 'page', title: 'New' } }, { create: { _id: 'p8', _type: 'page', title: 'New' } }])
  assert.equal(same('a write').owner, 9)
  await mutate([{ create: { _id: 'tpl', _type: 'page', _template: true, title: 'T' } }, { create: { _id: 'tpl2', _type: 'memo', _template: true, title: 'T' } }])
  const templates = same('templates')
  assert.ok(templates.owner > 9 && templates.viewer < templates.editor, JSON.stringify(templates))
  // Restricted to the owner, then open again.
  const share = await call('PATCH', `/p/${pid}/v1/access/production/p1`, { body: { restricted: true } })
  assert.ok(share.status < 300, share.text)
  const restricted = same('a restricted document')
  assert.equal(restricted.editor, templates.editor - 1)
  assert.equal(restricted.owner, templates.owner)
  assert.ok((await call('PATCH', `/p/${pid}/v1/access/production/p1`, { body: { restricted: false } })).status < 300)
  assert.equal(same('open again').editor, templates.editor)
  // The role reads another type now, and the person gets another role.
  const patched = await call('PATCH', `/v1/projects/${pid}/roles/${pages}`, { body: { types: { read: ['memo'], write: ['memo'] } } })
  assert.ok(patched.status < 300, patched.text)
  assert.notEqual(same('another scope').pages, templates.pages)
  app.identity.store.setMember(pid, people.pages.user.id, 'editor', null)
  assert.equal(same('another role').pages, templates.editor)
  assert.equal((await schema([{ name: 'other', type: 'document', fields: [] }])).status, 200)
  same('a new schema')
})
