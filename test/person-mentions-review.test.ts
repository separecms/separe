// TES-482 (N3): the review of person mentions. One regression test per finding:
//   1. the notification excerpt and the author name follow the profile rules (no email, "Former member" for non-members);
//   2. "See as another user" with changes allowed notifies nobody;
//   3. one author emails one person at most EMAIL_PER_SENDER times in 15 minutes (comments and page mentions together);
//   4. removing a mention and adding it again does not re-notify within a day;
//   5. anonymous readers never get a stored user id, whatever the schema says now;
//   6. the names route names organization administrators and calls anyone else "Former member";
//   7. the 20-people cap counts only people who may read the page;
//   8. a scheduled release publish notifies in the name of whoever scheduled it;
//   9. a person mention's `user` must look like a user id, and the Markdown writers never emit another one as markup;
//  10. (0.93) the text kept from the time of the mention is shown only while the person may read the page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { EMAIL_PER_SENDER } from '../src/workspace/email-limits.ts'
import { releases } from '../src/releases/service.ts'
import { blocksToMarkdown, blockToInlineMarkdown } from '../src/content/markdown.ts'
import { updatesOf } from './inbox-helpers.ts' // TES-879: a person's notices are the Inbox's Updates

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const block = (key: string, ...children: unknown[]) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children })
const span = (text: string) => ({ _type: 'span', text, marks: [] })
const person = (user: string, key?: string) => ({ _type: 'mention', ...(key ? { _key: key } : {}), user })
const rows = (userId: string, doc?: string) => (h.app.admin.db.prepare('SELECT * FROM mention_notifications WHERE user_id = ? ORDER BY created_at').all(userId) as any[]).filter((r) => !doc || r.document_id === doc)
const mutate = async (mutations: unknown[], opts: Record<string, unknown> = {}, query = '') => {
  const r = await h.call('POST', `${P}/data/mutate/production${query}`, { ...opts, body: { mutations } })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const anyEmail = /[^\s@]+@[^\s@]+\.[a-z]+/i
const pageType = (editor: Record<string, unknown>) => ({ name: 'page', type: 'document', editor, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] })

let editor: Member, viewer: Member, writeToken: string

test('setup', async () => {
  const r = await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [pageType({ mode: 'document' })] } } })
  assert.equal(r.status, 200, r.text)
  setInstanceModules(h.app, onlyModules(['workspace.comments']), { replace: true })
  editor = await h.member('edith@review.test', 'editor')
  viewer = await h.member('vera@review.test', 'viewer')
  writeToken = await h.token(['content:read', 'content:write'])
})

test('1: the excerpt and the author follow the profile rules: no emails, "Former member" for people outside the project', async () => {
  const leaver = await h.member('leaver@review.test', 'editor')
  assert.ok((await h.call('DELETE', `${V}/members/${leaver.user.id}`)).status < 300)
  const p2 = await h.call('POST', '/v1/projects', { body: { name: 'Elsewhere' } })
  const stranger = await h.member('stranger@elsewhere.test', 'editor', p2.json.project?.id ?? p2.json.id)
  // Written by a member (so the author is a person), mentioning the editor, someone who left and a stranger.
  const writer = await h.member('wanda@review.test', 'editor')
  await mutate([{ create: { _id: 'drafts.r1', _type: 'page', title: 'Names', body: [block('b1', person(editor.user.id), span(' '), person(leaver.user.id), span(' '), person(stranger.user.id))] } }], as(writer))
  const item = (await updatesOf(h.call, h.pid, as(editor))).json.notifications.find((x: any) => x.reason === 'text_mention' && x.document.id === 'r1')
  assert.ok(item)
  assert.doesNotMatch(item.mention.excerpt, anyEmail, item.mention.excerpt)
  assert.equal((item.mention.excerpt.match(/@Former member/g) ?? []).length, 2, item.mention.excerpt)
  assert.doesNotMatch(item.mention.author.name, anyEmail, 'the author name is never an email (accounts named by their email read "Member")')
})

test('10 (0.93): the text kept from the time of the mention shows only while the person may read the page', async () => {
  const reader = await h.member('rita@review.test', 'editor')
  await mutate([{ create: { _id: 'drafts.r10', _type: 'page', title: 'Secret plan', body: [block('b1', span('The launch code is 1234, ask '), person(reader.user.id))] } }], { headers: { authorization: `Bearer ${writeToken}` } })
  const list = async () => (await updatesOf(h.call, h.pid, as(reader))).json.notifications.filter((x: any) => x.reason === 'text_mention' && x.document.id === 'r10')
  assert.equal((await list())[0]?.mention.excerpt, 'The launch code is 1234, ask @Member')
  // The page is rewritten: the notification keeps what was written then.
  await mutate([{ patch: { id: 'drafts.r10', set: { body: [block('b1', span('Nothing to see, '), person(reader.user.id))] } } }])
  assert.equal((await list())[0]?.mention.excerpt, 'The launch code is 1234, ask @Member')
  // A role that cannot read pages: the notification and its text are gone from the bell.
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'No pages', permissions: ['content:read', 'content:write'], types: { read: ['other'], write: ['other'] } } })
  assert.equal(role.status, 201, role.text)
  assert.equal((await h.call('PATCH', `${V}/members/${reader.user.id}`, { body: { role: role.json.role.id } })).status, 200)
  const bell = await updatesOf(h.call, h.pid, as(reader))
  assert.equal(bell.status, 200, bell.text)
  assert.doesNotMatch(bell.text, /launch code/)
  assert.equal((await list()).length, 0)
})

test('2: "See as another user" with changes allowed notifies nobody', async () => {
  const target = await h.member('target@review.test', 'editor')
  const s = await h.call('POST', '/v1/see-as', { body: { userId: target.user.id, projectId: h.pid, allowChanges: true } })
  assert.equal(s.status, 201, s.text)
  const w = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.r2', _type: 'page', title: 'See as', body: [block('b1', person(viewer.user.id))] } }] } })
  assert.equal(w.status, 200, w.text)
  assert.equal(rows(viewer.user.id, 'r2').length, 0)
  assert.ok((await h.call('DELETE', '/v1/see-as')).status < 300)
})

test('3: one author emails one person at most EMAIL_PER_SENDER times in 15 minutes', async () => {
  const victim = await h.member('victim@review.test', 'editor')
  const mails = () => (h.app.email.store.listMessages({ projectId: h.pid, source: ['notification'], limit: 500 }) as any[]).filter((m) => JSON.stringify(m.to).includes('victim@review.test'))
  for (let round = 0; round < 3; round++) {
    await mutate(Array.from({ length: 10 }, (_, i) => ({ create: { _id: `drafts.r3-${round}-${i}`, _type: 'page', title: `S${round}-${i}`, body: [block('b1', person(victim.user.id))] } })), { token: writeToken })
  }
  assert.equal(rows(victim.user.id).length, 30, 'every page is under the bell')
  assert.equal(mails().length, EMAIL_PER_SENDER)
})

test('4: removing a mention and adding it again (a new _key) does not re-notify within a day', async () => {
  for (let i = 0; i < 4; i++) {
    await mutate([{ createOrReplace: { _id: 'drafts.r4', _type: 'page', title: 'Again', body: [block('b1', span('hi'))] } }])
    await mutate([{ createOrReplace: { _id: 'drafts.r4', _type: 'page', title: 'Again', body: [block('b1', person(editor.user.id, `k${i}`))] } }])
  }
  assert.equal(rows(editor.user.id, 'r4').length, 1)
})

test('7: the 20-people cap counts only people who may read the page', async () => {
  const strangers = Array.from({ length: 25 }, (_, i) => person(`usr_nobody${String(i).padStart(2, '0')}`))
  await mutate([{ create: { _id: 'drafts.r7', _type: 'page', title: 'Cap', body: [block('b1', ...strangers, person(viewer.user.id))] } }], { token: writeToken })
  assert.equal(rows(viewer.user.id, 'r7').length, 1)
})

test('8: a scheduled release publish notifies in the name of whoever scheduled it', async () => {
  const act = async (actions: unknown[], who?: Member) => {
    const r = await h.call('POST', `${P}/data/actions/production`, { ...(who ? as(who) : {}), body: { actions } })
    assert.equal(r.status, 200, r.text)
    return r.json
  }
  const id = (await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Night', releaseType: 'scheduled' } }])).releases[0].id
  await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'r8', versionId: `versions.${id}.r8`, document: { _type: 'page', title: 'Scheduled', body: [block('b1', person(viewer.user.id))] } }])
  await act([{ actionType: 'sanity.action.release.schedule', releaseId: id, publishAt: new Date(Date.now() + 3600e3).toISOString() }], editor)
  const ran = releases(h.app).runDue(new Date(Date.now() + 7200e3))
  assert.deepEqual(ran.releases, [{ id, ok: true }])
  const r = rows(viewer.user.id, 'r8')
  assert.equal(r.length, 1, 'the scheduled publish notified')
  assert.deepEqual([r[0].author_kind, r[0].author_id], ['user', editor.user.id], 'in the name of who scheduled it')
})

test('9: `user` must look like a user id; the Markdown writers never emit another one as markup', async () => {
  const bad = await h.call('POST', `${P}/data/mutate/production?strict=true`, { body: { mutations: [{ create: { _id: 'drafts.r9', _type: 'page', title: 'Bad', body: [block('b1', person('x)](javascript:alert(1)'))] } }] } })
  assert.equal(bad.status, 422, bad.text)
  assert.match(bad.text, /is not a user id/)
  const stored = [{ _type: 'block', _key: 'k', markDefs: [], children: [{ _type: 'mention', _key: 'm', user: 'x)](javascript:alert(1)' }] }]
  assert.equal(blocksToMarkdown(stored), '@Member')
  assert.equal(blockToInlineMarkdown(stored[0] as never), '@Member')
})

test('6: the names route: members and organization administrators by name, anyone else "Former member"; readers only', async () => {
  const oid = h.app.identity.orgs.ofProject(h.pid)!
  const { hashPassword } = await import('../src/auth/password.ts')
  const admin = h.app.admin.createUser({ email: 'oadmin@review.test', name: 'Olga Admin', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  assert.ok((await h.call('POST', `/v1/organizations/${oid}/members`, { body: { currentPassword: 'owner-password-1', email: 'oadmin@review.test', role: 'administrator' } })).status < 300)
  const url = (ids: string[]) => `${P}/mentions/production/names?ids=${ids.join(',')}`
  const r = await h.call('GET', url([admin.id, 'usr_nobody', viewer.user.id]), as(viewer))
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.people[admin.id].name, 'Olga Admin', 'an organization administrator is named, as in the picker')
  assert.deepEqual(r.json.people.usr_nobody, { name: 'Former member', former: true })
  assert.doesNotMatch(JSON.stringify(r.json), anyEmail)
  assert.equal((await h.call('GET', url([admin.id]), { anonymous: true })).status, 401)
})

test('5: anonymous readers never get a stored user id, whatever the schema says now', async () => {
  await mutate([{ create: { _id: 'drafts.r5', _type: 'page', title: 'Pub', body: [block('b1', person(editor.user.id))] } }])
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'r5' }] } })).status, 200)
  await h.call('PATCH', `${V}/datasets/production`, { body: { visibility: 'public' } })
  const q = () => h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_id == "r5"][0].body')}`, { anonymous: true })
  assert.ok(!(await q()).text.includes(editor.user.id))
  for (const ed of [{ mode: 'document', mentions: { people: false } }, { mode: 'document', mentions: false }, { mode: 'form' }]) {
    const r = await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [pageType(ed)] }, force: true } })
    assert.equal(r.status, 200, r.text)
    const anon = await q()
    assert.ok(!anon.text.includes(editor.user.id), `stored user id public after ${JSON.stringify(ed)}: ${anon.text}`)
    assert.match(anon.text, /"user":null/)
  }
})

test('the notifications routes are core, so they refuse people outside the project themselves', async () => {
  const p3 = await h.call('POST', '/v1/projects', { body: { name: 'Third' } })
  const outsider = await h.member('outsider@third.test', 'editor', p3.json.project?.id ?? p3.json.id)
  const list = await updatesOf(h.call, h.pid, as(outsider))
  assert.ok(list.status === 403 || list.status === 404, list.text)
  const read = await h.call('POST', `${V}/inbox/state`, { ...as(outsider), body: { ids: ['mnt_x'], read: true } })
  assert.ok(read.status === 403 || read.status === 404, read.text)
})
