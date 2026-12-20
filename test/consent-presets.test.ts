// TES-804: the OAuth consent screen's presets and its answer (admin/src/lib/consent.ts). The presets put the scopes in
// plain words; what Allow sends must stay exactly what the screen sent before (the reference below is the code of the
// screen before TES-804). The e2e spec agent-access.spec.ts checks the same request in a browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { approveBody, CONSENT_PRESETS, datasetChoice, datasetsOfExisting, datasetSummary, reachOfExisting, offeredPresets, offersCustom, presetOf, presetScopes, presetUsable, reachSummary, rememberedPreset, rememberPreset, REMEMBERED_PRESETS_MAX } from '../admin/src/lib/consent.ts'

const ALL = ['content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write', 'admin']
const CONTRIBUTOR = ['content:read', 'content:write', 'assets:write', 'discussions:read', 'discussions:write']
const preset = (id: string) => CONSENT_PRESETS.find((p) => p.id === id)!
const set = (...x: string[]) => new Set(x)

test('preset → scopes: each preset ticks the scopes it names that the client asked for', () => {
  assert.deepEqual(presetScopes(preset('read'), ALL), ['content:read'])
  assert.deepEqual(presetScopes(preset('drafts'), ALL), ['content:read', 'content:write', 'assets:write'])
  assert.deepEqual(presetScopes(preset('publish'), ALL), ['content:read', 'content:write', 'assets:write', 'content:publish'])
  // A client that asked for less gets less: no assets here, and content:read only when asked (it is granted anyway).
  assert.deepEqual(presetScopes(preset('drafts'), ['content:read', 'content:write']), ['content:read', 'content:write'])
  assert.deepEqual(presetScopes(preset('read'), ['content:write']), [])
  // Never publishing or admin unless the preset says so.
  for (const p of CONSENT_PRESETS) assert.ok(!presetScopes(p, ALL).includes('admin'))
  assert.ok(!presetScopes(preset('drafts'), ALL).includes('content:publish'))
})

test('the offered presets follow the request; Custom only when there is more than reading', () => {
  assert.deepEqual(offeredPresets(ALL).map((p) => p.id), ['read', 'drafts', 'publish'])
  assert.deepEqual(offeredPresets(['content:read', 'content:write']).map((p) => p.id), ['read', 'drafts'])
  assert.deepEqual(offeredPresets(['content:read']).map((p) => p.id), ['read'])
  assert.equal(offersCustom(['content:read']), false)
  assert.equal(offersCustom(['content:read', 'content:write']), true)
  // The role decides whether a preset can be chosen.
  assert.equal(presetUsable(preset('publish'), set(...CONTRIBUTOR)), false)
  assert.equal(presetUsable(preset('drafts'), set(...CONTRIBUTOR)), true)
  assert.equal(presetUsable(preset('read'), set()), true)
  assert.equal(CONSENT_PRESETS.filter((p) => p.recommended).map((p) => p.id).join(), 'drafts')
  assert.equal(preset('publish').risk, 'Makes changes live')
})

test('scopes → preset: the server defaults are the recommended preset; anything else is Custom', () => {
  const owner = set(...ALL)
  // The server's defaults: what the client asked for within the contributor set.
  const defaults = ALL.filter((p) => CONTRIBUTOR.includes(p))
  assert.equal(presetOf(defaults, ALL, owner), 'drafts')
  assert.equal(presetOf(['content:read'], ALL, owner), 'read')
  assert.equal(presetOf([], ALL, owner), 'read', 'content:read is granted anyway')
  assert.equal(presetOf(['content:read', 'content:write', 'assets:write', 'content:publish'], ALL, owner), 'publish')
  assert.equal(presetOf(['content:write', 'assets:write'], ALL, owner), 'drafts', 'order and content:read do not matter')
  // Custom: a set no preset grants.
  assert.equal(presetOf(['content:read', 'content:write'], ALL, owner), 'custom')
  assert.equal(presetOf([...defaults, 'admin'], ALL, owner), 'custom')
  assert.equal(presetOf([...defaults, 'schema:write'], ALL, owner), 'custom')
  assert.equal(presetOf(['content:read', 'content:publish'], ALL, owner), 'custom')
  // What the role grants decides: publish ticked but not allowed grants drafts, and says so.
  assert.equal(presetOf(['content:read', 'content:write', 'assets:write', 'content:publish'], ALL, set(...CONTRIBUTOR)), 'drafts')
  // A client that asked only for reading and writing: Drafts is reading and writing.
  assert.equal(presetOf(['content:read', 'content:write'], ['content:read', 'content:write'], owner), 'drafts')
})

// ------------------------------------------------------------------------------------------------ the answer

/** The answer exactly as screens/oauth/Consent.tsx built it before TES-804 (finish() and datasetChoice()). */
function before(o: { single?: { id: string }; reachInput: unknown; perms: string[]; available: Set<string>; limitDs: boolean; scoped: { id: string; datasets: unknown[] }[]; dsByProject: Record<string, string[]>; askAdmin: boolean }) {
  const datasetChoiceOld = (): { datasets: string[] | null; projectDatasets?: Record<string, string[]> | null } => {
    if (!o.limitDs) return { datasets: null }
    const narrowed = o.scoped.filter((p) => (o.dsByProject[p.id] ?? []).length < p.datasets.length)
    if (o.single) return { datasets: narrowed.length ? o.dsByProject[o.single.id] : null }
    return { datasets: null, projectDatasets: narrowed.length ? Object.fromEntries(narrowed.map((p) => [p.id, o.dsByProject[p.id]])) : null }
  }
  const target = o.single ? { projectId: o.single.id } : { organizations: o.reachInput }
  const granted = o.perms.filter((x) => o.available.has(x))
  return { ...target, permissions: granted, ...datasetChoiceOld(), requireApproval: granted.includes('admin') ? o.askAdmin : undefined }
}
const now = (o: Parameters<typeof before>[0]) => {
  const target = o.single ? { projectId: o.single.id } : { organizations: o.reachInput }
  return approveBody(target, o.perms, o.available, datasetChoice(o.limitDs, o.scoped, o.dsByProject, o.single?.id), o.askAdmin)
}

test('Allow sends exactly what it sent before: every target, permission set, dataset choice and admin choice', () => {
  const blog = { id: 'blog', datasets: ['production', 'staging'] }
  const shop = { id: 'shop', datasets: ['production'] }
  const targets = [
    { single: undefined, reachInput: '*', scoped: [blog, shop] },
    { single: undefined, reachInput: [{ id: 'org-a', projects: null }], scoped: [blog, shop] },
    { single: undefined, reachInput: [{ id: 'org-a', projects: ['blog', 'shop'] }], scoped: [blog, shop] },
    { single: { id: 'blog' }, reachInput: [{ id: 'org-a', projects: ['blog'] }], scoped: [blog] },
  ]
  const permSets = [[], ['content:read'], ALL.filter((p) => CONTRIBUTOR.includes(p)), ALL, ['content:write', 'admin'], ['content:publish']]
  const roles = [set(...ALL), set(...CONTRIBUTOR), set('content:read')]
  const datasets = [{ limitDs: false, dsByProject: { blog: ['production', 'staging'], shop: ['production'] } }, { limitDs: true, dsByProject: { blog: ['production', 'staging'], shop: ['production'] } },
    { limitDs: true, dsByProject: { blog: ['staging'], shop: ['production'] } }]
  let n = 0
  for (const t of targets) for (const perms of permSets) for (const available of roles) for (const d of datasets) for (const askAdmin of [false, true]) {
    const o = { ...t, perms, available, ...d, askAdmin }
    assert.deepEqual(now(o), before(o), JSON.stringify({ ...o, available: [...available] }))
    n++
  }
  assert.equal(n, 4 * 6 * 3 * 3 * 2)
})

test('the answer in examples: the recommended preset, one project with one dataset, admin with "Ask me first"', () => {
  const owner = set(...ALL)
  assert.deepEqual(approveBody({ organizations: '*' }, presetScopes(preset('drafts'), ALL), owner, datasetChoice(false, [], {}), false),
    { organizations: '*', permissions: ['content:read', 'content:write', 'assets:write'], datasets: null, requireApproval: undefined })
  assert.deepEqual(approveBody({ projectId: 'blog' }, ['content:read'], owner, datasetChoice(true, [{ id: 'blog', datasets: ['production', 'staging'] }], { blog: ['staging'] }, 'blog'), false),
    { projectId: 'blog', permissions: ['content:read'], datasets: ['staging'], requireApproval: undefined })
  assert.deepEqual(approveBody({ organizations: '*' }, ['content:read', 'admin'], owner, datasetChoice(false, [], {}), true),
    { organizations: '*', permissions: ['content:read', 'admin'], datasets: null, requireApproval: true })
  // A permission the role does not have is never sent.
  assert.deepEqual(approveBody({ organizations: '*' }, ['content:read', 'content:publish'], set('content:read'), datasetChoice(false, [], {}), true).permissions, ['content:read'])
  // Several projects, one narrowed: only that one is named.
  assert.deepEqual(datasetChoice(true, [{ id: 'blog', datasets: ['production', 'staging'] }, { id: 'shop', datasets: ['production'] }], { blog: ['production'], shop: ['production'] }),
    { datasets: null, projectDatasets: { blog: ['production'] } })
})

test('the Where summary: projects and datasets in one line', () => {
  const orgs = [{ id: 'a', name: 'Acme' }, { id: 'b', name: 'Beta' }]
  const projects = [{ id: 'p1', name: 'Blog', organizationId: 'a' }, { id: 'p2', name: 'Shop', organizationId: 'a' }, { id: 'p3', name: 'Docs', organizationId: 'b' }, { id: 'p4', name: 'Old', organizationId: 'b', archived: true }]
  assert.equal(reachSummary({ all: true, orgs: {} }, orgs, projects), 'All my projects')
  assert.equal(reachSummary({ all: true, orgs: {} }, orgs, projects, true), 'All projects on this server')
  assert.equal(reachSummary({ all: false, orgs: { a: null, b: ['p3'] } }, orgs, projects), 'Acme: all projects; Beta: Docs')
  assert.equal(reachSummary({ all: false, orgs: { a: [] } }, orgs, projects), 'Acme: none yet')
  assert.equal(reachSummary({ all: false, orgs: {} }, orgs, projects), 'No projects chosen yet')
  assert.equal(reachSummary({ all: false, orgs: { a: ['p1', 'p2'] } }, [orgs[0]], projects), 'Blog and Shop')
  assert.equal(reachSummary({ all: false, orgs: { a: null } }, [orgs[0]], projects), 'All projects')
  assert.equal(datasetSummary(false, {}), 'Every dataset my role can use')
  assert.equal(datasetSummary(true, { p1: ['production', 'staging'] }, 'p1'), 'production, staging')
  assert.equal(datasetSummary(true, {}), 'Chosen datasets per project')
})

// ------------------------------------------------------------------------------------------------ the last choice (TES-805)

test('the last preset per app: a preselection that gives exactly what clicking the preset gives', () => {
  const owner = set(...ALL)
  let stored: unknown = {}
  stored = rememberPreset(stored, 'client-a', 'publish')
  stored = rememberPreset(stored, 'client-b', 'read')
  assert.deepEqual(stored, { 'client-a': 'publish', 'client-b': 'read' })
  // Restored for the same app only; another app gets the server's defaults (null: the screen keeps them).
  assert.equal(rememberedPreset(stored, 'client-a', ALL, owner)?.id, 'publish')
  assert.equal(rememberedPreset(stored, 'client-c', ALL, owner), null)
  // The answer with the restored preset is the answer of a click on it: the same body, nothing more.
  const restored = rememberedPreset(stored, 'client-a', ALL, owner)!
  for (const role of [owner, set(...CONTRIBUTOR), set('content:read')]) {
    assert.deepEqual(approveBody({ organizations: '*' }, presetScopes(restored, ALL), role, datasetChoice(false, [], {}), false),
      approveBody({ organizations: '*' }, presetScopes(preset('publish'), ALL), role, datasetChoice(false, [], {}), false))
  }
  // Not offered by this request (the app asks for less now) or not allowed by the role: the defaults instead.
  assert.equal(rememberedPreset(stored, 'client-a', ['content:read', 'content:write'], owner), null)
  assert.equal(rememberedPreset(stored, 'client-a', ALL, set(...CONTRIBUTOR)), null)
  // Custom forgets the app's entry; junk in storage is ignored.
  assert.deepEqual(rememberPreset(stored, 'client-a', 'custom'), { 'client-b': 'read' })
  for (const junk of [null, 'publish', ['publish'], { 'client-a': 5 }, { 'client-a': 'admin' }]) assert.equal(rememberedPreset(junk, 'client-a', ALL, owner), null)
  assert.equal(rememberedPreset(JSON.parse('{"__proto__":"publish"}'), 'constructor', ALL, owner), null)
  // At most 20 apps, the oldest goes first; choosing again moves an app to the end.
  let many: Record<string, string> = {}
  for (let i = 0; i < REMEMBERED_PRESETS_MAX + 5; i++) many = rememberPreset(many, `c${i}`, 'read')
  assert.equal(Object.keys(many).length, REMEMBERED_PRESETS_MAX)
  assert.equal(Object.keys(many)[0], 'c5')
  assert.equal(Object.keys(rememberPreset(many, 'c5', 'drafts')).at(-1), 'c5')
})

test('TES-899: an existing connection preselects its reach, never wider than it was', () => {
  const orgs = [{ id: 'o1', personalAgentAccess: true }, { id: 'o2', personalAgentAccess: true }, { id: 'off', personalAgentAccess: false }]
  const projects = [{ id: 'p1', organizationId: 'o1' }, { id: 'p2', organizationId: 'o1' }, { id: 'p3', organizationId: 'o2' }, { id: 'p4', organizationId: 'off' }]
  assert.deepEqual(reachOfExisting({ all: true, organizations: [] }, orgs, projects), { all: true, orgs: {} })
  assert.deepEqual(reachOfExisting({ all: false, organizations: [{ id: 'o1', projects: ['p1'] }] }, orgs, projects), { all: false, orgs: { o1: ['p1'] } })
  assert.deepEqual(reachOfExisting({ all: false, organizations: [{ id: 'o2', projects: null }] }, orgs, projects), { all: false, orgs: { o2: null } })
  // A project the person left, and an organization that turned personal agent access off, are left out.
  assert.deepEqual(reachOfExisting({ all: false, organizations: [{ id: 'o1', projects: ['p1', 'gone'] }, { id: 'off', projects: null }] }, orgs, projects), { all: false, orgs: { o1: ['p1'] } })
  // Nothing left: nothing chosen (Allow waits for the person), never "All my projects".
  assert.deepEqual(reachOfExisting({ all: false, organizations: [{ id: 'off', projects: ['p4'] }] }, orgs, projects), { all: false, orgs: {} })
})

test('TES-899: an existing connection preselects its datasets', () => {
  const projects = [{ id: 'p1', datasets: [{ name: 'production' }, { name: 'staging' }] }, { id: 'p2', datasets: [{ name: 'production' }] }]
  assert.deepEqual(datasetsOfExisting({ datasets: null, projectDatasets: null }, projects), { limit: false, chosen: { p1: ['production', 'staging'], p2: ['production'] } })
  assert.deepEqual(datasetsOfExisting({ datasets: null, projectDatasets: { p1: ['staging'] } }, projects), { limit: true, chosen: { p1: ['staging'], p2: ['production'] } })
  assert.deepEqual(datasetsOfExisting({ datasets: ['staging'], projectDatasets: null }, projects), { limit: true, chosen: { p1: ['staging'], p2: [] } })
})
