// 0.34 (N1, TES-365): the activity store contract on SQLite (always) and Postgres (with SEPARE_TEST_PG_URL): the
// schema (000_baseline.sql), inserts and coalescing, filters (prefixes, "not." over NULL columns, client names,
// text search), paging, tailing, keyset iteration, facets, the legacy audit query, archive support and the index.
// Also the recorder's classification and summaries, and the filter grammar on its own.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { openPostgres, type PgDatabase } from '../src/store/postgres/db.ts'
import { ActivityStore, ArchiveIndex, type ActivityScope } from '../src/activity/store.ts'
import { parseActivityDims, parsePeriod, eventMatches, parseCursor, type ActivityDims } from '../src/activity/filters.ts'
import { categoryOf, type ActivityEvent } from '../src/activity/types.ts'
import { contentSummary, eventSummary } from '../src/activity/summary.ts'
import { isSecretName, redact, redactQuery, redactText } from '../src/lib/redact.ts'
import { privateIp } from '../src/lib/ip-privacy.ts'
import { PG_URL as PG, POSTGRES_ONLY } from './engines.ts'

const tmp = mkdtempSync(join(tmpdir(), 'separe-activity-store-'))
const pgDbs: PgDatabase[] = []
after(() => {
  for (const db of pgDbs) { try { if (db.schema) db.exec(`DROP SCHEMA IF EXISTS "${db.schema}" CASCADE`); db.close() } catch { /* closed */ } }
  rmSync(tmp, { recursive: true, force: true })
})

const backends: { name: string; skip: string | false; open: () => DatabaseSync }[] = [
  { name: 'sqlite', skip: false, open: () => openDatabase(join(tmp, 'activity.db')) },
  { name: 'postgres', skip: POSTGRES_ONLY, open: () => { const db = openPostgres(PG!, { schema: 'activity_*' }); pgDbs.push(db); return db as unknown as DatabaseSync } },
]

const ev = (o: Partial<ActivityEvent> & { ts: string; action: string }): Omit<ActivityEvent, 'id'> => ({
  firstTs: null, count: 1, projectId: 'p1', organizationId: 'org_default', dataset: 'production', category: categoryOf(o.action), outcome: 'success', via: 'studio', client: null, requestId: null,
  actor: { kind: 'user', id: 'u1', label: 'ann@example.com' }, target: { type: 'document', id: 'd1', label: 'Hello' }, docType: 'post', revision: 'r1', summary: o.action, changes: null,
  ip: null, userAgent: null, details: null, ...o,
})
const flush = (db: DatabaseSync) => (db as unknown as { flush?: () => void }).flush?.()

for (const b of backends) {
  test(`activity store on ${b.name}: insert, coalesce, filters, paging, tail, iterate, facets, legacy query, archive support`, { skip: b.skip }, () => {
    const db = b.open()
    const s = new ActivityStore(db)
    const T = (m: number) => new Date(Date.UTC(2026, 10, 1, 10, m)).toISOString()
    const ids = [
      s.insert(ev({ ts: T(0), action: 'document.created' })),
      s.insert(ev({ ts: T(1), action: 'document.edited', changes: ['title'] })),
      s.insert(ev({ ts: T(2), action: 'document.published', via: 'mcp', client: 'claude-code/2', actor: { kind: 'agent', id: 'tok_1', label: 'Claude Code' } })),
      s.insert(ev({ ts: T(3), action: 'token.created', dataset: null, target: { type: 'token', id: 'tok_2', label: 'CI' }, docType: null, summary: 'Created the API token “CI”' })),
      s.insert(ev({ ts: T(4), action: 'document.published', target: { type: 'documents', id: null, label: '2 documents' }, details: { documents: [{ id: 'd2', action: 'published' }, { id: 'd3', action: 'published' }] } })),
      s.insert(ev({ ts: T(5), action: 'mcp.tool', outcome: 'denied', via: 'mcp', client: null, dataset: null, target: { type: 'tool', id: 'publish', label: null }, docType: null })),
      s.insert(ev({ ts: T(6), action: 'document.edited', projectId: 'p2', dataset: 'internal' })),
    ]
    flush(db)
    assert.equal(s.count({}), 7)
    // Coalescing: the newest single-document content event of a document, then folded.
    const last = s.latestFor('p1', 'production', 'd1')!
    assert.equal(last.action, 'document.published')
    s.coalesce(ids[1], { ts: T(7), firstTs: T(1), count: 2, changes: ['title', 'body'], revision: 'r2', label: 'Hello 2', summary: 'Edited', details: { saves: 2 }, requestId: 'rq' })
    flush(db)
    const c = s.get(ids[1])!
    assert.deepEqual([c.count, c.firstTs, c.ts, c.changes, c.revision, c.target.label], [2, T(1), T(7), ['title', 'body'], 'r2', 'Hello 2'])
    // Filters
    const q = (query: Record<string, string>, scope = { projectId: 'p1' }) => s.page(scope, parseActivityDims(query, { level: 'project' }), { from: null, to: null }, { offset: 0, pageSize: 50, sort: 'time', order: 'desc' })
    assert.equal(q({ action: 'document.*' }).total, 4)
    assert.equal(q({ action: 'document' }).total, 4)
    assert.equal(q({ 'not.via': 'mcp' }).total, 4)
    assert.equal(q({ 'not.dataset': 'production' }).total, 2, 'events without a dataset are not dropped by not.')
    assert.equal(q({ dataset: '(none)' }).total, 2)
    assert.equal(q({ client: 'claude-code' }).total, 1)
    assert.equal(q({ q: 'API token' }).total, 1)
    assert.equal(q({ outcome: 'denied,failed' }).total, 1)
    assert.equal(q({ category: 'content', actorKind: 'agent' }).total, 1)
    assert.equal(q({}, { projectId: 'p1', datasets: ['production'] } as never).total, 4)
    assert.equal(q({}, { projectId: 'p1', hiddenDatasets: ['production'] } as never).total, 2)
    assert.equal(q({}, { projectId: 'p1', types: ['author'] } as never).total, 2)
    assert.equal(q({}, { projectId: 'p1', document: { dataset: 'production', id: 'd2' } } as never).total, 1, 'bulk events list their documents')
    // Paging, sort
    const p = s.page({ projectId: 'p1' }, {}, { from: T(1), to: T(5) }, { offset: 1, pageSize: 2, sort: 'action', order: 'asc' })
    assert.equal(p.total, 4)
    assert.deepEqual(p.events.map((e) => e.action), ['document.published', 'mcp.tool'])
    // Tail and iterate (keyset)
    assert.deepEqual(s.tail({ projectId: 'p1' }, {}, { from: null, to: null }, { ts: T(4), id: '' }, 10).map((e) => e.ts), [T(4), T(5), T(7)])
    assert.equal([...s.iterate({}, {}, { from: null, to: null }, 'desc', 2)].length, 7)
    // Facets
    const f = s.facets({ projectId: 'p1' }, {}, { from: null, to: null }, [{ name: 'via', col: 'via' }, { name: 'actor', col: 'actor_id', label: 'actor_label' }])
    assert.deepEqual(f.facets.via.map((x) => [x.value, x.count]), [['studio', 4], ['mcp', 2]])
    assert.ok(f.facets.actor.some((x) => x.label === 'Claude Code'))
    assert.equal(f.total, 6)
    // Archive support
    assert.equal(s.countBefore('project_id = ?', ['p1'], T(3)), 2) // the coalesced edit moved to T(7)
    const old = s.before('project_id = ?', ['p1'], T(3), 10)
    assert.deepEqual(old.map((e) => e.ts), [T(0), T(2)])
    assert.equal(s.deleteIds(old.map((e) => e.id)), old.length)
    assert.equal(s.count({ projectId: 'p1' }), 6 - old.length)
    const idx = new ArchiveIndex(db)
    idx.upsert({ scope: 'p1', month: '2026-11', projectId: 'p1', organizationId: 'org_default', file: 'activity-p1-2026-11.ndjson.gz', events: 2, bytes: 100, sha256: 'x'.repeat(64), targets: [] })
    idx.upsert({ scope: 'p1', month: '2026-11', projectId: 'p1', organizationId: 'org_default', file: 'activity-p1-2026-11.ndjson.gz', events: 3, bytes: 120, sha256: 'y'.repeat(64), targets: [{ id: 't', name: 'S3', ok: true }] })
    assert.equal(idx.get('p1', '2026-11')!.events, 3)
    assert.equal(idx.listOrganization('org_default').length, 1)
    idx.delete('p1', '2026-11')
    assert.equal(idx.all().length, 0)
  })
}

// TES-508: facets carry the total, and SQLite counts read the table instead of an index when the scope holds a large
// share of the log. Both must give exactly what the per-dimension GROUP BYs and the COUNT(*) gave, for every scope.
const FACET_COLUMNS = [
  { name: 'category', col: 'category' }, { name: 'action', col: 'action' }, { name: 'via', col: 'via' }, { name: 'outcome', col: 'outcome' }, { name: 'actorKind', col: 'actor_kind' },
  { name: 'actor', col: 'actor_id', label: 'actor_label' }, { name: 'client', col: 'client' }, { name: 'dataset', col: 'dataset' }, { name: 'docType', col: 'doc_type' },
  { name: 'targetType', col: 'target_type' }, { name: 'project', col: 'project_id' }, { name: 'organization', col: 'organization_id' }, { name: 'ip', col: 'ip' },
]
for (const b of backends) {
  test(`activity facets and counts on ${b.name} match the per-dimension queries, for every scope (random data)`, { skip: b.skip }, () => {
    const db = b.open()
    db.exec('DELETE FROM audit_log')
    const s = new ActivityStore(db)
    let seed = 508
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]
    const skew = <T>(xs: T[]): T => xs[Math.floor(rnd() * rnd() * xs.length)]
    const PROJECTS: [string | null, string | null][] = [['pa', 'oa'], ['pa', 'oa'], ['pa', 'oa'], ['pa', 'oa'], ['pb', 'oa'], ['pc', 'ob'], [null, null]] // pa holds most events
    const ACTIONS = ['document.edited', 'document.published', 'asset.uploaded', 'mcp.tool', 'auth.login', 'auth.login_failed', 'request.denied', 'token.created']
    for (let i = 0; i < 3000; i++) {
      const [projectId, organizationId] = pick(PROJECTS), action = skew(ACTIONS), doc = action.startsWith('document.'), bulk = doc && i % 37 === 0
      const via = skew(['studio', 'api', 'mcp', 'system', 'cli', 'plugin']) as ActivityEvent['via']
      s.insert({ ...ev({ ts: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString(), action }), projectId, organizationId,
        dataset: doc ? pick(['production', 'production', 'staging', 'internal']) : rnd() < 0.2 ? 'production' : null, via, client: via === 'mcp' ? pick(['claude-code/2.1', 'cursor/1.4', null]) : null,
        outcome: action === 'auth.login_failed' ? 'failed' : action === 'request.denied' ? 'denied' : 'success',
        actor: via === 'system' ? { kind: 'system', id: null, label: null } : { kind: via === 'mcp' ? 'agent' : 'user', id: `u${skew([1, 2, 3, 4, 5, 6, 7, 8])}`, label: pick(['Ann', 'ann', 'Bob', 'Zoë', '😀 bot', '\uFFFD x', 'ann@example.com', null]) },
        target: bulk ? { type: 'documents', id: null, label: '3 documents' } : doc ? { type: 'document', id: `d${i % 40}`, label: `Doc ${i % 40}` } : { type: action.split('.')[0], id: `x${i % 9}`, label: null },
        docType: doc && !bulk ? pick(['post', 'page', 'secret', 'author', 'Post', 'élan', '😀x', '\uFFFDy']) : null, ip: rnd() < 0.3 ? null : `10.0.${i % 3}.${i % 17}`, summary: `${action} ${i}`,
        details: bulk ? { documents: [{ id: `d${i % 40}`, type: 'post' }, { id: 'd3', type: 'secret' }] } : null })
    }
    flush(db)
    const recorded: string[] = []
    const prepare = db.prepare.bind(db)
    db.prepare = ((sql: string) => { recorded.push(sql); return prepare(sql) }) as typeof db.prepare
    // The queries as they were before TES-508: one GROUP BY per dimension and a COUNT(*), through the planner's index.
    const before = (scope: ActivityScope, dims: ActivityDims, period: { from: string | null; to: string | null }, limit: number) => {
      const { sql, a } = s.where(scope, dims, period)
      const facets = Object.fromEntries(FACET_COLUMNS.map((f) => [f.name, (prepare(`SELECT ${f.col} AS v${f.label ? `, MAX(${f.label}) AS l` : ''}, COUNT(*) AS n FROM audit_log ${sql} GROUP BY ${f.col} ORDER BY n DESC, v ASC LIMIT ?`).all(...(a as never[]), limit) as Record<string, any>[])
        .map((r) => ({ value: r.v ?? null, ...(f.label ? { label: r.l ?? null } : {}), count: Number(r.n) }))]))
      return { facets, total: Number((prepare(`SELECT COUNT(*) AS n FROM audit_log ${sql}`).get(...(a as never[])) as { n: number }).n) }
    }
    const scopes: ActivityScope[] = [
      { projectId: 'pa' }, { projectId: 'pb' }, { projectId: 'pc' }, { organizationId: 'oa' }, { organizationId: 'ob' }, {}, { projectIds: ['pa', 'pc'] }, { projectIds: [] }, { excludeProjects: ['pa'] },
      { projectId: 'pa', datasets: ['production'] }, { projectId: 'pa', datasets: [] }, { projectId: 'pa', hiddenDatasets: ['internal'] }, { projectId: 'pa', types: ['post', 'page'] }, { projectId: 'pa', types: [] },
      { projectId: 'pa', hiddenTypes: ['secret'] }, { projectId: 'pa', datasets: ['production', 'staging'], hiddenDatasets: ['internal'], types: ['post'], hiddenTypes: ['secret'] },
      { projectId: 'pa', document: { dataset: 'production', id: 'd3' } },
    ]
    const filters: Record<string, string>[] = [{}, { category: 'content' }, { via: 'mcp,api' }, { 'not.via': 'studio' }, { actor: 'u2' }, { target: 'd3' }, { outcome: 'failed,denied' },
      { dataset: '(none)', client: 'claude-code' }, { q: 'Doc 1' }, { actorKind: 'agent', 'not.outcome': 'success', ip: '10.0.1.*' }]
    const periods = [{ from: null, to: null }, { from: '2026-01-10T00:00:00.000Z', to: '2026-03-20T00:00:00.000Z' }]
    let checked = 0
    const modes = b.name === 'sqlite' ? [Infinity, 0] : [Infinity] // SQLite: the planner's index everywhere, then the table read wherever a scope holds an eighth of the log
    for (const scanMinRows of modes) {
      s.scanMinRows = scanMinRows
      for (const scope of scopes) for (const q of filters) for (const period of periods) {
        const dims = parseActivityDims(q, { level: 'instance' })
        const limit = checked % 2 ? 3 : 20 // a cut inside ties, and whole lists
        const want = before(scope, dims, period, limit)
        const label = `${JSON.stringify(scope)} ${JSON.stringify(q)} ${JSON.stringify(period)} limit ${limit}, scanMinRows ${scanMinRows}`
        assert.deepEqual(s.facets(scope, dims, period, FACET_COLUMNS, limit), want, label)
        assert.deepEqual(s.facets(scope, dims, period, [FACET_COLUMNS[5]], limit), { facets: { actor: want.facets.actor }, total: want.total }, `one facet: ${label}`)
        assert.equal(s.count(scope, dims, period), want.total, `count: ${label}`)
        assert.equal(s.page(scope, dims, period, { offset: 0, pageSize: 5, sort: 'time', order: 'desc' }).total, want.total, `page: ${label}`)
        checked++
      }
    }
    assert.equal(checked, scopes.length * filters.length * periods.length * modes.length)
    db.prepare = prepare
    // The table read was chosen for the large scopes on SQLite, and never on Postgres (its planner has the statistics).
    const scans = recorded.filter((q) => q.includes('NOT INDEXED')).length
    if (b.name === 'sqlite') assert.ok(scans > 0, 'SQLite read the table for the scopes that hold most events')
    else assert.equal(scans, 0)
  })
}

test('filters: grammar, validation, periods, cursors and the JS predicate agree with SQL', () => {
  assert.throws(() => parseActivityDims({ via: 'fax' }, { level: 'project' }), (e: any) => e.code === 'bad_request' && !!e.hint)
  assert.throws(() => parseActivityDims({ 'not.q': 'x' }, { level: 'project' }), (e: any) => e.code === 'bad_request')
  assert.throws(() => parseActivityDims({ project: 'p1' }, { level: 'project' }), (e: any) => e.code === 'bad_request')
  assert.throws(() => parseActivityDims({ organization: 'o' }, { level: 'organization' }), (e: any) => e.code === 'bad_request')
  assert.throws(() => parseActivityDims({ action: '%' }, { level: 'project' }), (e: any) => e.code === 'bad_request')
  const d = parseActivityDims({ action: 'document.*', 'not.via': 'mcp,cli', client: 'Claude-Code' }, { level: 'instance' })
  assert.deepEqual(d.client!.in, ['claude-code'])
  const e = { ...ev({ ts: '2026-11-01T00:00:00.000Z', action: 'document.published', client: 'claude-code/2' }), id: 'a' } as ActivityEvent
  assert.equal(eventMatches(e, d), true)
  assert.equal(eventMatches({ ...e, via: 'mcp' }, d), false)
  assert.equal(eventMatches({ ...e, dataset: null }, parseActivityDims({ dataset: '(none)' }, { level: 'project' })), true)
  assert.equal(parsePeriod({}).from, null)
  assert.ok(parsePeriod({ range: '7d', compare: 'previous' }).compare)
  assert.throws(() => parsePeriod({ compare: 'previous' }), (e: any) => e.code === 'bad_request')
  assert.throws(() => parsePeriod({ from: '2026-02-01', to: '2026-01-01' }))
  assert.throws(() => parsePeriod({ tz: 'Mars/Base' }))
  assert.equal(parsePeriod({ from: '2016-01-01', to: '2026-01-01' }).label, 'custom', 'no 400-day cap')
  assert.deepEqual(parseCursor('2026-11-01T00:00:00.000Z|aud_1'), { ts: '2026-11-01T00:00:00.000Z', id: 'aud_1' })
  assert.throws(() => parseCursor('nope'))
})

test('recorder helpers: categories, summaries, IP privacy, redaction', () => {
  assert.equal(categoryOf('document.published'), 'content')
  assert.equal(categoryOf('asset.uploaded'), 'media')
  assert.equal(categoryOf('organization.member.added'), 'access')
  assert.equal(categoryOf('organization.created'), 'settings')
  assert.equal(categoryOf('instance.plugin_installed'), 'plugins')
  assert.equal(categoryOf('plugin.seo.ran'), 'plugins')
  assert.equal(categoryOf('auth.login_failed'), 'security')
  assert.equal(categoryOf('agent.review_approved'), 'agents')
  assert.equal(categoryOf('automation_secret.created'), 'automations')
  assert.equal(categoryOf('whatever'), 'system')
  assert.equal(contentSummary({ action: 'document.published', label: 'Readable type on small sites', type: 'post' }), 'Published “Readable type on small sites” (post)')
  assert.equal(contentSummary({ action: 'document.edited', n: 12, tool: 'patch_documents' }), 'Edited 12 documents') // 0.121 (H): the tool is not in the sentence
  assert.equal(contentSummary({ action: 'asset.uploaded', label: 'hero.png' }), 'Uploaded “hero.png”')
  // TES-884: a document without a title is named by its type, not its id; a private one (no `untitled`) keeps its id.
  assert.equal(contentSummary({ action: 'document.created', label: null, type: 'blogPost', id: 'd1', untitled: 'Blog post' }), 'Created an untitled blog post')
  assert.equal(contentSummary({ action: 'document.published', label: null, type: 'faq', id: 'd1', untitled: 'FAQ entry' }), 'Published an untitled FAQ entry')
  assert.equal(contentSummary({ action: 'document.translated', label: null, type: 'post', id: 'd1', untitled: 'Post' }), 'Created an untitled post translation')
  assert.equal(contentSummary({ action: 'document.created', label: null, type: 'submission', id: 'd1' }), 'Created d1 (submission)')
  assert.equal(contentSummary({ action: 'document.created', label: 'Hello', type: 'post', id: 'd1', untitled: 'Post' }), 'Created “Hello” (post)')
  assert.equal(eventSummary('token.created', { label: 'CI' }, { id: 'tok_1' }), 'Created the API token “CI”')
  assert.equal(eventSummary('webhook.deleted', null, { id: 'wh_1' }), 'Deleted the webhook “wh_1”')
  assert.equal(privateIp('203.0.113.77', 'truncate', 's'), '203.0.113.0')
  assert.equal(privateIp('2001:db8:1:2::5', 'truncate', 's'), '2001:db8:1::')
  assert.equal(privateIp('203.0.113.77', 'none', 's'), null)
  assert.equal(privateIp('203.0.113.77', 'full', 's'), '203.0.113.77')
  assert.match(privateIp('203.0.113.77', 'hash', 's')!, /^h:/)
  assert.deepEqual(redact({ password: 'x', nested: { token: 'tsk_abc', ok: 'tsk_live' } }), { password: '[redacted]', nested: { token: '[redacted]', ok: '[redacted]' } })
})

test('TES-679: the activity log redacts what the request log redacts (one redactor, src/lib/redact.ts)', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl'
  const R = '[redacted]'
  // Values: OAuth client ids and secrets (tsc_, tss_), instance tokens, JWTs and bearer strings, whole or inside text.
  assert.deepEqual(redact({ client: 'tsc_abcdefgh12345678', secretValue: 'tss_abcdefghijklmnop', instance: 'tsi_short', jwt, auth: 'Bearer abc',
    note: `sent tss_abcdefghijklmnop and ${jwt} to the agent`, link: 'https://cms.test/invite?ticket=abc123&lang=en', invite: 'https://cms.test/admin/accept#ticket=abc123' }),
  { client: R, secretValue: R, instance: R, jwt: R, auth: R, note: `sent ${R} and ${R} to the agent`, link: `https://cms.test/invite?ticket=${R}&lang=en`, invite: `https://cms.test/admin/accept#ticket=${R}` })
  // Names the request log treats as secrets, and the ones the activity log always had.
  const names = ['accessToken', 'refresh_token', 'id_token', 'clientSecret', 'privateKey', 'passphrase', 'signature', 'sig', 'sessionId', 'totp', 'code_verifier', 'bearer',
    'csrf', 'setupToken', 'newPassword', 'passwordHash', 'tokenHash', 'hash', 'challenge', 'code', 'recoveryCodes', 'secretAccessKey', 'apiKey', 'authorization', 'cookie', 'ticket']
  const out = redact(Object.fromEntries(names.map((n) => [n, 'plain value']))) as Record<string, unknown>
  for (const n of names) assert.equal(out[n], R, n)
  // Identifiers stay readable in a JSON field: block and setting keys, session public ids, the credential an agent used.
  const kept = { key: 'seo.title', session: 'ses_public', credential: { kind: 'personal', id: 'pc_1', label: 'CI' }, credentials: ['smtp.password:set'], _key: 'k1', title: 'Hello' }
  assert.deepEqual(redact(kept), kept)
  // The request log: the same names and values in a query string; in a URL `key`, `session` and `credential` are secrets too.
  assert.equal(redactQuery('challenge=c&hash=h&tokenHash=t&key=k&session=s&credential=c&q=tss_abcdefghijklmnop&title=x'),
    `challenge=${R}&hash=${R}&tokenHash=${R}&key=${R}&session=${R}&credential=${R}&q=${R}&title=x`)
  assert.equal(redactText(`token tsc_abcdefgh12345678 and ${jwt}`), `token ${R} and ${R}`)
})

test('TES-687: what the analytics query detail used to catch on its own is in the one redactor', () => {
  const R = '[redacted]'
  // Names: auth, cookies, secret and signing keys, auth codes, password confirmations.
  for (const n of ['auth', 'cookies', 'secretKey', 'secret_key', 'authKey', 'sessionKey', 'signingKey', 'encryptionKey', 'masterKey', 'authCode', 'oauthCode', 'passwordConfirm', 'password_confirmation']) {
    assert.ok(isSecretName(n), n)
  }
  // Names that only contain such a word stay readable.
  for (const n of ['author', 'authors', 'passage', 'compass', 'private', 'privateNotes', 'secretary', 'keyword', 'monkey', 'sessions']) assert.ok(!isSecretName(n), n)
  // Values: unsigned JWTs, Basic credentials, third-party keys and opaque generated secrets, whole or inside text.
  const unsigned = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxMjM0NSJ9.'
  const opaque = 'Q2xpZW50U2VjcmV0VmFsdWUxMjM0NTY3ODkwYWJjZA'
  assert.deepEqual(redact({ a: unsigned, b: 'Basic dXNlcjpwYXNzd29yZA==', c: 'sk_test_4eC39HqLyjWDarjtT1zdp7dc', d: opaque, e: 'xoxb-1234567890-abcdefghij' }), { a: R, b: R, c: R, d: R, e: R })
  assert.equal(redactText(`keys sk-proj-AbCdEf0123456789XyZ and ghp_abcdefghijklmnopqrstuvwxyz0123 and ${unsigned}`), `keys ${R} and ${R} and ${R}`)
  // A GROQ parameter in a query string whose value is a credential as a whole.
  assert.equal(redactQuery(`query=*&%24q=%22${opaque}%22&%24slug=%22hello-world%22`), `query=*&%24q=${R}&%24slug=%22hello-world%22`)
  // Readable: long slugs, hex digests, UUIDs, Separe ids, "Basic" in prose, sk- in a slug.
  const kept = { slug: 'how-to-choose-a-headless-cms-for-your-agency-in-2026', sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3', uuid: '9b2f3c1e-8d4a-4e1b-9c3d-2f6a7b8c9d0e',
    id: 'usr_0hk3abcdefghjkmnpqrs', prose: 'Basic information about the sk-ski-trip-2026-in-the-alps page' }
  assert.deepEqual(redact(kept), kept)
})
