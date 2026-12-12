// TES-561: `separe preview-links list | create | extend | revoke`, local as the instance admin and remote with a token;
// a token without preview:share is denied, a module that is off says so, bad flags are refused before any call.
import '../src/cli/local-server.ts' // commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const key = process.env.SEPARE_SECRET_KEY
delete process.env.SEPARE_SECRET_KEY // a server without the key: a link is shown once
const { securityHarness } = await import('./security-helpers.ts')
const { previewLinksCli } = await import('../sdk/cli/preview-links.ts')
const { CLI_COMMANDS, clientCommands, suggestCommands } = await import('../sdk/cli/commands.ts')

const h = await securityHarness()
after(() => { if (key === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = key; h.cleanup() })
const viaHttp = ((url: string, init?: RequestInit) => h.http.request(url, init)) as (url: string, init?: RequestInit) => Promise<Response>
const out: string[] = []
const cli = (args: string[], deps: Parameters<typeof previewLinksCli>[2] = { app: h.app, cwd: h.dir }) => previewLinksCli(args, (l) => out.push(l), deps)
const last = () => JSON.parse(out.at(-1)!)
const local = ['--project', h.pid]

test('setup: a draft post', async () => {
  const s = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(s.status, 200, s.text)
  const m = await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.story', _type: 'post', title: 'The story' } }] } })
  assert.equal(m.status, 200, m.text)
})

test('the command is listed in both CLIs, with a name people guess', () => {
  assert.deepEqual(CLI_COMMANDS.find((c) => c.name === 'preview-links')?.subcommands, ['list', 'create', 'extend', 'revoke'])
  assert.ok(clientCommands().some((c) => c.name === 'preview-links'))
  assert.deepEqual(suggestCommands('preview')[0], 'preview-links list')
})

test('module off: the server\'s answer and hint', async () => {
  out.length = 0
  assert.equal(await cli(['list', ...local]), 1)
  assert.match(out.join('\n'), /module_disabled · HTTP 404/)
  assert.match(out.join('\n'), /hint: /)
})

test('create, list, extend and revoke on this machine\'s data, as the instance admin', async () => {
  assert.equal((await h.call('PATCH', '/v1/instance/modules', { body: { modules: { preview_links: true } } })).status, 200)
  out.length = 0
  assert.equal(await cli(['create', '--document', 'story', '--label', 'Jana, legal', '--days', '3', ...local]), 0, out.join('\n'))
  const text = out.join('\n')
  assert.match(text, /✓ Preview link to post "The story" for Jana, legal, valid until \d{4}-\d\d-\d\d \d\d:\d\d UTC/)
  assert.match(text, /http:\/\/cms\.test\/preview\/[A-Za-z0-9_-]{43}/)
  assert.match(text, /Shown once/)
  const id = /id (plk_\S+)/.exec(text)![1]

  assert.equal(await cli(['create', '--document', 'story', '--json', ...local]), 0)
  const second = last()
  assert.equal(second.shownOnce, true)
  assert.equal(second.link.target.id, 'story')

  assert.equal(await cli(['list', '--document', 'story', '--json', ...local]), 0)
  assert.deepEqual(last().map((l: { id: string }) => l.id).sort(), [id, second.link.id].sort())
  out.length = 0
  assert.equal(await cli(['list', ...local]), 0)
  assert.match(out.join('\n'), new RegExp(`${id}  active +post "The story", for Jana, legal`))

  out.length = 0
  assert.equal(await cli(['extend', id, '--days', '10', '--json', ...local]), 0, out.join('\n'))
  const days = (Date.parse(last().expiresAt) - Date.now()) / 86400e3
  assert.ok(days > 9.99 && days < 10.01, String(days))

  out.length = 0
  assert.equal(await cli(['revoke', id, '--dry-run', ...local]), 0)
  assert.match(out.join('\n'), /Would revoke 1 link \(dry run, nothing changed\)/)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/preview-links/${id}`)).json.link.status, 'active', 'a dry run changes nothing')
  out.length = 0
  assert.equal(await cli(['revoke', id, ...local]), 0)
  assert.match(out.join('\n'), /✓ Revoked 1 link/)
  assert.equal(await cli(['list', '--status', 'revoked', '--json', ...local]), 0)
  assert.deepEqual(last().map((l: { id: string }) => l.id), [id])
})

test('bad input is refused before a call, with a hint; the server\'s errors come through', async () => {
  const fails = async (args: string[], re: RegExp) => { out.length = 0; assert.equal(await cli([...args, ...local]), 1, args.join(' ')); assert.match(out.join('\n'), re, args.join(' ')) }
  await fails(['create'], /Say what to share: --document <id> or --release <id>[\s\S]*hint:/)
  await fails(['create', '--document', 'a', '--release', 'b'], /not both/)
  await fails(['create', '--document', 'story', '--days', '0'], /--days must be a whole number from 1 to 365/)
  await fails(['create', '--document', 'story', '--days', '2', '--expires-at', '2030-01-01T00:00:00Z'], /--days or --expires-at, not both/)
  await fails(['extend', 'plk_x'], /Say until when/)
  await fails(['revoke'], /Usage: separe preview-links revoke <id>/)
  await fails(['list', '--label', 'x'], /does not take --label/)
  await fails(['create', '--document', 'story', '--days', '400'], /from 1 to 365/)
  await fails(['create', '--document', 'story', '--days', '90'], /invalid_preview_link · HTTP 400/)
  await fails(['create', '--document', 'nope'], /not_found · HTTP 404/)
  await fails(['revoke', 'plk_missing'], /preview_link_not_found · HTTP 404/)
  out.length = 0
  assert.equal(await cli(['nope']), 1)
  assert.match(out.join('\n'), /Unknown command: separe preview-links nope/)
})

test('remote: a token with preview:share works; one without is denied; no token says how to pass one', async () => {
  const remote = { fetch: viaHttp, cwd: h.dir }
  const at = ['--url', 'http://cms.test', '--project', h.pid]
  const editor = await h.token(['content:read', 'content:write', 'preview:share'])
  out.length = 0
  assert.equal(await cli(['create', '--document', 'story', '--json', ...at, '--token', editor], remote), 0, out.join('\n'))
  const made = last()
  assert.match(made.url, /^http:\/\/cms\.test\/preview\//)
  assert.equal(await cli(['revoke', made.link.id, '--json', ...at, '--token', editor], remote), 0)
  assert.equal(last().revoked, 1)

  const reader = await h.token(['content:read'])
  out.length = 0
  assert.equal(await cli(['list', ...at, '--token', reader], remote), 1)
  assert.match(out.join('\n'), /forbidden · HTTP 403/)
  assert.match(out.join('\n'), /hint: /)
  out.length = 0
  assert.equal(await cli(['create', '--document', 'story', ...at, '--token', reader], remote), 1)
  assert.match(out.join('\n'), /forbidden · HTTP 403/)
  out.length = 0
  assert.equal(await cli(['list', ...at], remote), 1)
  assert.match(out.join('\n'), /No token: pass --token or SEPARE_TOKEN/)
})
