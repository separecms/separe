// WS-B identity: custom roles + type scoping, invitations, password reset, 2FA, sessions, users admin, audit, email.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createNetServer, type Socket, type AddressInfo } from 'node:net'
import { createServer as createTlsServer, createSecureContext, TLSSocket } from 'node:tls'
import { createServer as createHttpServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { Mailer, MemoryTransport, SmtpTransport, ResendTransport, PostmarkTransport, buildMime, defaultMailer } from '../src/email/mailer.ts'
import { smtpSend, dotStuff } from '../src/email/smtp.ts'
import { hotp, totpStep, verifyTotp, base32Decode, base32Encode, safeEqual } from '../src/auth/crypto.ts'
import { seal, unseal, sealSecret, openSecret } from '../src/lib/secrets.ts'
import { redact } from '../src/lib/redact.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-identity-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-identity'
const mem = new MemoryTransport()
app.identity.mailer = new Mailer(mem, 'Separe <no-reply@cms.test>')
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))

/** A browser-like client with its own cookie jar and CSRF token. */
class Client {
  cookie = ''
  csrf = ''
  token = ''
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...headers }
    if (this.token) h.authorization = `Bearer ${this.token}`
    else if (this.cookie) { h.cookie = this.cookie; if (this.csrf) h['x-csrf-token'] = this.csrf }
    if (body !== undefined) h['content-type'] = 'application/json'
    const res = await http.request(`http://cms.test${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined })
    const set = res.headers.get('set-cookie')
    if (set?.startsWith('separe_session=')) this.cookie = set.split(';')[0]
    const text = await res.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    if (json?.csrfToken) this.csrf = json.csrfToken
    return { status: res.status, json, headers: res.headers }
  }
  async login(email: string, password: string) {
    const r = await this.call('POST', '/v1/auth/login', { email, password })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    return r
  }
}
const lastMail = (to: string) => [...mem.sent].reverse().find((m) => m.to === to)
const ticketOf = (text: string) => decodeURIComponent(/ticket=([^\s&]+)/.exec(text)![1])
const ticketFromUrl = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get('ticket')!

const owner = new Client()
let pid = ''
const PW = 'owner-password-1'

test('setup: owner, project, schema and content of several types', async () => {
  const s = await owner.call('POST', '/v1/auth/setup', { setupToken: 'setup-identity', email: 'owner@cms.test', password: PW, projectName: 'Site' })
  assert.equal(s.status, 201)
  pid = s.json.project.id
  const schema = { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
    { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
    { name: 'secret', type: 'document', fields: [{ name: 'note', type: 'string' }] },
  ] }
  assert.equal((await owner.call('POST', `/v1/projects/${pid}/schema/deploy`, { schema })).status, 200)
  assert.equal((await owner.call('POST', `/v1/projects/${pid}/datasets`, { name: 'internal', visibility: 'private' })).status, 201)
  for (const ds of ['production', 'internal']) {
    const r = await owner.call('POST', `/p/${pid}/v1/data/actions/${ds}`, { actions: [
      { actionType: 'sanity.action.document.create', publishedId: 'a1', attributes: { _type: 'author', name: 'Ann' } }, { actionType: 'sanity.action.document.publish', publishedId: 'a1' },
      { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hello', author: 'a1' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
      { actionType: 'sanity.action.document.create', publishedId: 's1', attributes: { _type: 'secret', note: 'launch code' } }, { actionType: 'sanity.action.document.publish', publishedId: 's1' },
      { actionType: 'sanity.action.document.create', publishedId: 's2', attributes: { _type: 'secret', note: 'draft only' } },
    ] })
    assert.equal(r.status, 200, JSON.stringify(r.json))
  }
})

// ------------------------------------------------------------------------------------------------ roles + type scope
let blogRole = ''
const editor = new Client()

test('custom roles: validation, creation, built-ins listed', async () => {
  const bad = await owner.call('POST', `/v1/projects/${pid}/roles`, { name: 'Boss', permissions: ['admin'] })
  assert.equal(bad.status, 400)
  assert.equal((await owner.call('POST', `/v1/projects/${pid}/roles`, { name: 'editor', permissions: ['content:read'] })).status, 400)
  assert.equal((await owner.call('POST', `/v1/projects/${pid}/roles`, { name: 'X', permissions: ['content:read'], datasets: ['nope'] })).status, 400)
  const r = await owner.call('POST', `/v1/projects/${pid}/roles`, {
    name: 'Blog editor', description: 'Posts and categories', permissions: ['content:read', 'content:write', 'content:publish'],
    types: { read: ['author', 'event'], write: ['post', 'category'] },
  })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  blogRole = r.json.role.id
  assert.deepEqual(r.json.role.types.write, ['post', 'category'])
  assert.deepEqual(new Set(r.json.role.types.read), new Set(['author', 'event', 'post', 'category']), 'write within read (normalized)')
  assert.match(r.json.warnings[0], /event/)
  assert.equal((await owner.call('POST', `/v1/projects/${pid}/roles`, { name: 'blog EDITOR', permissions: ['content:read'] })).status, 409)
  const list = await owner.call('GET', `/v1/projects/${pid}/roles`)
  assert.deepEqual(list.json.builtin.map((b: any) => b.id), ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer'])
  assert.equal(list.json.roles[0].name, 'Blog editor')
})

test('invite with a custom role, accept as a new account', async () => {
  const inv = await owner.call('POST', `/v1/projects/${pid}/invitations`, { email: 'Blog@CMS.test', roleId: blogRole })
  assert.equal(inv.status, 201, JSON.stringify(inv.json))
  assert.equal(inv.json.invitation.email, 'blog@cms.test')
  assert.equal(inv.json.invitation.roleLabel, 'Blog editor')
  const mail = lastMail('blog@cms.test')!
  assert.match(mail.subject, /invited to Site/)
  assert.match(mail.html!, /Accept invitation/)
  assert.equal(ticketOf(mail.text), ticketFromUrl(inv.json.inviteUrl))
  // TES-680: the ticket travels in the fragment (never in a request line, an access log or a Referer), not the query.
  assert.match(inv.json.inviteUrl, /^http:\/\/cms\.test\/admin\/accept#ticket=[A-Za-z0-9_-]{43}$/)
  assert.ok(mail.text.includes(inv.json.inviteUrl) && !/\?ticket=/.test(mail.text))
  const preview = await new Client().call('POST', '/v1/auth/accept-invite/check', { ticket: ticketOf(mail.text) })
  assert.equal(preview.json.invitation.project.name, 'Site')
  assert.equal(preview.json.invitation.accountExists, false)
  assert.equal((await editor.call('POST', '/v1/auth/accept-invite', { ticket: ticketOf(mail.text), password: 'short' })).status, 400)
  const acc = await editor.call('POST', '/v1/auth/accept-invite', { ticket: ticketOf(mail.text), password: 'blog-editor-pw', name: 'Bea' })
  assert.equal(acc.status, 200, JSON.stringify(acc.json))
  assert.equal(acc.json.projectId, pid)
  // single use
  assert.equal((await new Client().call('POST', '/v1/auth/accept-invite', { ticket: ticketOf(mail.text), password: 'blog-editor-pw' })).status, 400)
  const info = await editor.call('GET', `/v1/projects/${pid}`)
  assert.equal(info.json.customRole.name, 'Blog editor')
  assert.deepEqual(info.json.scope.types.write, ['post', 'category'])
  assert.deepEqual(new Set(info.json.scope.types.read), new Set(['author', 'event', 'post', 'category', 'separe.privateMedia'])) // TES-982: a member who reads content sees private media
  assert.ok(!info.json.permissions.includes('admin'))
})

test('type scope: queries and document reads never show unreadable types', async () => {
  const q = async (ds: string, query: string, perspective = 'raw') =>
    (await editor.call('GET', `/p/${pid}/v1/data/query/${ds}?query=${encodeURIComponent(query)}&perspective=${perspective}`)).json
  assert.deepEqual([...new Set((await q('production', '*{_type}')).result.map((d: any) => d._type))].sort(), ['author', 'post'])
  assert.equal((await q('production', 'count(*[_type == "secret"])')).result, 0)
  assert.equal((await q('production', 'count(*[_type == "secret"])', 'drafts')).result, 0)
  assert.equal((await q('internal', 'count(*[_type == "secret"])', 'published')).result, 0, 'private dataset: published reads are scoped too')
  // Published reads of public datasets stay public (anonymous could read them anyway).
  assert.equal((await q('production', 'count(*[_type == "secret"])', 'published')).result, 1)
  // No leaks through sub-queries or references()
  assert.deepEqual((await q('production', '*[_type == "post"][0]{ "s": *[_type == "secret"]._id }')).result, { s: [] })
  // Direct document access
  const docs = await editor.call('GET', `/p/${pid}/v1/data/doc/internal/s1,p1,drafts.s2`)
  assert.deepEqual(docs.json.documents.map((d: any) => d._id), ['p1'])
  assert.equal((await editor.call('GET', `/p/${pid}/v1/data/info/production/s2`)).status, 404)
  assert.equal((await editor.call('GET', `/p/${pid}/v1/data/history/production/documents/s1`)).status, 404)
  assert.equal((await editor.call('GET', `/p/${pid}/v1/data/info/production/a1`)).status, 200)
  // validate endpoint with ids / query is scoped as well
  // (published documents of a public dataset are public anyway; drafts and raw queries are scoped)
  const v = await editor.call('POST', `/p/${pid}/v1/data/validate/production`, { ids: ['drafts.s2', 'p1'], query: '*[_type == "secret"]' })
  assert.deepEqual(v.json.results.map((r: any) => r.id), ['p1'])
  // The owner still sees everything.
  const all = (await owner.call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "secret"])')}&perspective=raw`)).json.result
  assert.equal(all, 2)
})

test('type scope: writes are limited to the role types; hidden documents look missing', async () => {
  const act = (actions: unknown[], ds = 'production') => editor.call('POST', `/p/${pid}/v1/data/actions/${ds}`, { actions })
  const mut = (mutations: unknown[]) => editor.call('POST', `/p/${pid}/v1/data/mutate/production`, { mutations })
  const ok = await act([{ actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'Mine', author: 'a1' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const noSecret = await act([{ actionType: 'sanity.action.document.create', attributes: { _type: 'secret', note: 'x' } }])
  assert.equal(noSecret.status, 403)
  assert.equal(noSecret.json.error.details.type, 'secret')
  // readable but not writable
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'a1', patch: { set: { name: 'Hacked' } } }])).status, 403)
  // hidden: behaves as not found (no type, no content)
  const edit = await act([{ actionType: 'sanity.action.document.edit', publishedId: 's1', patch: { set: { note: 'x' } } }])
  assert.equal(edit.status, 404)
  assert.doesNotMatch(JSON.stringify(edit.json), /secret|launch/)
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: 's1' }])).status, 404)
  assert.equal((await act([{ actionType: 'sanity.action.document.unpublish', publishedId: 's1' }])).status, 404)
  assert.equal((await mut([{ patch: { id: 'drafts.s2', set: { note: 'x' } } }])).status, 404)
  assert.equal((await mut([{ delete: { id: 's1' } }])).status, 404)
  const replace = await mut([{ createOrReplace: { _id: 's1', _type: 'post', title: 'overwrite' } }])
  assert.equal(replace.status, 403) // TES-743 (F8): the refusal of a write the credential may not do, not "exists"
  assert.doesNotMatch(JSON.stringify(replace.json), /secret/)
  // delete-by-query only reaches visible documents
  const byQuery = await mut([{ delete: { query: '*[_type == "secret"]' } }])
  assert.equal(byQuery.status, 200)
  assert.equal(byQuery.json.results.length, 0)
  const ownerCount = (await owner.call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "secret"])')}&perspective=raw`)).json.result
  assert.equal(ownerCount, 2)
  // The issues report is filtered too
  const issues = await editor.call('GET', `/p/${pid}/v1/data/issues/production`)
  assert.ok(issues.json.documents.every((d: any) => d.type !== 'secret'))
})

test('dataset-scoped role and role deletion fallback', async () => {
  assert.equal((await owner.call('PATCH', `/v1/projects/${pid}/roles/${blogRole}`, { datasets: ['production'] })).status, 200)
  assert.equal((await editor.call('GET', `/p/${pid}/v1/data/query/internal?query=*&perspective=raw`)).status, 403)
  assert.equal((await editor.call('POST', `/p/${pid}/v1/data/actions/internal`, { actions: [{ actionType: 'sanity.action.document.create', attributes: { _type: 'post', title: 'x' } }] })).status, 403)
  const info = await editor.call('GET', `/v1/projects/${pid}`)
  assert.deepEqual(info.json.datasets.map((d: any) => d.name), ['production'])
  // Members list shows the custom role
  const members = await owner.call('GET', `/v1/projects/${pid}/members`)
  const bea = members.json.members.find((m: any) => m.email === 'blog@cms.test')
  assert.equal(bea.roleName, 'Blog editor')
  // A temporary role is deleted: its member falls back to viewer (least privilege)
  const tmp = await owner.call('POST', `/v1/projects/${pid}/roles`, { name: 'Temp', permissions: ['content:read', 'content:write'] })
  assert.equal((await owner.call('PATCH', `/v1/projects/${pid}/members/${bea.id}`, { roleId: tmp.json.role.id })).status, 200)
  assert.equal((await owner.call('DELETE', `/v1/projects/${pid}/roles/${tmp.json.role.id}`)).status, 200)
  const after = await editor.call('GET', `/v1/projects/${pid}`)
  assert.equal(after.json.role, 'viewer')
  assert.equal(after.json.customRole, undefined)
  assert.equal((await editor.call('POST', `/p/${pid}/v1/data/actions/production`, { actions: [{ actionType: 'sanity.action.document.create', attributes: { _type: 'post', title: 'x' } }] })).status, 403)
  // back to the blog role for later tests
  assert.equal((await owner.call('PATCH', `/v1/projects/${pid}/members/${bea.id}`, { roleId: blogRole })).status, 200)
  // non-admins cannot manage roles
  assert.equal((await editor.call('POST', `/v1/projects/${pid}/roles`, { name: 'Mine', permissions: ['content:read'] })).status, 403)
})

// ------------------------------------------------------------------------------------------------ invitation lifecycle
test('invitations: list, resend rotates the link, revoke, expiry', async () => {
  const inv = await owner.call('POST', `/v1/projects/${pid}/invitations`, { email: 'new@cms.test', role: 'editor' })
  const first = ticketFromUrl(inv.json.inviteUrl)
  const list = await owner.call('GET', `/v1/projects/${pid}/invitations?status=pending`)
  assert.ok(list.json.invitations.some((i: any) => i.email === 'new@cms.test' && i.status === 'pending' && i.invitedByName))
  assert.ok(!JSON.stringify(list.json).includes(first), 'ticket is never listed')
  const re = await owner.call('POST', `/v1/projects/${pid}/invitations/${inv.json.invitation.id}/resend`)
  assert.equal(re.status, 200)
  assert.equal(re.json.invitation.sendCount, 2)
  const second = ticketFromUrl(re.json.inviteUrl)
  assert.notEqual(first, second)
  assert.equal((await new Client().call('POST', '/v1/auth/accept-invite', { ticket: first, password: 'new-user-pass' })).status, 400)
  assert.equal((await owner.call('DELETE', `/v1/projects/${pid}/invitations/${inv.json.invitation.id}`)).status, 200)
  const revoked = await new Client().call('POST', '/v1/auth/accept-invite', { ticket: second, password: 'new-user-pass' })
  assert.equal(revoked.status, 400)
  assert.match(revoked.json.error.message, /revoked/)
  assert.equal((await owner.call('DELETE', `/v1/projects/${pid}/invitations/${inv.json.invitation.id}`)).status, 409)
  // expiry
  const inv2 = await owner.call('POST', `/v1/projects/${pid}/invitations`, { email: 'late@cms.test', role: 'viewer' })
  app.admin.db.prepare('UPDATE invitations SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', inv2.json.invitation.id)
  const exp = await new Client().call('POST', '/v1/auth/accept-invite', { ticket: ticketFromUrl(inv2.json.inviteUrl), password: 'late-user-pass' })
  assert.equal(exp.status, 400)
  assert.match(exp.json.error.message, /expired/)
  const l2 = await owner.call('GET', `/v1/projects/${pid}/invitations`)
  assert.equal(l2.json.invitations.find((i: any) => i.id === inv2.json.invitation.id).status, 'expired')
  // resend revives an expired invitation
  const re2 = await owner.call('POST', `/v1/projects/${pid}/invitations/${inv2.json.invitation.id}/resend`)
  assert.equal(re2.json.invitation.status, 'pending')
  // duplicate members and owner invites by non-owners
  assert.equal((await owner.call('POST', `/v1/projects/${pid}/invitations`, { email: 'blog@cms.test', role: 'viewer' })).status, 409)
  assert.equal((await owner.call('POST', `/v1/projects/${pid}/invitations`, { email: 'not-an-email', role: 'viewer' })).status, 400)
})

test('invitations: accepting attaches to an existing account (signed in, same email)', async () => {
  // A second project the blog editor is not a member of yet
  const p2 = await owner.call('POST', '/v1/projects', { name: 'Shop' })
  const pid2 = p2.json.project.id
  const inv = await owner.call('POST', `/v1/projects/${pid2}/invitations`, { email: 'blog@cms.test', role: 'editor' })
  const ticket = ticketFromUrl(inv.json.inviteUrl)
  const preview = await new Client().call('POST', '/v1/auth/accept-invite/check', { ticket })
  assert.equal(preview.json.invitation.accountExists, true)
  const anon = await new Client().call('POST', '/v1/auth/accept-invite', { ticket, password: 'whatever-pass-1' })
  assert.equal(anon.status, 409)
  assert.equal(anon.json.error.code, 'login_required')
  const wrong = await owner.call('POST', '/v1/auth/accept-invite', { ticket })
  assert.equal(wrong.status, 403)
  assert.equal(wrong.json.error.code, 'email_mismatch')
  const ok = await editor.call('POST', '/v1/auth/accept-invite', { ticket })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const me = await editor.call('GET', '/v1/auth/me')
  assert.equal(me.json.projects.find((p: any) => p.id === pid2).role, 'editor')
  // password unchanged
  await new Client().login('blog@cms.test', 'blog-editor-pw')
  // POST /members with an unknown email creates an invitation (no placeholder user)
  const m = await owner.call('POST', `/v1/projects/${pid2}/members`, { email: 'fresh@cms.test', role: 'viewer' })
  assert.equal(m.status, 201)
  assert.equal(m.json.member, null)
  assert.equal(m.json.invitation.status, 'pending')
  assert.equal(app.admin.userByEmail('fresh@cms.test'), undefined)
})

// ------------------------------------------------------------------------------------------------ password reset
test('forgot password: identical responses, emailed single-use link, sessions revoked, rate limited', async () => {
  app.identity.limits.forgotIp.reset(); app.identity.limits.forgotEmail.reset()
  const anon = new Client()
  const before = mem.sent.length
  const unknown = await anon.call('POST', '/v1/auth/forgot-password', { email: 'nobody@cms.test' })
  const known = await anon.call('POST', '/v1/auth/forgot-password', { email: 'BLOG@cms.test' })
  assert.equal(unknown.status, 200)
  assert.deepEqual(unknown.json, known.json, 'no account enumeration')
  await new Promise((r) => setImmediate(r))
  assert.equal(mem.sent.length, before + 1)
  const mail = lastMail('blog@cms.test')!
  assert.match(mail.subject, /Reset your Separe password/)
  const ticket = ticketOf(mail.text)
  assert.equal((await anon.call('POST', '/v1/auth/reset-password/check', { ticket })).json.valid, true)
  assert.equal((await anon.call('POST', '/v1/auth/reset-password/check', { ticket: 'nope' })).json.valid, false)
  // TES-680: the checks take the ticket in the body only (a URL ends up in proxy logs); the check uses nothing up, and
  // another origin is refused like every anonymous auth POST.
  assert.equal((await anon.call('GET', `/v1/auth/reset-password?ticket=${encodeURIComponent(ticket)}`)).status, 404)
  assert.equal((await anon.call('GET', `/v1/auth/invite?ticket=${encodeURIComponent(ticket)}`)).status, 404)
  assert.equal((await anon.call('POST', '/v1/auth/reset-password/check', { ticket }, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await anon.call('POST', '/v1/auth/accept-invite/check', { ticket }, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await anon.call('POST', '/v1/auth/reset-password/check', { ticket })).json.valid, true, 'a check does not use the ticket up')
  assert.equal((await anon.call('POST', '/v1/auth/reset-password', { ticket, password: 'short' })).status, 400)
  // a reset ticket can never be used as an invite (no 2FA bypass through accept-invite)
  assert.equal((await anon.call('POST', '/v1/auth/accept-invite', { ticket, password: 'reset-via-invite' })).status, 400)
  const ok = await anon.call('POST', '/v1/auth/reset-password', { ticket, password: 'brand-new-pass-1' })
  assert.equal(ok.status, 200)
  assert.equal((await editor.call('GET', '/v1/auth/me')).status, 401, 'existing sessions are revoked')
  assert.equal((await anon.call('POST', '/v1/auth/reset-password', { ticket, password: 'another-pass-12' })).status, 400, 'single use')
  await editor.login('blog@cms.test', 'brand-new-pass-1')
  // rate limits: per address silently, per IP with 429
  for (let i = 0; i < 3; i++) await anon.call('POST', '/v1/auth/forgot-password', { email: `x${i}@cms.test` })
  const limited = await anon.call('POST', '/v1/auth/forgot-password', { email: 'blog@cms.test' })
  assert.equal(limited.status, 429)
  app.identity.limits.forgotIp.reset()
  // expired tickets are rejected
  const u = app.admin.userByEmail('blog@cms.test')!
  const t = app.identity.store.createTicket(u.id, 'reset', -1000)
  assert.equal((await anon.call('POST', '/v1/auth/reset-password', { ticket: t, password: 'expired-ticket-1' })).status, 400)
  // tickets are stored hashed
  const rows = app.admin.db.prepare('SELECT token_hash FROM user_tickets').all() as { token_hash: string }[]
  assert.ok(rows.every((r) => r.token_hash !== t && /^[0-9a-f]{64}$/.test(r.token_hash)))
  const inv = app.admin.db.prepare('SELECT token_hash FROM invitations').all() as { token_hash: string }[]
  assert.ok(inv.every((r) => /^[0-9a-f]{64}$/.test(r.token_hash)))
})

test('login: wrong password and unknown user look the same; throttled', async () => {
  const c = new Client()
  const a = await c.call('POST', '/v1/auth/login', { email: 'blog@cms.test', password: 'wrong-password' })
  const b = await c.call('POST', '/v1/auth/login', { email: 'ghost@cms.test', password: 'wrong-password' })
  assert.equal(a.status, 401); assert.deepEqual(a.json, b.json)
  for (let i = 0; i < 10; i++) await c.call('POST', '/v1/auth/login', { email: 'ghost@cms.test', password: 'x' })
  const t = await c.call('POST', '/v1/auth/login', { email: 'ghost@cms.test', password: 'x' })
  assert.equal(t.status, 429)
  assert.ok(Number(t.headers.get('retry-after')) > 0)
  app.identity.limits.login.reset(); app.identity.limits.loginEmail.reset()
})

// ------------------------------------------------------------------------------------------------ 2FA
test('TOTP: RFC 6238 vectors, base32, replay window', () => {
  const secret = Buffer.from('12345678901234567890')
  assert.equal(hotp(secret, totpStep(59_000), 8), '94287082')
  assert.equal(hotp(secret, totpStep(1111111109_000), 8), '07081804')
  assert.equal(hotp(secret, totpStep(20000000000_000), 8), '65353130')
  assert.deepEqual(base32Decode(base32Encode(secret)), secret)
  assert.equal(base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI')
  const now = 1_700_000_000_000
  const code = hotp(secret, totpStep(now))
  assert.equal(verifyTotp(secret, code, { now }), totpStep(now))
  assert.equal(verifyTotp(secret, code, { now, lastStep: totpStep(now) }), null, 'replay rejected')
  assert.equal(verifyTotp(secret, hotp(secret, totpStep(now) - 1), { now }), totpStep(now) - 1, 'previous step accepted')
  assert.equal(verifyTotp(secret, hotp(secret, totpStep(now) - 3), { now }), null, 'outside the window')
  assert.equal(verifyTotp(secret, 'abcdef', { now }), null)
})

test('2FA: enrol, login challenge, replay protection, recovery codes, throttling, disable', async () => {
  const c = new Client()
  await c.login('blog@cms.test', 'brand-new-pass-1')
  const other = new Client()
  await other.login('blog@cms.test', 'brand-new-pass-1')
  assert.equal((await c.call('POST', '/v1/auth/2fa/setup', { password: 'wrong-password' })).status, 403)
  const setup = await c.call('POST', '/v1/auth/2fa/setup', { password: 'brand-new-pass-1' })
  assert.equal(setup.status, 200)
  assert.match(setup.json.otpauthUrl, /^otpauth:\/\/totp\/Separe%20\(cms\.test\)%3Ablog%40cms\.test\?secret=[A-Z2-7]+&issuer=Separe%20\(cms\.test\)/)
  const secret = base32Decode(setup.json.secret)
  // the stored secret is not the plain base32 when SEPARE_SECRET_KEY is set; without a key it is marked plain:
  const row = app.admin.db.prepare('SELECT secret FROM user_totp').get() as { secret: string }
  assert.match(row.secret, /^(plain:|enc:v1:)/)
  assert.equal((await c.call('POST', '/v1/auth/2fa/enable', { code: '000000' })).status, 400)
  const step = totpStep()
  const en = await c.call('POST', '/v1/auth/2fa/enable', { code: hotp(secret, step) })
  assert.equal(en.status, 200, JSON.stringify(en.json))
  assert.equal(en.json.recoveryCodes.length, 10)
  assert.equal((await other.call('GET', '/v1/auth/me')).status, 401, 'other sessions signed out on enrolment')
  assert.equal((await c.call('GET', '/v1/auth/account')).json.twoFactor.enabled, true)
  // login now needs a second factor
  const l = await new Client().call('POST', '/v1/auth/login', { email: 'blog@cms.test', password: 'brand-new-pass-1' })
  assert.equal(l.json.twoFactorRequired, true)
  assert.equal(l.headers.get('set-cookie'), null, 'no session before the second factor')
  const lc = new Client()
  // replay: the code used for enrolment cannot be used again
  assert.equal((await lc.call('POST', '/v1/auth/login/2fa', { challenge: l.json.challenge, code: hotp(secret, step) })).status, 401)
  const next = hotp(secret, step + 1)
  const ok = await lc.call('POST', '/v1/auth/login/2fa', { challenge: l.json.challenge, code: next })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal((await lc.call('GET', '/v1/auth/me')).json.user.email, 'blog@cms.test')
  // the challenge is single use, and the same code cannot log in twice
  assert.equal((await new Client().call('POST', '/v1/auth/login/2fa', { challenge: l.json.challenge, code: next })).status, 401)
  const l2 = await new Client().call('POST', '/v1/auth/login', { email: 'blog@cms.test', password: 'brand-new-pass-1' })
  assert.equal((await new Client().call('POST', '/v1/auth/login/2fa', { challenge: l2.json.challenge, code: next })).status, 401)
  // recovery code works once
  const rc = en.json.recoveryCodes[0]
  const l3 = await new Client().call('POST', '/v1/auth/login', { email: 'blog@cms.test', password: 'brand-new-pass-1' })
  const viaRc = await new Client().call('POST', '/v1/auth/login/2fa', { challenge: l3.json.challenge, recoveryCode: rc.toUpperCase() })
  assert.equal(viaRc.status, 200)
  assert.equal(viaRc.json.recoveryCodesLeft, 9)
  const l4 = await new Client().call('POST', '/v1/auth/login', { email: 'blog@cms.test', password: 'brand-new-pass-1' })
  assert.equal((await new Client().call('POST', '/v1/auth/login/2fa', { challenge: l4.json.challenge, recoveryCode: rc })).status, 401)
  // throttled after repeated wrong codes (the earlier failure above counts too)
  let last = 0
  for (let i = 0; i < 6; i++) {
    const li = await new Client().call('POST', '/v1/auth/login', { email: 'blog@cms.test', password: 'brand-new-pass-1' })
    last = (await new Client().call('POST', '/v1/auth/login/2fa', { challenge: li.json.challenge, code: '123456' })).status
  }
  assert.equal(last, 429)
  app.identity.limits.twoFactor.reset()
  // regenerate and disable need password + current code
  // Simulate the next 30 s window instead of sleeping: rewind the replay marker so the current code is fresh.
  // Use the current step (not step - 1): if the test crosses a 30 s boundary, it is still inside the ±1 window.
  const nowStep = totpStep()
  app.admin.db.prepare('UPDATE user_totp SET last_step = ?').run(nowStep - 1)
  const regen = await lc.call('POST', '/v1/auth/2fa/recovery-codes', { password: 'brand-new-pass-1', code: hotp(secret, nowStep) })
  assert.equal(regen.status, 200)
  assert.equal((await lc.call('GET', '/v1/auth/account')).json.twoFactor.recoveryCodesLeft, 10)
  assert.equal((await lc.call('POST', '/v1/auth/2fa/disable', { password: 'brand-new-pass-1', code: '000000' })).status, 400)
  const dis = await lc.call('POST', '/v1/auth/2fa/disable', { password: 'brand-new-pass-1', recoveryCode: regen.json.recoveryCodes[3] })
  assert.equal(dis.status, 200)
  await new Client().login('blog@cms.test', 'brand-new-pass-1')
  // recovery codes are stored hashed
  assert.equal((app.admin.db.prepare('SELECT COUNT(*) AS n FROM recovery_codes').get() as { n: number }).n, 0)
  await editor.login('blog@cms.test', 'brand-new-pass-1')
})

test('secret sealing with SEPARE_SECRET_KEY, constant-time compare, audit redaction', () => {
  const prev = process.env.SEPARE_SECRET_KEY
  process.env.SEPARE_SECRET_KEY = 'test-key-for-sealing'
  const s = seal('JBSWY3DPEHPK3PXP')
  assert.match(s, /^enc:v1:/)
  assert.equal(unseal(s), 'JBSWY3DPEHPK3PXP')
  // TES-517: one helper, one key and one format for 2FA secrets and stored credentials.
  assert.equal(openSecret(s), 'JBSWY3DPEHPK3PXP')
  assert.equal(unseal(sealSecret('provider-key')), 'provider-key')
  process.env.SEPARE_SECRET_KEY = 'another-key-for-sealing'
  assert.equal(unseal(s), null)
  process.env.SEPARE_SECRET_KEY = 'short'
  assert.equal(unseal(s), null, 'a weak key reads nothing and does not throw')
  // Without a key the server's own secrets are kept as plain:<value>; a credential is refused.
  delete process.env.SEPARE_SECRET_KEY
  assert.equal(seal('JBSWY3DPEHPK3PXP'), 'plain:JBSWY3DPEHPK3PXP')
  assert.equal(unseal('plain:JBSWY3DPEHPK3PXP'), 'JBSWY3DPEHPK3PXP')
  assert.equal(unseal(s), null)
  assert.equal(unseal('JBSWY3DPEHPK3PXP'), null)
  assert.throws(() => sealSecret('provider-key'), /SEPARE_SECRET_KEY is not set/)
  if (prev === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = prev
  assert.equal(safeEqual('abc', 'abc'), true)
  assert.equal(safeEqual('abc', 'abd'), false)
  assert.equal(safeEqual('abc', 'abcd'), false)
  assert.equal(safeEqual(undefined, 'x'), false)
  assert.deepEqual(redact({ label: 'ok', secret: 'x', nested: { password: 'p', v: 'tsk_abc' }, list: [{ ticket: 't' }] }),
    { label: 'ok', secret: '[redacted]', nested: { password: '[redacted]', v: '[redacted]' }, list: [{ ticket: '[redacted]' }] })
})

// ------------------------------------------------------------------------------------------------ account
test('account: sessions list and revoke, password change, email change', async () => {
  const second = new Client()
  await second.login('blog@cms.test', 'brand-new-pass-1')
  const s = await editor.call('GET', '/v1/auth/sessions')
  assert.ok(s.json.sessions.length >= 2)
  const mine = s.json.sessions.find((x: any) => x.current)
  assert.ok(mine)
  const theirs = s.json.sessions.find((x: any) => !x.current)
  assert.equal((await editor.call('DELETE', `/v1/auth/sessions/${theirs.id}`)).status, 200)
  assert.equal((await editor.call('DELETE', '/v1/auth/sessions/zzz')).status, 404)
  await second.login('blog@cms.test', 'brand-new-pass-1')
  assert.equal((await editor.call('POST', '/v1/auth/sessions/revoke-others')).json.ok, true)
  assert.equal((await second.call('GET', '/v1/auth/me')).status, 401)
  // tokens cannot manage accounts
  const tok = await owner.call('POST', `/v1/projects/${pid}/tokens`, { currentPassword: PW, label: 'reader', permissions: ['content:read'] })
  const tc = new Client(); tc.token = tok.json.secret
  assert.equal((await tc.call('GET', '/v1/auth/sessions')).status, 401)
  // password change needs the current password and signs out other sessions
  await second.login('blog@cms.test', 'brand-new-pass-1')
  assert.equal((await editor.call('PATCH', '/v1/auth/me', { password: 'changed-pass-12', currentPassword: 'nope-nope-nope' })).status, 403)
  assert.equal((await editor.call('PATCH', '/v1/auth/me', { password: 'changed-pass-12', currentPassword: 'brand-new-pass-1' })).status, 200)
  assert.equal((await second.call('GET', '/v1/auth/me')).status, 401)
  assert.equal((await editor.call('GET', '/v1/auth/me')).status, 200)
  // only instance admins change their own email; everyone else asks one (Server admin › Users)
  const denied = await editor.call('POST', '/v1/auth/email', { email: 'bea@cms.test', password: 'changed-pass-12' })
  assert.equal(denied.status, 403)
  assert.equal(denied.json.error.code, 'instance_admin_required')
  assert.match(denied.json.error.hint, /Server admin › Users/)
  // a link requested while the editor was an instance admin stops working after the demotion
  const edId = (await editor.call('GET', '/v1/auth/me')).json.user.id
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${edId}`, { isInstanceAdmin: true, currentPassword: PW })).status, 200)
  assert.equal((await editor.call('POST', '/v1/auth/email', { email: 'stale@cms.test', password: 'changed-pass-12' })).status, 200)
  await new Promise((r) => setImmediate(r))
  const stale = lastMail('stale@cms.test')!
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${edId}`, { isInstanceAdmin: false })).status, 200)
  assert.equal((await new Client().call('POST', '/v1/auth/confirm-email', { ticket: ticketOf(stale.text) })).json.error.code, 'instance_admin_required')
  // an instance admin's change: confirmation goes to the new address, notice to the old one
  assert.equal((await owner.call('POST', '/v1/auth/email', { email: 'boss@cms.test', password: 'wrong-password' })).status, 403)
  const ch = await owner.call('POST', '/v1/auth/email', { email: 'boss@cms.test', password: PW })
  assert.equal(ch.status, 200)
  await new Promise((r) => setImmediate(r))
  assert.match(lastMail('owner@cms.test')!.subject, /changing/)
  const conf = lastMail('boss@cms.test')!
  assert.match(conf.text, /http:\/\/cms\.test\/admin\/confirm-email#ticket=[A-Za-z0-9_-]{43}\b/) // TES-680: in the fragment
  const ok = await new Client().call('POST', '/v1/auth/confirm-email', { ticket: ticketOf(conf.text) })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.email, 'boss@cms.test')
  assert.equal((await new Client().call('POST', '/v1/auth/confirm-email', { ticket: ticketOf(conf.text) })).status, 400)
  const ownerId = (await owner.call('GET', '/v1/auth/me')).json.user.id
  // TES-537: an instance admin's own address changes only through Account (POST /v1/auth/email), never Server admin › Users.
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${ownerId}`, { email: 'owner@cms.test' })).json.error.code, 'use_account_email')
  app.identity.store.setUserEmail(ownerId, 'owner@cms.test') // later tests sign in as owner@
  // the editor's new address comes from an instance admin (immediate, the old address gets a notice)
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${edId}`, { email: 'bea@cms.test', currentPassword: PW })).json.user.email, 'bea@cms.test')
  await editor.login('bea@cms.test', 'changed-pass-12')
})

// ------------------------------------------------------------------------------------------------ users admin
test('instance users: search, details, disable/enable, promote, guards, reset link, invite', async () => {
  assert.equal((await editor.call('GET', '/v1/instance/users')).status, 403)
  const list = await owner.call('GET', '/v1/instance/users?q=bea')
  assert.equal(list.json.total, 1)
  const bea = list.json.users[0]
  assert.equal(bea.projectCount, 2)
  const detail = await owner.call('GET', `/v1/instance/users/${bea.id}`)
  assert.equal(detail.json.projects.length, 2)
  assert.ok(detail.json.projects.some((p: any) => p.roleName === 'Blog editor'))
  // disable: sessions revoked, login refused
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bea.id}`, { status: 'disabled' })).status, 200)
  assert.equal((await editor.call('GET', '/v1/auth/me')).status, 401)
  assert.equal((await new Client().call('POST', '/v1/auth/login', { email: 'bea@cms.test', password: 'changed-pass-12' })).status, 401)
  app.identity.limits.login.reset(); app.identity.limits.loginEmail.reset()
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bea.id}`, { status: 'active' })).status, 200)
  await editor.login('bea@cms.test', 'changed-pass-12')
  // guards
  const me = (await owner.call('GET', '/v1/auth/me')).json.user
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${me.id}`, { isInstanceAdmin: false })).status, 400)
  assert.equal((await owner.call('DELETE', `/v1/instance/users/${me.id}`)).status, 400)
  // promote / demote
  // TES-596: a promotion asks "Confirm it's you"; every instance admin gets a notice.
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bea.id}`, { isInstanceAdmin: true })).json.error.code, 'reauth_required')
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bea.id}`, { isInstanceAdmin: true, currentPassword: PW })).json.user.isInstanceAdmin, true)
  await new Promise((r) => setImmediate(r))
  assert.match(lastMail('owner@cms.test')!.subject, /bea@cms\.test was made an instance admin/)
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bea.id}`, { isInstanceAdmin: false })).json.user.isInstanceAdmin, false)
  // reset link (copy or email)
  const link = await owner.call('POST', `/v1/instance/users/${bea.id}/reset-link`, { send: true, currentPassword: PW })
  assert.equal(link.status, 200)
  assert.match(link.json.url, /^http:\/\/cms\.test\/admin\/reset#ticket=[A-Za-z0-9_-]{43}$/) // TES-680: in the fragment
  assert.equal(link.json.emailSent, true)
  // instance invitation creates the user on acceptance
  assert.equal((await owner.call('POST', '/v1/instance/users', { email: 'admin2@cms.test', isInstanceAdmin: true })).json.error.code, 'reauth_required') // TES-596
  const inv = await owner.call('POST', '/v1/instance/users', { email: 'admin2@cms.test', isInstanceAdmin: true, currentPassword: PW })
  assert.equal(inv.status, 201)
  assert.equal(app.admin.userByEmail('admin2@cms.test'), undefined)
  const c = new Client()
  const acc = await c.call('POST', '/v1/auth/accept-invite', { ticket: ticketFromUrl(inv.json.inviteUrl), password: 'admin-two-pass', name: 'Two' })
  assert.equal(acc.status, 200, JSON.stringify(acc.json))
  assert.equal(acc.json.user.isInstanceAdmin, true)
  assert.equal((await owner.call('GET', '/v1/instance/invitations')).json.invitations[0].status, 'accepted')
  // sole-owner guard on delete
  const solo = await c.call('POST', '/v1/projects', { name: 'Solo' })
  assert.equal(solo.status, 201)
  const two = app.admin.userByEmail('admin2@cms.test')!
  const del = await owner.call('DELETE', `/v1/instance/users/${two.id}`)
  assert.equal(del.status, 409)
  assert.equal(del.json.error.code, 'sole_owner')
  assert.equal((await owner.call('DELETE', `/v1/instance/users/${two.id}?force=true`)).status, 200)
})

test('members: owner rules and last-owner protection', async () => {
  const members = (await owner.call('GET', `/v1/projects/${pid}/members`)).json.members
  const me = members.find((m: any) => m.email === 'owner@cms.test')
  assert.equal((await owner.call('PATCH', `/v1/projects/${pid}/members/${me.id}`, { role: 'editor' })).status, 409)
  assert.equal((await owner.call('DELETE', `/v1/projects/${pid}/members/${me.id}`)).status, 409)
  assert.equal((await owner.call('PATCH', `/v1/projects/${pid}/members/${me.id}`, { role: 'superuser' })).status, 400)
})

// ------------------------------------------------------------------------------------------------ audit
test('audit log: events recorded without secrets, filters, cursor, access', async () => {
  // token create/delete through routes owned by another module
  const t = await owner.call('POST', `/v1/projects/${pid}/tokens`, { currentPassword: PW, label: 'CI deploy', permissions: ['content:read'] })
  await owner.call('DELETE', `/v1/projects/${pid}/tokens/${t.json.token.id}`)
  await owner.call('PATCH', `/v1/projects/${pid}`, { settings: { timeZone: 'Europe/Vienna' } })
  // MCP writes are tagged as agent activity
  const agent = await owner.call('POST', `/v1/projects/${pid}/tokens`, { currentPassword: PW, label: 'agent', permissions: ['content:read', 'content:write', 'content:publish'] })
  const ac = new Client(); ac.token = agent.json.secret
  const rpc = await ac.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'publish', arguments: { ids: ['p2'] } } })
  assert.equal(rpc.status, 200)
  await ac.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_document', arguments: { type: 'post', id: 'p3', attributes: { title: 'By agent' } } } })
  await ac.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'publish', arguments: { ids: ['p3'] } } })

  const all = await owner.call('GET', `/v1/projects/${pid}/activity?pageSize=500`)
  assert.equal(all.status, 200)
  const actions = new Set(all.json.events.map((e: any) => e.action))
  for (const a of ['role.created', 'role.updated', 'role.deleted', 'invite.created', 'invite.resent', 'invite.revoked', 'invite.accepted', 'member.added', 'member.role_changed',
    'token.created', 'token.deleted', 'project.updated', 'schema.saved', 'document.published', 'dataset.created']) assert.ok(actions.has(a), `missing ${a}`)
  const text = JSON.stringify(all.json)
  assert.ok(!text.includes(t.json.secret) && !text.includes(agent.json.secret), 'token secrets never reach the audit log')
  assert.ok(!/brand-new-pass|changed-pass|owner-password/.test(text), 'no passwords')
  const tokenEntry = all.json.events.find((e: any) => e.action === 'token.created' && e.target.id === t.json.token.id)
  assert.equal(tokenEntry.details.label, 'CI deploy')
  assert.equal(tokenEntry.actor.label, 'owner@cms.test')
  const settings = all.json.events.find((e: any) => e.action === 'project.updated')
  assert.deepEqual(settings.details.settings, ['timeZone'])
  const agentPublish = all.json.events.find((e: any) => e.action === 'document.published' && e.target.id === 'p3')
  assert.equal(agentPublish.actor.kind, 'agent')
  assert.equal(agentPublish.actor.label, 'agent')
  assert.equal(agentPublish.dataset, 'production')
  // filters + cursor
  const pub = await owner.call('GET', `/v1/projects/${pid}/activity?action=document.*&pageSize=2`)
  assert.ok(pub.json.events.every((e: any) => e.action.startsWith('document.')))
  assert.ok(pub.json.pages > 1)
  const page2 = await owner.call('GET', `/v1/projects/${pid}/activity?action=document.*&pageSize=2&page=2`)
  assert.ok(page2.json.events.length > 0)
  assert.ok(!page2.json.events.some((e: any) => pub.json.events.some((x: any) => x.id === e.id)))
  const byActor = await owner.call('GET', `/v1/projects/${pid}/activity?actorKind=agent`)
  assert.ok(byActor.json.events.length >= 1 && byActor.json.events.every((e: any) => e.actor.kind === 'agent'))
  // instance-level: logins, password resets, user admin
  const inst = await owner.call('GET', '/v1/instance/activity?project=(none)&pageSize=500')
  const ia = new Set(inst.json.events.map((e: any) => e.action))
  for (const a of ['auth.login', 'auth.login_failed', 'auth.password.reset_requested', 'auth.password.reset', 'auth.2fa.enabled', 'auth.2fa.disabled', 'auth.2fa.recovery_used',
    'auth.email.changed', 'user.disabled', 'user.enabled', 'user.promoted', 'user.deleted', 'user.reset_link']) assert.ok(ia.has(a), `missing ${a}`)
  // access control
  assert.equal((await editor.call('GET', `/v1/projects/${pid}/activity`)).status, 403)
  assert.equal((await editor.call('GET', '/v1/instance/activity')).status, 403)
})

// ------------------------------------------------------------------------------------------------ email: SMTP client + HTTP transports
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgjV9Sqidd6hODacrc
WSPlcmXEDPAY2igYE2Tn7IToHzShRANCAASoLMfdrJsDF7vJc5g7RT8yY1TwvH4k
K6kimuzSB1oPHsszFkKsqBVDu3Rx9QEmJcnD3deJWE+IpclFMrriPmj1
-----END PRIVATE KEY-----`
const CERT = `-----BEGIN CERTIFICATE-----
MIIBPjCB5aADAgECAgkAm/I/c5uzh7owCgYIKoZIzj0EAwIwFDESMBAGA1UEAwwJ
bG9jYWxob3N0MCAXDTI2MTEwNjA4MjAyNFoYDzIxMjYxMDEzMDgyMDI0WjAUMRIw
EAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASoLMfd
rJsDF7vJc5g7RT8yY1TwvH4kK6kimuzSB1oPHsszFkKsqBVDu3Rx9QEmJcnD3deJ
WE+IpclFMrriPmj1ox4wHDAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwCgYI
KoZIzj0EAwIDSAAwRQIgWWrS6U/V+u3Qd0B7VFEkvoK/GtQ3VBtIkCE+B8IbvyEC
IQDAwn/J1+0EfAJWNdJQoGRjhzo462Ij33JxhLa8tEmPCw==
-----END CERTIFICATE-----`

interface FakeSmtpLog { commands: string[]; messages: { from: string; to: string[]; data: string }[]; tlsActive: boolean[]; auth: string[] }
/** A tiny SMTP server: EHLO, STARTTLS, AUTH PLAIN/LOGIN, MAIL/RCPT/DATA (with dot-unstuffing), QUIT. */
function fakeSmtp(opts: { implicitTls?: boolean; starttls?: boolean; auth?: string[]; user?: string; pass?: string }) {
  const log: FakeSmtpLog = { commands: [], messages: [], tlsActive: [], auth: [] }
  const ctx = createSecureContext({ key: KEY, cert: CERT })
  const handle = (sock: Socket | TLSSocket, secure: boolean, greet: boolean) => {
    let buf = ''
    let mode: 'cmd' | 'data' | 'login-user' | 'login-pass' = 'cmd'
    let from = '', to: string[] = [], data: string[] = [], loginUser = ''
    const send = (s: string) => sock.write(s + '\r\n')
    if (greet) send('220 fake.smtp ESMTP ready')
    const onLine = (line: string) => {
      if (mode === 'data') {
        if (line === '.') { log.messages.push({ from, to, data: data.join('\r\n') }); data = []; mode = 'cmd'; send('250 2.0.0 Ok: queued as FAKE123'); return }
        data.push(line.startsWith('..') ? line.slice(1) : line); return
      }
      if (mode === 'login-user') { loginUser = Buffer.from(line, 'base64').toString(); mode = 'login-pass'; send('334 UGFzc3dvcmQ6'); return }
      if (mode === 'login-pass') {
        mode = 'cmd'
        const ok = loginUser === opts.user && Buffer.from(line, 'base64').toString() === opts.pass
        log.auth.push(`LOGIN:${ok}`); send(ok ? '235 2.7.0 Authentication successful' : '535 5.7.8 Bad credentials'); return
      }
      log.commands.push(line.split(' ')[0].toUpperCase())
      log.tlsActive.push(secure)
      const [verb, ...rest] = line.split(' ')
      switch (verb.toUpperCase()) {
        case 'EHLO': {
          const ext = [...(opts.starttls && !secure ? ['STARTTLS'] : []), ...(opts.auth?.length ? [`AUTH ${opts.auth.join(' ')}`] : []), '8BITMIME']
          sock.write(`250-fake.smtp hello\r\n${ext.map((e, i) => `250${i === ext.length - 1 ? ' ' : '-'}${e}`).join('\r\n')}\r\n`); break
        }
        case 'STARTTLS': {
          send('220 2.0.0 Ready to start TLS')
          sock.removeAllListeners('data')
          const t = new TLSSocket(sock as Socket, { isServer: true, secureContext: ctx })
          handle(t, true, false)
          break
        }
        case 'AUTH': {
          if (rest[0] === 'PLAIN') {
            const [, u, p] = Buffer.from(rest[1] ?? '', 'base64').toString().split('\0')
            const ok = u === opts.user && p === opts.pass
            log.auth.push(`PLAIN:${ok}`); send(ok ? '235 2.7.0 Authentication successful' : '535 5.7.8 Bad credentials')
          } else if (rest[0] === 'LOGIN') { mode = 'login-user'; send('334 VXNlcm5hbWU6') }
          else send('504 Unrecognized auth type')
          break
        }
        case 'MAIL': from = /<(.*)>/.exec(line)![1]; to = []; send('250 2.1.0 Ok'); break
        case 'RCPT': to.push(/<(.*)>/.exec(line)![1]); send('250 2.1.5 Ok'); break
        case 'DATA': mode = 'data'; send('354 End data with <CR><LF>.<CR><LF>'); break
        case 'QUIT': send('221 2.0.0 Bye'); sock.end(); break
        default: send('502 Command not implemented')
      }
    }
    sock.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let i: number
      while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); onLine(line) }
    })
    sock.on('error', () => {})
  }
  const server = opts.implicitTls
    ? createTlsServer({ key: KEY, cert: CERT }, (s) => handle(s, true, true))
    : createNetServer((s) => handle(s, false, true))
  return new Promise<{ port: number; log: FakeSmtpLog; close: () => void }>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, log, close: () => server.close() }))
  })
}
const tlsOpts = { ca: CERT, servername: 'localhost' }

test('SMTP: STARTTLS + AUTH PLAIN, MIME multipart, dot-stuffing', async () => {
  const srv = await fakeSmtp({ starttls: true, auth: ['PLAIN', 'LOGIN'], user: 'mailer', pass: 's3cret' })
  try {
    const t = new SmtpTransport({ host: '127.0.0.1', port: srv.port, user: 'mailer', pass: 's3cret', tls: tlsOpts, timeoutMs: 5000 })
    const mailer = new Mailer(t, 'Separe Studio <no-reply@cms.test>')
    const r = await mailer.send({ to: 'dest@example.com', subject: 'Přihlášení ✓', text: 'Line one\n.starts with a dot\nhttp://cms.test/admin/reset#ticket=abc', html: '<p>Hi</p>' })
    assert.equal(r.ok, true, r.error ?? "")
    assert.match(r.id!, /queued as FAKE123/)
    assert.deepEqual(srv.log.commands, ['EHLO', 'STARTTLS', 'EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA', 'QUIT'])
    assert.deepEqual(srv.log.tlsActive.slice(2), [true, true, true, true, true, true], 'everything after STARTTLS is encrypted')
    assert.deepEqual(srv.log.auth, ['PLAIN:true'])
    const msg = srv.log.messages[0]
    assert.equal(msg.from, 'no-reply@cms.test')
    assert.deepEqual(msg.to, ['dest@example.com'])
    assert.match(msg.data, /^From: Separe Studio <no-reply@cms\.test>\r\n/m)
    assert.match(msg.data, /^Subject: =\?UTF-8\?B\?/m)
    assert.match(msg.data, /multipart\/alternative/)
    const parts = [...msg.data.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)].map((m) => Buffer.from(m[1].replace(/\r\n/g, ''), 'base64').toString())
    assert.equal(parts[0], 'Line one\n.starts with a dot\nhttp://cms.test/admin/reset#ticket=abc')
    assert.equal(parts[1], '<p>Hi</p>')
  } finally { srv.close() }
})

test('SMTP: implicit TLS + AUTH LOGIN; refuses plaintext credentials; reports bad auth', async () => {
  const tlsSrv = await fakeSmtp({ implicitTls: true, auth: ['LOGIN'], user: 'u', pass: 'p' })
  try {
    await smtpSend({ host: '127.0.0.1', port: tlsSrv.port, secure: true, user: 'u', pass: 'p', tls: tlsOpts }, { from: 'a@cms.test', to: ['b@cms.test'] }, 'Subject: x\r\n\r\nhello\r\n')
    assert.deepEqual(tlsSrv.log.auth, ['LOGIN:true'])
    assert.equal(tlsSrv.log.messages[0].data, 'Subject: x\r\n\r\nhello')
    await assert.rejects(smtpSend({ host: '127.0.0.1', port: tlsSrv.port, secure: true, user: 'u', pass: 'wrong', tls: tlsOpts }, { from: 'a@cms.test', to: ['b@cms.test'] }, 'x'), /535/)
  } finally { tlsSrv.close() }
  const plain = await fakeSmtp({ auth: ['PLAIN'], user: 'u', pass: 'p' })
  try {
    await assert.rejects(smtpSend({ host: '127.0.0.1', port: plain.port, user: 'u', pass: 'p' }, { from: 'a@cms.test', to: ['b@cms.test'] }, 'x'), /STARTTLS/)
    assert.ok(!plain.log.commands.includes('AUTH'), 'credentials never sent in clear text')
    // without credentials (internal relay) plaintext is allowed
    await smtpSend({ host: '127.0.0.1', port: plain.port }, { from: 'a@cms.test', to: ['b@cms.test'] }, 'Subject: relay\r\n\r\n.hidden\r\n')
    assert.equal(plain.log.messages[0].data, 'Subject: relay\r\n\r\n.hidden')
    await assert.rejects(smtpSend({ host: '127.0.0.1', port: plain.port }, { from: 'a@cms.test\r\nRCPT TO:<x@y>', to: ['b@cms.test'] }, 'x'), /Invalid email/)
  } finally { plain.close() }
  assert.equal(dotStuff('a\n.b\n..c'), 'a\r\n..b\r\n...c')
  assert.throws(() => buildMime({ from: 'a@b.c', to: 'x@y.z\r\nBcc: evil@x', subject: 's', text: 't' }), /line breaks/)
})

test('Resend and Postmark transports post the expected JSON; env selects transports', async () => {
  const seen: { path: string; headers: Record<string, unknown>; body: any }[] = []
  const srv = createHttpServer((req, res) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => {
      seen.push({ path: req.url!, headers: req.headers, body: JSON.parse(b) })
      res.setHeader('content-type', 'application/json')
      if (req.headers.authorization === 'Bearer bad') { res.statusCode = 422; res.end(JSON.stringify({ message: 'Invalid from' })); return }
      res.end(JSON.stringify(req.url === '/emails' ? { id: 're_1' } : { MessageID: 'pm_1', ErrorCode: 0 }))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  try {
    const resend = new Mailer(new ResendTransport('re_key', base), 'Separe <no-reply@cms.test>')
    assert.deepEqual(await resend.send({ to: 'x@cms.test', subject: 'Hi', text: 't', html: '<b>h</b>' }), { ok: true, id: 're_1' })
    assert.equal(seen[0].headers.authorization, 'Bearer re_key')
    assert.deepEqual(seen[0].body, { from: 'Separe <no-reply@cms.test>', to: ['x@cms.test'], subject: 'Hi', text: 't', html: '<b>h</b>' })
    const pm = new Mailer(new PostmarkTransport('pm_token', 'outbound', base), 'no-reply@cms.test')
    assert.equal((await pm.send({ to: 'x@cms.test', subject: 'Hi', text: 't', tag: 'invite' })).id, 'pm_1')
    assert.equal(seen[1].headers['x-postmark-server-token'], 'pm_token')
    assert.equal(seen[1].body.MessageStream, 'outbound')
    assert.equal(seen[1].body.Tag, 'invite')
    const bad = await new Mailer(new ResendTransport('bad', base), 'a@cms.test').send({ to: 'x@cms.test', subject: 's', text: 't' })
    assert.equal(bad.ok, false)
    assert.match(bad.error!, /422: Invalid from/)
  } finally { srv.close() }
  // TES-517: no variable names a transport; before Server admin › Email says anything it is the log, or the dev inbox.
  assert.equal(defaultMailer().transport.name, 'log')
  assert.equal(defaultMailer({ dev: true }).transport.name, 'capture')
})

// ------------------------------------------------------------------------------------------------ WS-D reconciliation
test('OAuth grants by a custom-role user keep the role scope (permissions, datasets, read and write types)', async () => {
  const redirect = 'https://claude.ai/api/mcp/auth_callback'
  const reg = await new Client().call('POST', '/oauth/register', { client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' })
  assert.equal(reg.status, 201, JSON.stringify(reg.json))
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 's', scope: 'content:read content:write content:publish', resource: 'http://cms.test/mcp' })
  const a = await http.request(`http://cms.test/oauth/authorize?${q}`)
  const requestId = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  // The role is limited to the production dataset: granting another one is refused
  assert.equal((await editor.call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { projectId: pid, permissions: ['content:read'], datasets: ['internal'] })).status, 403)
  // 0.11: the same holds for datasets chosen per project in a grant over all projects, and the consent screen offers only the role's datasets.
  assert.equal((await editor.call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { projects: '*', permissions: ['content:read'], projectDatasets: { [pid]: ['internal'] } })).json.error.code, 'access_denied')
  assert.deepEqual((await editor.call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`)).json.projects.find((p: any) => p.id === pid).datasets.map((d: any) => d.name), ['production'])
  // assets:write is not part of the role
  assert.equal((await editor.call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { projectId: pid, permissions: ['content:read', 'assets:write'] })).status, 403)
  const ok = await editor.call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { projectId: pid, permissions: ['content:read', 'content:write'] })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const code = new URL(ok.json.redirectTo).searchParams.get('code')!
  const tok = await http.request('http://cms.test/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: reg.json.client_id, resource: 'http://cms.test/mcp' }).toString() })
  const access = ((await tok.json()) as { access_token: string }).access_token
  assert.match(access, /^tso_/)
  const mc = new Client(); mc.token = access
  const tool = async (name: string, args: unknown) => (await mc.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json.result
  const text = (r: any) => JSON.parse(r.content[0].text)
  assert.equal(text(await tool('query', { query: 'count(*[_type == "secret"])', perspective: 'raw' })).result, 0, 'read scope applies to the OAuth token')
  assert.ok(text(await tool('query', { query: 'count(*[_type == "post"])', perspective: 'raw' })).result > 0)
  const denied = await tool('create_document', { type: 'author', attributes: { name: 'x' } })
  assert.equal(denied.isError, true, 'write scope applies to the OAuth token')
  const created = await tool('create_document', { type: 'post', attributes: { title: 'via OAuth' } })
  assert.equal(created.isError, false, JSON.stringify(created))
  assert.equal((await tool('query', { query: '*', dataset: 'internal' })).isError, true, 'dataset scope applies to the OAuth token')
})

test('other modules respect the read scope: agent actions, review queue, activity feed, translation reports', async () => {
  const { agents } = await import('../src/agent/index.ts')
  const calls: unknown[] = []
  agents(app).setProvider({ name: 'stub', model: 'stub-1', complete: async (req: any) => { calls.push(req); return { output: { note: 'short' }, usage: { inputTokens: 1, outputTokens: 1 }, model: 'stub-1' } } } as any)
  // 0.37 (TES-372): AI on for the project, and the custom role among the AI roles (by its id).
  const ai = await owner.call('PATCH', `/v1/projects/${pid}/ai`, { enabled: true, roles: ['owner', 'admin', blogRole] })
  assert.equal(ai.status, 200, JSON.stringify(ai.json))
  assert.equal((await editor.call('GET', `/p/${pid}/v1/agent/status`)).json.canUse, true)
  const act = await editor.call('POST', `/p/${pid}/v1/agent/action/production`, { action: 'transform', documentId: 's2', paths: ['note'], instruction: 'Shorten', dryRun: true })
  assert.equal(act.status, 404, JSON.stringify(act.json))
  assert.doesNotMatch(JSON.stringify(act.json), /draft only|secret/)
  assert.equal(calls.length, 0, 'hidden content never reaches the LLM')
  const reviews = await editor.call('GET', `/v1/projects/${pid}/tasks?kind=draft_review`)
  assert.equal(reviews.status, 200)
  assert.ok(reviews.json.tasks.every((t: any) => t.details.type !== 'secret'))
  // The activity log needs activity:read (the 0.33 agent feed, readable with content:read, is gone).
  assert.equal((await editor.call('GET', `/v1/projects/${pid}/activity?actorKind=agent`)).status, 403)
  const tr = await editor.call('GET', `/p/${pid}/v1/data/translations/production`)
  assert.ok(tr.status === 200 && tr.json.types.every((t: any) => t.type !== 'secret' && t.name !== 'secret'))
})
