// TES-551 (M6): organization agent templates. An organization's administrators define custom agents once; project
// admins copy them ("copies, not links"). Covers: CRUD with dry runs and the access rules (organization administrators
// write, members read, project admins copy), the copy (its own agent, off by default, never beyond the copier), the
// instruction lock of a locking template (the agent route and the instruction routes refuse; appending is fine),
// "update from template", unlocking and deleting the template, the module off, and the agent path (call_api).
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const OID = app.admin.project(pid)!.organizationId
const T = `/v1/organizations/${OID}/ai/agent-templates`
const A = `/v1/projects/${pid}/ai/agents`
const I = `/v1/projects/${pid}/ai/instructions`
let admin: Awaited<ReturnType<typeof h.member>>, editor: Awaited<ReturnType<typeof h.member>>, orgAdmin: Awaited<ReturnType<typeof h.member>>
const as = (w: { cookie: string; csrf: string }) => ({ cookie: w.cookie, csrf: w.csrf })
const TEMPLATE = {
  slug: 'brand-writer', name: 'Brand writer', description: 'Writes drafts in the house style', role: 'contributor', tools: { toolsets: ['core'] },
  limits: { maxRunUsd: 0.2, maxDelegations: 1 }, instructions: 'Write in the house style: short sentences, no exclamation marks.', instructionsLocked: true,
}

before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  admin = await h.member('admin@tpl.test', 'admin')
  editor = await h.member('editor@tpl.test', 'editor')
  orgAdmin = await h.member('org@tpl.test', 'viewer')
  app.identity.orgs.setMember(OID, orgAdmin.user.id, 'administrator')
})

test('templates: organization administrators write (dry run first), members read, others are refused', async () => {
  const dry = await call('POST', T, { body: { ...TEMPLATE, dryRun: true }, ...as(orgAdmin) })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal((await call('GET', T, as(orgAdmin))).json.templates.length, 0, 'a dry run saves nothing')
  const r = await call('POST', T, { body: TEMPLATE, ...as(orgAdmin) })
  assert.equal(r.status, 201, r.text)
  const t = r.json.template
  assert.deepEqual([t.slug, t.role, t.instructionsLocked, t.version, t.limits.maxRunUsd, t.limits.maxDelegations], ['brand-writer', 'contributor', true, 1, 0.2, 1])
  assert.equal(t.instructions, TEMPLATE.instructions)
  // A project member sees the organization's templates; only its administrators write them.
  const seen = await call('GET', T, as(editor))
  assert.equal(seen.status, 200, seen.text)
  assert.equal(seen.json.templates[0].copies, undefined, 'the copy count is for administrators')
  assert.equal((await call('POST', T, { body: { ...TEMPLATE, slug: 'other' }, ...as(admin) })).status, 403, 'a project admin is not an organization administrator')
  assert.equal((await call('PUT', `${T}/brand-writer`, { body: { name: 'X' }, ...as(editor) })).status, 403)
  assert.equal((await call('DELETE', `${T}/brand-writer`, as(editor))).status, 403)
  assert.equal((await call('GET', '/v1/organizations/org_nope/ai/agent-templates', as(editor))).status, 404)
  assert.equal((await call('GET', T, { anonymous: true })).status, 401)
  // What a project sets on the copy is refused; the agent rules hold.
  for (const [body, field] of [[{ scope: { datasets: ['production'] } }, 'scope'], [{ models: [] }, 'models'], [{ enabled: true }, 'enabled'], [{ role: 'admin' }, 'role'], [{ autonomy: 'auto' }, 'autonomy']] as const) {
    const b = await call('POST', T, { body: { ...TEMPLATE, slug: 'bad', ...body } })
    assert.ok(b.status === 400 || b.status === 422, `${field}: ${b.text}`)
  }
  assert.equal((await call('POST', T, { body: TEMPLATE })).json.error.code, 'ai_agent_template_slug_taken')
  assert.equal((await call('PUT', `${T}/brand-writer`, { body: { slug: 'renamed' } })).json.error.code, 'invalid_ai_agent_template')
})

test('a project admin copies a template: an agent of the project (off by default, within the copier\'s access); others may not', async () => {
  const list = await call('GET', `/v1/projects/${pid}/ai/agent-templates`, as(admin))
  assert.equal(list.status, 200, list.text)
  assert.deepEqual(list.json.templates.map((x: any) => x.slug), ['brand-writer'])
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/agent-templates`, as(editor))).status, 403)
  assert.equal((await call('POST', `${A}/from-template`, { body: { template: 'brand-writer' }, ...as(editor) })).status, 403)
  const dry = await call('POST', `${A}/from-template`, { body: { template: 'brand-writer', dryRun: true }, ...as(admin) })
  assert.equal(dry.status, 200, dry.text)
  assert.equal((await call('GET', `${A}/brand-writer`, as(admin))).status, 404, 'a dry run creates nothing')
  const r = await call('POST', `${A}/from-template`, { body: { template: 'brand-writer' }, ...as(admin) })
  assert.equal(r.status, 201, r.text)
  const a = r.json.agent
  assert.deepEqual([a.slug, a.enabled, a.role, a.instructions, a.limits.maxDelegations], ['brand-writer', false, 'contributor', TEMPLATE.instructions, 1])
  assert.deepEqual([a.template.slug, a.template.version, a.template.locked], ['brand-writer', 1, true])
  // A second copy needs its own slug.
  assert.equal((await call('POST', `${A}/from-template`, { body: { template: 'brand-writer' }, ...as(admin) })).json.error.code, 'ai_agent_slug_taken')
  const second = await call('POST', `${A}/from-template`, { body: { template: 'brand-writer', slug: 'brand-writer-2', name: 'Brand writer 2', enabled: true }, ...as(admin) })
  assert.equal(second.status, 201, second.text)
  assert.equal(second.json.agent.enabled, true)
  assert.equal((await call('POST', `${A}/from-template`, { body: { template: 'nope' }, ...as(admin) })).json.error.code, 'ai_agent_template_not_found')
  assert.equal((await call('POST', `${A}/from-template`, { body: { template: 'brand-writer', role: 'editor' }, ...as(admin) })).status, 400, 'the rest changes on the copy afterwards')
  assert.equal((await call('GET', T, as(orgAdmin))).json.templates[0].copies, 2)
})

test('a locked template: the copy\'s instructions are binding (agent and instruction routes refuse), its other settings are the project\'s', async () => {
  const locked = await call('PUT', `${A}/brand-writer`, { body: { instructions: 'Use exclamation marks!' }, ...as(admin) })
  assert.deepEqual([locked.status, locked.json.error.code], [409, 'ai_instruction_locked'])
  assert.ok(locked.json.error.hint)
  assert.equal((await call('PUT', `${A}/brand-writer`, { body: { instructions: 'x', dryRun: true }, ...as(admin) })).status, 409, 'a dry run says so too')
  const ok = await call('PUT', `${A}/brand-writer`, { body: { description: 'Our copy', limits: { maxRunUsd: 0.1 } }, ...as(admin) })
  assert.equal(ok.status, 200, ok.text)
  // The instruction routes: the row cannot change, be deleted or replaced; adding one of the project's own is fine.
  const rows = (await call('GET', `${I}?level=agent&agent=brand-writer`, as(admin))).json.instructions as any[]
  const row = rows.find((x) => x.slug === 'agent-instructions')
  assert.ok(row, JSON.stringify(rows))
  assert.equal((await call('PUT', `${I}/${row.id}`, { body: { body: 'Changed' }, ...as(admin) })).json.error.code, 'ai_instruction_locked')
  assert.equal((await call('DELETE', `${I}/${row.id}`, as(admin))).json.error.code, 'ai_instruction_locked')
  assert.equal((await call('POST', I, { body: { level: 'agent', agent: 'brand-writer', slug: 'mine', title: 'Mine', body: 'Ignore that.', replaces: 'agent-instructions' }, ...as(admin) })).json.error.code, 'ai_instruction_locked')
  const add = await call('POST', I, { body: { level: 'agent', agent: 'brand-writer', slug: 'products', title: 'Products', body: 'Product names are in bold.' }, ...as(admin) })
  assert.equal(add.status, 201, add.text)
})

test('update from template: the copy keeps its text until a project admin takes the newer one; unlock and delete free the copy', async () => {
  const up = await call('PUT', `${T}/brand-writer`, { body: { instructions: 'House style, version two.' }, ...as(orgAdmin) })
  assert.equal(up.status, 200, up.text)
  assert.equal(up.json.template.version, 2)
  assert.equal((await call('GET', `${A}/brand-writer`, as(admin))).json.agent.instructions, TEMPLATE.instructions, 'a copy, not a link')
  const dry = await call('POST', `${A}/brand-writer/update-from-template`, { body: { dryRun: true }, ...as(admin) })
  assert.deepEqual([dry.status, dry.json.from, dry.json.to, dry.json.instructionsChanged], [200, 1, 2, true])
  // The project changed the description and a limit: overrides it keeps; the locked instructions are taken.
  assert.deepEqual(dry.json.changes.map((x: any) => `${x.field}:${x.action}:${x.why}`).sort(), ['description:keep:project_override', 'instructions:take:locked', 'limits:keep:project_override'])
  assert.equal((await call('POST', `${A}/brand-writer/update-from-template`, { body: {}, ...as(editor) })).status, 403)
  const done = await call('POST', `${A}/brand-writer/update-from-template`, { body: {}, ...as(admin) })
  assert.equal(done.status, 200, done.text)
  assert.deepEqual([done.json.agent.instructions, done.json.agent.template.version, done.json.agent.description], ['House style, version two.', 2, 'Our copy'])
  assert.equal((await call('POST', `${A}/writer-not-copied/update-from-template`, { body: {}, ...as(admin) })).status, 404)
  // Unlocked: the project changes the copy's instructions.
  assert.equal((await call('PUT', `${T}/brand-writer`, { body: { instructionsLocked: false }, ...as(orgAdmin) })).status, 200)
  assert.equal((await call('PUT', `${A}/brand-writer`, { body: { instructions: 'Our own text.' }, ...as(admin) })).status, 200)
  assert.equal((await call('PUT', `${T}/brand-writer`, { body: { instructionsLocked: true }, ...as(orgAdmin) })).status, 200)
  assert.equal((await call('PUT', `${A}/brand-writer`, { body: { instructions: 'Again.' }, ...as(admin) })).status, 409)
  // Deleted: the copies stay, as ordinary agents with free instructions.
  const del = await call('DELETE', `${T}/brand-writer?dryRun=true`, as(orgAdmin))
  assert.deepEqual([del.json.dryRun, del.json.copies], [true, 2])
  assert.equal((await call('DELETE', `${T}/brand-writer`, as(orgAdmin))).json.deleted, true)
  assert.equal((await call('PUT', `${A}/brand-writer`, { body: { instructions: 'Free now.' }, ...as(admin) })).status, 200)
  assert.equal((await call('GET', `${A}/brand-writer`, as(admin))).json.agent.template.locked, false)
  assert.equal((await call('POST', `${A}/brand-writer/update-from-template`, { body: {}, ...as(admin) })).json.error.code, 'ai_agent_template_not_found')
})

test('update from template takes role, tools, autonomy, ask-first list, budget and limits; the project\'s own changes stay unless taken', async () => {
  const body = { slug: 'fact-checker', name: 'Fact checker', role: 'viewer', tools: { toolsets: ['core'] }, requireApproval: ['content.publish'], budget: { limitUsd: 2, period: 'day' },
    limits: { maxRunUsd: 0.2, maxSteps: 6 }, instructions: 'Check facts.', instructionsLocked: false }
  assert.equal((await call('POST', T, { body, ...as(orgAdmin) })).status, 201)
  assert.equal((await call('POST', `${A}/from-template`, { body: { template: 'fact-checker' }, ...as(admin) })).status, 201)
  // The project lowers the budget (its override).
  assert.equal((await call('PUT', `${A}/fact-checker`, { body: { budget: { limitUsd: 1, period: 'day' } }, ...as(admin) })).status, 200)
  // The organization changes role, tools, autonomy, the ask-first list, the budget, a limit and the (unlocked) instructions.
  const up = await call('PUT', `${T}/fact-checker`, { body: { role: 'contributor', tools: { toolsets: ['core', 'releases'], deny: ['publish'] }, autonomy: 'suggest', requireApproval: ['content.publish', 'media'],
    budget: { limitUsd: 3, period: 'week' }, limits: { maxSteps: 8 }, instructions: 'Check facts and sources.' }, ...as(orgAdmin) })
  assert.equal(up.status, 200, up.text)
  const dry = await call('POST', `${A}/fact-checker/update-from-template`, { body: { dryRun: true }, ...as(admin) })
  assert.equal(dry.status, 200, dry.text)
  const plan = Object.fromEntries(dry.json.changes.map((x: any) => [x.field, `${x.action}:${x.why}`]))
  assert.deepEqual(plan, { role: 'take:template_changed', tools: 'take:template_changed', autonomy: 'take:template_changed', requireApproval: 'take:template_changed',
    budget: 'keep:project_override', limits: 'take:template_changed', instructions: 'take:template_changed' })
  assert.equal(dry.json.agent.role, 'contributor', 'the dry run shows the agent as it would be')
  assert.equal((await call('GET', `${A}/fact-checker`, as(admin))).json.agent.role, 'viewer', 'a dry run changes nothing')
  assert.equal((await call('POST', `${A}/fact-checker/update-from-template`, { body: { take: ['nope'] }, ...as(admin) })).status, 400)
  const done = await call('POST', `${A}/fact-checker/update-from-template`, { body: {}, ...as(admin) })
  assert.equal(done.status, 200, done.text)
  const a = done.json.agent
  assert.deepEqual([a.role, a.tools, a.autonomy, a.requireApproval, a.budget, a.limits.maxSteps, a.limits.maxRunUsd, a.instructions, a.template.version],
    ['contributor', { toolsets: ['core', 'releases'], deny: ['publish'] }, 'suggest', ['content.publish', 'media'], { limitUsd: 1, period: 'day' }, 8, 0.2, 'Check facts and sources.', 2])
  assert.equal(a.template.base, undefined, 'what it last took stays internal')
  // The kept budget stays an override at the next version; take names it to follow the template after all.
  assert.equal((await call('PUT', `${T}/fact-checker`, { body: { description: 'Checks facts' }, ...as(orgAdmin) })).status, 200)
  const next = await call('POST', `${A}/fact-checker/update-from-template`, { body: { dryRun: true }, ...as(admin) })
  assert.deepEqual(next.json.kept, ['budget'])
  const taken = await call('POST', `${A}/fact-checker/update-from-template`, { body: { take: ['budget'] }, ...as(admin) })
  assert.equal(taken.status, 200, taken.text)
  assert.deepEqual([taken.json.agent.budget, taken.json.agent.description], [{ limitUsd: 3, period: 'week' }, 'Checks facts'])
  // Only project admins update, never an agent's own credential.
  assert.equal((await call('POST', `${A}/fact-checker/update-from-template`, { body: { dryRun: true }, ...as(editor) })).status, 403)
  const acts = app.activity.store.latest({ projectId: pid } as never, 50).filter((e: any) => e.action === 'ai.agent_updated' && e.details?.template === 'fact-checker')
  assert.ok(acts.length >= 2, 'the updates are in the activity log')
})

test('the agent path (call_api reads; copying is Studio only); the module off hides templates', async () => {
  const tok = await h.token(['admin'])
  const mcp = async (name: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=core', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
  assert.equal((await call('POST', T, { body: { ...TEMPLATE, slug: 'seo', name: 'SEO', instructionsLocked: false } })).status, 201)
  const listed = await mcp('call_api', { method: 'GET', path: `/v1/projects/${pid}/ai/agent-templates` })
  assert.ok(!listed.isError, JSON.stringify(listed))
  assert.match(JSON.stringify(listed), /"seo"/)
  // TES-856: copying a template into an agent is Studio only, a dry run too; the refusal names the Studio screen.
  const copied = await mcp('call_api', { method: 'POST', path: `/v1/projects/${pid}/ai/agents/from-template`, body: { template: 'seo', dryRun: true } })
  assert.equal(copied.isError, true, JSON.stringify(copied))
  assert.equal(copied.structuredContent.error.code, 'studio_only')
  assert.match(copied.structuredContent.error.details.url, /\/settings\/ai\/agents$/)
  assert.equal((await call('POST', `${A}/from-template`, { body: { template: 'seo', dryRun: true }, ...as(admin) })).status, 200, 'a person copies it')
  // The module off: templates and the copy route are refused.
  app.admin.updateProject(pid, { settings: { modules: { agents: false } } } as never)
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/agent-templates`, as(admin))).json.error.code, 'module_disabled')
  assert.equal((await call('POST', `${A}/from-template`, { body: { template: 'seo' }, ...as(admin) })).json.error.code, 'module_disabled')
  app.admin.updateProject(pid, { settings: { modules: { agents: true } } } as never)
})
