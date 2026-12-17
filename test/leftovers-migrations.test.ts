// Two data fixes of the 0.204 leftovers, run as the migration runner runs them (as written on SQLite, untranslated on
// Postgres), on rows a server of an earlier release left:
//   - 096_removed_agent_tools (TES-856): stored agent policies, AI agents' tool lists and trust, and the organizations'
//     agent templates stop naming the MCP tools removed in 0.204 and the dead entry writes:admin.tokens (writes:admin.members
//     still holds update_profile on someone else); the old "Ask me before admin changes" of an OAuth grant and the old admin preset become the
//     preset as it is now. Rows without such a name keep their text byte for byte.
//   - 097_old_editor_tokens (TES-561): a project token stored with an earlier editor role's explicit list becomes the
//     editor role, so it shares previews and starts AI agents of the editor role; other lists stay custom.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, migrationSql } from './engines.ts'
import { agents } from '../src/agent/index.ts'
import { getAgent } from '../src/ai/agents.ts'
import { beyond } from '../src/ai/custom-agents.ts'
import { resolveAccess, tokenRolePermissions } from '../src/auth/permissions.ts'
import { POLICY_PRESETS } from '../src/mcp/policy.ts'
import { setInstanceModules } from '../src/modules.ts'
import type { ApiToken } from '../src/store/types.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())

const db = app.admin.db as unknown as { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): any }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
/** The file as the runner runs it; the stores' caches are dropped after (the runner runs before they exist). */
function migrate(file: string) {
  const sql = migrationSql(ENGINE, file)
  if (ENGINE === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
  app.admin.forgetTokenRow(pid)
}
const col = (table: string, column: string, id: string): string | null => (db.prepare(`SELECT ${column} AS v FROM ${table} WHERE id = ?`).get(id) as { v: string | null }).v
const setCol = (table: string, column: string, id: string, v: unknown) => db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(v === null ? null : JSON.stringify(v), id)
const policyOf = (table: string, id: string, column = 'agent_policy') => { const v = col(table, column, id); return v === null ? null : JSON.parse(v).requireApproval as string[] }
const NOW_ADMIN = POLICY_PRESETS.admin.policy.requireApproval

test(`096_removed_agent_tools: policies, agent tool lists and templates drop the removed tools (${ENGINE})`, async () => {
  const owner = app.admin.userByEmail('owner@sec.test')!
  const tok = (label: string) => app.admin.createToken({ projectId: pid, label, permissions: ['content:read'], createdBy: owner.id }).token.id
  const mixed = tok('mixed'), oauthOld = tok('oauth old'), adminOld = tok('admin old'), onlyGone = tok('only gone'), clean = tok('clean')
  setCol('api_tokens', 'agent_policy', mixed, { requireApproval: ['content.publish', 'create_token', 'writes:admin.tokens', 'publish', 'writes:admin.members'] })
  setCol('api_tokens', 'agent_policy', oauthOld, { requireApproval: ['writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations'] })
  setCol('api_tokens', 'agent_policy', adminOld, { requireApproval: ['ops.copy', 'writes:organizations', 'writes:admin', 'writes:instance'] })
  setCol('api_tokens', 'agent_policy', onlyGone, { requireApproval: ['revoke_token', 'writes:admin.tokens'] })
  setCol('api_tokens', 'agent_policy', clean, { requireApproval: ['content.publish', 'writes:admin'] })
  const cleanText = col('api_tokens', 'agent_policy', clean)
  // A personal token (an OAuth connection's) and an organization token.
  const personal = agents(app).credentials.createPersonal({ userId: owner.id, kind: 'oauth', label: 'Claude (OAuth)', scope: 'organizations', organizations: [{ organizationId: app.admin.project(pid)!.organizationId! }] }).token.id
  setCol('personal_tokens', 'agent_policy', personal, { requireApproval: ['writes:admin.members', 'writes:admin.tokens', 'writes:instance', 'writes:organizations'] })
  const org = app.identity.orgs.createToken({ organizationId: app.admin.project(pid)!.organizationId!, label: 'CI', role: 'administrator', createdBy: null, agentPolicy: { requireApproval: ['writes', 'invite_members'] } }).token.id
  // An AI agent and an organization's agent template.
  const made = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: false, role: 'contributor', autonomy: 'approve', name: 'Old lists', slug: 'old-lists', tools: { toolsets: ['core'] } } })
  assert.equal(made.status, 201, made.text)
  const agentId = made.json.agent.id as string
  setCol('ai_agents', 'require_approval', agentId, ['publish', 'upsert_ai_agent'])
  setCol('ai_agents', 'tools', agentId, { toolsets: ['core'], allow: ['get_firewall', 'list_tasks'], deny: ['delete_dataset'] })
  setCol('ai_agents', 'trust', agentId, { create_token: 'silent', publish: 'notify' })
  const lone = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: false, role: 'contributor', autonomy: 'approve', name: 'Lone trust', slug: 'lone-trust', tools: { toolsets: ['core'] } } })
  assert.equal(lone.status, 201, lone.text)
  setCol('ai_agents', 'trust', lone.json.agent.id, { start_update: 'silent' })
  const untouchedTools = col('ai_agents', 'tools', lone.json.agent.id)
  const now = new Date().toISOString()
  db.prepare('INSERT INTO ai_agent_templates (id, organization_id, slug, name, description, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('agt_leftovers0000000001', app.admin.project(pid)!.organizationId!, 'old-template', 'Old template', '', JSON.stringify({ icon: null, role: 'contributor', tools: { toolsets: ['core'], deny: ['purge_deleted_document', 'publish'] }, autonomy: 'approve', requireApproval: ['delete_ai_goal'], budget: null, limits: {}, instructions: '' }), now, now)

  migrate('096_removed_agent_tools.sql')

  assert.deepEqual(policyOf('api_tokens', mixed), ['content.publish', 'publish', 'writes:admin.members'], 'the order of the rest is kept')
  assert.deepEqual(policyOf('api_tokens', oauthOld), NOW_ADMIN, 'the old OAuth "Ask me before admin changes" is the preset as it is now')
  assert.deepEqual(policyOf('api_tokens', adminOld), NOW_ADMIN, 'the old admin preset (with ops.copy) is the preset as it is now')
  assert.equal(col('api_tokens', 'agent_policy', onlyGone), null, 'a policy left empty is none')
  assert.equal(col('api_tokens', 'agent_policy', clean), cleanText, 'a policy without removed names keeps its text byte for byte')
  assert.deepEqual(policyOf('personal_tokens', personal), NOW_ADMIN)
  assert.deepEqual(policyOf('organization_tokens', org), ['writes'])
  const a = getAgent(app, pid, 'old-lists')
  assert.deepEqual(a.requireApproval, ['publish'])
  assert.deepEqual(a.tools, { toolsets: ['core'], allow: ['list_tasks'], deny: [] })
  assert.deepEqual(a.trust, { publish: 'notify' })
  assert.equal(col('ai_agents', 'trust', lone.json.agent.id), null, 'trust left empty is none')
  assert.equal(col('ai_agents', 'tools', lone.json.agent.id), untouchedTools)
  const tpl = JSON.parse(col('ai_agent_templates', 'data', 'agt_leftovers0000000001')!)
  assert.deepEqual(tpl.requireApproval, [])
  assert.deepEqual(tpl.tools, { toolsets: ['core'], deny: ['publish'] })
  // The Studio reads them through the API as they are now.
  const tokens = await call('GET', `/v1/projects/${pid}/tokens`)
  assert.equal(tokens.status, 200, tokens.text)
  const listed = tokens.json.tokens.find((t: { id: string }) => t.id === mixed)
  assert.deepEqual(listed.agentPolicy?.requireApproval, ["content.publish", "publish", "writes:admin.members"], "the Studio lists what is left")
  // A second run changes nothing (no row holds a removed name any more).
  const before = col('api_tokens', 'agent_policy', mixed)
  migrate('096_removed_agent_tools.sql')
  assert.equal(col('api_tokens', 'agent_policy', mixed), before)
})

test(`097_old_editor_tokens: an earlier editor list becomes the editor role; the token then shares previews and starts editor agents (${ENGINE})`, async () => {
  setInstanceModules(app, { preview_links: true, agents: true })
  const owner = app.admin.userByEmail('owner@sec.test')!
  const E1 = ['content:read', 'content:write', 'content:publish', 'assets:write']
  const E3 = [...E1, 'automations:read', 'automations:run', 'discussions:read', 'discussions:write']
  const make = (label: string, permissions: string[]) => app.admin.createToken({ projectId: pid, label, permissions: permissions as never, createdBy: owner.id })
  const old4 = make('old editor (0.17)', E1), old8 = make('old editor (0.89)', E3), custom = make('custom', ['content:read', 'content:publish']), reordered = make('reordered', [...E1].reverse())
  for (const t of [old4, old8, custom, reordered]) assert.equal(t.token.role, null, `${t.token.label} is stored as a custom list`)
  const access = (id: string) => resolveAccess({ kind: 'token', token: app.admin.tokens(pid).find((t) => t.id === id)! }, pid, () => undefined)
  const editorAgent = resolveAccess({ kind: 'token', token: { id: 'tok_x', projectId: pid, label: 'x', prefix: '', role: 'editor', permissions: tokenRolePermissions('editor'), datasets: null, createdBy: null, createdAt: '', lastUsedAt: null, types: { read: ['*'], write: null } } as unknown as ApiToken }, pid, () => undefined)
  // The bug: such a token may not start an editor agent (it lacks preview:share, among others).
  assert.ok(beyond(app, pid, editorAgent, access(old8.token.id)).some((x) => x.startsWith('preview:share')))

  migrate('097_old_editor_tokens.sql')

  for (const t of [old4, old8, reordered]) {
    const now = app.admin.tokens(pid).find((x) => x.id === t.token.id)!
    assert.equal(now.role, 'editor', `${t.token.label} is the editor role`)
    assert.deepEqual(beyond(app, pid, editorAgent, access(t.token.id)), [], `${t.token.label} may start an agent of the editor role`)
  }
  assert.equal(app.admin.tokens(pid).find((x) => x.id === custom.token.id)!.role, null, 'another list stays custom')
  // It shares a preview link now.
  const deploy = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(deploy.status, 200, deploy.text)
  const doc = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.shared-post', _type: 'post', title: 'Shared' } }] } })
  assert.equal(doc.status, 200, doc.text)
  const link = await call('POST', `/v1/projects/${pid}/preview-links`, { token: old4.secret, body: { document: 'shared-post', label: 'Reviewer' } })
  assert.equal(link.status, 201, link.text)
  const refused = await call('POST', `/v1/projects/${pid}/preview-links`, { token: custom.secret, body: { document: 'shared-post', label: 'Reviewer' } })
  assert.equal(refused.status, 403, 'a custom list without preview:share is still refused')
})
