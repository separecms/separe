// TES-624: single-organization mode. While the server has one organization, GET /v1/auth/me says so
// (`singleOrganization`), the Studio hides the switcher and All organizations, Account opens on Profile, and instance
// admins find the organization's sections in Server admin. The mode follows the live count: a second organization brings
// the usual shape back, deleting it returns to one. whoami gives agents the same picture (server.singleOrganization and
// `studio`). Denial: a member who is not an instance admin is pointed to Organization settings, never to Server admin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

test('singleOrganization follows the live organization count, for the admin, a member and whoami', async () => {
  const h = await securityHarness()
  try {
    assert.equal(h.app.identity.orgs.count(), 1, 'a new server has one organization')
    const member = await h.member('single-member@sec.test', 'editor')
    const me = async (who?: { cookie: string; csrf: string }) => (await h.call('GET', '/v1/auth/me', who ? { cookie: who.cookie, csrf: who.csrf } : {})).json
    assert.equal((await me()).singleOrganization, true)
    assert.equal((await me(member)).singleOrganization, true)

    // Agents: whoami says where things are. The instance admin's agent is sent to Server admin › Organization.
    const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'single agent' } })).json.secret as string
    const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { label: 'member agent' } })).json.secret as string
    const whoami = async (token: string) => {
      const r = (await h.call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } } })).json
      assert.ok(!r.result.isError, JSON.stringify(r.result))
      return JSON.parse(r.result.content[0].text)
    }
    let w = await whoami(pat)
    assert.equal(w.server.singleOrganization, true)
    assert.equal(w.studio.singleOrganization, true)
    assert.match(w.studio.organizationSettings, /^Server admin › Organization/)
    assert.equal(w.studio.allOrganizations, null)
    assert.match(w.studio.account, /Profile/)
    assert.match(w.studio.connections, /Account › Connections/)
    if (memberPat) {
      const m = await whoami(memberPat)
      assert.match(m.studio.organizationSettings, /^Organization settings/, 'only instance admins have Server admin')
    }

    // A second organization: the usual shape, at once.
    const second = (await h.call('POST', '/v1/organizations', { body: { name: 'Second', slug: 'second', currentPassword: 'owner-password-1' } }))
    assert.equal(second.status, 201, second.text)
    assert.equal((await me()).singleOrganization, false)
    assert.equal((await me(member)).singleOrganization, false)
    w = await whoami(pat)
    assert.equal(w.server.singleOrganization, false)
    assert.match(w.studio.organizationSettings, /^Organization settings/)
    assert.equal(w.studio.allOrganizations, '/admin/organizations')

    // Deleting it (it has no projects) returns to one.
    const del = await h.call('DELETE', `/v1/organizations/${second.json.organization.id}`, { body: { currentPassword: 'owner-password-1' } })
    assert.ok(del.status < 300, del.text)
    assert.equal((await me()).singleOrganization, true)
  } finally { h.cleanup() }
})
