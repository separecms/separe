// TES-517: the simplified agent surface. The core tool set, the manuals that moved out of tool descriptions, one
// settings model with a scope, scoped tools without a project argument, and the tools and routes that are gone.
import test from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { AGENT_CORE_EXTRA, CORE_LIST_BUDGET, CORE_TOOL_MAX, CORE_TOOLS, PAGE_CORE_TOOLS, catalogFor } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

const h = await securityHarness({}, { rich: true }) // 0.121 (DEAD-6): every bundled plugin and a page tree and Notion-style type
test.after(() => h.cleanup())
const pid = h.pid

let id = 0
const rpc = async (token: string, method: string, params?: unknown, toolsets = 'all') =>
  (await h.call('POST', `/mcp?toolsets=${toolsets}`, { token, body: { jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) } })).json
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.error) return { ok: false, data: r.error.data ?? r.error, unknown: r.error.code === -32602 }
  const text = r.result.content[0].text
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: !r.result.isError, data: r.result.isError ? data.error : data, unknown: false }
}
/**
 * TES-856: an approval-tier call (modules and plugins) waits for a person; the owner approves it in the Studio (Tasks of
 * the project, or the Approvals of the organization or the server) and the call runs. Returns the call's result; for the
 * organization and the server, whose module lists are longer than an approval keeps, the section as get_settings reads it.
 */
const approve = async (held: { data: any }, where: 'project' | 'instance' | string = 'project', section = 'modules') => {
  assert.equal(held.data?.status, 'approval_required', JSON.stringify(held.data).slice(0, 300))
  const id = held.data.approval.id as string
  if (where === 'project') {
    const r = await h.call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`call:${id}`], decision: 'approve' } })
    assert.equal(r.json.results?.[0]?.ok, true, r.text)
    return r.json.results[0].task.details.result
  }
  const base = where === 'instance' ? '/v1/instance/approvals' : `/v1/organizations/${where}/approvals`
  const r = await h.call('POST', `${base}/${id}/decide`, { body: { decision: 'approve' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.approval.status, 'approved', r.text)
  const read = await tool(pat, 'get_settings', { scope: where === 'instance' ? 'instance' : 'organization', ...(where === 'instance' ? {} : { organizationId: where }), section })
  assert.equal(read.ok, true, JSON.stringify(read.data))
  return read.data
}
const names = async (token: string, toolsets = 'all') => ((await rpc(token, 'tools/list', undefined, toolsets)).result.tools as { name: string; description: string }[])

const admin = await h.token(['admin', 'content:read', 'content:write', 'content:publish', 'schema:write'])
const reader = await h.token(['content:read'])
/** The instance admin's personal agent token (it reaches the instance and every project). */
const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops agent' } })).json.secret as string

const REMOVED = ['enable_automation', 'disable_automation', 'get_debug_capture', 'start_debug_capture', 'stop_debug_capture', 'set_debug_capture', 'replay_analytics_request', 'archive_project', 'unarchive_project',
  'add_email_suppression', 'remove_email_suppression', 'accept_translation', 'reject_translation', 'reset_structure', 'plan_document', 'get_token_policy', 'import_csv',
  'get_project_ai_settings', 'update_project_ai_settings', 'test_project_ai', 'get_embed_settings', 'update_embed_settings', 'get_ai_settings', 'update_ai_settings',
  'get_email_settings', 'update_email_settings', 'get_session_settings', 'update_session_settings', 'get_logging_settings', 'update_logging_settings',
  'update_server_backup_settings', 'set_project_backups', 'set_modules', 'get_organization_email', 'update_organization_email', 'get_instance_firewall',
  'update_instance_firewall', 'test_instance_firewall', 'list_instance_tokens', 'create_instance_token', 'revoke_instance_token', 'set_user_project_role',
  'set_user_organization_role', 'remove_user_from_project', 'remove_user_from_organization', 'list_instance_activity', 'get_organization_overview', 'get_organization_usage',
  'replace_schema', 'propose_type', 'list_schema_versions', 'move_term', 'delete_dictionary_entries', 'preview_computed_field', 'generate_query_types',
  'list_glossary_terms', 'upsert_glossary_term', 'delete_glossary_term', 'cancel_translation_job',
  'list_sites', 'get_translation_overview', 'create_translation', 'upsert_redirect', 'delete_redirects', 'import_redirects'] // 0.121 (workstream B)

test('core set: about 30 tools, the manuals are not in the descriptions, the rest is called by name', async () => {
  assert.equal(CORE_TOOLS.length, 27) // TES-708: call_tool
  const core = await names(admin, 'core')
  // 0.121 (DEAD-6, SIZE-2): measured on a rich content model (a page tree and a Notion-style type): the page tree tools join.
  assert.deepEqual(core.map((t) => t.name).sort(), [...CORE_TOOLS.filter((n) => n !== 'list_projects'), ...PAGE_CORE_TOOLS].sort(), 'a one-project credential lists every core tool but list_projects, plus the page tree tools')
  for (const n of ['mutate', 'delete_type', 'set_document_visibility', 'list_deleted_documents', 'restore_deleted_document', 'wait_for_changes', 'list_organizations']) {
    assert.ok(!core.some((t) => t.name === n), `${n} left the core set`)
  }
  for (const n of ['upsert_type', 'update_settings']) assert.ok(core.find((t) => t.name === n)!.description.length < 1000, `${n} is short`)
  // TES-551 (M3): the structural rule. The list stays under its budget and no single core tool takes more than its
  // share; a new core tool fits, or a rarely used one moves to its toolset (releases, media and reviews did).
  const size = JSON.stringify(core).length
  assert.ok(size < CORE_LIST_BUDGET, `the core tools/list stays under ${CORE_LIST_BUDGET} characters (${size})`)
  // Room for new core tools, counted without the page tree tools (they join only on such content models).
  const bare = JSON.stringify(core.filter((t) => !PAGE_CORE_TOOLS.includes(t.name))).length
  // TES-561: 7,450 since the previewLinks section joined the section lists of get_settings and update_settings;
  // TES-765: 7,400 since the searchEngines section joined them; TES-777: 7,300 since ai.personas joined them (three scopes);
  // TES-763: 7,000 since search_documents took passages and the knowledge section joined the section lists.
  assert.ok(CORE_LIST_BUDGET - bare > 7_000, `room for new core tools (${CORE_LIST_BUDGET - bare} characters left without the page tree tools)`)
  for (const t of core) assert.ok(JSON.stringify(t).length <= CORE_TOOL_MAX, `${t.name} is at most ${CORE_TOOL_MAX} characters (${JSON.stringify(t).length})`)
  for (const n of ['list_releases', 'create_release', 'add_to_release', 'get_asset', 'update_assets', 'decide_task']) assert.ok(!core.some((t) => t.name === n), `${n} moved to its toolset`)
  // They are one toolset away, and stay in the assistant's and custom agents' own core sets (decide_task is never theirs).
  const releases = await names(admin, 'core,releases')
  for (const n of ['list_releases', 'create_release', 'add_to_release', 'get_release']) assert.ok(releases.some((t) => t.name === n), n)
  assert.ok((await names(admin, 'core,media')).some((t) => t.name === 'get_asset'))
  assert.ok((await names(admin, 'core,collaboration')).some((t) => t.name === 'decide_task'))
  assert.deepEqual(AGENT_CORE_EXTRA.filter((n) => CORE_TOOLS.includes(n)), [])
  // Still callable by name without loading its tool set.
  const live = await tool(admin, 'list_deleted_documents')
  assert.equal(live.ok, true, JSON.stringify(live.data))
})

test('removed tools are gone from every catalog', async () => {
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const all = new Set([...catalogFor(h.app, h.app.project(pid), resolveAccess({ kind: 'user', user: owner }, pid, () => undefined)).map((t) => t.name), ...(await names(pat)).map((t) => t.name)])
  for (const n of [...REMOVED, 'check_updates', 'get_instance_database', 'list_file_moves', 'export_activity', 'set_dataset_frozen', 'list_server_backups', 'get_server_restore_status', 'get_backups_overview', 'list_backup_history', 'get_backup_usage']) assert.ok(!all.has(n), n)
  assert.equal((await tool(admin, 'reset_structure', { confirm: true })).unknown, true)
})

test('get_schema { format: "guide" } is the type definition manual', async () => {
  const guide = await tool(reader, 'get_schema', { format: 'guide' })
  assert.equal(guide.ok, true)
  for (const re of [/Field types: /, /Taxonomies/, /Notion-style pages/, /Reusable groups/, /Example: \{"name":"post"/]) assert.match(guide.data, re)
})

test('settings: one model with a scope; about returns the manual; unknown sections name the scope that has them', async () => {
  const about = await tool(admin, 'get_settings', { about: true })
  assert.equal(about.ok, true, JSON.stringify(about.data))
  assert.equal(about.data.scope, 'project')
  for (const s of ['project', 'sites', 'i18n', 'redirects', 'history', 'map', 'modules', 'activity', 'embeds', 'ai']) assert.ok(about.data.sections[s]?.about, s)
  assert.equal(about.data.sections.locales, undefined, 'the locales section is gone')
  assert.equal(about.data.sections.i18n.dryRun, true)
  const one = await tool(admin, 'get_settings', { section: 'i18n', about: true })
  assert.deepEqual(Object.keys(one.data.sections), ['i18n'])
  const gone = await tool(admin, 'update_settings', { section: 'locales', value: { locales: [] } })
  assert.deepEqual([gone.ok, gone.data.code], [false, 'unknown_section'])
  const elsewhere = await tool(admin, 'get_settings', { section: 'sessions' })
  assert.equal(elsewhere.data.code, 'unknown_section')
  assert.match(elsewhere.data.hint, /"sessions" exists in scope instance/)
  // The modules section is the project's switches (TES-677: PATCH …/modules, the answer of every level). TES-856: an
  // agent's change waits for a person's approval and runs once approved.
  const mods = await approve(await tool(admin, 'update_settings', { section: 'modules', value: { forms: false } }))
  assert.deepEqual(mods.stored, { forms: false })
  assert.deepEqual(mods.modules.find((m: any) => m.name === 'forms'), { name: 'forms', enabled: false, source: 'project' })
  assert.deepEqual((await approve(await tool(admin, 'update_settings', { section: 'modules', value: { forms: null } }))).stored, {})
})

test('scope instance: an instance admin\'s agent needs no project argument; sessions are Studio only; modules wait for approval; denied to project tokens', async () => {
  // A second project, so the credential reaches several and project tools need "project".
  const second = await h.call('POST', '/v1/projects', { body: { name: 'Second' } })
  assert.equal(second.status, 201, second.text)
  const listed = (await rpc(pat, 'tools/list')).result.tools as { name: string; inputSchema: { required?: string[] } }[]
  assert.ok(listed.find((t) => t.name === 'query')!.inputSchema.required!.includes('project'), 'project tools need "project"')
  assert.ok(!(listed.find((t) => t.name === 'get_settings')!.inputSchema.required ?? []).includes('project'), 'a scoped tool does not')
  const projectTool = await tool(pat, 'get_settings', { section: 'project' })
  assert.equal(projectTool.data.code, 'project_required')
  const sessions = await tool(pat, 'get_settings', { scope: 'instance', section: 'sessions' })
  assert.equal(sessions.ok, true, JSON.stringify(sessions.data))
  assert.equal(sessions.data.settings.idleMinutes, 720)
  const all = await tool(pat, 'get_settings', { scope: 'instance' })
  for (const s of ['email', 'sessions', 'logging', 'modules', 'embeds']) assert.ok(all.data[s] && !all.data[s].error, s)
  // TES-856: the sessions section is Studio only; an agent hears studio_only with the Studio address, dry run or not.
  for (const extra of [{}, { dryRun: true }, { confirm: true }]) {
    const refused = await tool(pat, 'update_settings', { scope: 'instance', section: 'sessions', value: { idleMinutes: 60 }, ...extra })
    assert.deepEqual([refused.ok, refused.data.code], [false, 'studio_only'], JSON.stringify(refused.data))
    assert.match(refused.data.details.url, /\/admin\/instance\/sign-in$/)
  }
  assert.equal((await tool(pat, 'get_settings', { scope: 'instance', section: 'sessions' })).data.settings.idleMinutes, 720, 'nothing changed')
  // A person in the Studio changes it.
  assert.equal((await h.call('PATCH', '/v1/instance/sessions', { body: { idleMinutes: 60 } })).json.settings.idleMinutes, 60)
  await h.call('DELETE', '/v1/instance/sessions')
  // Instance modules: merge changes the named modules, replace sets the complete list. Each change waits for approval.
  const on = await approve(await tool(pat, 'update_settings', { scope: 'instance', section: 'modules', value: { analytics: true } }), 'instance')
  assert.equal(on.modules.find((m: any) => m.name === 'analytics').enabled, true, JSON.stringify(on).slice(0, 300))
  const off = await approve(await tool(pat, 'update_settings', { scope: 'instance', section: 'modules', value: { analytics: false } }), 'instance')
  assert.equal(off.modules.find((m: any) => m.name === 'analytics').enabled, false)
  assert.equal(off.modules.find((m: any) => m.name === 'forms').enabled, true, 'modules it did not name keep their state')
  assert.deepEqual(off.stored, { analytics: false }, 'one stored shape: { "<module>": true | false }')
  const replaced = await approve(await tool(pat, 'update_settings', { scope: 'instance', section: 'modules', value: { calendar: true }, mode: 'replace' }), 'instance')
  assert.deepEqual(replaced.stored, { calendar: true }, 'replace stores exactly the given map')
  assert.equal((await approve(await tool(pat, 'update_settings', { scope: 'instance', section: 'modules', value: { calendar: null } }), 'instance')).stored.calendar, undefined)
  // TES-517 (B12): the organization takes the same value for modules and for plugins, and only turns names off.
  const oid = h.app.identity.orgs.ofProject(pid)!
  const orgMods = await approve(await tool(pat, 'update_settings', { scope: 'organization', organizationId: oid, section: 'modules', value: { forms: false } }), oid)
  assert.deepEqual(orgMods.stored, { forms: false }, JSON.stringify(orgMods).slice(0, 300))
  assert.equal(orgMods.modules.find((m: any) => m.name === 'forms').source, 'organization')
  const orgPlugins = await approve(await tool(pat, 'update_settings', { scope: 'organization', organizationId: oid, section: 'plugins', value: { seo: false } }), oid, 'plugins')
  assert.deepEqual(orgPlugins.stored, { seo: false }, JSON.stringify(orgPlugins).slice(0, 300))
  assert.deepEqual((await tool(pat, 'get_settings', { scope: 'organization', organizationId: oid, section: 'plugins' })).data.stored, { seo: false })
  await approve(await tool(pat, 'update_settings', { scope: 'organization', organizationId: oid, section: 'modules', value: { forms: null } }), oid)
  await approve(await tool(pat, 'update_settings', { scope: 'organization', organizationId: oid, section: 'plugins', value: { seo: null } }), oid, 'plugins')
  assert.deepEqual(h.app.identity.orgs.get(oid)!.settings.plugins, undefined)
  // The same call in a project still works when the project is named.
  assert.equal((await tool(pat, 'get_settings', { project: pid, scope: 'instance', section: 'sessions' })).ok, true)
  // Denials: a project admin token and a reader.
  for (const [tok, name, args, code] of [[admin, 'get_settings', {}, 'forbidden'], [admin, 'update_settings', { value: { idleMinutes: 5 }, confirm: true }, 'studio_only'], [reader, 'get_settings', {}, 'forbidden']] as const) {
    const r = await tool(tok, name, { scope: 'instance', section: 'sessions', ...args })
    assert.deepEqual([r.ok, r.data.code], [false, code], `${name}: ${JSON.stringify(r.data)}`) // TES-856: the sessions section is Studio only for every agent
  }
  const orgScope = await tool(admin, 'get_settings', { scope: 'organization', section: 'email' })
  assert.equal(orgScope.ok, false, 'a project token does not act in its organization')
})

test('one tool with a flag: archive, structure reset with confirm, tokens by id', async () => {
  const noConfirm = await tool(admin, 'set_project_archived', { archived: true })
  assert.equal(noConfirm.data.code, 'confirmation_required')
  assert.equal((await tool(admin, 'set_project_archived', { archived: true, dryRun: true })).ok, true)
  assert.equal((await tool(admin, 'set_project_archived', { archived: true, confirm: true })).ok, true)
  assert.equal((await tool(admin, 'create_document', { type: 'x', attributes: {} })).data.code, 'project_archived')
  assert.equal((await tool(admin, 'set_project_archived', { archived: false })).ok, true, 'unarchiving works on the archived project and needs no confirm')
  assert.equal((await tool(reader, 'set_project_archived', { archived: true, confirm: true })).data.code, 'forbidden')

  assert.equal((await h.call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  assert.equal((await tool(admin, 'update_structure', { reset: true })).data.code, 'confirmation_required')
  assert.equal((await tool(admin, 'update_structure', { reset: true, repair: true, dryRun: true })).ok, true)

  const list = await tool(admin, 'list_tokens')
  assert.ok(list.data.tokens.length >= 2 && list.data.total >= 2 && list.data.page === 1, 'a page with a total')
  const one = await tool(admin, 'list_tokens', { id: list.data.tokens[0].id })
  assert.equal(one.ok, true, JSON.stringify(one.data))
  assert.ok(JSON.stringify(one.data).includes(list.data.tokens[0].id))
  assert.equal((await tool(admin, 'list_tokens', { scope: 'instance' })).data.code, 'forbidden')
  assert.equal((await tool(pat, 'list_tokens', { scope: 'instance' })).ok, true)
})

test('removed routes answer 404; the PATCH settings routes merge', async () => {
  for (const [m, p] of [['GET', '/v1/audit'], ['GET', `/v1/projects/${pid}/audit`], ['GET', `/p/${pid}/v1/agent/activity`], ['PUT', `/v1/projects/${pid}/locales`],
    ['POST', `/v1/projects/${pid}/i18n/dictionary/missing`], ['POST', `/v1/projects/${pid}/tasks/call:x/decide`], ['POST', `/v1/projects/${pid}/automations/x/dry-run`],
    ['DELETE', `/v1/projects/${pid}/redirects/production/rdr_x`], ['PUT', '/v1/instance/sessions'], ['PUT', '/v1/instance/email'], ['PUT', '/v1/instance/ai'], ['PUT', `/v1/projects/${pid}/ai`]] as const) {
    const r = await h.call(m, p, m === 'GET' ? {} : { body: {} })
    assert.equal(r.status, 404, `${m} ${p}: ${r.text.slice(0, 120)}`)
  }
  const s = await h.call('PATCH', '/v1/instance/sessions', { body: { rememberDays: 10 } })
  assert.deepEqual([s.status, s.json.settings.rememberDays, s.json.settings.idleMinutes], [200, 10, 720], 'a key left out keeps its value')
  assert.equal((await h.call('PATCH', '/v1/instance/sessions', { token: admin, body: { rememberDays: 5 } })).status, 403, 'a project token is no instance principal')
  await h.call('DELETE', '/v1/instance/sessions')
  // One decide route: a list of ids, one result each, with the status the single request had.
  const d = await h.call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: ['call:nope'], decision: 'approve' } })
  assert.deepEqual([d.status, d.json.results.length, d.json.results[0].ok, typeof d.json.results[0].error.status], [200, 1, false, 'number'])
})
