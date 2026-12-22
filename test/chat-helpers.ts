// Shared by the chat app's tests (test/chat*.test.ts): the scripted model behind the assistant, and one suite that Slack
// and Teams both pass (linking, answers, decisions, every refusal), each with a local stand-in that signs like the platform.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { recordAiUsage } from '../src/ai/log.ts'
import { chat } from '../src/chat/service.ts'
import { notify } from '../src/inbox/notify.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { parseActivityDims } from '../src/activity/filters.ts'
import type { ChatEvent, ChatRequest, ChatToolCall, LlmProvider } from '../src/ai/provider.ts'

export type Step = () => { text?: string[]; calls?: { name: string; args: Record<string, unknown> }[] }
/** The scripted model: text in chunks (streamed into one chat message), or tool calls. */
export class FakeChat implements LlmProvider {
  name = 'fake'
  model = 'fake-chat-1'
  canSeeImages: boolean | null = null
  canReadPdf = false
  requests: ChatRequest[] = []
  script: Step[] = []
  async complete(): Promise<never> { throw new Error('not used') }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.requests.push(req)
    const n = this.requests.length
    const r = (this.script.shift() ?? ((): ReturnType<Step> => ({ text: ['Done.'] })))()
    for (const t of r.text ?? []) yield { type: 'text', text: t }
    const toolCalls: ChatToolCall[] = (r.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, arguments: c.args }))
    for (const call of toolCalls) yield { type: 'tool_call', call }
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: this.model, provider: this.name,
      message: { role: 'assistant', content: (r.text ?? []).join(''), ...(toolCalls.length ? { toolCalls } : {}) }, usage: { inputTokens: 100, outputTokens: 20 }, raw: { stopReason: 'stub', usage: {} } } }
  }
}

// ------------------------------------------------------------------------------------------------ one suite for the platforms

/** What a platform's stand-in recorded: a message the app posted, or an edit of one. */
export interface Said { method: 'post' | 'edit'; where: string; thread: string | null; id: string; text: string; card: any | null; buttons: string[]; auth?: string; body: any }
export interface EventOpts { sender?: string; shared?: boolean; external?: boolean; workspace?: string; id?: string; name?: string }
export interface Req { raw: string; headers: Record<string, string> }
export interface Stand {
  platform: 'slack' | 'teams'
  title: string
  /** The connection's fields with working credentials. */
  credentials: Record<string, unknown>
  /** Texts no answer, log or stored row may show. */
  secrets: string[]
  workspace: string
  foreignWorkspace: string
  channelSpace: string
  said: Said[]
  message(text: string, o?: EventOpts): unknown
  click(card: Said, label: string, o?: EventOpts & { reason?: string; eventId?: string }): unknown
  /** The request as the platform signs it. */
  sign(body: unknown): Req
}

type Harness = Awaited<ReturnType<typeof securityHarness>>
export interface Env { h: Harness; fake: FakeChat; editor: Awaited<ReturnType<Harness['member']>>; C: string; conn: any; send: (body: unknown) => Promise<Res>; deliver: (r: Req, id?: string) => Promise<Res>; last: () => Said; code: (connectionId?: string, who?: { cookie: string; csrf: string }) => Promise<string> }

/** An instance with AI on, an editor and a connection of the platform. */
export async function chatEnv(s: Stand): Promise<Env> {
  const h = await securityHarness()
  const fake = new FakeChat()
  agents(h.app).setProvider(fake)
  chat(h.app).allowPrivate = true
  h.app.admin.updateProject(h.pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'developer', 'editor', 'viewer'] } } } as never)
  setBuiltin(h.app, h.pid, 'assistant', { enabled: true, name: 'Ada' })
  const schema = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] }] }
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema } })).status, 200)
  const editor = await h.member(`editor@${s.platform}.test`, 'editor')
  const C = `/v1/projects/${h.pid}/chat-connections`
  const made = await h.call('POST', C, { body: { platform: s.platform, name: 'Team chat', ...s.credentials } })
  assert.equal(made.status, 201, made.text)
  const env: Env = {
    h, fake, editor, C, conn: made.json.connection,
    async deliver(r, id = env.conn.id) {
      const res = await h.call('POST', `/p/${h.pid}/v1/chat/${id}/events`, { anonymous: true, raw: r.raw, headers: r.headers })
      await chat(h.app).settle()
      return res
    },
    send: (body) => env.deliver(s.sign(body)),
    last: () => s.said.at(-1)!,
    async code(connectionId = env.conn.id, who = editor) {
      const r = await h.call('POST', '/v1/auth/chat-link-codes', { cookie: who.cookie, csrf: who.csrf, body: { connectionId } })
      assert.equal(r.status, 201, r.text)
      return r.json.code
    },
  }
  return env
}

/** What every platform must do the same: linking, answers, decisions and each refusal (run in order). */
export function commonSuite(s: Stand, env: () => Env) {
  const log = (action: string) => env().h.app.activity.store.page({ projectId: env().h.pid }, parseActivityDims({ action }, { level: 'project' }), { from: null, to: null }, { offset: 0, pageSize: 50, sort: 'time', order: 'desc' }).events
  const refusedQuietly = async (what: string, run: () => Promise<unknown>) => {
    const said = s.said.length, asked = env().fake.requests.length
    await run()
    assert.equal(s.said.length, said, `${what}: nothing posted`)
    assert.equal(env().fake.requests.length, asked, `${what}: no model call`)
  }

  test(`${s.title}: credentials are sealed and never answered; only an admin in the Studio changes a connection`, async () => {
    const { h, C, conn, editor } = env()
    const list = await h.call('GET', C)
    const rows = JSON.stringify(stmt(h.app.admin.db, 'SELECT * FROM chat_connections').all())
    const events = JSON.stringify(log('chat.connection_created'))
    for (const secret of s.secrets) for (const [where, text] of [['the API', list.text], ['the database', rows], ['the activity log', events]]) assert.ok(!text.includes(secret), `${where} shows a credential`)
    assert.equal(conn.state, 'active')
    assert.equal(conn.platform, s.platform)
    const body = { platform: s.platform, name: 'X', ...s.credentials }
    assert.equal((await h.call('POST', C, { body, cookie: editor.cookie, csrf: editor.csrf })).status, 403)
    const agent = await h.call('POST', C, { body, token: await h.token(['admin']) })
    assert.deepEqual([agent.status, agent.json.error.code], [403, 'studio_only'])
    const other = await h.call('POST', C, { body: { platform: s.platform, name: 'X', projectNumber: '123456789012' } })
    assert.deepEqual([other.status, other.json.error.details.field], [400, 'projectNumber'], 'a field of another platform')
    const setup = await h.call('POST', C, { body: { platform: s.platform, name: 'Later' } })
    assert.deepEqual([setup.status, setup.json.connection.state], [201, 'setup'])
    const early = await env().deliver(s.sign(s.message('hello')), setup.json.connection.id)
    assert.deepEqual([early.status, early.json.error.code], [401, 'chat_signature_invalid'], 'nothing is verified before the credentials are there')
    assert.equal((await h.call('DELETE', `${C}/${setup.json.connection.id}`)).status, 200)
  })

  test(`${s.title}: a changed, an oversized or a foreign request is refused and answered nothing`, async () => {
    await refusedQuietly('a changed body', async () => {
      const r = s.sign(s.message('hello'))
      const res = await env().deliver({ ...r, raw: r.raw.replace('hello', 'hacked') + ' ', headers: s.platform === 'teams' ? { ...r.headers, authorization: `${r.headers.authorization}x` } : r.headers })
      assert.deepEqual([res.status, res.json.error.code], [401, 'chat_signature_invalid'])
    })
    await refusedQuietly('another workspace', async () => {
      for (const body of [s.message('hello', { workspace: s.foreignWorkspace }), s.message('help', { workspace: '' })]) {
        const res = await env().send(body)
        assert.deepEqual([res.status, res.json.error.code], [403, 'chat_workspace_refused'], res.text)
      }
    })
    await refusedQuietly('too large', async () => {
      const res = await env().send(s.message('x'.repeat(300 * 1024)))
      assert.ok([401, 413].includes(res.status), res.text)
    })
  })

  test(`${s.title}: an unlinked person gets the way to link and nothing else`, async () => {
    const { fake, last } = env()
    const asked = fake.requests.length
    await env().send(s.message('What is new?', { name: env().editor.user.email }))
    assert.match(last().text, /don't know you yet/)
    await env().send(s.message('help'))
    assert.match(last().text, /don't know you yet/)
    assert.equal(fake.requests.length, asked)
  })

  test(`${s.title}: a code links once, for the app it was made for, in a direct message only`, async () => {
    const { h, C, code, send, last, editor } = env()
    const listed = (await h.call('GET', '/v1/auth/chat-links', { cookie: editor.cookie, csrf: editor.csrf })).json
    assert.deepEqual(listed.apps.map((a: any) => [a.connectionId, a.platform, a.project.id]), [[env().conn.id, s.platform, h.pid]])
    const stranger = await h.member(`stranger@${s.platform}.test`, 'viewer', (await h.call('POST', '/v1/projects', { body: { name: 'Elsewhere' } })).json.project?.id)
    const none = await h.call('POST', '/v1/auth/chat-link-codes', { cookie: stranger.cookie, csrf: stranger.csrf, body: { connectionId: env().conn.id } })
    assert.equal(none.status, 404, 'an app of a project the person cannot read')
    const forNone = await h.call('POST', '/v1/auth/chat-link-codes', { cookie: editor.cookie, csrf: editor.csrf, body: {} })
    assert.deepEqual([forNone.status, forNone.json.error.details.field], [400, 'connectionId'], 'a code is always for one app')
    // A code for another app does not link here: another project's app cannot use a code it got to see.
    const second = (await h.call('POST', C, { body: { platform: s.platform, name: 'Second', ...s.credentials } })).json.connection
    await send(s.message(`link ${await code(second.id)}`))
    assert.match(last().text, /not valid or has expired/)
    // Shown in a channel, the code is spent.
    const shown = await code()
    await send(s.message(`link ${shown}`, { shared: true }))
    assert.match(last().text, /in a direct message/)
    await send(s.message(`link ${shown}`, { sender: 'other' }))
    assert.match(last().text, /not valid or has expired/)
    const c = await code()
    await env().deliver(s.sign(s.message(`link ${c}`)), second.id)
    assert.match(last().text, /not valid or has expired/, 'a code for the first app is refused by the second')
    assert.equal(chat(h.app).store.linksOf(editor.user.id).length, 0, 'no refused code linked anyone')
    const event = s.message(`link ${c}`)
    await send(event)
    assert.match(last().text, /^Linked\. I answer you as/)
    await refusedQuietly('a replay', () => send(event))
    await send(s.message(`link ${c}`, { sender: 'other' }))
    assert.match(last().text, /not valid or has expired/, 'used once')
    const links = (await h.call('GET', '/v1/auth/chat-links', { cookie: editor.cookie, csrf: editor.csrf })).json.links
    assert.deepEqual(links.map((l: any) => [l.platform, l.app?.connectionId, l.app?.name]), [[s.platform, env().conn.id, 'Team chat']])
    // The link holds for this app only: the same signed event at another connection is a stranger's.
    await env().deliver(s.sign(s.message('help')), second.id)
    assert.match(last().text, /don't know you yet/)
    assert.equal((await h.call('DELETE', `${C}/${second.id}`)).status, 200)
    assert.equal(log('chat.account_linked').length, 1)
  })

  test(`${s.title}: a linked person's question is an assistant turn of their own, streamed into the chat`, async () => {
    const { fake, send, h, editor } = env()
    fake.script.push(() => ({ text: ['The pricing post ', 'has **three** plans.'] }))
    const before = s.said.length
    await send(s.message('What does the pricing post say?'))
    const mine = s.said.slice(before)
    assert.deepEqual([mine[0].method, mine[0].text], ['post', 'The pricing post'])
    assert.equal(mine.at(-1)!.method, 'edit')
    assert.equal(mine.at(-1)!.id, mine[0].id)
    assert.match(mine.at(-1)!.text, /has \*+three\*+ plans/)
    const run = stmt(h.app.admin.db, 'SELECT user_id, trigger FROM ai_runs ORDER BY created_at DESC LIMIT 1').get() as { user_id: string; trigger: string }
    assert.deepEqual([run.user_id, run.trigger], [editor.user.id, 'chat'])
    await send(s.message('Is it published?'))
    assert.equal(Number((stmt(h.app.admin.db, 'SELECT COUNT(DISTINCT thread_id) AS n FROM ai_runs').get() as { n: number }).n), 1, 'the direct message is one conversation')
  })

  test(`${s.title}: a channel gets no content unless allowed, and never when other organizations are in it`, async () => {
    const { h, C, conn, fake, send, last } = env()
    const asked = fake.requests.length
    await send(s.message('What does the pricing post say?', { shared: true }))
    assert.match(last().text, /Ask me in a direct message/)
    assert.equal(last().where, s.channelSpace, 'answered where it was asked')
    assert.equal(fake.requests.length, asked)
    assert.equal((await h.call('PATCH', `${C}/${conn.id}`, { body: { sharedSpaces: true } })).status, 200)
    await send(s.message('And with others?', { shared: true, external: true }))
    assert.match(last().text, /Ask me in a direct message/)
    assert.equal(fake.requests.length, asked)
    // Allowed: the answer in the thread, a decision never.
    fake.script.push(() => ({ calls: [{ name: 'create_release', args: { title: 'From a channel' } }] }), () => ({ text: ['It waits.'] }))
    const before = s.said.length
    await send(s.message('Create a release', { shared: true }))
    assert.equal(fake.requests.length, asked + 2)
    assert.ok(s.said.slice(before).every((x) => x.where === s.channelSpace && x.thread && !x.card), 'in the thread, without a card')
    assert.match(last().text, /Decide it in a direct message/)
    assert.equal((await h.call('PATCH', `${C}/${conn.id}`, { body: { sharedSpaces: false } })).status, 200)
  })

  test(`${s.title}: a card is decided once, by the linked person, in the direct message`, async () => {
    const { fake, send } = env()
    fake.script.push(() => ({ calls: [{ name: 'create_release', args: { title: 'Chat launch' } }] }), () => ({ text: ['It waits for your click.'] }))
    const before = s.said.length
    await send(s.message('Create a release called Chat launch'))
    const card = s.said.slice(before).find((x) => x.card)!
    assert.ok(card, 'a card')
    assert.ok(card.buttons.includes('Run') && card.buttons.includes('Cancel'), card.buttons.join())
    const decided = () => log('ai.call_approved').filter((x) => x.details?.tool === 'create_release').length
    await send(s.click(card, 'Run', { shared: true }))
    await send(s.click(card, 'Run', { sender: 'other' }))
    const foreign = await send(s.click(card, 'Run', { workspace: s.foreignWorkspace }))
    assert.deepEqual([foreign.status, foreign.json.error.code], [403, 'chat_workspace_refused'])
    assert.equal(decided(), 0, 'nothing decided')
    fake.script.push(() => ({ text: ['The release is created.'] }))
    const from = s.said.length
    const run = s.click(card, 'Run', { eventId: 'click-1' })
    assert.equal((await send(run)).status, 200)
    const after = s.said.slice(from)
    const edited = after.find((x) => x.method === 'edit' && x.id === card.id)!
    assert.match(JSON.stringify(edited.card), /Ran \(editor@/)
    assert.ok(!edited.buttons.includes('Run'), 'no buttons once decided')
    assert.ok(after.some((x) => x.text === 'The release is created.'), 'the assistant continues')
    assert.equal(decided(), 1)
    assert.equal(log('ai.call_approved')[0].via, 'chat')
    await refusedQuietly('the same click again', () => send(run))
    await send(s.click(card, 'Run'))
    assert.equal(decided(), 1, 'a second click decides nothing')
  })

  test(`${s.title}: a Needs you item reaches the direct message; Reject asks for a reason`, async () => {
    const { h, editor, send } = env()
    const token = await h.token(['content:read', 'content:write'])
    const draft = await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token, body: { mutations: [{ create: { _id: 'drafts.chatpost', _type: 'post', title: 'From an agent' } }] } })
    assert.ok(draft.status < 300, draft.text)
    const taskId = 'review:production:chatpost', before = s.said.length
    notify(h.app, [h.app.admin.userById(editor.user.id)], { kind: 'review.waiting', projectId: h.pid, dataset: 'production', key: `t:${taskId}`, subject: { title: 'From an agent', path: 'tasks?tab=review', taskId } })
    await new Promise((r) => setTimeout(r, 50)); await chat(h.app).settle()
    const card = s.said.slice(before).find((x) => x.card)!
    assert.ok(card, 'the item as a card')
    assert.notEqual(card.where, s.channelSpace)
    await send(s.click(card, 'Reject'))
    assert.equal(log('agent.review_rejected').length, 0)
    await send(s.click(card, 'Reject', { reason: 'Wrong price' }))
    const edited = s.said.filter((x) => x.method === 'edit' && x.id === card.id).at(-1)!
    assert.match(JSON.stringify(edited.card), /Rejected by editor@.*Wrong price/)
  })

  test(`${s.title}: over budget, the person reads why and no model is called`, async () => {
    const { h, fake, send, last } = env()
    const ai = { enabled: true, roles: ['owner', 'admin', 'developer', 'editor', 'viewer'] }
    recordAiUsage(h.app, { projectId: h.pid, feature: 'action', status: 'ok', ts: new Date().toISOString(), usage: { inputTokens: 1, outputTokens: 1, costUsd: 5 } })
    h.app.admin.updateProject(h.pid, { settings: { ai: { ...ai, budget: { limitUsd: 1, period: 'month' } } } } as never)
    const asked = fake.requests.length
    await send(s.message('One more question'))
    assert.match(last().text, /budget/i)
    assert.equal(fake.requests.length, asked)
    h.app.admin.updateProject(h.pid, { settings: { ai: { ...ai, budget: null } } } as never)
  })

  test(`${s.title}: a notification channel of kind google_chat does not post through this app`, async () => {
    const { h, conn } = env()
    const r = await h.call('POST', `/v1/projects/${h.pid}/notification-channels`, { body: { name: 'Wrong app', kind: 'google_chat', connectionId: conn.id, space: 'spaces/AAQATeam' } })
    assert.deepEqual([r.status, r.json.error.code], [422, 'invalid_notification_channel'], r.text)
  })

  test(`${s.title}: too many messages: said once a minute, not for each`, async () => {
    const { h, C } = env()
    const other = (await h.call('POST', C, { body: { platform: s.platform, name: 'Busy', ...s.credentials } })).json.connection
    const before = s.said.length
    for (let i = 0; i < 25; i++) await env().deliver(s.sign(s.message(`hello ${i}`, { sender: 'flood' })), other.id)
    assert.equal((await h.call('DELETE', `${C}/${other.id}`)).status, 200)
    const mine = s.said.slice(before)
    assert.equal(mine.filter((x) => /faster than I can answer/.test(x.text)).length, 1)
    assert.equal(mine.length, 21)
  })

  test(`${s.title}: off, paused, archived or suspended, nothing is answered, not even what waits in the queue`, async () => {
    const { h, C, conn, send } = env()
    const state = async (what: string, on: () => Promise<Res>, off: () => Promise<Res>, expect: [number, string] | null) => {
      assert.equal((await on()).status, 200, what)
      await refusedQuietly(what, async () => {
        const r = await send(s.message('help'))
        if (expect) assert.deepEqual([r.status, r.json.error?.code], expect, `${what}: ${r.text}`)
        else assert.equal(r.status, 200, what)
        // One that came in before.
        const id = chat(h.app).store.enqueue(conn.id, `late:${what}`, 'message', { kind: 'message', messageId: what, threadId: 'x', space: 'x', spaceType: 'direct', senderId: 'x', senderName: '', workspace: s.workspace, text: 'help', isBot: false })!
        await chat(h.app).processDue()
        assert.equal(chat(h.app).store.event(id)!.status, 'skipped', what)
      })
      const undone = await off()
      assert.equal(undone.status, 200, undone.text)
    }
    const P = `/v1/projects/${h.pid}`
    const mod = (on: boolean) => () => h.call('PATCH', `${P}/modules`, { body: { modules: { notifications: on } } })
    await state('module off', mod(false), mod(true), [404, 'module_disabled'])
    const pause = (paused: boolean) => () => h.call('PUT', `${P}/notification-pauses`, { body: { part: 'chat', paused } })
    await state('paused', pause(true), pause(false), [409, 'notifications_paused'])
    const enabled = (on: boolean) => () => h.call('PATCH', `${C}/${conn.id}`, { body: { enabled: on } })
    await state('connection off', enabled(false), enabled(true), null)
    const org = h.app.admin.project(h.pid)!.organizationId
    const suspend = (on: boolean) => () => h.call('PATCH', `/v1/organizations/${org}`, { body: { suspended: on } })
    await state('suspended organization', suspend(true), suspend(false), [423, 'organization_suspended'])
    const archive = (on: boolean) => () => h.call('POST', `${P}/archive`, { body: { archived: on } })
    await state('archived project', archive(true), archive(false), [409, 'project_archived'])
  })

  test(`${s.title}: a removed member and a switched off account get nothing; new credentials unlink everyone`, async () => {
    const { h, C, conn, editor, fake, send, last, code } = env()
    const late = (text: string) => s.message(text, { sender: 'late' }) // another account of the person: the first one spent its minute
    await send(late(`link ${await code()}`))
    await send(late('help'))
    assert.match(last().text, /I am the Separe assistant/, 'linked')
    h.app.admin.updateUser(editor.user.id, { status: 'disabled' } as never)
    await send(late('What is new?'))
    assert.match(last().text, /don't know you yet/)
    h.app.admin.updateUser(editor.user.id, { status: 'active' })
    const asked = fake.requests.length
    assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/members/${editor.user.id}`)).status, 200)
    await send(late('What is new?'))
    assert.match(last().text, /You have no access to/)
    assert.equal(fake.requests.length, asked)
    assert.equal((await h.call('POST', `/v1/projects/${h.pid}/members`, { body: { email: editor.user.email, role: 'editor' } })).status < 300, true)
    // Another app may stand behind the connection after this.
    const field = s.platform === 'slack' ? { signingSecret: 'f'.repeat(32) } : { appId: '99999999-9999-4999-8999-999999999999' }
    const dry = await h.call('PATCH', `${C}/${conn.id}?dryRun=true`, { body: field })
    assert.equal(dry.json.unlinks, 2, dry.text)
    const changed = await h.call('PATCH', `${C}/${conn.id}`, { body: field })
    assert.equal(changed.json.unlinked, 2, changed.text)
    assert.equal((await h.call('PATCH', `${C}/${conn.id}`, { body: s.credentials })).status, 200)
    await send(late('help'))
    assert.match(last().text, /don't know you yet/)
    // Unlinking from the chat, and a deleted connection, leave no link behind.
    await send(late(`link ${await code()}`))
    await send(late('unlink'))
    assert.match(last().text, /^Unlinked\./)
    await send(late(`link ${await code()}`))
    assert.equal(chat(h.app).store.linksOf(editor.user.id).length, 1)
    assert.equal((await h.call('DELETE', `${C}/${conn.id}`)).status, 200)
    assert.equal(chat(h.app).store.linksOf(editor.user.id).length, 0)
  })
}
