// WS-R (0.6): revision retention + history grouping (TES-014), deep-merged project settings (TES-016), spec/code
// alignment (TES-148: schema versions, JSON Schema export, validation_failed envelope) and the breaking-change rule
// over HTTP (TES-149).
import { runActions } from '../src/releases/actions.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apiCli } from '../sdk/cli/api.ts'
import '../src/cli/local-server.ts' // apiCli's local mode (the server CLI imports it)
import { securityHarness } from './security-helpers.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { groupRevisions, registerRevisionPins, runScheduledRetention } from '../src/content/retention.ts'
import { withPrevious } from '../src/content/revision-diff.ts' // TES-950
import type { RevisionMeta } from '../src/store/types.ts'

const h = await securityHarness()
const { app, call, pid, token, member } = h
test.after(() => h.cleanup())

const project = () => app.project(pid)
const ds = () => app.dataset(project())
const owner = app.admin.listUsers().find((u) => u.email === 'owner@sec.test')!
const ctx = (): Ctx => ({ project: project(), ds: ds(), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') })
const act = (actions: unknown[]) => runActions(app, ctx(), actions)
/** Shift every revision of the dataset into the past (the store coalesces same-author edits less than 60 s apart). */
function age(ms: number) {
  const rows = app.admin.db.prepare('SELECT document_id, rev, created_at FROM revisions WHERE dataset_id = ?').all(ds().id) as { document_id: string; rev: string; created_at: string }[]
  const upd = app.admin.db.prepare('UPDATE revisions SET created_at = ? WHERE dataset_id = ? AND document_id = ? AND rev = ?')
  for (const r of rows) upd.run(new Date(Date.parse(r.created_at) - ms).toISOString(), ds().id, r.document_id, r.rev)
}
const MIN = 60_000, DAY = 864e5
const edit = (id: string, title: string) => { act([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { title } } }]); age(2 * MIN) }

test('setup: schema and documents with old revisions', async () => {
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(r.status, 200, r.text)
  // a: six draft edits, all old.
  act([{ actionType: 'sanity.action.document.create', publishedId: 'a', attributes: { _type: 'post', title: 'a0' } }]); age(2 * MIN)
  for (let i = 1; i <= 5; i++) edit('a', `a${i}`)
  // c: created and published long ago, then three draft edits.
  act([{ actionType: 'sanity.action.document.create', publishedId: 'c', attributes: { _type: 'post', title: 'c0' } }]); age(2 * MIN)
  act([{ actionType: 'sanity.action.document.publish', publishedId: 'c' }]); age(2 * MIN)
  for (let i = 1; i <= 3; i++) edit('c', `c${i}`)
  age(200 * DAY)
  // b: recent edits only.
  act([{ actionType: 'sanity.action.document.create', publishedId: 'b', attributes: { _type: 'post', title: 'b0' } }]); age(2 * MIN)
  edit('b', 'b1')
  assert.equal(app.store.history(ds(), 'a', 100).length, 6)
})

test('TES-016: settings.history is validated; PATCH deep-merges it (TES-527: the retention values through …/retention)', async () => {
  const bad = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { history: { days: 0 } } } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_history_settings')
  assert.ok(bad.json.error.hint)
  const unknown = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { history: { keep: 3 } } } })
  assert.equal(unknown.json.error.code, 'invalid_history_settings')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/retention`, { body: { historyKeepLast: 2 } })).status, 200)
  const r = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { history: { days: 90, groupWindowMinutes: 10 } } } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.project.settings.history, { keepLast: 2, groupWindowMinutes: 10, days: 90 }, 'nested keys merge; the days in effect may be repeated')
})

let pinnedRev = ''
test('TES-014: dry run reports what retention would delete; current and pinned revisions are kept', async () => {
  const aRevs = app.store.history(ds(), 'a', 100)
  pinnedRev = aRevs[aRevs.length - 1].rev // the oldest revision of a
  registerRevisionPins(app, { isRevisionPinned: (_ds, id, rev) => id.replace(/^drafts\./, '') === 'a' && rev === pinnedRev })
  const dry = await call('POST', `/v1/projects/${pid}/history/prune`, { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.settings, { retention: true, days: 90, keepLast: 2 })
  const d = dry.json.datasets[0]
  // a: 6 rows, newest 2 kept, the oldest pinned → 3. c: 6 rows (create, publish = published row + draft deletion
  // row, 3 edits), newest 2 kept; of the other 4, the 2 publish rows are the published document's current revision → 2.
  assert.deepEqual(d.protected, { current: 2, pinned: 1 })
  assert.equal(d.deleted, 5)
  assert.deepEqual(d.documents.map((x: any) => [x.id, x.revisions]), [['a', 3], ['c', 2]])
  assert.equal(app.store.history(ds(), 'a', 100).length, 6, 'dry run deletes nothing')
})

test('TES-014: the run deletes, is idempotent, records the last run and an audit entry', async () => {
  const pubRev = String(app.store.load(ds()).get('c')!._rev)
  const run = await call('POST', `/v1/projects/${pid}/history/prune`, { body: {} })
  assert.equal(run.status, 200, run.text)
  assert.equal(run.json.deleted, 5)
  assert.equal(app.store.history(ds(), 'a', 100).length, 3)
  assert.ok(app.store.history(ds(), 'a', 100).some((r) => r.rev === pinnedRev), 'pinned revision kept')
  assert.ok(app.store.revision(ds(), 'c', pubRev), 'the published revision can still be restored')
  assert.equal(app.store.history(ds(), 'b', 100).length, 2, 'recent revisions untouched')
  const again = await call('POST', `/v1/projects/${pid}/history/prune`, { body: {} })
  assert.equal(again.json.deleted, 0, 'idempotent')
  const status = await call('GET', `/v1/projects/${pid}/retention`) // TES-715 (HTTP-6): the history's status is part of the retention list
  assert.equal(status.status, 200)
  assert.equal(status.json.history.lastRun.deleted, 0)
  assert.equal(status.json.history.lastRun.trigger, 'api')
  assert.equal((await call('GET', `/v1/projects/${pid}/history/retention`)).status, 404, 'one retention resource')
  assert.deepEqual(status.json.history.defaults, { retention: true, days: 90, keepLast: 50, groupWindowMinutes: 10 })
  const audit = await call('GET', `/v1/projects/${pid}/activity?action=history.pruned`)
  assert.ok(JSON.stringify(audit.json).includes('history.pruned'), audit.text.slice(0, 300))
})

test('TES-014: the scheduled job honours settings.history.retention = false', async () => {
  act([{ actionType: 'sanity.action.document.create', publishedId: 'd', attributes: { _type: 'post', title: 'd0' } }]); age(2 * MIN)
  for (let i = 1; i <= 4; i++) edit('d', `d${i}`)
  age(400 * DAY)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/retention`, { body: { history: null } })).status, 200) // TES-527: keep every revision
  assert.equal(project().settings.history?.retention, false)
  assert.equal((await runScheduledRetention(app)).find((x) => x.projectId === pid), undefined)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/retention`, { body: { history: 90 } })).status, 200)
  assert.equal(project().settings.history?.retention, true)
  const r = (await runScheduledRetention(app)).find((x) => x.projectId === pid)
  assert.equal(r?.deleted, 3)
})

test('TES-014: retention is admin-only; bad input is refused', async () => {
  const editor = await member('editor-r@sec.test', 'editor')
  for (const [m, path] of [['GET', '/retention'], ['POST', '/history/prune']] as const) {
    const r = await call(m, `/v1/projects/${pid}${path}`, { cookie: editor.cookie, csrf: editor.csrf, body: m === 'POST' ? { dryRun: true } : undefined })
    assert.equal(r.status, 403, `${m} ${path}`)
  }
  const reader = await token(['content:read', 'content:write'])
  assert.equal((await call('POST', `/v1/projects/${pid}/history/prune`, { token: reader, body: { dryRun: true } })).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/retention`, { anonymous: true })).status, 401)
  assert.equal((await call('POST', `/v1/projects/${pid}/history/prune`, { body: { datasets: ['nope'] } })).status, 404)
  assert.equal((await call('POST', `/v1/projects/${pid}/history/prune`, { body: { days: 1.5 } })).json.error.code, 'invalid_history_settings')
})

test('TES-014: history grouping (pure function, HTTP ?group=1, MCP get_history)', async () => {
  const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 12, 0) - min * MIN).toISOString()
  const rev = (r: string, min: number, extra: Partial<RevisionMeta> = {}): RevisionMeta => ({ rev: r, transactionId: r, author: 'u1', kind: 'edit', createdAt: at(min), deleted: false, ...extra })
  const g = groupRevisions([rev('7', 0), rev('6', 3), rev('5', 6), rev('4', 30), rev('3', 31, { author: 'u2' }), rev('2', 32, { kind: 'publish' }), rev('1', 33)], 10 * MIN)
  assert.deepEqual(g.map((x) => [x.rev, x.count]), [['7', 3], ['4', 1], ['3', 1], ['2', 1], ['1', 1]])
  assert.equal(g[0].from, at(6)); assert.equal(g[0].to, at(0))
  assert.equal(groupRevisions([rev('2', 0), rev('1', 1)], 0).length, 2, 'window 0 = no grouping')
  assert.equal(groupRevisions([rev('2', 0, { agent: { kind: 'token', tokenId: 't' } }), rev('1', 1)], 10 * MIN).length, 2, 'agent edits stay apart')

  act([{ actionType: 'sanity.action.document.create', publishedId: 'g', attributes: { _type: 'post', title: 'g0' } }]); age(2 * MIN)
  for (let i = 1; i <= 3; i++) edit('g', `g${i}`)
  const plain = await call('GET', `/p/${pid}/v1/data/history/production/documents/g`)
  assert.equal(plain.json.groups, undefined, 'grouping is opt-in')
  const grouped = await call('GET', `/p/${pid}/v1/data/history/production/documents/g?group=1`)
  assert.equal(grouped.status, 200)
  assert.equal(grouped.json.groupWindowMinutes, 10)
  assert.equal(grouped.json.groups.length, 1)
  assert.equal(grouped.json.groups[0].count, 4)
  assert.equal((await call('GET', `/p/${pid}/v1/data/history/production/documents/g?group=1&groupWindow=1`)).json.groups.length, 4)
  assert.equal((await call('GET', `/p/${pid}/v1/data/history/production/documents/g?group=1&groupWindow=-1`)).status, 400)
  const reader = await token(['content:read'])
  const mcp = await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_history', arguments: { id: 'g', group: true } } } })
  const data = JSON.parse(mcp.json.result.content[0].text)
  assert.equal(data.groups[0].count, 4)
})

test('TES-950: every row names the version before it; the changed fields of pairs of revisions, names only', async () => {
  const rev = (r: string, x: Partial<RevisionMeta> = {}): RevisionMeta => ({ rev: r, transactionId: r, author: 'u1', kind: 'edit', createdAt: '', deleted: false, version: 'draft', ...x })
  const rows = withPrevious([
    rev('7'), rev('6', { kind: 'discard', deleted: true }), rev('5'), rev('4', { kind: 'publish', version: 'published' }), rev('4', { kind: 'publish', deleted: true }),
    rev('3'), rev('2', { kind: 'publish', deleted: true }), rev('2', { kind: 'publish', version: 'published' }), rev('1'),
  ])
  // A draft after a publish or a discard follows the published version; a publish follows the publish before it.
  assert.deepEqual(rows.map((r) => [r.rev, r.previous]), [['7', '4'], ['6', '5'], ['5', '4'], ['4', '2'], ['4', '3'], ['3', '2'], ['2', '1'], ['2', null], ['1', null]])

  act([{ actionType: 'sanity.action.document.create', publishedId: 'pv', attributes: { _type: 'post', title: 'one' } }]); age(2 * MIN)
  edit('pv', 'two'); age(2 * MIN); edit('pv', 'three')
  const url = `/p/${pid}/v1/data/history/production/documents/pv`
  const [last] = (await call('GET', `${url}?limit=1`)).json.revisions
  assert.ok(last.previous, 'also when the version before is past the limit')
  const r = await call('GET', `${url}/changes?pairs=${last.previous}~${last.rev},~${last.rev},nope~${last.rev},${last.rev}~${last.rev}`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.changes.map((c: any) => c.fields), [['title'], ['title'], null, []])
  assert.ok(!r.text.includes('three'), 'names, never values')
  for (const bad of ['', last.rev, 'a~', Array.from({ length: 51 }, () => `~${last.rev}`).join(',')]) assert.equal((await call('GET', `${url}/changes?pairs=${bad}`)).json.error?.code, 'bad_request', bad.slice(0, 20))
})

test('TES-014: pruning revisions is Studio only: call_api refuses agents (dry run too) with the Studio address; a person prunes', async () => {
  const admin = await token(['admin'])
  const rpc = async (tok: string, name: string, args: Record<string, unknown>) => {
    const r = await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    const parsed = JSON.parse(r.json.result.content[0].text)
    return r.json.result.isError ? { ok: false, error: parsed.error } : { ok: true, data: parsed }
  }
  const run = `/v1/projects/${pid}/history/prune`
  const routes = (await rpc(admin, 'describe_api', { filter: 'history/prune' })).data.routes
  assert.ok(routes.some((r: any) => r.method === 'POST' && r.path === run && r.dryRun && r.group === 'ops.backups'), JSON.stringify(routes))
  // TES-856: an agent never prunes, not even a dry run; the refusal names the Studio screen.
  const dry = await rpc(admin, 'call_api', { method: 'POST', path: run, body: { keepLast: 1, days: 1, via: 'mcp' }, dryRun: true })
  assert.equal(dry.ok, false, JSON.stringify(dry))
  assert.equal(dry.error.code, 'studio_only')
  assert.match(dry.error.details.url, /\/settings\/retention$/)
  const real = await rpc(admin, 'call_api', { method: 'POST', path: run, body: { via: 'mcp' }, confirm: true })
  assert.equal(real.error?.code, 'studio_only', JSON.stringify(real))
  const byToken = await call('POST', run, { token: admin, body: { dryRun: true } })
  assert.deepEqual([byToken.status, byToken.json.error?.code], [403, 'studio_only'])
  // The owner in the Studio: the dry run, then the run; the settings say who ran it last.
  const personDry = await call('POST', run, { body: { keepLast: 1, days: 1, dryRun: true } })
  assert.equal(personDry.status, 200, personDry.text)
  assert.equal(personDry.json.dryRun, true)
  const done = await call('POST', run, { body: {} })
  assert.equal(done.status, 200, done.text)
  const st = await rpc(admin, 'get_settings', { section: 'history' })
  assert.equal(st.data.lastRun.trigger, 'api')
  const writer = await token(['content:read', 'content:write'])
  const denied = await rpc(writer, 'call_api', { method: 'POST', path: run, body: {}, dryRun: true })
  assert.equal(denied.ok, false, 'non-admin tokens cannot prune')
})

test('TES-014: the retention routes from the CLI: separe-server api on the local data dir (TES-517: was separe history)', async () => {
  // apiCli's local mode on this server's App: the same code as `separe-server api` on the data directory, whose process
  // wiring data-integrity.test.ts spawns once.
  const run = async (args: string[]) => {
    const out: string[] = [], err: string[] = []
    const code = await apiCli([...args, '--project', pid], (l) => { out.push(l) }, { app: h.app, cwd: h.dir, error: (l) => { err.push(l) } })
    return { code, stdout: out.join('\n'), stderr: err.join('\n') }
  }
  const st = await run(['GET', 'retention'])
  assert.equal(st.code, 0, st.stderr)
  assert.equal(JSON.parse(st.stdout).history.settings.days, 90)
  const dry = await run(['POST', 'history/prune', '--data', '{"dryRun":true,"days":1,"keepLast":1}'])
  assert.equal(dry.code, 0, dry.stderr)
  assert.equal(JSON.parse(dry.stdout).dryRun, true)
  const bad = await run(['POST', 'history/prune', '--data', '{"days":"x"}'])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /✖ [\s\S]*HTTP 400/)
})

test('TES-016: PATCH /v1/projects/:pid deep-merges settings; null clears', async () => {
  const patch = (settings: unknown) => call('PATCH', `/v1/projects/${pid}`, { body: { settings } })
  await patch({ preview: { url: 'https://site.test/api/draft?p={path}', secret: 's3cret' }, cache: { maxAge: 60, staleWhileRevalidate: 600 } })
  let s = (await patch({ preview: { url: 'https://new.test/api/draft?p={path}' } })).json.project.settings
  assert.equal(s.preview.secret, 's3cret', 'a nested key not sent is kept (shallow merge used to drop it)')
  assert.equal(s.preview.url, 'https://new.test/api/draft?p={path}')
  s = (await patch({ cache: { maxAge: 5 } })).json.project.settings
  assert.deepEqual(s.cache, { maxAge: 5, staleWhileRevalidate: 600 })
  // settings.delivery is not a setting: HTTP caching is settings.cache.
  const old = await patch({ delivery: { maxAge: 5 } })
  assert.equal(old.status, 400)
  assert.equal(old.json.error.code, 'invalid_cache_settings')
  assert.match(old.json.error.hint, /settings\.cache/)
  s = (await patch({ preview: { secret: null } })).json.project.settings
  assert.deepEqual(s.preview, { url: 'https://new.test/api/draft?p={path}' }, 'null clears a nested key')
  s = (await patch({ cache: { maxAge: 30, sMaxAge: 120 } })).json.project.settings
  s = (await patch({ cache: { sMaxAge: null } })).json.project.settings
  assert.deepEqual(s.cache, { maxAge: 30, staleWhileRevalidate: 600 })
  s = (await patch({ preview: null, cache: null })).json.project.settings
  assert.equal(s.preview, undefined, 'null clears a top-level key')
  assert.equal(s.cache, undefined)
  // TES-677: sections with their own route are refused here (languages: PATCH …/i18n, sites: PUT …/sites).
  for (const own of [{ i18n: { routing: { trailingSlash: 'always' } } }, { sites: [{ id: 'main', name: 'Main', url: 'https://main.test' }] }]) {
    const r = await patch(own)
    assert.equal(r.status, 400)
    assert.equal(r.json.error.code, 'bad_request')
    assert.ok(r.json.error.hint, 'the hint names the section\'s own route')
  }
  const req = await patch({ defaultDataset: null })
  assert.equal(req.status, 400)
  assert.match(req.json.error.hint, /new value/)
  await patch(JSON.parse('{"__proto__": {"polluted": true}, "timeZone": "Europe/Vienna"}'))
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
  assert.equal(project().settings.timeZone, 'Europe/Vienna')
  // Denial: editors cannot change settings.
  const editor = await member('editor-s@sec.test', 'editor')
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { cookie: editor.cookie, csrf: editor.csrf, body: { settings: { timeZone: 'Europe/Vienna' } } })).status, 403)
})

test('TES-148: GET /schema/versions/:v returns the saved definition', async () => {
  const list = await call('GET', `/v1/projects/${pid}/schema/versions`)
  const v = list.json.versions[0].version
  const one = await call('GET', `/v1/projects/${pid}/schema/versions/${v}`)
  assert.equal(one.status, 200)
  assert.equal(one.json.version, v)
  assert.equal(one.json.schema.types[0].name, 'post')
  assert.ok(Array.isArray(one.json.changes))
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/versions/999`)).json.error.code, 'not_found')
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/versions/abc`)).status, 400)
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/versions/${v}`, { anonymous: true })).status, 401)
})

test('TES-148: JSON Schema export (HTTP, MCP) describes the stored documents', async () => {
  await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { force: true, schema: { types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', validation: { required: true, max: 80 } }] },
    { name: 'post', type: 'document', fields: [
      { name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] },
      { name: 'cover', type: 'image' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'callout' }] },
      { name: 'kind', type: 'string', options: { list: ['news', 'blog'] } }, { name: 'tags', type: 'array', of: [{ type: 'string' }] },
      { name: 'published', type: 'datetime' }, { name: 'rating', type: 'number', validation: { integer: true, min: 1, max: 5 } },
    ] },
    { name: 'callout', type: 'object', fields: [{ name: 'text', type: 'text' }] },
  ] } } })
  const r = await call('GET', `/v1/projects/${pid}/schema/json-schema`)
  assert.equal(r.status, 200, r.text)
  assert.match(r.headers.get('content-type') ?? '', /application\/schema\+json/)
  const js = r.json
  assert.equal(js.$schema, 'https://json-schema.org/draft/2020-12/schema')
  assert.deepEqual(js.oneOf.map((x: any) => x.$ref).sort(), ['#/$defs/author', '#/$defs/post'])
  const post = js.$defs.post
  assert.deepEqual(post.properties._type, { const: 'post' })
  assert.deepEqual(post.required, ['_id', '_type'])
  assert.deepEqual(js.$defs.author.required, ['_id', '_type', 'name'])
  assert.equal(js.$defs.author.properties.name.maxLength, 80)
  assert.equal(post.properties.slug.$ref, '#/$defs/separe.slug')
  assert.equal(post.properties.author.$ref, '#/$defs/separe.reference')
  assert.equal(post.properties.cover.$ref, '#/$defs/separe.image')
  assert.deepEqual(post.properties.kind, { enum: ['news', 'blog'] })
  assert.equal(post.properties.published.format, 'date-time')
  assert.deepEqual(post.properties.rating, { type: 'integer', minimum: 1, maximum: 5 })
  assert.deepEqual(post.properties.tags.items, { type: 'string' })
  assert.equal(post.properties.body.items.anyOf[0].$ref, '#/$defs/separe.block')
  assert.equal(post.properties.body.items.anyOf[1].allOf[0].$ref, '#/$defs/callout')
  for (const k of ['separe.slug', 'separe.reference', 'separe.image', 'separe.block', 'callout']) assert.ok(js.$defs[k], k)
  const one = await call('GET', `/v1/projects/${pid}/schema/json-schema?type=author`)
  assert.equal(one.json.$ref, '#/$defs/author')
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/json-schema?type=nope`)).status, 404)
  // Denial: anonymous and write-only principals.
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/json-schema`, { anonymous: true })).status, 401)
  const reader = await token(['content:read'])
  const mcp = await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_schema', arguments: { format: 'json-schema', type: 'post' } } } })
  assert.equal(JSON.parse(mcp.json.result.content[0].text).$ref, '#/$defs/post')
  const ver = await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_schema', arguments: { version: 1 } } } })
  assert.ok(JSON.parse(ver.json.result.content[0].text).schema)
})

test('TES-149: a breaking change that no document fails saves without force and returns a warning', async () => {
  const cur = (await call('GET', `/v1/projects/${pid}/schema`)).json.schema
  const next = structuredClone(cur)
  next.types.find((t: any) => t.name === 'author').fields.push({ name: 'bio', type: 'text', validation: { required: true } }) // no author exists
  const dry = await call('POST', `/v1/projects/${pid}/schema/deploy?dryRun=true`, { body: { schema: next } })
  assert.equal(dry.json.breaking, true, JSON.stringify(dry.json))
  assert.equal(dry.json.forceRequired, false)
  const saved = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: next } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json.saved, true)
  assert.equal(saved.json.warnings[0].code, 'breaking_change_saved')
  // Now a post fails the change: 409 with forceRequired and a hint; force saves it with a breaking_change_forced warning.
  act([{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'x' } }])
  const strict = structuredClone(next)
  strict.types.find((t: any) => t.name === 'post').fields.push({ name: 'summary', type: 'text', validation: { required: true } })
  const blocked = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: strict } })
  assert.equal(blocked.status, 409)
  assert.equal(blocked.json.error.code, 'schema_breaking_change')
  assert.equal(blocked.json.error.details.forceRequired, true)
  assert.ok(blocked.json.error.hint)
  const forced = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: strict, force: true } })
  assert.equal(forced.json.warnings[0].code, 'breaking_change_forced')
})

test('TES-148: validation_failed has one envelope shape (document writes and form submissions)', async () => {
  const cur = (await call('GET', `/v1/projects/${pid}/schema`)).json.schema
  await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [...cur.types, { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'email', validation: { required: true } }] }] } } })
  const formToken = await token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  const sub = await call('POST', `/p/${pid}/v1/forms/production/lead`, { token: formToken, body: { email: 'not-an-email' } })
  const doc = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }] } })
  for (const [label, r] of [['form', sub], ['document', doc]] as const) {
    assert.equal(r.status, 422, `${label}: ${r.text}`)
    const e = r.json.error
    assert.equal(e.code, 'validation_failed', label)
    assert.equal(typeof e.message, 'string')
    assert.equal(typeof e.hint, 'string', `${label} has a hint`)
    assert.ok(Array.isArray(e.details) && e.details.length, label)
    for (const k of ['path', 'keyedPath', 'code', 'level', 'message']) assert.ok(k in e.details[0], `${label} issue has ${k}`)
  }
  assert.equal(doc.json.error.details[0].documentId, 'p2')
  assert.equal(sub.json.error.details[0].received, undefined, 'form input is not reflected back')
})
