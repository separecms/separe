// TES-833: the chat app in Slack, on a local stand-in that signs requests as Slack documents it (v0 HMAC over the
// timestamp and the raw body) and answers auth.test, chat.postMessage and chat.update. No real workspace is involved.
import './all-modules.ts'
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-chat-connections-0123456789'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHmac } from 'node:crypto'
import { chatEnv, commonSuite, type Env, type EventOpts, type Req, type Said, type Stand } from './chat-helpers.ts'
import { parseSlackEvent, setSlackApiBase, slackBlocks, slackPlain, slackText } from '../src/chat/slack.ts'

const SECRET = '0123456789abcdef0123456789abcdef'
const TOKEN = 'xoxb-1111111111-2222222222-localstandin'
const TEAM = 'T0LOCAL', BOT = 'U0BOT', DM = 'D0EDITOR', CHANNEL = 'C0TEAM'
const said: Said[] = []
const calls: { method: string; auth?: string; body: any }[] = []
/** The next answers of the stand-in, before its usual one. */
const next: { status: number; headers?: Record<string, string>; body: unknown }[] = []
let team = TEAM
let ts = 1000
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const c of req) raw += c
  const method = req.url!.slice(1), body = JSON.parse(raw), auth = req.headers.authorization
  calls.push({ method, auth, body })
  const answer = (status: number, b: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(b)) }
  if (method !== 'auth.test') { const n = next.shift(); if (n) return answer(n.status, n.body, n.headers) }
  if (auth !== `Bearer ${TOKEN}`) return answer(200, { ok: false, error: 'invalid_auth' })
  if (method === 'auth.test') return answer(200, { ok: true, team_id: team, team: 'Local', user_id: BOT, user: 'separe' })
  const id = method === 'chat.postMessage' ? `${Math.floor(Date.now() / 1000)}.${String(++ts).padStart(6, '0')}` : body.ts
  const buttons = (body.blocks ?? []).flatMap((b: any) => (b.type === 'actions' ? b.elements.map((e: any) => e.text.text) : []))
  said.push({ method: method === 'chat.update' ? 'edit' : 'post', where: body.channel, thread: body.thread_ts ?? null, id: `${body.channel}:${id}`, text: body.text, card: body.blocks?.length ? body.blocks : null, buttons, auth, body })
  answer(200, { ok: true, channel: body.channel, ts: id })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
setSlackApiBase(`http://127.0.0.1:${(server.address() as { port: number }).port}`)

function sign(body: unknown, o: { secret?: string; at?: number; form?: boolean } = {}): Req {
  const form = o.form ?? (body as any)?.type === 'block_actions'
  const raw = form ? new URLSearchParams({ payload: JSON.stringify(body) }).toString() : JSON.stringify(body)
  const at = String(Math.floor((o.at ?? Date.now()) / 1000))
  return { raw, headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', 'x-slack-request-timestamp': at, 'x-slack-signature': `v0=${createHmac('sha256', o.secret ?? SECRET).update(`v0:${at}:${raw}`).digest('hex')}` } }
}
const user = (o: EventOpts) => (o.sender ? `U0${o.sender.toUpperCase()}` : 'U0EDITOR')
let n = 0
const message = (text: string, o: EventOpts = {}) => {
  const id = o.id ?? `1700000000.${String(++n).padStart(6, '0')}`
  return {
    type: 'event_callback', team_id: o.workspace ?? TEAM, api_app_id: 'A0', event_id: `Ev${n}`, is_ext_shared_channel: !!o.external,
    event: o.shared ? { type: 'app_mention', user: user(o), text: `<@${BOT}> ${text}`, ts: id, channel: CHANNEL, event_ts: id }
      : { type: 'message', channel_type: 'im', user: user(o), text, ts: id, channel: o.sender ? `D0${o.sender.toUpperCase()}` : DM, event_ts: id },
  }
}
const stand: Stand = {
  platform: 'slack', title: 'Slack', credentials: { signingSecret: SECRET, botToken: TOKEN }, secrets: [SECRET, TOKEN], workspace: TEAM, foreignWorkspace: 'T0OTHER', channelSpace: CHANNEL, said, message, sign,
  click(card, label, o = {}) {
    const el = card.card.flatMap((b: any) => (b.type === 'actions' ? b.elements : [])).find((e: any) => e.text.text === label)
    assert.ok(el, `a ${label} button`)
    const input = card.card.find((b: any) => b.type === 'input')
    return {
      type: 'block_actions', team: { id: o.workspace ?? TEAM }, user: { id: user(o), username: 'someone', team_id: o.workspace ?? TEAM }, channel: { id: o.shared ? CHANNEL : card.where }, message: { ts: card.id.split(':')[1] }, container: { type: 'message' },
      response_url: 'http://127.0.0.1:1/never', actions: [{ action_id: el.action_id, block_id: 'b', value: el.value, action_ts: o.eventId ?? `${++n}.5` }],
      state: { values: input && o.reason ? { x: { [input.element.action_id]: { type: 'plain_text_input', value: o.reason } } } : {} },
    }
  },
}
let env: Env
before(async () => { env = await chatEnv(stand) })
after(() => { env.h.cleanup(); server.close(); setSlackApiBase(null) })

test('Slack: the workspace is the token\'s own; a refused token saves nothing; the manifest names the events URL', async () => {
  const { h, C, conn } = env
  assert.deepEqual([conn.teamId, conn.teamName, conn.botToken.set, conn.signingSecret.set], [TEAM, 'Local', true, true])
  const m = conn.manifest
  assert.deepEqual([m.settings.event_subscriptions.request_url, m.settings.interactivity.request_url], [conn.eventsUrl, conn.eventsUrl])
  assert.deepEqual(m.oauth_config.scopes.bot, ['app_mentions:read', 'chat:write', 'im:history'])
  const bad = await h.call('POST', C, { body: { platform: 'slack', name: 'Bad', signingSecret: SECRET, botToken: 'xoxb-1111111111-revoked' } })
  assert.deepEqual([bad.status, bad.json.error.code, bad.json.error.details.error], [502, 'chat_platform_error', 'invalid_auth'])
  assert.doesNotMatch(bad.text, /xoxb-1111/)
  for (const body of [{ botToken: 'xoxp-1111111111-user' }, { signingSecret: 'short' }]) assert.equal((await h.call('POST', C, { body: { platform: 'slack', name: 'Bad', ...body } })).status, 422)
  const asked = calls.length
  const dry = await h.call('POST', `${C}?dryRun=true`, { body: { platform: 'slack', name: 'Dry', signingSecret: SECRET, botToken: TOKEN } })
  assert.deepEqual([dry.status, dry.json.connection.state, calls.length], [200, 'active', asked], 'a dry run asks Slack nothing')
  assert.equal((await h.call('GET', C)).json.connections.length, 1)
  const tested = await h.call('POST', `${C}/${conn.id}/test`, { body: { space: CHANNEL } })
  assert.deepEqual([tested.json.ok, env.last().where], [true, CHANNEL], tested.text)
  assert.equal((await h.call('POST', `${C}/${conn.id}/test`, { body: { space: 'spaces/AAQA' } })).status, 422)
})

test('Slack: only a request signed with the secret within five minutes is read', async () => {
  const hello = () => message('help'), before = said.length
  const r = sign(hello())
  const wrong: [string, Req][] = [
    ['another secret', sign(hello(), { secret: 'f'.repeat(32) })],
    ['an old timestamp', sign(hello(), { at: Date.now() - 6 * 60_000 })],
    ['a future timestamp', sign(hello(), { at: Date.now() + 6 * 60_000 })],
    ['no signature', { raw: r.raw, headers: { 'content-type': 'application/json' } }],
    ['a new timestamp on an old signature', { raw: r.raw, headers: { ...r.headers, 'x-slack-request-timestamp': String(Number(r.headers['x-slack-request-timestamp']) + 1) } }],
    ['another version', { raw: r.raw, headers: { ...r.headers, 'x-slack-signature': r.headers['x-slack-signature'].replace('v0=', 'v1=') } }],
    ['the challenge unsigned', { raw: JSON.stringify({ type: 'url_verification', challenge: 'c' }), headers: { 'content-type': 'application/json' } }],
  ]
  for (const [what, req] of wrong) {
    const res = await env.deliver(req)
    assert.deepEqual([res.status, res.json.error?.code], [401, 'chat_signature_invalid'], what)
  }
  assert.equal(said.length, before, 'nothing posted')
  const ok = await env.send({ type: 'url_verification', challenge: 'c-123', token: 'x' })
  assert.deepEqual([ok.status, ok.json], [200, { challenge: 'c-123' }])
})

test('Slack: bots, edits, other channels\' messages, link buttons and people of another organization are ignored', async () => {
  const before = said.length
  const base = message('help')
  const variant = (e: object) => ({ ...base, event: { ...base.event, ts: `1700000001.${++n}`, ...e } })
  for (const body of [variant({ bot_id: 'B1' }), variant({ user: BOT }), variant({ subtype: 'message_changed' }), variant({ channel_type: 'channel' }), variant({ type: 'reaction_added' }), variant({ user_team: 'T0OTHER' }), { type: 'view_submission', team: { id: TEAM } },
    { type: 'block_actions', team: { id: TEAM }, user: { id: 'U1' }, channel: { id: DM }, message: { ts: '1.1' }, actions: [{ action_id: 'open:0' }] }]) {
    assert.equal((await env.send(body)).status, 200)
  }
  assert.equal(said.length, before)
})

commonSuite(stand, () => env)

test('Slack: a 429 is waited out, so an answer is not lost', async () => {
  const { h, C } = env
  const c = (await h.call('POST', C, { body: { platform: 'slack', name: 'Limits', ...stand.credentials } })).json.connection
  next.push({ status: 429, headers: { 'retry-after': '0' }, body: { ok: false, error: 'ratelimited' } })
  const before = said.length
  await env.deliver(sign(message('hello')), c.id)
  assert.equal(said.length, before + 1)
  // The workspace of a new token is asked again: the same one keeps the linked accounts, another one unlinks them.
  await env.deliver(sign(message(`link ${await env.code(c.id)}`, { sender: 'mover' })), c.id)
  assert.equal((await h.call('PATCH', `${C}/${c.id}`, { body: { botToken: TOKEN } })).json.unlinked, 0)
  team = 'T0MOVED'
  const moved = await h.call('PATCH', `${C}/${c.id}`, { body: { botToken: TOKEN } })
  assert.deepEqual([moved.json.connection.teamId, moved.json.unlinked], ['T0MOVED', 1])
  team = TEAM
})

test('Slack text and cards: no pings, no forged links, within the limits', () => {
  assert.equal(slackText('<!channel> & **hi** [docs](https://separe.dev/docs)'), '&lt;!channel&gt; &amp; *hi* <https://separe.dev/docs|docs>')
  assert.equal(slackPlain(`<@${BOT}> look at <https://a.test/x?a=1&amp;b=2|this> in <#C1|general> &lt;b&gt;`, BOT), 'look at this (https://a.test/x?a=1&b=2) in general <b>')
  const long = slackText('&'.repeat(5000))
  assert.ok(long.length <= 3900 && /&amp;…$/.test(long), 'never cut inside an escape')
  const blocks = slackBlocks({ title: 'T'.repeat(300), text: '<!here>', facts: Array.from({ length: 12 }, (_, i) => ({ label: `L${i}`, value: '<@U1>' })), buttons: [{ label: 'Run', action: 'separe.call', params: { a: 'b' }, primary: true }, { label: 'Open', url: 'https://cms.test/x' }] } as never)
  const text = JSON.stringify(blocks)
  assert.doesNotMatch(text, /<!here>|<@U1>/)
  assert.ok(blocks.every((b) => !b.fields || b.fields.length <= 10))
  assert.equal(parseSlackEvent('x', {} as never), null)
})
