// TES-833: chat channels (the chat module), Google Chat end to end on a local server. Google is a local receiver: its
// signing certificates, the token endpoint and the Chat API. Nothing reaches a real platform; the model is scripted.
//   - connections: project admins only (the denial), a dry run, the setup state, the key sealed and never answered
//   - the events are verified (issuer, audience = the Cloud project number, signature, expiry); anything else is 401
//   - an unknown sender gets instructions only; a display name never links; codes link in direct messages only
//   - a linked person's question is an assistant turn with their access (run trigger chat, provenance chat:google_chat),
//     streamed into the thread (post, then edit); the next message continues the conversation
//   - shared spaces get no answer unless the connection allows it; decisions are refused there
//   - a held call arrives as a card: Run decides it as the person, the card is updated, the assistant continues
//   - a Needs you item reaches the person's direct message as a card that says what each decision does; Reject needs a
//     reason; Approve keeps an agent's change and publishes nothing
//   - a notification channel of kind google_chat with a connection posts as the app into a space
//   - the sender rate limit, the durable queue (a row a stopped process left), unlinking, the module switch
import './all-modules.ts'
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-chat-connections-0123456789'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import { createSign, generateKeyPairSync, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { securityHarness } from './security-helpers.ts'
import { FakeChat } from './chat-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { chat } from '../src/chat/service.ts'
import { setGoogleApiBase, parseGoogleChatEvent, chatText } from '../src/chat/google-chat.ts'
import { notify } from '../src/inbox/notify.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { parseActivityDims } from '../src/activity/filters.ts'

// ------------------------------------------------------------------------------------------------ the local "Google"
const googleKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
const appKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PROJECT_NUMBER = '123456789012'
const SA_EMAIL = 'separe-bot@demo-project.iam.gserviceaccount.com'
interface Hit { method: string; url: string; auth?: string; body: string }
const hits: Hit[] = []
let posted = 0
const google = createServer(async (req: IncomingMessage, res) => {
  let body = ''
  for await (const c of req) body += c
  hits.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body })
  res.setHeader('content-type', 'application/json')
  if (req.url === '/certs') return res.end(JSON.stringify({ kid1: googleKey.publicKey.export({ type: 'spki', format: 'pem' }) }))
  if (req.url === '/token') {
    // The app's assertion must be signed with its service account key.
    const jwt = new URLSearchParams(body).get('assertion') ?? ''
    const [h, p, s] = jwt.split('.')
    const ok = verify('RSA-SHA256', Buffer.from(`${h}.${p}`), appKey.publicKey, Buffer.from(s, 'base64url'))
    res.statusCode = ok ? 200 : 401
    return res.end(JSON.stringify(ok ? { access_token: 'ya29.local', expires_in: 3600 } : { error: 'invalid_grant' }))
  }
  if (req.method === 'POST' && req.url!.startsWith('/v1/spaces/')) return res.end(JSON.stringify({ name: `${req.url!.slice(4).split('/messages')[0]}/messages/bot-${++posted}` }))
  if (req.method === 'PATCH') return res.end('{}')
  res.statusCode = 404
  res.end('{}')
})
await new Promise<void>((r) => google.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(google.address() as { port: number }).port}`
setGoogleApiBase({ certs: `${base}/certs`, token: `${base}/token`, chat: base })

/** A Google Chat bearer: RS256, kid1, issued by Chat's service account for an audience. */
function bearer(o: { aud?: string; iss?: string; key?: typeof googleKey.privateKey; exp?: number; kid?: string } = {}) {
  const now = Math.floor(Date.now() / 1000)
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: o.kid ?? 'kid1', typ: 'JWT' })).toString('base64url')
  const p = Buffer.from(JSON.stringify({ iss: o.iss ?? 'chat@system.gserviceaccount.com', aud: o.aud ?? PROJECT_NUMBER, iat: now, exp: o.exp ?? now + 3600 })).toString('base64url')
  return `Bearer ${h}.${p}.${createSign('RSA-SHA256').update(`${h}.${p}`).sign(o.key ?? googleKey.privateKey).toString('base64url')}`
}
const fixture = JSON.parse(readFileSync(new URL('./fixtures/chat/google-chat-message.json', import.meta.url), 'utf8'))
const EDITOR_CHAT = 'users/111111111111111111111'
let n = 0
/** The fixture event with another text, sender, space or message id. */
function event(text: string, o: { sender?: string; name?: string; shared?: boolean; id?: string } = {}) {
  const e = structuredClone(fixture)
  e.message.text = e.message.argumentText = text
  e.message.name = o.id ?? `spaces/AAQAdmDirect/messages/m-${++n}`
  if (o.sender) e.message.sender.name = e.user.name = o.sender
  if (o.name) e.message.sender.displayName = e.user.displayName = o.name
  if (o.shared) { e.space = { name: 'spaces/AAQATeam', type: 'ROOM' }; e.message.space = e.space; e.message.thread = { name: 'spaces/AAQATeam/threads/t1' }; e.message.name = e.message.name.replace('AAQAdmDirect', 'AAQATeam') }
  return e
}
/** A click on a posted card's button (a Chat app's CARD_CLICKED event), with the card's inputs. */
function click(post: Hit, label: string, o: { sender?: string; reason?: string; shared?: boolean } = {}) {
  const card = JSON.parse(post.body).cardsV2[0].card
  const button = card.sections[0].widgets.flatMap((w: any) => w.buttonList?.buttons ?? []).find((b: any) => b.text === label)
  assert.ok(button, `a ${label} button on ${JSON.stringify(card)}`)
  const space = o.shared ? { name: 'spaces/AAQATeam', type: 'ROOM' } : { name: 'spaces/AAQAdmDirect', type: 'DM', singleUserBotDm: true }
  return {
    type: 'CARD_CLICKED', space, user: { name: o.sender ?? EDITOR_CHAT, displayName: 'Eda Editor', type: 'HUMAN' },
    message: { name: JSON.parse(post.body).name ?? 'spaces/AAQAdmDirect/messages/bot-x', space },
    action: { actionMethodName: button.onClick.action.function, parameters: button.onClick.action.parameters },
    common: { invokedFunction: button.onClick.action.function, formInputs: o.reason ? { reason: { stringInputs: { value: [o.reason] } } } : {} },
  }
}

const h = await securityHarness()
const { app, call, pid } = h
const fake = new FakeChat()
agents(app).setProvider(fake)
chat(app).allowPrivate = true
after(() => { h.cleanup(); google.close(); setGoogleApiBase(null) })

let editor: Awaited<ReturnType<typeof h.member>>
let conn: { id: string; eventsUrl: string }
const send = async (body: unknown, auth = bearer()) => {
  const r = await call('POST', `/p/${pid}/v1/chat/${conn.id}/events`, { anonymous: true, raw: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: auth } })
  await chat(app).settle()
  return r
}
const chatPosts = () => hits.filter((x) => x.url.startsWith('/v1/spaces/'))
const lastText = () => JSON.parse(chatPosts().at(-1)!.body).text as string
const key = () => JSON.stringify({ type: 'service_account', client_email: SA_EMAIL, private_key: appKey.privateKey.export({ type: 'pkcs8', format: 'pem' }) })
const C = `/v1/projects/${pid}/chat-connections`
const activity = (action: string) => app.activity.store.page({ projectId: pid }, parseActivityDims({ action }, { level: 'project' }), { from: null, to: null }, { offset: 0, pageSize: 50, sort: 'time', order: 'desc' }).events

before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'developer', 'editor', 'viewer'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  const schema = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  editor = await h.member('editor@chat.test', 'editor')
})

test('connections: project admins only, a dry run, the setup state; the key is sealed and never answered', async () => {
  const body = { platform: 'google_chat', name: 'Team chat', projectNumber: PROJECT_NUMBER, serviceAccountKey: key(), dataset: 'production' }
  assert.equal((await call('POST', C, { body, cookie: editor.cookie, csrf: editor.csrf })).status, 403, 'an editor cannot connect a chat')
  assert.equal((await call('GET', C, { cookie: editor.cookie, csrf: editor.csrf })).status, 403)
  assert.equal((await call('GET', C, { anonymous: true })).status, 401)
  const bad = await call('POST', C, { body: { ...body, projectNumber: 'abc' } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_chat_connection')
  assert.ok(bad.json.error.hint)
  const unreadable = await call('POST', C, { body: { ...body, serviceAccountKey: JSON.stringify({ client_email: 'app@example.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----\n' }) } })
  assert.deepEqual([unreadable.status, unreadable.json.error.code, unreadable.json.error.details.field], [422, 'invalid_chat_connection', 'serviceAccountKey'], 'a key Node cannot read is refused when it is saved, not at the first send')
  const dry = await call('POST', `${C}?dryRun=true`, { body })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.connection.state, 'active')
  assert.equal((await call('GET', C)).json.connections.length, 0, 'a dry run saves nothing')
  // A connection without credentials is saved in the setup state: the events URL comes first.
  const setup = await call('POST', C, { body: { name: 'Later' } })
  assert.equal(setup.status, 201, setup.text)
  assert.equal(setup.json.connection.state, 'setup')
  assert.deepEqual(setup.json.connection.missing, ['projectNumber', 'serviceAccountKey'])
  assert.equal((await call('DELETE', `${C}/${setup.json.connection.id}`)).status, 200)
  const r = await call('POST', C, { body })
  assert.equal(r.status, 201, r.text)
  assert.doesNotMatch(r.text, /PRIVATE KEY/)
  assert.equal(r.json.connection.serviceAccountKey.set, true)
  assert.equal(r.json.connection.clientEmail, SA_EMAIL)
  assert.match(r.json.connection.eventsUrl, new RegExp(`/p/${pid}/v1/chat/${r.json.connection.id}/events$`))
  conn = r.json.connection
  const stored = stmt(app.admin.db, 'SELECT secrets FROM chat_connections WHERE id = ?').get(conn.id) as { secrets: string }
  assert.doesNotMatch(stored.secrets, /BEGIN PRIVATE KEY/, 'stored sealed')
  const tested = await call('POST', `${C}/${conn.id}/test`, { body: {} })
  assert.equal(tested.status, 200, tested.text)
  assert.equal(tested.json.ok, true)
  assert.deepEqual(tested.json.checked, ['credentials'])
})

test('the events are verified: issuer, audience, signature, key id, expiry; nothing is posted otherwise', async () => {
  const before = chatPosts().length
  for (const auth of ['', 'Bearer x.y.z', bearer({ aud: '999999999999' }), bearer({ iss: 'someone@evil.test' }), bearer({ key: otherKey.privateKey }), bearer({ kid: 'unknown' }), bearer({ exp: Math.floor(Date.now() / 1000) - 3600 })]) {
    const r = await send(event('hello'), auth)
    assert.equal(r.status, 401, auth)
    assert.equal(r.json.error.code, 'chat_signature_invalid')
  }
  assert.equal(chatPosts().length, before, 'nothing posted')
  assert.equal((await call('POST', `/p/${pid}/v1/chat/chc_unknown/events`, { anonymous: true, raw: '{}', headers: { 'content-type': 'application/json', authorization: bearer() } })).status, 404)
  // A Separe token on this path is not a Separe credential: still the platform's check.
  assert.equal((await send(event('hello'), `Bearer ${await h.token(['content:read'])}`)).status, 401)
})

test('an unknown sender gets instructions only, and a display name never links', async () => {
  const asked = fake.requests.length
  assert.equal((await send(event('What is new?', { name: 'editor@chat.test' }))).status, 200)
  assert.match(lastText(), /I don't know you yet.*link ‹code›/)
  assert.equal(fake.requests.length, asked, 'no model call')
})

test('linking: a code from Account › Chat accounts, sent in a direct message; once; a replay is answered once', async () => {
  assert.equal((await call('POST', '/v1/auth/chat-link-codes', { token: await h.token(['content:read']) })).status, 401, 'a project token is not a person')
  const newCode = async () => (await call('POST', '/v1/auth/chat-link-codes', { cookie: editor.cookie, csrf: editor.csrf, body: { connectionId: conn.id } })).json.code as string
  const shown = await newCode()
  assert.match(shown, /^[A-Z0-9]{8}$/)
  await send(event(`link ${shown}`, { shared: true }))
  assert.match(lastText(), /in a direct message/, 'never in a shared space')
  await send(event(`link ${shown}`, { sender: 'users/999' }))
  assert.match(lastText(), /not valid or has expired/, 'a code others could read is spent')
  const code = await newCode()
  const e = event(`link ${code}`)
  await send(e)
  assert.match(lastText(), /^Linked\. I answer you as editor@chat\.test/)
  const count = chatPosts().length
  await send(e)
  assert.equal(chatPosts().length, count, 'the retried delivery is not answered again')
  await send(event(`link ${code}`, { sender: 'users/999' }))
  assert.match(lastText(), /not valid or has expired/, 'a used code is gone')
  const links = (await call('GET', '/v1/auth/chat-links', { cookie: editor.cookie, csrf: editor.csrf })).json.links
  assert.equal(links.length, 1)
  assert.equal(links[0].platform, 'google_chat')
  assert.equal(activity('chat.account_linked').length, 1)
  assert.equal(activity('chat.account_linked')[0].via, 'chat', 'linking from the chat is recorded via chat')
})

test('a linked person asks: one assistant turn with their access, streamed into the thread', async () => {
  fake.script.push(() => ({ text: ['The pricing post ', 'explains the **three** plans.'] }))
  const before = chatPosts().length
  await send(event('What does the pricing post say?'))
  const mine = chatPosts().slice(before)
  assert.equal(mine[0].method, 'POST', 'the first text posts a message')
  assert.equal(JSON.parse(mine[0].body).text, 'The pricing post')
  assert.equal(mine.at(-1)!.method, 'PATCH', 'the rest edits it')
  assert.match(mine.at(-1)!.url, /\/v1\/spaces\/AAQAdmDirect\/messages\/bot-\d+\?updateMask=text$/)
  assert.equal(JSON.parse(mine.at(-1)!.body).text, 'The pricing post explains the *three* plans.', 'Markdown as Google Chat text')
  assert.equal(mine[0].auth, 'Bearer ya29.local', 'the app\'s own token')
  const run = stmt(app.admin.db, 'SELECT user_id, task, trigger, thread_id FROM ai_runs ORDER BY created_at DESC LIMIT 1').get() as { user_id: string; task: string; trigger: string; thread_id: string }
  assert.equal(run.user_id, editor.user.id, 'the turn is the linked person\'s')
  assert.equal(run.trigger, 'chat')
  assert.equal(run.task, 'What does the pricing post say?')
  // The next message in the same chat continues the same conversation.
  fake.script.push(() => ({ text: ['Yes.'] }))
  await send(event('Is it published?'))
  assert.equal(Number((stmt(app.admin.db, 'SELECT COUNT(DISTINCT thread_id) AS n FROM ai_runs WHERE user_id = ?').get(editor.user.id) as { n: number }).n), 1)
})

test('a shared space gets no answer unless the connection allows it', async () => {
  const asked = fake.requests.length
  await send(event('What does the pricing post say?', { shared: true }))
  assert.match(lastText(), /Ask me in a direct message/)
  assert.match(chatPosts().at(-1)!.url, /spaces\/AAQATeam\/messages\?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD/)
  assert.equal(JSON.parse(chatPosts().at(-1)!.body).thread.name, 'spaces/AAQATeam/threads/t1', 'in the thread')
  assert.equal(fake.requests.length, asked)
})

test('a held call arrives as a card; Run decides it as the person, the card is updated and the assistant continues', async () => {
  fake.script.push(() => ({ calls: [{ name: 'create_release', args: { title: 'Chat launch' } }] }), () => ({ text: ['It waits for your click.'] }))
  const before = chatPosts().length
  await send(event('Create a release called Chat launch'))
  const card = chatPosts().slice(before).find((x) => JSON.parse(x.body).cardsV2)
  assert.ok(card, 'a card with Run and Cancel')
  assert.match(JSON.stringify(JSON.parse(card!.body).cardsV2), /Chat launch/)
  // A click in a shared space, or by someone who has not linked, decides nothing.
  assert.match((await send(click(card!, 'Run', { shared: true }))).json.text, /direct message/)
  assert.match((await send(click(card!, 'Run', { sender: 'users/999' }))).json.text, /don't know you/)
  fake.script.push(() => ({ text: ['The release Chat launch is created.'] }))
  const r = await send(click(card!, 'Run'))
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.actionResponse.type, 'UPDATE_MESSAGE')
  assert.match(JSON.stringify(r.json.cardsV2), /Ran \(editor@chat\.test\)/)
  assert.doesNotMatch(JSON.stringify(r.json.cardsV2), /"text":"Run"/, 'no buttons once decided')
  assert.equal(lastText(), 'The release Chat launch is created.', 'the continuation is posted in the thread')
  const again = await send(click(card!, 'Run'))
  assert.match(again.json.text, /already run/)
  const decided = activity('ai.call_approved').find((x) => x.details?.tool === 'create_release')
  assert.ok(decided, 'the decision is in the activity log')
  assert.equal(decided.via, 'chat', 'decided via chat (TES-833)')
})

test('a Needs you item reaches the direct message as a card; Reject needs a reason; Approve publishes nothing', async () => {
  const token = await h.token(['content:read', 'content:write'])
  const draft = await call('POST', `/p/${pid}/v1/data/mutate/production`, { token, body: { mutations: [{ create: { _id: 'drafts.chatpost', _type: 'post', title: 'From an agent' } }] } })
  assert.ok(draft.status < 300, draft.text)
  const taskId = 'review:production:chatpost'
  const before = chatPosts().length
  notify(app, [app.admin.userById(editor.user.id)], { kind: 'review.waiting', projectId: pid, dataset: 'production', key: `t:${taskId}`, subject: { title: 'From an agent', path: 'tasks?tab=review', taskId } })
  await new Promise((r) => setTimeout(r, 50)); await chat(app).settle()
  const card = chatPosts().slice(before).find((x) => JSON.parse(x.body).cardsV2)
  assert.ok(card, 'the item as a card in the direct message')
  assert.match(card!.url, /spaces\/AAQAdmDirect\/messages/)
  assert.match(card!.body, /Approve keeps the agent's change in the draft and publishes nothing/)
  // Turned off per kind: nothing more is sent.
  assert.equal((await call('PATCH', '/v1/auth/notifications', { body: { chat: { 'review.waiting': false } }, cookie: editor.cookie, csrf: editor.csrf })).json.chat['review.waiting'], false)
  const n0 = chatPosts().length
  notify(app, [app.admin.userById(editor.user.id)], { kind: 'review.waiting', projectId: pid, dataset: 'production', key: `t2:${taskId}`, subject: { title: 'Again', path: 'tasks', taskId } })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(chatPosts().length, n0)
  const noReason = await send(click(card!, 'Reject'))
  assert.match(noReason.json.text, /Write a reason/)
  const ok = await send(click(card!, 'Approve'))
  assert.match(JSON.stringify(ok.json.cardsV2), /Approved by editor@chat\.test/, ok.text)
  const doc = await call('GET', `/p/${pid}/v1/data/doc/production/chatpost`)
  assert.equal(doc.json.documents?.length ?? 0, 0, `not published: ${doc.text}`)
  assert.match(JSON.stringify(ok.json.cardsV2), /Nothing is published/)
  assert.equal(activity('document.published').some((x) => x.target?.id === 'chatpost'), false)
  const approved = activity('agent.review_approved').find((x) => x.target?.id === 'chatpost')
  assert.equal(approved?.via, 'chat', `the approval from the card is recorded via chat: ${JSON.stringify(approved)}`)
})

test('a notification channel of kind google_chat with a connection posts as the app into a space', async () => {
  const bad = await call('POST', `/v1/projects/${pid}/notification-channels`, { body: { name: 'Team space', kind: 'google_chat', connectionId: 'chc_00000000000000000000', space: 'spaces/AAQATeam' } })
  assert.equal(bad.status, 422)
  const r = await call('POST', `/v1/projects/${pid}/notification-channels`, { body: { name: 'Team space', kind: 'google_chat', connectionId: conn.id, space: 'spaces/AAQATeam' } })
  assert.equal(r.status, 201, r.text)
  const before = chatPosts().length
  const t = await call('POST', `/v1/projects/${pid}/notification-channels/${r.json.channel.id}/test`)
  assert.equal(t.json.ok, true, t.text)
  const p = chatPosts().slice(before)[0]
  assert.match(p.url, /^\/v1\/spaces\/AAQATeam\/messages/)
  assert.equal(p.auth, 'Bearer ya29.local')
  assert.ok(JSON.parse(p.body).cardsV2, 'the Google Chat card of the message')
})

test('a link holds for its connection: another project\'s app cannot speak for the person', async () => {
  // Project B with an app of its own (its own Cloud project number). The person works there too, and linked through A only.
  const b = (await call('POST', '/v1/projects', { body: { name: 'Other project' } })).json.project.id as string
  app.admin.updateProject(b, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'developer', 'editor', 'viewer'] } } } as never)
  setBuiltin(app, b, 'assistant', { enabled: true, name: 'Ada' })
  assert.equal((await call('POST', `/v1/projects/${b}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  assert.ok((await call('POST', `/v1/projects/${b}/members`, { body: { email: editor.user.email, role: 'editor' } })).status < 300)
  const made = await call('POST', `/v1/projects/${b}/chat-connections`, { body: { name: 'App of B', projectNumber: '999999999999', serviceAccountKey: key() } })
  assert.equal(made.status, 201, made.text)
  // Google's token names B's Cloud project and says nothing about the event: this one names the person.
  const forged = (body: unknown) => call('POST', `/p/${b}/v1/chat/${made.json.connection.id}/events`, { anonymous: true, raw: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: bearer({ aud: '999999999999' }) } })
    .then(async (r) => { await chat(app).settle(); return r })
  const asked = fake.requests.length
  assert.equal((await forged(event('What is in the drafts?'))).status, 200)
  assert.equal(fake.requests.length, asked, 'the assistant does not answer as the person')
  assert.match(lastText(), /don't know you yet/)
  const draft = await call('POST', `/p/${b}/v1/data/mutate/production`, { token: await h.token(['content:read', 'content:write'], {}, b), body: { mutations: [{ create: { _id: 'drafts.forged', _type: 'post', title: 'Agent draft' } }] } })
  assert.ok(draft.status < 300, draft.text)
  const base = event('x')
  const r = await forged({ type: 'CARD_CLICKED', space: base.space, user: base.user, message: base.message, action: { actionMethodName: 'separe.task', parameters: [{ key: 'task', value: 'review:production:forged' }, { key: 'decision', value: 'approve' }] }, common: { invokedFunction: 'separe.task' } })
  const approved = app.activity.store.page({ projectId: b }, parseActivityDims({ action: 'agent.review_approved' }, { level: 'project' }), { from: null, to: null }, { offset: 0, pageSize: 50, sort: 'time', order: 'desc' }).events
  assert.deepEqual(approved.map((x) => x.target?.id), [], 'nothing is approved in the person\'s name')
  assert.match(r.json.text, /don't know you yet/)
  // Linked there too, each app has its own link and its own direct message.
  const s = chat(app).store
  const code = chat(app).linkCode(app.admin.userById(editor.user.id)!, made.json.connection.id).code
  await send(event(`link ${code}`))
  assert.match(lastText(), /not valid or has expired/, 'a code for B is refused by A')
  await forged(event(`link ${code}`))
  assert.match(lastText(), /^Linked\./)
  assert.deepEqual(s.linksOf(editor.user.id).map((l) => l.connectionId).sort(), [conn.id, made.json.connection.id].sort())
  assert.equal(chat(app).directTo(b, editor.user.id)?.conn.id, made.json.connection.id)
  const view = (await call('GET', `/v1/projects/${b}/chat-connections`)).json.connections[0]
  assert.equal(view.people, 1, 'the person linked through it, counted once')
  // Another Cloud project is another app: its people link again, and the first link stays.
  const patched = await call('PATCH', `/v1/projects/${b}/chat-connections/${made.json.connection.id}`, { body: { projectNumber: '888888888888' } })
  assert.equal(patched.json.unlinked, 1, patched.text)
  // A direct message goes through the connection the person linked, never the other one.
  assert.equal(chat(app).directTo(b, editor.user.id), null)
  assert.equal(chat(app).directTo(pid, editor.user.id)?.conn.id, conn.id)
  // A deleted connection takes its links with it; one that went with its project is swept by the queue's job.
  s.setLink({ userId: editor.user.id, platform: 'google_chat', workspace: '/chc_gone', platformUserId: EDITOR_CHAT, displayName: null, connectionId: 'chc_gone' })
  await chat(app).processDue()
  assert.deepEqual(s.linksOf(editor.user.id).map((l) => l.connectionId), [conn.id])
})

test('deleting a connection that notification channels use is refused, with the channels; an agent never deletes one', async () => {
  const other = await call('POST', C, { body: { name: 'Second app' } })
  assert.equal(other.status, 201, other.text)
  const id = other.json.connection.id as string
  const ch = await call('POST', `/v1/projects/${pid}/notification-channels`, { body: { name: 'Editors space', kind: 'google_chat', connectionId: id, space: 'spaces/AAQAEditors' } })
  assert.equal(ch.status, 201, ch.text)
  const listed = (await call('GET', C)).json.connections.find((c: { id: string }) => c.id === id)
  assert.deepEqual(listed.channels, [{ id: ch.json.channel.id, name: 'Editors space' }], 'the Studio sees which channels use it')
  const refused = await call('DELETE', `${C}/${id}`)
  assert.equal(refused.status, 409, refused.text)
  assert.equal(refused.json.error.code, 'chat_connection_in_use')
  assert.deepEqual(refused.json.error.details.channels, [{ id: ch.json.channel.id, name: 'Editors space' }])
  assert.match(refused.json.error.hint, /Settings › Notifications/)
  assert.ok((await call('GET', C)).json.connections.some((c: { id: string }) => c.id === id), 'nothing deleted')
  // Agents: chat connections are Studio only (TES-856), whatever the role.
  const tok = await h.token(['admin'])
  const agent = await call('DELETE', `${C}/${id}`, { token: tok })
  assert.equal(agent.status, 403, agent.text)
  assert.equal(agent.json.error.code, 'studio_only')
  assert.equal(activity('chat.connection_deleted').filter((e) => e.target?.id === id).length, 0)
  // The channel gone, the connection goes.
  assert.equal((await call('DELETE', `/v1/projects/${pid}/notification-channels/${ch.json.channel.id}`)).status, 200)
  assert.deepEqual((await call('GET', C)).json.connections.find((c: { id: string }) => c.id === id).channels, [])
  assert.equal((await call('DELETE', `${C}/${id}`)).status, 200)
})

test('the durable queue: an event a stopped process left is answered by the job', async () => {
  const s = chat(app).store
  const e = parseGoogleChatEvent(event('help'))!
  const id = s.enqueue(conn.id, (e as { messageId: string }).messageId, 'message', e)!
  assert.ok(id)
  assert.equal(s.event(id)!.status, 'pending')
  await chat(app).processDue()
  assert.equal(s.event(id)!.status, 'done')
  assert.equal(s.event(id)!.payload, null, 'the message is not kept')
  assert.match(lastText(), /I am the Separe assistant/)
})

test('the sender rate limit answers in the chat; the platform is not asked to retry', async () => {
  let last: any = null
  for (let i = 0; i < 21; i++) last = await send(event(`hello ${i}`, { sender: 'users/flood' }))
  assert.equal(last.status, 200)
  assert.match(last.json.text, /faster than I can answer/)
})

test('unlink from the chat and from Separe; the module switch hides everything', async () => {
  await send(event('unlink'))
  assert.match(lastText(), /^Unlinked\./)
  assert.equal((await call('GET', '/v1/auth/chat-links', { cookie: editor.cookie, csrf: editor.csrf })).json.links.length, 0)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { notifications: false } } })).status, 200)
  const r = await send(event('hello'))
  assert.equal(r.status, 404)
  assert.equal(r.json.error.code, 'module_disabled')
  assert.equal((await call('GET', C)).status, 404)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { notifications: true } } })).status, 200)
})

test('Google Chat text: no pings, no forged links, Markdown links and bold', () => {
  assert.equal(chatText('<users/all> **hi** [docs](https://separe.dev/docs)'), '‹users/all› *hi* <https://separe.dev/docs|docs>')
})
