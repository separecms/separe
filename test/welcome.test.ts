// TES-778: a person's first minutes in the Studio. The Studio's pure parts (admin/src/lib/welcome.ts: the role the
// welcome speaks to, the first actions, the tour's step filtering, the live agent check) and the server's state per
// person (src/setup/welcome.ts and the routes in src/server/routes/onboarding.ts), with the denial paths.
import { test, after, before, describe } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { TOUR_STEPS, WELCOME_COPY, agentConnectedSince, resolveTour, welcomeActions, welcomeLead, welcomeRole } from '../admin/src/lib/welcome.ts'
import { WELCOME_SINCE_KEY, welcomeOnInvite, welcomeState } from '../src/setup/welcome.ts'

const who = (perms: string[], admin = false) => ({ admin, can: (x: string) => admin || perms.includes(x) })

describe('the Studio side', () => {
  test('the role comes from the permissions: admin, developer or editor', () => {
    assert.equal(welcomeRole(who([], true)), 'admin')
    assert.equal(welcomeRole(who(['content:read', 'content:write', 'schema:write'])), 'developer')
    assert.equal(welcomeRole(who(['content:read', 'content:write'])), 'editor')
    assert.equal(welcomeRole(who(['content:read'])), 'editor', 'a viewer reads the editor\'s welcome')
    assert.notEqual(WELCOME_COPY.editor.lead, WELCOME_COPY.admin.lead)
    // TES-820: the editor's line is for people who publish; a viewer and a contributor read what their role does.
    assert.equal(welcomeLead('editor', who(['content:read', 'content:write', 'content:publish']).can), WELCOME_COPY.editor.lead)
    assert.match(welcomeLead('editor', who(['content:read']).can), /does not change them/)
    assert.match(welcomeLead('editor', who(['content:read', 'content:write']).can), /an editor or admin publishes them/)
    assert.ok(WELCOME_COPY.editor.agent.length < WELCOME_COPY.developer.agent.length + 200)
  })

  test('first actions: two or three per role, only the ones the person may open', () => {
    for (const role of ['editor', 'developer', 'admin'] as const) {
      const n = WELCOME_COPY[role].actions.length
      assert.ok(n >= 2 && n <= 3, `${role}: ${n}`)
    }
    assert.deepEqual(welcomeActions('developer', who(['schema:write']).can).map((a) => a.id), ['schema', 'api'], 'Query needs content:read')
    assert.deepEqual(welcomeActions('admin', who([], true).can).map((a) => a.id), ['members', 'dashboard', 'settings'])
  })

  test('the tour: five steps on the real UI, a missing anchor skips its step, a fallback anchor has its own sentence', () => {
    assert.deepEqual(TOUR_STEPS.map((s) => s.id), ['projects', 'content', 'ask', 'tasks', 'help'])
    const all = resolveTour(TOUR_STEPS, () => true)
    assert.equal(all.length, 5)
    assert.deepEqual(all.map((s) => s.anchor), ['project-switcher', 'nav-content', 'ask', 'nav-tasks', 'help'])
    for (const s of all) assert.ok(s.body.length > 10 && !/\.\s+\S/.test(s.body.trim()), `one sentence: ${s.body}`)
    // Classic with nothing waiting and the AI module off: Tasks falls back to Search, Ask is left out.
    const quiet = resolveTour(TOUR_STEPS, (a) => ['project-switcher', 'nav-content', 'search', 'help'].includes(a))
    assert.deepEqual(quiet.map((s) => `${s.id}@${s.anchor}`), ['projects@project-switcher', 'content@nav-content', 'tasks@search', 'help@help'])
    assert.match(quiet[2].body, /Search/)
    // Calm: Help is in the account menu.
    const calm = resolveTour(TOUR_STEPS, (a) => a === 'account')
    assert.deepEqual(calm.map((s) => s.anchor), ['account'])
    assert.match(calm[0].body, /menu/)
    // A collapsed or narrow window: nothing to show.
    assert.deepEqual(resolveTour(TOUR_STEPS, () => false), [])
  })

  test('the agent step sees a first call, a new connection and a call in the last minute', () => {
    const t0 = Date.parse('2026-12-11T10:00:00Z')
    const iso = (ms: number) => new Date(t0 + ms).toISOString()
    assert.equal(agentConnectedSince(undefined, t0), false)
    assert.equal(agentConnectedSince({ tokens: [{ lastUsedAt: null }], grants: [] }, t0), false)
    assert.equal(agentConnectedSince({ tokens: [{ lastUsedAt: iso(-3600_000) }], grants: [] }, t0), false, 'used an hour ago')
    assert.equal(agentConnectedSince({ tokens: [{ lastUsedAt: iso(-30_000) }], grants: [] }, t0), true, 'the last use is written at most once a minute')
    assert.equal(agentConnectedSince({ tokens: [{ lastUsedAt: iso(5_000) }], grants: [] }, t0), true)
    assert.equal(agentConnectedSince({ tokens: [], grants: [{ createdAt: iso(2_000), lastUsedAt: null }] }, t0), true, 'an app connected with OAuth')
    assert.equal(agentConnectedSince({ tokens: [], grants: [{ createdAt: iso(-90_000_000), lastUsedAt: null }] }, t0), false)
  })
})

describe('the state per person', async () => {
  const h = await securityHarness()
  after(() => h.cleanup())
  const { app, call, pid } = h
  let editor: Awaited<ReturnType<typeof h.member>>
  let other: Awaited<ReturnType<typeof h.member>>
  before(async () => {
    editor = await h.member('editor@welcome.test', 'editor')
    other = await h.member('other@welcome.test', 'editor')
  })

  test('a new person: due; finishing stores it and it is not due again (another device reads the same)', async () => {
    const r = await call('GET', '/v1/auth/onboarding', editor)
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.due, true)
    assert.deepEqual(r.json.tour, { status: null, at: null, seen: [] })
    const done = await call('PATCH', '/v1/auth/onboarding', { ...editor, body: { welcome: 'done', agent: 'skipped' } })
    assert.equal(done.status, 200, done.text)
    assert.equal(done.json.due, false)
    assert.equal(done.json.welcome.status, 'done')
    assert.equal(done.json.agent.status, 'skipped')
    const tour = await call('PATCH', '/v1/auth/onboarding', { ...editor, body: { tour: 'skipped', seen: ['projects', 'content'] } })
    assert.deepEqual(tour.json.tour.seen, ['projects', 'content'])
    const more = await call('PATCH', '/v1/auth/onboarding', { ...editor, body: { tour: 'done', seen: ['content', 'ask'] } })
    assert.deepEqual(more.json.tour.seen, ['projects', 'content', 'ask'], 'seen steps add up')
    assert.equal(more.json.tour.status, 'done')
    const again = await h.login('editor@welcome.test', 'member-password-1') // another session, another device
    assert.equal((await call('GET', '/v1/auth/onboarding', again)).json.due, false)
  })

  test('bad values change nothing and say what to send', async () => {
    for (const body of [{ welcome: 'maybe' }, { tour: 1 }, { agent: 'done' }, { seen: 'content' }, { seen: ['Not An Id'] }, { colour: 'blue' }]) {
      const r = await call('PATCH', '/v1/auth/onboarding', { ...other, body })
      assert.equal(r.status, 400, JSON.stringify(body))
      assert.equal(r.json.error.code, 'bad_request')
      assert.ok(r.json.error.hint, 'a hint')
    }
    assert.equal((await call('GET', '/v1/auth/onboarding', other)).json.due, true, 'still due')
  })

  test('the person starts over from Help', async () => {
    await call('PATCH', '/v1/auth/onboarding', { ...other, body: { welcome: 'skipped' } })
    assert.equal((await call('GET', '/v1/auth/onboarding', other)).json.due, false)
    const r = await call('DELETE', '/v1/auth/onboarding', other)
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.due, true)
    assert.ok(r.json.resetAt)
    assert.equal((await call('PATCH', '/v1/auth/onboarding', { ...other, body: { welcome: 'done' } })).json.due, false, 'finishing it ends the reset')
  })

  test('an admin resets a member; the member sees it again; recorded in the activity log', async () => {
    const r = await call('DELETE', `/v1/projects/${pid}/members/${editor.user.id}/onboarding`)
    assert.equal(r.status, 200, r.text)
    assert.equal((await call('GET', '/v1/auth/onboarding', editor)).json.due, true)
    const log = await call('GET', `/v1/projects/${pid}/activity?action=member.onboarding_reset`)
    assert.equal(log.status, 200, log.text)
    assert.equal(log.json.total, 1, 'member.onboarding_reset recorded')
    assert.equal(log.json.events[0].target.id, editor.user.id)
  })

  test('denials: an editor cannot reset someone else, a stranger is not a member, tokens and anonymous callers have no person', async () => {
    const denied = await call('DELETE', `/v1/projects/${pid}/members/${other.user.id}/onboarding`, editor)
    assert.equal(denied.status, 403, denied.text)
    const stranger = app.admin.createUser({ email: 'stranger@welcome.test', name: 'Stranger', passwordHash: null, status: 'active' } as never)
    const missing = await call('DELETE', `/v1/projects/${pid}/members/${stranger.id}/onboarding`)
    assert.equal(missing.status, 404, missing.text)
    assert.equal(missing.json.error.code, 'not_member')
    assert.ok(missing.json.error.hint)
    assert.equal((await call('GET', '/v1/auth/onboarding', { anonymous: true })).status, 401)
    const token = await h.token(['content:read'])
    assert.equal((await call('GET', '/v1/auth/onboarding', { token })).status, 401, 'a project token acts for nobody')
    assert.equal((await call('DELETE', `/v1/projects/${pid}/members/${other.user.id}/onboarding`, { token })).status, 403, 'a read token is no admin')
  })

  test('accounts from before the upgrade start as seen; an accepted invitation makes the welcome due', () => {
    const old = { id: 'u-old', createdAt: '2020-01-01T00:00:00.000Z' }
    assert.ok(app.admin.settings.get(WELCOME_SINCE_KEY), 'stored at the first start')
    assert.equal(welcomeState(app, old).due, false)
    welcomeOnInvite(app, old.id)
    assert.equal(welcomeState(app, old).due, true)
    // A person who has finished it keeps it finished when they join another project.
    const seen = { id: editor.user.id, createdAt: editor.user.createdAt }
    app.admin.settings.set(`onboarding:person:${seen.id}`, { welcome: 'done' })
    welcomeOnInvite(app, seen.id)
    assert.equal(welcomeState(app, seen).due, false)
  })

  test('a deleted account takes its row', () => {
    const u = app.admin.createUser({ email: 'gone@welcome.test', name: 'Gone', passwordHash: null, status: 'active' } as never)
    app.admin.settings.set(`onboarding:person:${u.id}`, { welcome: 'done' })
    app.admin.deleteUser(u.id)
    assert.equal(app.admin.settings.get(`onboarding:person:${u.id}`), undefined)
  })
})
