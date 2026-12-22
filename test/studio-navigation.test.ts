// TES-882: what the Studio's navigation gives each person, recorded in test/snapshots/studio-navigation.json: the tools of
// the project sidebar and ⌘K with their addresses, screens, help and badges; the pages of Settings, Server admin, an
// organization and Account; and what an address answers (the page, "the module is off", "your role cannot open it",
// another address), per role and module state. A change that hides, opens or moves a screen shows here.
// An intended change: SEPARE_UPDATE_SNAPSHOTS=1 npm test -- test/studio-navigation.test.ts, and review the diff.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROLE_PERMISSIONS } from '../src/auth/permissions.ts'
import { studioModule } from './studio-modules.ts'

const FILE = join(import.meta.dirname, 'snapshots/studio-navigation.json')
const ROOT = join(import.meta.dirname, '..')
type Any = any
const nav = await studioModule('lib/nav')
const { TOOL_HELP } = await studioModule('lib/docs')
const { roleDefaults, searchSettings } = await studioModule('lib/nav-rules')
const { groupNav, topTools, toolTabs } = await studioModule('lib/nav-sections')
const orgs = await studioModule('lib/organizations')
const admin = await studioModule('screens/instance/nav')
const { routeScreen } = await studioModule('lib/assistant-location')
const account = await studioModule('screens/identity/AccountPage')
const icon = (i: Any) => i?.displayName ?? i?.name ?? null

// ------------------------------------------------------------------------------------------------ the people
const MODULES = ['forms', 'notes', 'discussions', 'automations', 'analytics', 'ai', 'chat', 'feeds', 'profiles', 'notifications', 'digests', 'firewall']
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
  { plugin: 'og', name: 'share-images', title: 'Share images', section: 'insights', parent: 'seo/seo' }, { plugin: 'other', name: 'tool', title: 'Other', section: 'nowhere' },
  { plugin: 'seo', name: 'seo', title: 'SEO', tabTitle: 'Audit', section: 'insights' }, { plugin: 'ai-assets', name: 'studio', title: 'AI assets', section: 'content' },
]

// ------------------------------------------------------------------------------------------------ the project's tools
/** The project's routes: the pattern, the tool it belongs to, its guards and its screen. */
const ROUTES = (() => {
  const src = readFileSync(join(ROOT, 'admin/src/App.tsx'), 'utf8').replace(/^\/\/.*$/gm, '')
  const screens = new Map<string, string>()
  for (const m of src.matchAll(/^const (\w+) = (?:named|lazy)\(\(\) => import\('([^']+)'\)(?:, '(\w+)'|\.then\(\(m\) => \(\{ default: m\.(\w+) \}\)\))/gm)) screens.set(m[1], `${m[2]}#${m[3] ?? m[4]}`)
  return [...src.matchAll(/<Route path=":ds\/([^"]+)" element=\{page\((.*?)\)\} \/>/g)].map((m) => ({
    path: m[1], module: /RequireModule module="(\w+)"/.exec(m[2])?.[1], tool: /RequireTool id="(\w+)"/.exec(m[2])?.[1], note: /note="([^"]+)"/.exec(m[2])?.[1],
    screen: screens.get([...m[2].matchAll(/<(\w+)/g)].map((x) => x[1]).find((x) => screens.has(x))!)!,
  })).sort((a, b) => (a.path < b.path ? -1 : 1))
})()
const BADGE: Record<string, string> = { submissions: 'new', discussions: 'unread' }
const toolList = (): Any[] => [nav.DASHBOARD_NAV, ...nav.PROJECT_NAV].map((t: Any) => ({ id: t.id, label: t.label, icon: icon(t.icon), section: t.section, hint: t.hint, help: TOOL_HELP[t.id], ...(BADGE[t.id] ? { badge: BADGE[t.id] } : {}) }))
const routeOutcome = (p: Any, r: Any) => (r.module && !p.moduleOn(r.module) ? `module ${r.module} is off` : r.tool && !nav.navAllowed(p, { perm: nav.PROJECT_NAV.find((t: Any) => t.id === r.tool).perm }) ? 'role' : 'ok')
const sidebar = (p: Any) => groupNav(nav.PROJECT_NAV.filter((t: Any) => nav.navShown(p, { waiting: 0 }, t)), topTools(PLUGINS)).map((g: Any) => `${g.section.label}: ${g.items.map((x: Any) => x.id ?? `${x.plugin}/${x.name}`).join(' ')}`)
const palette = (p: Any) => nav.allTools(p).map((t: Any) => t.id).join(' ')
const defaults = (p: Any) => roleDefaults({ admin: p.perms.has('admin'), can: p.can }).join(' ')
const helpOf = (section: string) => TOOL_HELP[section]
const isProjectSection = (s: string) => nav.PROJECT_SECTIONS.has(s)

// ------------------------------------------------------------------------------------------------ settings
const ITEM_TABS = ['data/datasets', 'data/backups', 'ai/instructions', 'ai/calls', 'ai/agents', 'members/members', 'members/profiles']
const settingsList = (): Any[] => nav.SETTINGS_SECTIONS.map((s: Any) => ({ id: s.id, label: s.label, icon: icon(s.icon), group: s.group, hint: s.hint, ...(s.tabs ? { tabs: s.tabs.map((t: Any) => `${t.id}: ${t.label}`) } : {}) }))
const settingsSeen = (p: Any): string[] => nav.SETTINGS_GROUPS.map((g: string) => `${g}: ${nav.visibleSettings(p).filter((s: Any) => s.group === g).map((s: Any) => s.id + (s.tabs ? `[${s.tabs.map((t: Any) => t.id).join(' ')}]` : '')).join(' ')}`)
const settingsSearch = (p: Any, q: string) => searchSettings(nav.visibleSettings(p), q).map((h: Any) => (h.tab ? `${h.id}/${h.tab.id}` : h.id)).join(' ')
/** What settings/<address> answers: the screen, a module that is off, no such section, or another address. */
function settingsAt(p: Any, address: string): string {
  const [section, sub, item] = address.split('/').filter(Boolean)
  if (section === 'plugin-settings') return sub ? `plugin settings${item ? ' (item)' : ''}` : `→ ${nav.visibleSettings(p).some((s: Any) => s.id === 'plugins') ? 'plugins' : nav.visibleSettings(p)[0]?.id ?? 'members'}`
  const sec = nav.SETTINGS_SECTIONS.find((s: Any) => s.id === section)
  if (sec?.module && !p.moduleOn(sec.module)) return `module ${sec.module} is off`
  const offTab = sec?.tabs?.find((t: Any) => t.id === sub)
  if (offTab?.module && !p.moduleOn(offTab.module)) return `module ${offTab.module} is off`
  const sections = nav.visibleSettings(p)
  const current = sections.find((s: Any) => s.id === section)
  if (section && !sec) return 'unknown'
  if (!current) return `→ ${sections[0]?.id ?? 'members'}`
  const tab = current.tabs?.find((t: Any) => t.id === sub) ?? current.tabs?.[0]
  if (current.tabs && sub && tab?.id !== sub) return `→ ${current.id}`
  const key = tab ? `${current.id}/${tab.id}` : current.id
  if (item && !ITEM_TABS.includes(key)) return `→ ${current.id}/${sub}`
  return `${key}${item ? ' (item)' : ''}`
}
const SETTINGS_ADDRESSES = ['', 'nothing', 'nothing/at/all', 'plugin-settings', 'plugin-settings/seo', 'plugin-settings/seo/analysis', ...nav.SETTINGS_SECTIONS.flatMap((s: Any) => [s.id, ...(s.tabs ? [`${s.id}/nothing`, ...s.tabs.flatMap((t: Any) => [`${s.id}/${t.id}`, `${s.id}/${t.id}/one`])] : [`${s.id}/one`])])]

// ------------------------------------------------------------------------------------------------ server admin
const adminList = (): Any[] => admin.ADMIN_NAV.map((g: Any) => ({ id: g.id, label: g.label, items: g.items.map((i: Any) => ({ id: i.id, label: i.label, icon: icon(i.icon), hint: i.hint, keywords: i.keywords, ...(i.wide ? { wide: true } : {}),
  ...Object.fromEntries((['subs', 'tabs', 'sections'] as const).filter((k) => i[k]).map((k) => [k, i[k].map((s: Any) => ({ id: s.id, label: s.label, hint: s.hint, keywords: s.keywords, ...(s.wide ? { wide: true } : {}) }))])) })) }))
const ADMIN_STATES: Record<string, Any> = Object.fromEntries(Object.entries(MODULE_STATES).flatMap(([m, on]) => [
  [`organizations, modules ${m}`, { organizations: true, on }], [`one organization, modules ${m}`, { organizations: true, on, one: 'Acme' }]]).concat([['no organizations, modules all', { organizations: false, on: MODULES }]] as Any))
function adminGroups(e: Any): Any[] {
  const moduleOn = (m: string) => e.on.includes(m)
  const base = admin.visibleAdminNav({ organizations: e.organizations, moduleOn })
  if (!e.one) return base
  const at = base.findIndex((g: Any) => g.id === 'people') + 1
  return [...base.slice(0, at), admin.organizationGroup(e.one, moduleOn), ...base.slice(at)]
}
const adminSeen = (e: Any): string[] => adminGroups(e).map((g: Any) => `${g.label}: ${g.items.map((i: Any) => i.id + (i.subs ? `[${i.subs.map((s: Any) => s.id).join(' ')}]` : '')).join(' ')}`)
const adminGoTo = (e: Any): string[] => admin.adminDestinations(adminGroups(e).flatMap((g: Any) => g.items)).map((d: Any) => `${d.trail} › ${d.label} → ${d.to}`)
function adminAt(e: Any, address: string): string {
  const [tab, sub] = address.split('/').filter(Boolean)
  const known = admin.findAdminItem(tab)
  const items = adminGroups(e).flatMap((g: Any) => g.items)
  const current = items.find((i: Any) => admin.adminItemOwns(i, tab))
  if (tab && !known) return 'unknown'
  if (!current && known?.module) return `module ${known.module} is off`
  if (!current) return `→ ${items[0].id}`
  if (current.subs && sub && !current.subs.some((s: Any) => s.id === sub)) return `→ ${current.id}`
  const page = current.subs ? current.subs.find((s: Any) => s.id === sub) ?? current.subs[0] : null
  return `${current.id}${page ? `/${page.id}` : ''}${page?.wide ?? known.wide ? ' (wide)' : ''}`
}
const ADMIN_ADDRESSES = ['', 'nothing', 'plugins', 'plugins/seo', 'users/u1', 'ai/calls/aic_1', ...admin.ADMIN_NAV.flatMap((g: Any) => g.items.flatMap((i: Any) => [i.id, ...(i.subs ?? []).map((s: Any) => `${i.id}/${s.id}`), ...(i.subs ? [`${i.id}/nothing`] : [])]))]

// ------------------------------------------------------------------------------------------------ an organization, the account
const orgList = (): Any[] => orgs.ORG_SECTIONS.map((s: Any) => ({ id: s.id, label: s.label, ...(s.adminLabel ? { adminLabel: s.adminLabel } : {}), icon: icon(s.icon), group: s.group, hint: s.hint, ...(s.tool ? { tool: true } : {}) }))
const ORG_PEOPLE: Record<string, Any> = { administrator: orgs.orgAccess('administrator', false), developer: orgs.orgAccess('developer', false), member: orgs.orgAccess('member', false), 'project member': orgs.orgAccess(null, false), 'instance admin': orgs.orgAccess(null, true) }
const orgSections = (a: Any, on: string[]): Any[] => orgs.visibleOrgSections(a, (m: string) => on.includes(m))
const orgSeen = (a: Any, on: string[]) => [`tools: ${orgSections(a, on).filter((s) => s.tool).map((s) => s.id).join(' ')}`, ...orgs.ORG_SECTION_GROUPS.map((g: string) => `${g}: ${orgSections(a, on).filter((s) => !s.tool && s.group === g).map((s) => s.id).join(' ')}`)]
function orgAt(a: Any, on: string[], section: string): string {
  const seen = orgSections(a, on)
  if (section && !orgs.ORG_SECTIONS.some((s: Any) => s.id === section)) return 'unknown'
  return seen.some((s) => s.id === section) ? section : `→ ${(seen.find((s) => !s.tool) ?? seen[0]).id}`
}
const ORG_ADDRESSES = ['', 'nothing', ...orgs.ORG_SECTIONS.map((s: Any) => s.id)]
/** Where an organization page is in Server admin while the server has one organization. */
const orgInAdmin = () => Object.fromEntries(orgs.ORG_SECTIONS.flatMap((s: Any) => [undefined, 'settings', 'personas', 'one'].map((sub) => [`${s.id}${sub ? `/${sub}` : ''}`, orgs.adminOrgHref(s.id, sub)])))

const ACCOUNT_GROUPS = [['You', ['overview', 'profile', 'notifications']], ['Security', ['security', 'sessions']], ['AI and agents', ['ai', 'chat', 'connections']]] as [string, string[]][]
const accountList = (): Any[] => account.ACCOUNT_SECTIONS.map((s: Any) => ({ id: s.id, label: s.label, icon: icon(s.icon), hint: s.hint }))
const accountSections = (e: Any): Any[] => account.ACCOUNT_SECTIONS.filter((s: Any) => !(e.single && s.id === 'overview') && (s.id !== 'chat' || e.chat))
const accountSeen = (e: Any) => ACCOUNT_GROUPS.map(([g, ids]) => `${g}: ${accountSections(e).filter((s) => ids.includes(s.id)).map((s) => `${s.id} ${account.accountPath(s.id)}`).join(', ')}`)
function accountAt(e: Any, section: string): string {
  if (!section && e.single) return '→ /account/profile'
  const s = accountSections(e).find((x) => x.id === (section || 'overview'))
  return s ? s.id : '→ /account'
}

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
  help: Object.fromEntries(['settings', 'plugins', 'help', 'nothing'].map((s) => [s, helpOf(s) ?? null])),
  tabsOfSeo: toolTabs(PLUGINS[2], PLUGINS).map((t: Any) => `${t.plugin}/${t.name}`),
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
    search: Object.fromEntries(['webhook', 'API tokens', 'retention', 'agents', 'nothing like this'].map((q) => [q, settingsSearch(p, q)])),
  })),
  serverAdminStates: each(Object.entries(ADMIN_STATES), (e) => ({ groups: adminSeen(e), ...(e.on !== MODULE_STATES.some && { goTo: adminGoTo(e).filter((_, i) => e.one || i === 0) }), answers: answers(ADMIN_ADDRESSES, (a) => adminAt(e, a)) })),
  organizationPeople: Object.fromEntries(Object.entries(ORG_PEOPLE).flatMap(([who, a]) => Object.entries(MODULE_STATES).map(([m, on]) => [`${who}, modules ${m}`, { sections: orgSeen(a, on), answers: answers(ORG_ADDRESSES, (s) => orgAt(a, on, s)) }]))),
  accountStates: each([['several organizations', { single: false, chat: true }], ['one organization, no chat', { single: true, chat: false }]], (e: Any) => ({ groups: accountSeen(e), answers: answers(['', 'nothing', ...accountList().map((s) => s.id)], (s) => accountAt(e, s)) })),
}))

test('the navigation of the Studio per role, module state and level', () => {
  if (process.env.SEPARE_UPDATE_SNAPSHOTS === '1') writeFileSync(FILE, JSON.stringify(actual, null, 1) + '\n')
  const want = JSON.parse(readFileSync(FILE, 'utf8'))
  for (const k of new Set([...Object.keys(want), ...Object.keys(actual)])) assert.deepEqual(actual[k], want[k], k)
})
