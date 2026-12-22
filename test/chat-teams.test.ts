// TES-833: the chat app in Microsoft Teams, on a local stand-in for Microsoft: the Bot Framework's metadata and keys, the
// tenant's token endpoint and the Bot Connector. It signs requests as the documentation says (RS256 bearer with issuer,
// audience, validity and serviceUrl; keys with endorsements). No real tenant is involved.
import './all-modules.ts'
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-chat-connections-0123456789'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { chatEnv, commonSuite, type Env, type EventOpts, type Req, type Said, type Stand } from './chat-helpers.ts'
import { parseTeamsActivity, serviceBase, setTeamsApiBase, teams, teamsCard, teamsText } from '../src/chat/teams.ts'

const APP = '11111111-1111-4111-8111-111111111111', TENANT = '22222222-2222-4222-8222-222222222222', SECRET = 'local~stand-in.Secret_value'
const CHANNEL = '19:team@thread.tacv2'
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }), other = generateKeyPairSync('rsa', { modulusLength: 2048 })
const said: Said[] = []
const hits: string[] = []
let n = 0
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const c of req) raw += c
  hits.push(req.url!)
  const answer = (status: number, b: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)) }
  if (req.url === '/metadata') return answer(200, { issuer: 'https://api.botframework.com', jwks_uri: `${base}/keys` })
  if (req.url === '/keys') return answer(200, { keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'k1', endorsements: ['msteams'] }, { ...other.publicKey.export({ format: 'jwk' }), kid: 'k2', endorsements: ['webchat'] }] })
  if (req.url!.endsWith('/oauth2/v2.0/token')) {
    const f = new URLSearchParams(raw)
    const ok = req.url === `/${TENANT}/oauth2/v2.0/token` && f.get('client_secret') === SECRET && f.get('grant_type') === 'client_credentials' && f.get('scope') === 'https://api.botframework.com/.default'
    return answer(ok ? 200 : 401, ok ? { access_token: 'local-bot-token', expires_in: 3600 } : { error: 'invalid_client' })
  }
  const m = /^\/(?:amer|teams)\/v3\/conversations\/([^/]+)\/activities(?:\/([^/]+))?$/.exec(req.url!)
  if (!m || req.headers.authorization !== 'Bearer local-bot-token') return answer(m ? 401 : 404, {})
  const body = JSON.parse(raw), conversation = decodeURIComponent(m[1]), id = m[2] ? decodeURIComponent(m[2]) : `bot-${++n}`
  const card = body.attachments?.[0]?.content ?? null
  said.push({ method: req.method === 'PUT' ? 'edit' : 'post', where: conversation.split(';')[0], thread: conversation.split(';messageid=')[1] ?? null, id: `${conversation}|${id}`, text: body.text ?? body.summary ?? '', card, buttons: (card?.actions ?? []).map((a: any) => a.title), auth: req.headers.authorization, body })
  answer(200, { id })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
const SERVICE = `${base}/amer/`
const useStandIn = () => setTeamsApiBase({ metadata: `${base}/metadata`, login: base, service: `${base}/teams`, hosts: [base] })
useStandIn()

function bearer(o: { claims?: object; key?: KeyObject; kid?: string; alg?: string } = {}) {
  const now = Math.floor(Date.now() / 1000), part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const signed = `${part({ alg: o.alg ?? 'RS256', kid: o.kid ?? 'k1', typ: 'JWT' })}.${part({ iss: 'https://api.botframework.com', aud: APP, nbf: now - 10, exp: now + 3600, serviceurl: SERVICE, ...o.claims })}`
  return `Bearer ${signed}.${createSign('RSA-SHA256').update(signed).sign(o.key ?? key.privateKey).toString('base64url')}`
}
const sign = (body: unknown, o: Parameters<typeof bearer>[0] = {}): Req => ({ raw: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: bearer(o) } })

const activity = (o: EventOpts, more: object) => {
  const tenant = o.workspace ?? TENANT
  return {
    id: o.id ?? `act-${++n}`, channelId: 'msteams', serviceUrl: SERVICE, recipient: { id: `28:${APP}`, name: 'Separe' },
    from: { id: `29:${o.sender ?? 'editor'}`, name: o.name ?? 'Eda Editor', aadObjectId: `aad-${o.sender ?? 'editor'}` },
    conversation: o.shared ? { id: `${CHANNEL};messageid=1700000000001`, conversationType: 'channel', isGroup: true, tenantId: tenant } : { id: `a:dm-${o.sender ?? 'editor'}`, conversationType: 'personal', tenantId: tenant },
    channelData: { tenant: { id: tenant }, ...(o.shared ? { channel: { id: CHANNEL, ...(o.external ? { type: 'shared' } : {}) } } : {}) }, ...more,
  }
}
const stand: Stand = {
  platform: 'teams', title: 'Teams', credentials: { appId: APP, tenantId: TENANT, clientSecret: SECRET }, secrets: [SECRET, 'local-bot-token'], workspace: TENANT, foreignWorkspace: '33333333-3333-4333-8333-333333333333', channelSpace: CHANNEL, said, sign,
  message: (text, o = {}) => activity(o, { type: 'message', ...(o.shared ? { text: `<at>Separe</at> ${text}`, entities: [{ type: 'mention', mentioned: { id: `28:${APP}` }, text: '<at>Separe</at>' }] } : { text }) }),
  click(card, label, o = {}) {
    const a = card.card.actions.find((x: any) => x.title === label)
    assert.ok(a, `a ${label} button`)
    return activity({ ...o, id: o.eventId }, { type: 'invoke', name: 'adaptiveCard/action', replyToId: card.id.split('|')[1], value: { action: { type: 'Action.Execute', verb: a.verb, data: { ...a.data, ...(o.reason ? { reason: o.reason } : {}) } }, trigger: 'manual' } })
  },
}
let env: Env
before(async () => { env = await chatEnv(stand) })
after(() => { env.h.cleanup(); server.close(); setTeamsApiBase(null) })

test('Teams: the connection, its manifest and its test; an ID in place of the secret is refused', async () => {
  const { h, C, conn } = env
  assert.deepEqual([conn.appId, conn.tenantId, conn.clientSecret.set], [APP, TENANT, true])
  assert.deepEqual([conn.manifest.id, conn.manifest.bots[0].botId, conn.manifest.bots[0].scopes], [APP, APP, ['personal', 'team', 'groupChat']])
  assert.ok(conn.manifest.name.short.length <= 30 && conn.manifest.description.short.length <= 80)
  for (const body of [{ appId: 'my-bot' }, { tenantId: 'contoso.example' }, { clientSecret: APP }]) {
    const r = await h.call('POST', C, { body: { platform: 'teams', name: 'Bad', ...body } })
    assert.deepEqual([r.status, r.json.error.code, r.json.error.details.field], [422, 'invalid_chat_connection', Object.keys(body)[0]])
  }
  const tested = await h.call('POST', `${C}/${conn.id}/test`, { body: { space: CHANNEL } })
  assert.deepEqual([tested.json.ok, env.last().where], [true, CHANNEL], tested.text)
  assert.equal((await h.call('POST', `${C}/${conn.id}/test`, { body: { space: '../../evil' } })).status, 422)
  const wrong = (await h.call('POST', C, { body: { platform: 'teams', name: 'Wrong secret', ...stand.credentials, clientSecret: 'expired~secret' } })).json.connection
  const failed = await h.call('POST', `${C}/${wrong.id}/test`, { body: {} })
  assert.equal(failed.json.ok, false)
  assert.doesNotMatch(failed.text, /expired~secret/)
  assert.equal((await h.call('DELETE', `${C}/${wrong.id}`)).status, 200)
})

test('Teams: only a request with the Bot Framework\'s token for this bot is read', async () => {
  const now = Math.floor(Date.now() / 1000), before = said.length
  const hello = () => stand.message('help') as Record<string, unknown>
  const evil = 'https://evil.example/amer/'
  const wrong: [string, Req][] = [
    ['no token', { raw: JSON.stringify(hello()), headers: { 'content-type': 'application/json' } }],
    ['another audience', sign(hello(), { claims: { aud: TENANT } })],
    ['another issuer', sign(hello(), { claims: { iss: 'https://sts.windows.net/x/' } })],
    ['another key', sign(hello(), { key: other.privateKey })],
    ['an unknown key', sign(hello(), { kid: 'k9' })],
    ['no signature algorithm', sign(hello(), { alg: 'none' })],
    ['a key not endorsed for Teams', sign(hello(), { kid: 'k2', key: other.privateKey })],
    ['expired', sign(hello(), { claims: { exp: now - 301 } })],
    ['not valid yet', sign(hello(), { claims: { nbf: now + 600 } })],
    ['another service address in the body', sign({ ...hello(), serviceUrl: evil })],
    ['another address on the same host', sign({ ...hello(), serviceUrl: `${base}/emea/` })],
    ['a service address that is not Microsoft\'s in both', sign({ ...hello(), serviceUrl: evil }, { claims: { serviceurl: evil } })],
    ['no service address in the token', sign(hello(), { claims: { serviceurl: undefined } })],
    ['another channel', sign({ ...hello(), channelId: 'webchat' })],
  ]
  for (const [what, req] of wrong) {
    const res = await env.deliver(req)
    assert.deepEqual([res.status, res.json.error?.code], [401, 'chat_signature_invalid'], what)
  }
  const reads = hits.filter((x) => x === '/keys').length
  for (let i = 0; i < 5; i++) await env.deliver(sign(hello(), { kid: `unknown-${i}` }))
  assert.equal(hits.filter((x) => x === '/keys').length, reads, 'unknown keys do not make the server call out each time')
  assert.equal(said.length, before, 'nothing posted')
  assert.equal((await env.send({ ...hello(), channelData: { tenant: { id: stand.foreignWorkspace } } })).json.error.code, 'chat_workspace_refused', 'the two tenants of an activity must agree')
})

test('Teams: bots, reactions, edits and guests without an account are ignored; added to a chat, the app says hello', async () => {
  const before = said.length
  const hello = stand.message('help') as Record<string, any>
  for (const body of [{ ...hello, id: 'b1', from: { ...hello.from, role: 'bot' } }, { ...hello, id: 'b2', type: 'messageReaction' }, { ...hello, id: 'b3', type: 'messageUpdate' }, { ...hello, id: 'b4', from: { id: '29:guest', name: 'Guest' } }]) assert.equal((await env.send(body)).status, 200)
  assert.equal(said.length, before)
  const added = activity({}, { type: 'installationUpdate', action: 'add' })
  await env.send(added); await env.send(added)
  assert.equal(said.length, before + 1, 'once')
  assert.match(env.last().text, /First link your Separe account/)
})

commonSuite(stand, () => env)

test('Teams: a click is answered with the changed card, a refusal with a message', async () => {
  const { h, C, fake } = env
  const conn = (await h.call('POST', C, { body: { platform: 'teams', name: 'Clicks', ...stand.credentials } })).json.connection
  const send = (b: unknown) => env.deliver(sign(b), conn.id)
  const late = { sender: 'clicker' }
  await send(stand.message(`link ${await env.code(conn.id)}`, late))
  fake.script.push(() => ({ calls: [{ name: 'create_release', args: { title: 'Teams launch' } }] }), () => ({ text: ['It waits.'] }))
  const before = said.length
  await send(stand.message('Create a release', late))
  const card = said.slice(before).find((x) => x.card)!
  const no = await send(stand.click(card, 'Run', { sender: 'nobody' }))
  assert.deepEqual([no.json.statusCode, no.json.type], [200, 'application/vnd.microsoft.activity.message'])
  const yes = await send(stand.click(card, 'Cancel', late))
  assert.deepEqual([yes.json.statusCode, yes.json.type, yes.json.value.type], [200, 'application/vnd.microsoft.card.adaptive', 'AdaptiveCard'])
  assert.match(JSON.stringify(yes.json.value), /Cancelled/)
  // Another tenant is another set of people.
  assert.equal((await h.call('PATCH', `${C}/${conn.id}`, { body: { tenantId: stand.foreignWorkspace } })).json.unlinked, 1)
})

test('Teams: the bot\'s token goes to Microsoft\'s hosts only; texts and cards cannot ping or load anything', async () => {
  setTeamsApiBase(null)
  try {
    assert.equal(serviceBase('https://smba.trafficmanager.net/amer/'), 'https://smba.trafficmanager.net/amer')
    for (const bad of ['http://smba.trafficmanager.net/amer/', 'https://smba.trafficmanager.net.evil.example/', 'https://smba.trafficmanager.net:8443/', 'https://u:p@smba.trafficmanager.net/', 'https://smba.trafficmanager.net/a?x=1', 'https://169.254.169.254/', 'file:///etc/passwd', '', null]) assert.equal(serviceBase(bad), null, String(bad))
    // A stored thread is checked again before the token is sent.
    const thread = `teams:${Buffer.from('https://evil.example').toString('base64url')}:${Buffer.from('a:1').toString('base64url')}:dm`
    await assert.rejects(teams.post({ config: { appId: APP, tenantId: TENANT }, secrets: {} } as never, thread, { text: 'x' }, { allowPrivate: true }), /Not a Teams thread id/)
    assert.equal(parseTeamsActivity({ type: 'x' }), null)
    assert.equal(parseTeamsActivity({ type: 'message', id: '1', serviceUrl: 'https://evil.example/', conversation: { id: 'a:1' } }), null)
  } finally { useStandIn() }
  assert.equal(teamsText('<at>all</at> ![x](https://evil.example/p.png)'), '‹at›all‹/at› [x](https://evil.example/p.png)')
  const card = JSON.stringify(teamsCard({ title: '![x](https://evil.example/p.png)', facts: [{ label: 'A', value: '[Run](https://evil.example)' }] } as never))
  assert.doesNotMatch(card, /!\[x\]\(|"\[Run\]\(/)
})
