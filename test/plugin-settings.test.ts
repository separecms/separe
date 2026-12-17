// 2026-11-17: plugin settings screens. The manifest `settings` declaration (validation, generated defaults), the
// instance and project page routes (partial saves, null resets, config locks, secrets never returned, per-site values,
// active-only), the permission denials (project admins and tokens on instance pages, editors on project pages), the MCP
// tools, and every bundled plugin declaring its settings.
// TES-517 (C12): every option has one home. Instance pages hold only `instanceOnlyOptions` (keys,
// providers, server limits); every other option is set per project, with the separe.config entry as the server's
// default. (C1) A project page with `tool` is edited in that Studio tool.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { checkSettings, settingsPagesOf, mergeSiteEntries } from '../src/plugins/settings.ts'
import { checkManifest } from '../src/plugins/manifest.ts'
import { agents } from '../src/agent/index.ts'
import type { FieldDef } from '../src/schema/types.ts'

const OPTIONS = [
  { name: 'speed', type: 'number', title: 'Speed', initialValue: 200, validation: { min: 50, max: 1000 } },
  { name: 'label', type: 'string', title: 'Label' },
  { name: 'apiKey', type: 'string', title: 'API key', options: { secret: true } },
  { name: 'projectToken', type: 'string', title: 'Project token', options: { secret: true } },
  { name: 'limit', type: 'number', title: 'Limit', initialValue: 5, validation: { min: 1, max: 100 } },
  { name: 'locked', type: 'number', title: 'Set in code', initialValue: 1 },
  { name: 'tagline', type: 'string', title: 'Tagline', perSite: true },
  { name: 'logo', type: 'image', title: 'Logo' },
  { name: 'accent', type: 'string', title: 'Accent' },
] as FieldDef[]
const ONLY = ['apiKey', 'limit', 'locked']

const SETTINGS = [
  { id: 'general', title: 'General', scope: 'instance', icon: 'Gauge', sections: [{ title: 'Access', fields: ['apiKey', 'locked'] }] },
  { id: 'limits', title: 'Limits', scope: 'instance', description: 'For the whole server.', fields: ['limit'], order: 5 },
  { id: 'general', title: 'General', scope: 'project', sections: [{ title: 'Reading', fields: ['speed', 'label'] }, { title: 'Access', description: 'Your own token.', fields: ['projectToken'] }] },
  { id: 'brand', title: 'Brand', scope: 'project', fields: ['tagline', 'logo'], preview: true, empty: { fields: ['tagline', 'logo'], title: 'No brand yet' } },
  { id: 'look', title: 'Look', scope: 'project', tool: 'probe-tool#look', fields: ['accent'] },
  { id: 'preview', title: 'Preview', scope: 'project', component: 'probe-preview' },
]

const manifest = {
  manifestVersion: 1, name: 'probe-settings', version: '1.0.0', title: 'Probe settings', description: 'Exercises settings screens.', icon: 'Radar',
  compatibility: { separe: '>=0.1.0 <99.0.0', pluginApi: 2 }, extensionPoints: ['options'], instanceOnlyOptions: ONLY, settings: SETTINGS,
}
// 2026-11-17: the live preview of a settings page: the probe answers what it was given as an "image" (text in a PNG's clothes).
const probe = definePlugin({
  name: 'probe-settings', version: '1.0.0', manifest, options: OPTIONS,
  settingsPreview: ({ scope, page, options, ctx }: any) => {
    if (options.label === 'svg') return { contentType: 'image/svg+xml', body: new TextEncoder().encode('<svg/>') }
    if (options.label === 'boom') throw new Error('kaput')
    return { contentType: 'image/png', body: new TextEncoder().encode(JSON.stringify({ scope, page, options, project: ctx?.project?.id ?? null })) }
  },
} as never)
// A plugin with options and no settings declaration gets generated pages (no instance-only options: project pages only).
const plain = definePlugin({ name: 'plain-settings', version: '1.0.0', options: [{ name: 'flag', type: 'boolean', title: 'Flag' }, { name: 'pic', type: 'image', title: 'Picture' }] } as never)
const none = definePlugin({ name: 'no-settings', version: '1.0.0' } as never)

// The config entry: `locked` (instance-only) is fixed in code; `speed` is every project's default.
const h = await securityHarness({}, { plugins: [{ use: probe, options: { locked: 7, speed: 300 } }, plain, none] })
const { app, call, pid } = h
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
after(() => h.cleanup())

let rpcId = 0
const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.error) return { ok: false, data: r.error }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
/**
 * TES-856: the owner approves a held call (a project's call in Tasks, one held outside projects in the server's
 * Approvals); the result of the call that then ran, from the store (Tasks redacts error codes).
 */
async function approve(approval: { id: string; scope: string; project?: string }): Promise<any> {
  const d = approval.scope === 'project'
    ? await call('POST', `/v1/projects/${approval.project}/tasks/decide`, { body: { ids: [`call:${approval.id}`], decision: 'approve' } })
    : await call('POST', `/v1/instance/approvals/${approval.id}/decide`, { body: { decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  const r = agents(app).credentials.approval(approval.id)!
  assert.equal(r.status, 'approved', JSON.stringify(r.result))
  return r.result
}

// ------------------------------------------------------------------------------------------------ declaration

test('settings declarations are validated against the options schema', () => {
  assert.deepEqual(checkSettings(SETTINGS, OPTIONS, ONLY).errors, [])
  const errs = (s: unknown, only: string[] = ONLY) => checkSettings(s, OPTIONS, only).errors.join(' | ')
  assert.match(errs('nope'), /settings must be a list of pages/)
  assert.match(errs([{ id: 'Bad Id', title: 'X', scope: 'project', fields: ['speed'] }]), /id must match/)
  assert.match(errs([{ id: 'a', scope: 'project', fields: ['speed'] }]), /title is required/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'site', fields: ['speed'] }]), /scope must be "project"/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['nope'] }]), /"nope" is not an option/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['limit'] }]), /instanceOnlyOptions, so it belongs on an instance page/)
  // C12: an instance page lists only instance-only options; a mirrored "Defaults" page is refused.
  assert.match(errs([{ id: 'defaults', title: 'Defaults', scope: 'instance', fields: ['speed'] }]), /"speed" is set per project .*separe\.config/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'instance', fields: ['logo'] }], [...ONLY, 'logo']), /holds an image or file/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'instance', fields: ['limit'], preview: true }]), /preview is for project pages/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'instance', component: 'x' }]), /component pages are project pages/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'], component: 'x' }]), /exactly one of fields, sections or component/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['speed', 'speed'] }]), /listed twice/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'] }, { id: 'a', title: 'B', scope: 'project', fields: ['label'] }]), /two project pages have this id/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['sites'] }]), /"sites" is generated/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', icon: 'not an icon!', fields: ['speed'] }]), /icon must be a lucide icon name/)
  // C1: a tool page names a tool of the plugin, on a project page, without a preview.
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['accent'], tool: 'Not A Tool' }]), /tool must name a Studio tool/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'instance', fields: ['limit'], tool: 'probe-tool' }]), /tool is for project pages/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['accent'], tool: 'probe-tool', preview: true }]), /a tool page has no component or preview/)
  assert.match(checkSettings([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'] }], OPTIONS).warnings.join(), /are on no settings page/)
  // Without the options schema (a manifest without options) names are not checked.
  assert.deepEqual(checkSettings([{ id: 'a', title: 'A', scope: 'project', fields: ['anything'] }], null).errors, [])
  // In a manifest: errors refuse it, a definition with options checks the names.
  assert.match(checkManifest({ ...manifest, settings: [{ id: 'a', title: 'A', scope: 'project', fields: ['nope'] }] }, { name: 'probe-settings', version: '1.0.0', options: OPTIONS }).errors.join(), /"nope" is not an option/)
  assert.deepEqual(checkManifest(manifest, { name: 'probe-settings', version: '1.0.0', options: OPTIONS }).errors, [])
})

test('pages sort by order, a fields page is one section, and plugins without a declaration get generated pages', () => {
  const pages = settingsPagesOf(SETTINGS as never, OPTIONS, ONLY)
  assert.deepEqual(pages.map((p) => `${p.scope}:${p.id}`), ['instance:general', 'project:general', 'project:brand', 'project:look', 'instance:limits', 'project:preview'])
  assert.deepEqual(pages[3].sections, [{ fields: ['accent'] }])
  assert.equal(pages[3].tool, 'probe-tool#look')
  // Generated pages: the instance page has only the instance-only options, the project page the rest.
  const gen = settingsPagesOf(undefined, OPTIONS, ['limit'])
  assert.deepEqual(gen.map((p) => [p.scope, p.id, p.title, p.generated]), [['instance', 'general', 'Settings', true], ['project', 'general', 'Settings', true]])
  assert.deepEqual(gen[0].sections[0].fields, ['limit'])
  assert.ok(!gen[1].sections[0].fields.includes('limit'), 'instance-only options are not on project pages')
  assert.deepEqual(settingsPagesOf(undefined, OPTIONS, []).map((p) => p.scope), ['project'], 'no instance-only options: no instance page')
  assert.deepEqual(settingsPagesOf(undefined, [], []), [])
})

test('per-site values of one page merge with the other pages\' per-site values', () => {
  const cur = [{ site: 'a', tagline: 'Old', other: 'keep' }, { site: 'b', tagline: 'Gone' }]
  assert.deepEqual(mergeSiteEntries(cur, [{ site: 'a', tagline: 'New' }], ['tagline']), [{ site: 'a', other: 'keep', tagline: 'New' }])
  assert.deepEqual(mergeSiteEntries(cur, [], ['tagline']), [{ site: 'a', other: 'keep' }])
})

test('every bundled plugin with options declares its settings screens, and the declarations are valid', async () => {
  const dir = join(process.cwd(), 'plugins')
  const names = readdirSync(dir).filter((n) => existsSync(join(dir, n, 'manifest.json')))
  assert.ok(names.length >= 5, names.join(', ')) // ai-assets, geo, og, seo, seo-insights (TES-517: ai-assist joined the AI module)
  for (const name of names) {
    const m = JSON.parse(readFileSync(join(dir, name, 'manifest.json'), 'utf8'))
    const def = (await import(join(dir, name, 'index.js'))).default
    const r = checkManifest(m, def)
    assert.deepEqual(r.errors, [], `${name}: ${r.errors.join('; ')}`)
    assert.ok(!r.warnings.some((w) => /settings/.test(w)), `${name}: ${r.warnings.join('; ')}`)
    const options = def.options ?? m.options ?? []
    if (options.length) assert.ok(Array.isArray(m.settings) && m.settings.length, `${name} has options, so it declares settings`)
  }
})

// ------------------------------------------------------------------------------------------------ instance pages

test('Server admin › Plugin settings lists the plugins on for the server with instance pages; pages exist only while it is on', async () => {
  const list = await call('GET', '/v1/instance/plugin-settings')
  assert.equal(list.status, 200, list.text)
  const names = list.json.plugins.map((p: any) => p.name)
  assert.ok(names.includes('probe-settings'))
  assert.ok(!names.includes('plain-settings'), 'no instance-only options, no server-wide settings')
  assert.ok(!names.includes('no-settings'), 'no options, no settings')
  const probeEntry = list.json.plugins.find((p: any) => p.name === 'probe-settings')
  assert.deepEqual(probeEntry.pages.map((p: any) => p.id), ['general', 'limits'])
  assert.equal(probeEntry.icon, 'Radar')
  // The catalog and the details say where the settings are.
  const details = await call('GET', '/v1/instance/plugins/probe-settings')
  assert.deepEqual(details.json.settings.map((s: any) => `${s.scope}:${s.id}`), ['instance:general', 'project:general', 'project:brand', 'project:look', 'instance:limits', 'project:preview'])
  // Off for the server: gone from the list, its pages answer 409.
  await call('PATCH', '/v1/instance/plugins', { body: { plugins: { 'probe-settings': false } } })
  assert.ok(!(await call('GET', '/v1/instance/plugin-settings')).json.plugins.some((p: any) => p.name === 'probe-settings'))
  const off = await call('GET', '/v1/instance/plugins/probe-settings/settings/general')
  assert.equal(off.status, 409)
  assert.equal(off.json.error.code, 'plugin_not_active')
  assert.ok(off.json.error.hint)
  await call('PATCH', '/v1/instance/plugins', { body: { plugins: { 'probe-settings': true } } })
})

test('an instance page: instance-only values, defaults for Reset, config locks; a save changes only the page\'s keys', async () => {
  const g = await call('GET', '/v1/instance/plugins/probe-settings/settings/general')
  assert.equal(g.status, 200, g.text)
  assert.deepEqual(g.json.schema.map((f: any) => f.name), ['apiKey', 'locked'])
  assert.equal(g.json.values.locked, 7, 'the config file value')
  assert.equal(g.json.locked.locked.source, 'config')
  assert.deepEqual(g.json.secrets.apiKey, { set: false, hint: null, updatedAt: null, source: null })
  assert.deepEqual(g.json.pages.map((p: any) => p.id), ['general', 'limits'])
  // Save on Limits, then on General: Limits keeps its value.
  assert.equal((await call('PUT', '/v1/instance/plugins/probe-settings/settings/limits', { body: { values: { limit: 9 } } })).status, 200)
  const KEY = 'sk-instance-secret-123456'
  const put = await call('PUT', '/v1/instance/plugins/probe-settings/settings/general', { body: { values: { apiKey: KEY } } })
  assert.equal(put.status, 200, put.text)
  assert.equal(put.json.saved, true)
  assert.deepEqual(put.json.overridden, ['apiKey'])
  assert.equal(put.json.secrets.apiKey.set, true)
  assert.equal(put.json.secrets.apiKey.hint, 'sk-i…3456')
  assert.ok(!put.text.includes(KEY), 'the secret is never returned')
  assert.equal(app.plugins.instanceLevel(app.plugins.plugins.get('probe-settings')!).limit, 9, 'the other page kept its value')
  // null resets a key to its default; a left-out key stays.
  const lim = await call('PUT', '/v1/instance/plugins/probe-settings/settings/limits', { body: { values: { limit: 12 } } })
  assert.equal(lim.json.values.limit, 12)
  const reset = await call('PUT', '/v1/instance/plugins/probe-settings/settings/limits', { body: { values: { limit: null } } })
  assert.equal(reset.json.values.limit, 5)
  assert.equal((await call('GET', '/v1/instance/plugins/probe-settings/settings/general')).json.secrets.apiKey.set, true, 'a left-out secret is kept')
  // dry run validates and saves nothing
  const dry = await call('PUT', '/v1/instance/plugins/probe-settings/settings/limits', { body: { values: { limit: 30 }, dryRun: true } })
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.values.limit, 5)
  // Errors: invalid value, a key of another page, a key set in code, an unknown page, a project option.
  const bad = await call('PUT', '/v1/instance/plugins/probe-settings/settings/limits', { body: { values: { limit: 500 } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_options')
  const other = await call('PUT', '/v1/instance/plugins/probe-settings/settings/general', { body: { values: { limit: 3 } } })
  assert.equal(other.json.error.code, 'invalid_options')
  assert.match(other.json.error.message, /Not on the settings page "general"/)
  const locked = await call('PUT', '/v1/instance/plugins/probe-settings/settings/general', { body: { values: { locked: 8 } } })
  assert.equal(locked.status, 422)
  assert.equal(locked.json.error.code, 'plugin_option_set_by_config')
  assert.equal((await call('PUT', '/v1/instance/plugins/probe-settings/settings/general', { body: { values: { locked: 7 } } })).status, 200, 'the same value may be sent back')
  const nopage = await call('GET', '/v1/instance/plugins/probe-settings/settings/brand')
  assert.equal(nopage.status, 404)
  assert.equal(nopage.json.error.code, 'plugin_settings_page_not_found')
  assert.deepEqual(nopage.json.error.details.pages, ['general', 'limits'])
  assert.equal((await call('PUT', '/v1/instance/plugins/probe-settings/settings/general', { body: { speed: 1 } })).status, 400, 'values is required')
  // TES-637: the pages are the one write path; the whole-options route is gone.
  assert.equal((await call('PUT', '/v1/instance/plugins/probe-settings/options', { body: { options: { limit: 9 } } })).status, 404)
  assert.equal((await call('GET', '/v1/instance/plugins/probe-settings/options')).status, 404)
  const view = (await call('GET', '/v1/instance/plugins/probe-settings')).json.options
  assert.deepEqual(view.instanceOnly, ONLY)
  assert.ok(view.perProject.includes('speed') && !('speed' in view.values))
  // The instance preview route is gone (instance pages hold keys, not looks).
  assert.equal((await call('POST', '/v1/instance/plugins/probe-settings/settings/general/preview', { body: { values: {} } })).status, 404)
})

test('instance pages are for instance admins only', async () => {
  const projectAdmin = await h.member('padmin@settings.test', 'admin')
  const projectToken = await h.token(['admin'])
  for (const opts of [{ cookie: projectAdmin.cookie, csrf: projectAdmin.csrf }, { token: projectToken }, { anonymous: true }]) {
    for (const [m, path, body] of [['GET', '/v1/instance/plugin-settings'], ['GET', '/v1/instance/plugins/probe-settings/settings/limits'], ['PUT', '/v1/instance/plugins/probe-settings/settings/limits', { values: { limit: 3 } }]] as const) {
      const r = await call(m, path, { ...opts, body })
      assert.ok(r.status === 401 || r.status === 403, `${m} ${path}: ${r.status}`)
    }
  }
})

// ------------------------------------------------------------------------------------------------ project pages

test('project pages: on in the project only; values in effect, the config entry\'s value for Reset, own secrets', async () => {
  // Off in the project (plugins are on by default unless the manifest says otherwise; turn it off to check).
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'probe-settings': false } } })
  assert.ok(!(await call('GET', `/v1/projects/${pid}/plugin-settings`)).json.plugins.some((p: any) => p.name === 'probe-settings'))
  assert.equal((await call('GET', `/v1/projects/${pid}/plugins/probe-settings/settings/general`)).json.error.code, 'plugin_not_active')
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'probe-settings': true } } })
  const list = await call('GET', `/v1/projects/${pid}/plugin-settings`)
  assert.deepEqual(list.json.plugins.find((p: any) => p.name === 'probe-settings').pages.map((p: any) => [p.id, p.component, p.tool]), [['general', null, null], ['brand', null, null], ['look', null, 'probe-tool#look'], ['preview', 'probe-preview', null]])
  const g = await call('GET', `/v1/projects/${pid}/plugins/probe-settings/settings/general`)
  assert.equal(g.status, 200, g.text)
  assert.deepEqual(g.json.page.sections.map((s: any) => s.title), ['Reading', 'Access'])
  assert.equal(g.json.values.speed, 300, 'the separe.config entry gives every project its default')
  assert.equal(g.json.inheritedFrom.speed, 'config')
  assert.equal(g.json.inheritedFrom.label, 'default')
  assert.deepEqual(g.json.overridden, [])
  assert.deepEqual(g.json.secrets.projectToken, { set: false, hint: null, source: null })
  // TES-466: the instance-only options (the server's key, its limits) are not in the project's plugin list.
  const plugins = await call('GET', `/v1/projects/${pid}/plugins`, { token: await h.token(['content:read']) })
  const mine = plugins.json.plugins.find((p: any) => p.name === 'probe-settings')
  assert.deepEqual([mine.options.limit, mine.options.locked, mine.secrets.apiKey], [undefined, undefined, undefined])
  assert.equal(mine.options.speed, 300)
  // Override, then reset to the config entry's value.
  const PKEY = 'sk-project-own-key-98765'
  const put = await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/general`, { body: { values: { speed: 250, label: 'Mine', projectToken: PKEY } } })
  assert.equal(put.status, 200, put.text)
  assert.equal(put.json.values.label, 'Mine')
  assert.deepEqual(put.json.overridden.sort(), ['label', 'projectToken', 'speed'])
  assert.equal(put.json.secrets.projectToken.source, 'project')
  for (const r of [put, await call('GET', `/v1/projects/${pid}/plugins`), await call('GET', `/v1/projects/${pid}/plugins/probe-settings/settings/general`)]) assert.ok(!r.text.includes(PKEY), 'secrets are never returned')
  const reset = await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/general`, { body: { values: { speed: null, label: null, projectToken: null } } })
  assert.equal(reset.json.values.speed, 300)
  assert.equal(reset.json.values.label, undefined)
  assert.deepEqual(reset.json.overridden, [])
  assert.equal(reset.json.secrets.projectToken.set, false)
  // dry run
  const dry = await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/general`, { body: { values: { speed: 400 }, dryRun: true } })
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.saved, false)
  assert.equal(app.plugins.options(app.project(pid), 'probe-settings').speed, 300)
  // A tool page reads and saves like any page (people edit it in the tool).
  const look = await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/look`, { body: { values: { accent: '#0055ff' } } })
  assert.equal(look.status, 200, look.text)
  assert.equal(look.json.page.tool, 'probe-tool#look')
  assert.equal(look.json.values.accent, '#0055ff')
  // Validation, instance-only keys, and the activity log.
  assert.equal((await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/general`, { body: { values: { speed: 1 } } })).json.error.code, 'invalid_options')
  // 0.121: an instance-only key on a project page names who sets it.
  assert.equal((await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/general`, { body: { values: { limit: 1 } } })).json.error.code, 'plugin_option_instance_only')
  const only = await putOptions('probe-settings', { apiKey: 'sk-from-a-project-0000' })
  assert.equal(only.status, 422)
  assert.equal(only.json.error.code, 'plugin_option_instance_only')
  const events = app.admin.db.prepare("SELECT * FROM audit_log WHERE action = 'plugin_settings.updated'").all() as { details: string }[]
  assert.ok(events.length >= 2)
  assert.ok(!JSON.stringify(events).includes(PKEY))
})

test('per-site values on a project page keep the other pages\' per-site values', async () => {
  app.admin.updateProject(pid, { settings: { sites: [{ id: 'a', name: 'A', url: 'https://a.test' }, { id: 'b', name: 'B', url: 'https://b.test' }] } as never })
  const g = await call('GET', `/v1/projects/${pid}/plugins/probe-settings/settings/brand`)
  assert.equal(g.status, 200, g.text)
  assert.ok(g.json.schema.some((f: any) => f.name === 'sites'), 'the per-site values of the page\'s perSite fields')
  const put = await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/brand`, { body: { values: { tagline: 'All', sites: [{ site: 'a', tagline: 'Only A' }] } } })
  assert.equal(put.status, 200, put.text)
  assert.deepEqual(put.json.values.sites, [{ site: 'a', tagline: 'Only A' }])
  const bad = await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/brand`, { body: { values: { sites: [{ site: 'zzz', tagline: 'x' }] } } })
  assert.equal(bad.status, 422)
  assert.equal(app.plugins.options(app.project(pid), 'probe-settings').tagline, 'All')
})

test('project pages: members who read content see them read-only, only admins save', async () => {
  const editor = await h.member('editor@settings.test', 'editor')
  const reader = await h.token(['content:read'])
  const g = await call('GET', `/v1/projects/${pid}/plugins/probe-settings/settings/general`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(g.status, 200, g.text)
  assert.equal(g.json.readOnly, true)
  assert.equal((await call('GET', `/v1/projects/${pid}/plugin-settings`, { token: reader })).status, 200)
  for (const opts of [{ cookie: editor.cookie, csrf: editor.csrf }, { token: reader }]) {
    const r = await call('PUT', `/v1/projects/${pid}/plugins/probe-settings/settings/general`, { ...opts, body: { values: { label: 'x' } } })
    assert.equal(r.status, 403, r.text)
  }
  assert.ok([401, 403].includes((await call('GET', `/v1/projects/${pid}/plugin-settings`, { anonymous: true })).status))
})

// ------------------------------------------------------------------------------------------------ MCP

test('MCP: get_plugin_settings and update_plugin_settings (annotated, dry run, admin only, a person approves, secrets in the Studio) for project and instance pages; set_plugin_options is gone', async () => {
  const admin = await h.token(['admin'])
  const tools = (await rpc(admin, 'tools/list')).result.tools as { name: string; annotations: Record<string, unknown> }[]
  const get = tools.find((t) => t.name === 'get_plugin_settings')!
  const upd = tools.find((t) => t.name === 'update_plugin_settings')!
  assert.equal(get.annotations.readOnlyHint, true)
  assert.equal(upd.annotations.readOnlyHint, false)
  assert.equal(upd.annotations.destructiveHint, false)
  const list = await tool(admin, 'get_plugin_settings', {})
  assert.ok(list.data.plugins.some((p: any) => p.name === 'probe-settings'), JSON.stringify(list.data))
  const page = await tool(admin, 'get_plugin_settings', { plugin: 'probe-settings' })
  assert.equal(page.data.page.id, 'general')
  // 0.121: no Studio display fields (data-URL icons, component names) for agents.
  for (const p of list.data.plugins) assert.ok(!('iconUrl' in p) && !('icon' in p) && p.pages.every((x: any) => !('component' in x)), JSON.stringify(p).slice(0, 300))
  assert.ok(!('iconUrl' in page.data.plugin) && !('component' in page.data.page))
  // 0.121 (SIZE-8): one line per field by default, the full definitions with detail.
  assert.ok(page.data.schema.every((f: any) => !('description' in f) && !('options' in f) && f.name && f.type), JSON.stringify(page.data.schema))
  const detailed = await tool(admin, 'get_plugin_settings', { plugin: 'probe-settings', detail: true })
  assert.ok(JSON.stringify(detailed.data.schema).length > JSON.stringify(page.data.schema).length)
  // A dry run answers at once (TES-856: plugin settings are approval tier, but a tool's dry run is not held).
  assert.ok(!('iconUrl' in (await tool(admin, 'update_plugin_settings', { plugin: 'probe-settings', section: 'general', values: { speed: 410 }, dryRun: true, confirm: true })).data.plugin))
  const dry =await tool(admin, 'update_plugin_settings', { plugin: 'probe-settings', section: 'general', values: { speed: 420 }, dryRun: true, confirm: true })
  assert.equal(dry.ok, true, JSON.stringify(dry.data))
  assert.equal(dry.data.dryRun, true)
  // The change itself waits for a person; once the owner approves it in Tasks, it runs.
  const held = await tool(admin, 'update_plugin_settings', { plugin: 'probe-settings', section: 'general', values: { speed: 420 }, confirm: true })
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.data))
  assert.notEqual(app.plugins.projectSettings(app.project(pid), 'probe-settings').options?.speed, 420, 'nothing saved yet')
  const done = await approve(held.data.approval)
  assert.equal(done.values.speed, 420, JSON.stringify(done))
  const reader = await h.token(['content:read'])
  const denied = await tool(reader, 'update_plugin_settings', { plugin: 'probe-settings', section: 'general', values: { speed: 300 }, confirm: true })
  assert.equal(denied.ok, false)
  // A secret option is Studio only: refused with the Studio address, whatever the agent's role.
  const secret = await tool(admin, 'update_plugin_settings', { plugin: 'probe-settings', section: 'general', values: { projectToken: 'tok-from-an-agent' }, confirm: true })
  assert.equal(secret.data.code, 'studio_only', JSON.stringify(secret.data))
  assert.match(secret.data.details.url, /\/settings\/plugins$/)
  // TES-637: instance pages through the same two tools with scope "instance" (an instance admin's personal agent token).
  assert.ok(!tools.some((t) => t.name === 'set_plugin_options'), 'set_plugin_options is removed')
  const deniedInstance = await tool(admin, 'update_plugin_settings', { scope: 'instance', plugin: 'probe-settings', section: 'limits', values: { limit: 4 }, confirm: true })
  assert.equal(deniedInstance.ok, false, 'a project admin token cannot change instance pages')
  assert.equal(deniedInstance.data.code, 'forbidden')
  assert.equal((await tool(admin, 'get_plugin_settings', { scope: 'instance' })).ok, false, 'nor read them')
  const personal = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops agent' } })
  assert.ok(personal.status < 300, personal.text)
  {
    const pt = personal.json.secret as string
    const ptools = (await rpc(pt, 'tools/list')).result.tools as { name: string }[]
    assert.ok(!ptools.some((t) => t.name === 'set_plugin_options'))
    const listed = await tool(pt, 'get_plugin_settings', { scope: 'instance' })
    assert.deepEqual(listed.data.plugins.find((p: any) => p.name === 'probe-settings').pages.map((p: any) => p.id), ['general', 'limits'])
    const inst = await tool(pt, 'get_plugin_settings', { scope: 'instance', plugin: 'probe-settings', section: 'limits' })
    assert.equal(inst.ok, true, JSON.stringify(inst.data))
    assert.deepEqual([inst.data.scope, inst.data.page.id], ['instance', 'limits'])
    // The key is a secret: the agent is refused with the Studio address, and the instance admin sets it in the Studio.
    const KEY = 'sk-instance-mcp-key-424242'
    const refused = await tool(pt, 'update_plugin_settings', { scope: 'instance', plugin: 'probe-settings', section: 'general', values: { apiKey: KEY }, confirm: true })
    assert.equal(refused.data.code, 'studio_only', JSON.stringify(refused.data))
    assert.match(refused.data.details.url, /\/admin\/instance\/plugins$/)
    const key = await call('PUT', '/v1/instance/plugins/probe-settings/settings/general', { body: { values: { apiKey: KEY } } })
    assert.equal(key.status, 200, key.text)
    assert.ok(!key.text.includes(KEY), 'a secret is never returned')
    const seen = await tool(pt, 'get_plugin_settings', { scope: 'instance', plugin: 'probe-settings', section: 'general' })
    assert.equal(seen.data.secrets.apiKey.set, true)
    assert.ok(!JSON.stringify(seen).includes(KEY), 'a secret is never returned')
    // Patch semantics: the limits page changes only limit (once a person approves); the key on the general page stays; null resets to the default.
    const setHeld = await tool(pt, 'update_plugin_settings', { scope: 'instance', plugin: 'probe-settings', section: 'limits', values: { limit: 4 }, confirm: true })
    assert.equal(setHeld.data.status, 'approval_required', JSON.stringify(setHeld.data))
    const set = await approve(setHeld.data.approval)
    assert.equal(set.values.limit, 4, JSON.stringify(set))
    assert.equal((await tool(pt, 'get_plugin_settings', { scope: 'instance', plugin: 'probe-settings', section: 'general' })).data.secrets.apiKey.set, true, 'the other page keeps its key')
    const wrongPage = await call('PUT', '/v1/instance/plugins/probe-settings/settings/limits', { body: { values: { apiKey: 'x' } } })
    assert.equal(wrongPage.json.error?.code, 'invalid_options', 'only keys on the page')
    const resetHeld = await tool(pt, 'update_plugin_settings', { scope: 'instance', plugin: 'probe-settings', section: 'limits', values: { limit: null }, confirm: true })
    const reset = await approve(resetHeld.data.approval)
    assert.equal(reset.values.limit, 5)
    assert.equal((await call('PUT', '/v1/instance/plugins/probe-settings/settings/general', { body: { values: { apiKey: null } } })).status, 200)
    assert.equal((await tool(pt, 'get_plugin_settings', { scope: 'instance', plugin: 'probe-settings', section: 'general' })).data.secrets.apiKey.set, false)
    const events = app.admin.db.prepare("SELECT details FROM audit_log WHERE action IN ('instance.plugin_options_updated', 'mcp.tool_called')").all()
    assert.ok(!JSON.stringify(events).includes(KEY), 'the key stays out of the activity log')
  }
})
