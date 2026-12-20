// The demo organization's use-case projects (src/cli/seed/use-cases/): next to the Demo site, one project per use case
// separe.dev communicates. Each must look like a real customer's project: its own schema, published content, drafts,
// a desk structure, saved views, people at work and something in the owner's inbox. The private ones (the team wiki
// and the agent knowledge base) show nothing to anonymous visitors or read tokens.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { USE_CASES } from '../src/cli/seed/use-cases/index.ts'
import { MODULES, moduleEnabled } from '../src/modules.ts'
import { structureService } from '../src/structure/service.ts'
import { ViewService } from '../src/views/service.ts'
import { inboxList } from '../src/inbox/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { createHttpApp } from '../src/server/http.ts'
import { isFormType } from '../src/schema/type-options.ts'
import type { Ctx } from '../src/content/service.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-demo-use-cases-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const realFetch = globalThis.fetch
globalThis.fetch = (async () => { throw new Error('no network in the seed') }) as typeof fetch
after(() => { globalThis.fetch = realFetch })

const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://localhost:4400' })
const demoOrg = app.project(seeded.project.id).organizationId
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ctxOf = (pid: string): Ctx => { const project = app.project(pid); return { project, ds: app.dataset(project), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') } }

test('every use case is a project of the demo organization, next to the Demo site', () => {
  assert.deepEqual(seeded.useCases.map((u) => u.key), USE_CASES.map((u) => u.key))
  const inOrg = app.admin.listProjects().filter((p) => app.project(p.id).organizationId === demoOrg).map((p) => p.name)
  for (const uc of USE_CASES) assert.equal(inOrg.filter((n) => n === uc.name).length, 1, `one project "${uc.name}" in the demo organization`)
  assert.ok(inOrg.includes('Demo site'))
  assert.equal(new Set(USE_CASES.map((u) => u.name)).size, USE_CASES.length, 'the names differ (the refresh finds them by name)')
})

for (const uc of USE_CASES) {
  test(`${uc.name}: schema, content, structure, views, team and inbox`, () => {
    const pid = seeded.useCases.find((u) => u.key === uc.key)!.projectId
    const ctx = ctxOf(pid)
    // The schema: several document types of its own, none of the Demo site's showcase.
    const types = app.schemas.get(pid).def.types.filter((t) => t.type === 'document')
    assert.ok(types.length >= 3, `${types.length} document types`)
    assert.ok(!types.some((t) => t.name === 'post' && uc.key !== 'blog' && uc.key !== 'docs'), 'not a copy of the Demo site')
    // Published content, written by people, and work in progress.
    const docs = [...app.store.load(ctx.ds).values()].filter((d) => !String(d._type).startsWith('separe.'))
    const published = docs.filter((d) => !d._id.startsWith('drafts.') && !d._id.startsWith('versions.'))
    assert.ok(published.length >= 10, `${published.length} published documents`)
    assert.ok(docs.some((d) => d._id.startsWith('drafts.')), 'a draft')
    const typesWithContent = new Set(published.map((d) => d._type))
    for (const t of types) if (!isFormType(t) && !t.options?.['template' as never]) assert.ok(typesWithContent.has(t.name) || docs.some((d) => d._type === t.name), `content of the type ${t.name}`)
    // The desk and saved views.
    assert.ok(structureService(app).versions(pid).some((v) => v.source === 'custom'), 'a desk structure of its own')
    assert.ok(new ViewService(app).list(ctx).views.length >= 1, 'saved views')
    // Only the modules it needs.
    for (const m of MODULES) assert.equal(moduleEnabled(app, m, pid), uc.modules.includes(m), `module ${m}`)
    // People at work in it, and something waiting for the owner.
    const members = app.identity.store.members(pid)
    assert.ok(members.length >= 4, `${members.length} members`)
    const inbox = inboxList(app, ctx.access, { tab: 'needs' }) as { items: unknown[] }
    const updates = inboxList(app, ctx.access, { tab: 'updates' }) as { items: unknown[] }
    assert.ok(inbox.items.length + updates.items.length >= 1, 'the inbox is not empty')
    // Its dataset is private exactly when the use case is.
    assert.equal(app.dataset(app.project(pid)).visibility, uc.private ? 'private' : 'public')
  })
}

test('the private projects show nothing to anonymous visitors, read tokens or other projects\' tokens', async () => {
  const http = createHttpApp(app)
  const query = async (pid: string, token?: string) => {
    const res = await http.request(`http://localhost:4400/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[!(_type match "separe.*")]')}`, token ? { headers: { authorization: `Bearer ${token}` } } : {})
    return { status: res.status, result: res.status === 200 ? ((await res.json()) as { result: unknown[] }).result : null }
  }
  const privates = USE_CASES.filter((u) => u.private)
  assert.ok(privates.length >= 2, 'the wiki and the agent knowledge base')
  for (const uc of privates) {
    const pid = seeded.useCases.find((u) => u.key === uc.key)!.projectId
    // Anonymous: a private dataset is closed.
    const anon = await query(pid)
    assert.ok(anon.status !== 200 || anon.result!.length === 0, `${uc.name}: anonymous reads nothing (${anon.status})`)
    // A read token of the project without a type scope reads no private content.
    const read = app.admin.createToken({ projectId: pid, label: 'Website read', permissions: ['content:read'], createdBy: owner.id }).secret
    const r = await query(pid, read)
    assert.ok(r.status !== 200 || r.result!.length === 0, `${uc.name}: a read token reads nothing (${r.status}, ${r.result?.length})`)
    // The Demo site's read token is not a credential of this project.
    const other = await query(pid, seeded.readToken)
    assert.notEqual(other.status, 200, `${uc.name}: the Demo site's read token is refused`)
    // The owner does read it (the denial is about the credential, not an empty project).
    assert.ok([...app.store.load(ctxOf(pid).ds).values()].length > 10)
  }
  // A public use case does serve its published content anonymously.
  const company = seeded.useCases.find((u) => !u.private)!
  const open = await query(company.projectId)
  assert.equal(open.status, 200)
  assert.ok(open.result!.length >= 10)
})
