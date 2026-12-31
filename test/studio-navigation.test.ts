// TES-882: what the Studio's navigation gives each person, recorded in test/snapshots/studio-navigation.json: the tools of
// the project sidebar and ⌘K with their addresses, screens, help and badges; the pages of Settings, Server admin, an
// organization and Account; and what an address answers (the page, "the module is off", "your role cannot open it",
// another address), per role and module state. A change that hides, opens or moves a screen shows here.
// An intended change: SEPARE_UPDATE_SNAPSHOTS=1 npm test -- test/studio-navigation.test.ts, and review the diff.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROLE_PERMISSIONS } from '../src/auth/permissions.ts'
import { studioModule } from './studio-modules.ts'

const FILE = join(import.meta.dirname, 'snapshots/studio-navigation.json')
const ROOT = join(import.meta.dirname, '..')
type Any = any
const { SETTINGS, visibleSettings } = await studioModule('lib/nav')
const { TOOLS, allowedTools, isProjectSection, pluginTool, sectionHelp, sidebarTools, toolInUse } = await studioModule('lib/tools')
const { grouped, refusal, resolve, visible } = await studioModule('lib/nav-tree')
const { rank } = await studioModule('lib/nav-rules')
const { settingsPlaces } = await studioModule('lib/settings-index')
const { groupNav, topTools } = await studioModule('lib/nav-sections')
const orgs = await studioModule('lib/organizations')
const admin = await studioModule('screens/instance/nav')
const { routeScreen } = await studioModule('lib/assistant-location')
const { ACCOUNT, accountEnv, accountPath } = await studioModule('lib/account-nav')
const icon = (i: Any) => i?.displayName ?? i?.name ?? null

// ------------------------------------------------------------------------------------------------ the people
const MODULES = ['forms', 'workspace', 'workspace.notes', 'workspace.discussions', 'automations', 'analytics', 'ai', 'craft', 'feeds', 'profiles', 'notifications', 'firewall', 'mcp_servers']
const MODULE_STATES: Record<string, string[]> = { all: MODULES, none: [], some: ['forms', 'ai', 'notifications'] }
const FORM = { name: 'contact', type: 'document', visibility: 'private', form: {}, fields: [] }
/** A project as ProjectLayout gives it to the navigation. */
function project(role: string, modules: string[], o: { suspended?: boolean; full?: boolean } = {}): Any {
  const READ = ['content:read', 'content:private-fields', 'analytics:read', 'activity:read', 'email:read', 'automations:read']
  const perms = new Set<string>(o.suspended ? READ : ROLE_PERMISSIONS[role as 'viewer'])
  const p = {
    pid: 'x', ds: 'production', role, perms, can: (x: string) => perms.has(x) || perms.has('admin'), suspended: !!o.suspended,
    moduleOn: (m: string) => modules.includes(m), schema: { types: o.full === false ? [] : [FORM] }, canReadType: () => perms.has('content:private-fields') || perms.has('admin'),
    locales: o.full === false ? [{ id: 'en' }] : [{ id: 'en' }, { id: 'sk' }], project: { settings: o.full === false ? {} : { preview: { url: 'https://www.example.com' } } },
    to: (...s: (string | undefined)[]) => ['/p/x/production', ...s.filter(Boolean)].join('/'),
  }
  return p
}
const PEOPLE: [string, Any][] = [
  ...['viewer', 'contributor', 'editor', 'developer', 'admin'].map((r): [string, Any] => [`${r}, modules all`, project(r, MODULES)]),
  ...['editor', 'admin'].flatMap((r) => ['none', 'some'].map((m): [string, Any] => [`${r}, modules ${m}`, project(r, MODULE_STATES[m])])),
  ['admin, suspended organization', project('admin', MODULES, { suspended: true })],
  ['editor, an empty project', project('editor', MODULES, { full: false })],
]
const PLUGINS = [
  { plugin: 'seo', name: 'share-images', title: 'Share images', section: 'insights', parent: 'seo/seo' }, { plugin: 'other', name: 'tool', title: 'Other', section: 'nowhere' },
  { plugin: 'seo', name: 'seo', title: 'SEO', tabTitle: 'Audit', section: 'insights' }, { plugin: 'other', name: 'gallery', title: 'Gallery', section: 'content' },
]

// ------------------------------------------------------------------------------------------------ the project's tools
/** The project's routes: the pattern, its tool and its screen (a lazy import: read from the source, never loaded). */
const APP = readFileSync(join(ROOT, 'admin/src/App.tsx'), 'utf8')
const imported = (src: string) => /import\((['"])(.+?)\1\)/.exec(src)![2]
const placeOf = (name: string) => `${imported(new RegExp(`^const ${name} = .*`, 'm').exec(APP)![0])}#${name}`
const ROUTES: Any[] = [
  ...TOOLS.flatMap((tool: Any) => tool.routes.map((r: Any) => ({ path: r.path, tool, note: tool.refusedNote, screen: `${imported(String(r.screen.load))}#${r.screen.name}` }))),
  ...[...APP.matchAll(/<Route path=":ds\/([^"]+)" element=\{page\(<(\w+)/g)].map((m) => ({ path: m[1], screen: placeOf(m[2]) })),
].sort((a, b) => (a.path < b.path ? -1 : 1))
const plugin = (t: Any) => pluginTool(t, PLUGINS, () => null)
const toolList = (): Any[] => TOOLS.map((t: Any) => ({ id: t.id, label: t.label, icon: icon(t.icon), section: t.section, hint: t.hint, help: t.help, ...(t.badge ? { badge: t.badge.word } : {}) }))
const routeOutcome = (p: Any, r: Any) => { const why = r.tool && refusal(r.tool, p); return why === 'module' ? `module ${r.tool.module} is off` : why ? 'role' : 'ok' }
const sidebar = (p: Any) => groupNav(allowedTools(p).filter((t: Any) => t.id !== 'dashboard' && toolInUse(p, t)), topTools(PLUGINS).map(plugin)).map((g: Any) => `${g.section.label}: ${g.items.map((x: Any) => x.id).join(' ')}`)
const palette = (p: Any) => allowedTools(p).map((t: Any) => t.id).join(' ')
const defaults = (p: Any) => sidebarTools(p).join(' ')

// ------------------------------------------------------------------------------------------------ settings
const settingsList = (): Any[] => SETTINGS.nodes.map((s: Any) => ({ id: s.id, label: s.label, icon: icon(s.icon), group: s.group, hint: s.hint, ...(s.pages ? { tabs: s.pages.map((t: Any) => `${t.id}: ${t.label}`) } : {}) }))
const pagesOf = (n: Any) => n.id + (n.pages ? `[${n.pages.map((x: Any) => x.id).join(' ')}]` : '')
const settingsSeen = (p: Any): string[] => SETTINGS.groups.map((g: Any) => `${g.label}: ${(grouped(SETTINGS, visibleSettings(p)).find((x: Any) => x.id === g.id)?.items ?? []).map(pagesOf).join(' ')}`)
/** What a plugin that is on brings to the search (GET /plugin-settings), and what is off here. */
const PLUGIN_SETTINGS = [{ name: 'seo', title: 'SEO', icon: null, pages: [{ id: 'crawlers', title: 'Sitemap and robots.txt', description: 'What search engines may read', fields: [{ name: 'sitemapLimit', title: 'Addresses per sitemap' }] }, { id: 'brand', title: 'Brand', tool: 'share-images', fields: [{ name: 'logo', title: 'Logo' }] }] }]
const OFF = [{ key: 'module/feeds', title: 'Feeds', text: 'RSS and Atom', icon: null, to: ['plugins'], query: '?q=Feeds' }]
const search = (p: Any, q: string): string[] => rank(settingsPlaces(p, { plugins: PLUGIN_SETTINGS, off: OFF }), q).map((x: Any) => x.to.replace('/p/x/production/settings/', ''))
const settingsSearch = (p: Any, q: string) => search(p, q).join(' ')
/** What resolve() answers, in words. */
function answer(a: Any, page: (a: Any) => string, off = (x: Any) => `module ${x.module} is off`): string {
  return a.kind === 'page' ? page(a) : a.kind === 'off' ? off(a) : a.kind === 'to' ? `→ ${a.to.join('/')}` : 'unknown'
}
/** What settings/<address> answers: the screen, a module that is off, no such section, or another address. */
function settingsAt(p: Any, address: string): string {
  const segs = address.split('/').filter(Boolean)
  // Pages of a plugin's settings sit outside the tree (SettingsPage.tsx).
  if (segs[0] === 'plugin-settings') return segs[1] ? `plugin settings${segs[2] ? ' (item)' : ''}` : /^→/.test(settingsAt(p, 'plugins')) ? settingsAt(p, 'plugins') : '→ plugins'
  return answer(resolve(SETTINGS, segs, p), (a) => `${a.node.id}${a.page ? `/${a.page.id}` : ''}${a.page && a.rest.length ? ' (item)' : ''}`)
}
const SETTINGS_ADDRESSES = ['', 'nothing', 'nothing/at/all', 'plugin-settings', 'plugin-settings/seo', 'plugin-settings/seo/analysis', ...SETTINGS.nodes.flatMap((s: Any) => [s.id, ...(s.pages ? [`${s.id}/nothing`, ...s.pages.flatMap((t: Any) => [`${s.id}/${t.id}`, `${s.id}/${t.id}/one`])] : [`${s.id}/one`])])]

// ------------------------------------------------------------------------------------------------ server admin
const PAGES = (list: Any[]) => list.map((s: Any) => ({ id: s.id, label: s.label, hint: s.hint, keywords: s.keywords, ...(s.wide ? { wide: true } : {}) }))
const adminList = (): Any[] => grouped(admin.SERVER_ADMIN, admin.SERVER_ADMIN.nodes).map((g: Any) => ({ id: g.id, label: g.label, items: g.items.map((i: Any) => ({ id: i.id, label: i.label, icon: icon(i.icon), hint: i.hint, keywords: i.keywords, ...(i.wide ? { wide: true } : {}),
  ...(i.pages ? { [i.menu ? 'subs' : 'tabs']: PAGES(i.pages) } : {}), ...(i.parts ? { sections: PAGES(i.parts) } : {}) })) }))
const ADMIN_STATES: Record<string, Any> = Object.fromEntries(Object.entries(MODULE_STATES).flatMap(([m, on]) => [
  [`organizations, modules ${m}`, { organizations: true, on }], [`one organization, modules ${m}`, { organizations: true, on, one: 'Acme' }]]).concat([['no organizations, modules all', { organizations: false, on: MODULES }]] as Any))
/** As useAdminNav builds them. */
function adminOf(e: Any): { tree: Any; env: Any; nodes: Any[] } {
  const moduleOn = (m: string) => e.on.includes(m)
  const tree = e.one ? admin.withOrganization(admin.organizationNodes(e.one, moduleOn)) : admin.SERVER_ADMIN
  const env = admin.serverEnv({ organizations: e.organizations, moduleOn })
  return { tree, env, nodes: visible(tree, env) }
}
const adminSeen = (e: Any): string[] => grouped(adminOf(e).tree, adminOf(e).nodes).map((g: Any) => `${g.label}: ${g.items.map((i: Any) => (i.menu ? pagesOf(i) : i.id)).join(' ')}`)
const adminGoTo = (e: Any): string[] => admin.adminDestinations(adminOf(e).nodes).map((d: Any) => `${d.trail} › ${d.label} → ${d.to}`)
const adminAt = (e: Any, address: string): string => answer(resolve(adminOf(e).tree, address.split('/').filter(Boolean), adminOf(e).env),
  ({ node, page }) => `${node.id}${page && node.menu ? `/${page.id}` : ''}${page?.wide ?? node.wide ? ' (wide)' : ''}`)
const ADMIN_ADDRESSES = ['', 'nothing', 'plugins', 'plugins/seo', 'users/u1', 'ai/calls/aic_1', ...admin.SERVER_ADMIN.nodes.flatMap((i: Any) => [i.id, ...(i.menu ? [...i.pages.map((s: Any) => `${i.id}/${s.id}`), `${i.id}/nothing`] : [])])]

// ------------------------------------------------------------------------------------------------ an organization, the account
const ORG = orgs.ORGANIZATION
const orgList = (): Any[] => ORG.nodes.map((s: Any) => ({ id: s.id, label: s.label, ...(s.adminLabel ? { adminLabel: s.adminLabel } : {}), icon: icon(s.icon), group: s.group, hint: s.hint, ...(s.tool ? { tool: true } : {}) }))
const ORG_PEOPLE: Record<string, Any> = { administrator: orgs.orgAccess('administrator', false), developer: orgs.orgAccess('developer', false), member: orgs.orgAccess('member', false), 'project member': orgs.orgAccess(null, false), 'instance admin': orgs.orgAccess(null, true) }
const orgEnv = (a: Any, on: string[]) => orgs.orgEnv(a, (m: string) => on.includes(m))
const orgSeen = (a: Any, on: string[]) => {
  const seen: Any[] = visible(ORG, orgEnv(a, on))
  return [`tools: ${seen.filter((s) => s.tool).map((s) => s.id).join(' ')}`, ...ORG.groups.map((g: Any) => `${g.label}: ${seen.filter((s) => !s.tool && s.group === g.id).map((s) => s.id).join(' ')}`)]
}
// The page of a module that is off opens the first page (OrgSettingsPage.tsx, AdminOrganization.tsx).
const orgAt = (a: Any, on: string[], section: string): string => answer(resolve(ORG, section ? [section] : [], orgEnv(a, on)), (x) => x.node.id, (x) => `→ ${x.to.join('/')}`)
const ORG_ADDRESSES = ['', 'nothing', ...ORG.nodes.map((s: Any) => s.id)]
/** Where an organization page is in Server admin while the server has one organization. */
const orgInAdmin = () => Object.fromEntries(ORG.nodes.flatMap((s: Any) => [undefined, 'settings', 'personas', 'one'].map((sub) => [`${s.id}${sub ? `/${sub}` : ''}`, orgs.adminOrgHref(s.id, sub)])))

const accountList = (): Any[] => ACCOUNT.nodes.map((s: Any) => ({ id: s.id, label: s.label, icon: icon(s.icon), hint: s.hint }))
const accountSeen = (e: Any) => grouped(ACCOUNT, visible(ACCOUNT, accountEnv(e))).map((g: Any) => `${g.label}: ${g.items.map((s: Any) => `${s.id} ${accountPath(s.id)}`).join(', ')}`)
const accountAt = (e: Any, section: string): string => { const a = answer(resolve(ACCOUNT, section ? [section] : [], accountEnv(e)), (x) => x.node.id); return a === 'unknown' ? '→ /account' : a.replace(/^→ ?/, '→ /account/').replace(/\/$/, '') }

// ------------------------------------------------------------------------------------------------ the snapshot
const LOCATIONS = [
  '/', '/projects', '/new', '/help/guides', '/account', '/account/connections', '/instance', '/instance/users/u1', '/instance/ai/usage', '/instance/ai/nothing', '/instance/plugins/seo', '/instance/nothing',
  '/instance/organization', '/instance/organization/members', '/instance/traffic/sign-ins', '/organizations', '/organizations/o1', '/organizations/o1/settings', '/organizations/o1/settings/tokens',
  '/p/x/production', '/p/x/production/dashboard', '/p/x/production/content/post/p1', '/p/x/production/email/suppressions', '/p/x/production/settings', '/p/x/production/settings/api', '/p/x/production/settings/api/webhooks',
  '/p/x/production/settings/nothing', '/p/x/production/settings/plugin-settings/seo', '/p/x/production/help/guides', '/p/x/production/plugins/seo/seo', '/p/x/production/unheard-of',
]
const each = <T>(entries: [string, T][], f: (v: T) => unknown) => Object.fromEntries(entries.map(([k, v]) => [k, f(v)]))
const answers = (addresses: string[], at: (a: string) => string) => Object.fromEntries(addresses.map((a) => [a || '(none)', at(a)]).filter(([a, r]) => a !== r))
const actual = JSON.parse(JSON.stringify({
  tools: toolList(),
  routes: ROUTES.map((r) => `${r.path} → ${r.screen}${r.note ? ` (${r.note})` : ''}`),
  projectSections: ['dashboard', 'content', 'inbox', 'query', 'settings', 'help', 'plugins', 'tasks', 'nothing'].filter(isProjectSection),
  help: Object.fromEntries(['settings', 'plugins', 'help', 'nothing'].map((s) => [s, sectionHelp(s)])),
  // TES-862: screens inside a section with a page of their own in the user manual
  screenHelp: Object.fromEntries(['content/post?view=drafts', 'content/post/p1', 'content/post/p1?history=revisions', 'content/post/p1?comments=', 'media/a1', 'settings/members', 'settings/api/mcp-servers', 'settings/members/approvals', 'settings/notifications', 'settings/ai', 'inbox/tasks/t1']
    .map((a) => [a, sectionHelp(a.split('/')[0], a.slice(a.indexOf('/') + 1))])),
  tabsOfSeo: [plugin(PLUGINS[2]), ...plugin(PLUGINS[2]).tabs].map((t: Any) => t.id),
  settings: settingsList(),
  serverAdmin: adminList(),
  organization: orgList(),
  organizationInServerAdmin: orgInAdmin(),
  account: accountList(),
  locations: Object.fromEntries(LOCATIONS.map((l) => [l, routeScreen(l)]).map(([l, s]: Any) => [l, `${s.id} | ${s.label}`])),
  people: each(PEOPLE, (p) => ({
    sidebar: sidebar(p), defaults: defaults(p), palette: palette(p),
    refused: Object.fromEntries(ROUTES.map((r) => [r.path, routeOutcome(p, r)]).filter(([, x]) => x !== 'ok')),
    settings: settingsSeen(p), settingsAnswers: answers(SETTINGS_ADDRESSES, (a) => settingsAt(p, a)),
    search: Object.fromEntries(['webhook', 'API tokens', 'retention', 'agent', 'schema', 'seo', 'sitemap', '2fa', 'nothing like this'].map((q) => [q, settingsSearch(p, q)])),
  })),
  serverAdminStates: each(Object.entries(ADMIN_STATES), (e) => ({ groups: adminSeen(e), ...(e.on !== MODULE_STATES.some && { goTo: adminGoTo(e).filter((_, i) => e.one || i === 0) }), answers: answers(ADMIN_ADDRESSES, (a) => adminAt(e, a)) })),
  organizationPeople: Object.fromEntries(Object.entries(ORG_PEOPLE).flatMap(([who, a]) => Object.entries(MODULE_STATES).map(([m, on]) => [`${who}, modules ${m}`, { sections: orgSeen(a, on), answers: answers(ORG_ADDRESSES, (s) => orgAt(a, on, s)) }]))),
  accountStates: each([['several organizations', { single: false, chat: true }], ['one organization, no chat', { single: true, chat: false }], ['signed in with single sign-on', { single: false, chat: true, limited: true }]], (e: Any) => ({ groups: accountSeen(e), answers: answers(['', 'nothing', ...accountList().map((s) => s.id)], (s) => accountAt(e, s)) })),
}))

test('the navigation of the Studio per role, module state and level', () => {
  if (process.env.SEPARE_UPDATE_SNAPSHOTS === '1') writeFileSync(FILE, JSON.stringify(actual, null, 1) + '\n')
  const want = JSON.parse(readFileSync(FILE, 'utf8'))
  for (const k of new Set([...Object.keys(want), ...Object.keys(actual)])) assert.deepEqual(actual[k], want[k], k)
})

test('every settings page has a screen', () => {
  const src = readFileSync(join(ROOT, 'admin/src/screens/settings/SettingsPage.tsx'), 'utf8')
  const screens = [...src.slice(src.indexOf('const SCREENS'), src.indexOf('export function SettingsPage')).matchAll(/^ {2}'?([\w/-]+)'?: \(/gm)].map((m) => m[1])
  assert.deepEqual(screens.sort(), SETTINGS.nodes.flatMap((n: Any) => (n.pages ? n.pages.map((x: Any) => `${n.id}/${x.id}`) : [n.id])).sort())
})

test('the search of settings: words people use, the place inside a page, and only what the person has', () => {
  const admin = project('admin', MODULES), viewer = project('viewer', MODULES)
  assert.deepEqual(search(admin, '2fa'), ['members/two-factor'])
  assert.equal(search(admin, 'seo')[0], 'plugin-settings/seo')
  assert.ok(search(admin, 'sitemap').includes('languages/languages#sec-permalinks') && search(admin, 'sitemap').includes('plugin-settings/seo/crawlers'), search(admin, 'sitemap').join(' '))
  assert.ok(search(admin, 'addresses per sitemap').includes('plugin-settings/seo/crawlers#setting-sitemapLimit'), 'a setting of a plugin')
  assert.ok(!search(admin, 'logo').some((x) => x.includes('#setting-logo')), 'a page edited in a tool has no form to jump into')
  assert.ok(search(admin, 'schema').includes('api/connections#api-public-description'))
  // Separe's own agents and the clients people connect: "agent" leads to both.
  assert.deepEqual(search(admin, 'agent').slice(0, 2), ['ai/agents', 'api/connections#connect-agent'])
  assert.ok(search(project('admin', MODULE_STATES.none), 'agent').includes('api/connections#connect-agent'), 'without the ai module too')
  // Without the rights: no admin page, no part of one, and no switch of a module that is off.
  for (const q of ['2fa', 'two-factor', 'invite', 'token', 'webhook', 'cors', 'smtp', 'backup', 'retention', 'member emails', 'delete project', 'alt text'])
    assert.deepEqual(search(viewer, q).filter((x) => /two-factor|invitations|tokens|webhooks|cors|email|backups|retention|#member-emails|#delete|media/.test(x)), [], q)
  assert.deepEqual(search(admin, 'rss').filter((x) => x.startsWith('plugins')), ['plugins?q=Feeds'])
  assert.deepEqual(search(viewer, 'rss').filter((x) => x.startsWith('plugins')), [])
})

test('every setting the search jumps to is on a screen', () => {
  const files = readdirSync(join(ROOT, 'admin/src'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))
  const src = files.map((f) => readFileSync(join(ROOT, 'admin/src', f), 'utf8')).join('\n')
  const ids = new Set([...src.matchAll(/\b(?:id|htmlFor)="([\w-]+)"/g)].map((m) => m[1]))
  // Ids made from a name: BrandCard (brand-<level>) and the sections of Languages & URLs (sec-<title>).
  assert.match(src, /`brand-\$\{\w+\}`/)
  for (const [, title] of src.matchAll(/<Section title="([^"]+)"/g)) ids.add(`sec-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`)
  const parts = SETTINGS.nodes.flatMap((n: Any) => [n, ...(n.pages ?? [])]).flatMap((x: Any) => x.parts ?? []).map((x: Any) => x.id)
  assert.ok(parts.length > 20)
  assert.deepEqual(parts.filter((id: string) => !ids.has(id) && id !== 'brand-project'), [])
})
