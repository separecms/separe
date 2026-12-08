#!/usr/bin/env node
// Fill an instance with a large, realistic data set for index and query plan work (TES-507): the demo project,
// multiplied. Works on both engines through the stores' database handle, so SQLite and Postgres get the same rows.
//
//   SEPARE_DATA_DIR=.bench/large SEPARE_DATABASE_URL=postgres://… \
//     node --disable-warning=ExperimentalWarning bench/seed-large.ts [--docs 200000] [--revisions 1000000] [--activity 1000000] [--scale 1]
//
// Without SEPARE_DATABASE_URL the rows go to SQLite in SEPARE_DATA_DIR. The data directory must be new (the demo
// project is seeded first, through the normal write pipeline; the volume rows are then written directly, which is why
// this lives in bench/ and never runs against a real instance). `--scale 0.01` makes a small set for a quick check.
//
// What it writes (defaults): 200,000 documents in the demo project's production dataset (15 % also as drafts),
// 1,000,000 revisions with their transactions, 1,000,000 activity events over 18 months (and 10,000 that cover
// several documents), 5,000 users with 50,000
// sessions, tokens, 300,000 webhook deliveries, the Trash, routes, releases, schedules, email, automation runs,
// AI calls, redirects, views and saved filters. Then ANALYZE.
// Afterwards: bench/explain.ts prints the plans of the hot statements against it.
import { parseArgs } from 'node:util'
import { existsSync, readdirSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

const { values } = parseArgs({ options: {
  docs: { type: 'string', default: '200000' }, revisions: { type: 'string', default: '1000000' }, activity: { type: 'string', default: '1000000' },
  scale: { type: 'string', default: '1' },
} })
const scale = Number(values.scale)
const N = (n: number) => Math.max(1, Math.round(n * scale))
const DOCS = N(Number(values.docs)), REVISIONS = N(Number(values.revisions)), ACTIVITY = N(Number(values.activity))

if (!process.env.SEPARE_DATA_DIR) { console.error('Set SEPARE_DATA_DIR to a new directory (the data set is written there, or into SEPARE_DATABASE_URL)'); process.exit(2) }
if (existsSync(process.env.SEPARE_DATA_DIR) && readdirSync(process.env.SEPARE_DATA_DIR).length) { console.error(`${process.env.SEPARE_DATA_DIR} is not empty: bench/seed-large.ts only fills a new instance`); process.exit(2) }
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 9).toString('base64')

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { seed } = await import('../src/cli/seed.ts')
const { MODULES } = await import('../src/modules.ts')

const t0 = performance.now()
const app = new App(loadConfig())
const seeded = await seed(app, { modules: [...MODULES] })
const db = app.admin.db as DatabaseSync & { dialect?: string; flush?: () => void }
const postgres = db.dialect === 'postgres'
db.flush?.()
console.log(`demo project ${seeded.project.id} seeded on ${postgres ? 'Postgres' : 'SQLite'} (${Math.round(performance.now() - t0)} ms)`)

// ---------------------------------------------------------------- helpers
type Row = Record<string, unknown>
let seedN = 20261117
const rnd = () => { seedN = (seedN + 0x6d2b79f5) >>> 0; let t = seedN; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]
/** Skewed pick: the first entries are chosen far more often (a few busy actors, projects, actions). */
const skew = <T>(xs: T[]): T => xs[Math.floor(rnd() * rnd() * xs.length)]
const id = (prefix: string, i: number) => `${prefix}${i.toString(36).padStart(7, '0')}`
const hex = (s: string) => createHash('sha256').update(s).digest('hex')
const END = Date.UTC(2026, 10, 17)
const SPAN = 540 * 86_400_000
/** A timestamp for row i of n: spread over 18 months, oldest first, so insertion order follows time as in real life. */
const at = (i: number, n: number, jitter = 3_600_000) => new Date(END - SPAN + Math.floor((i / n) * SPAN) + Math.floor(rnd() * jitter)).toISOString()

const one = (sql: string, ...p: unknown[]) => db.prepare(sql).get(...(p as never[])) as Row | undefined
const all = (sql: string, ...p: unknown[]) => db.prepare(sql).all(...(p as never[])) as Row[]

/** Insert generated rows in multi-row statements, a transaction per 20 statements. Columns come from the first row. */
function insertMany(table: string, count: number, make: (i: number) => Row | Row[] | null) {
  const started = performance.now()
  let cols: string[] | null = null
  let buf: Row[] = []
  let per = 200, statements = 0, written = 0
  const stmts = new Map<number, ReturnType<DatabaseSync['prepare']>>()
  const flush = () => {
    if (!buf.length || !cols) return
    let stmt = stmts.get(buf.length)
    if (!stmt) { stmt = db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES ${buf.map(() => `(${cols!.map(() => '?').join(', ')})`).join(', ')}`); stmts.set(buf.length, stmt) }
    if (statements % 20 === 0) db.exec('BEGIN')
    stmt.run(...(buf.flatMap((r) => cols!.map((c) => (r[c] === undefined ? null : r[c]))) as never[]))
    written += buf.length; buf = []
    if (++statements % 20 === 0) db.exec('COMMIT')
  }
  for (let i = 0; i < count; i++) {
    const made = make(i)
    for (const row of made === null ? [] : Array.isArray(made) ? made : [made]) {
      if (!cols) { cols = Object.keys(row); per = Math.max(1, Math.min(400, Math.floor(30_000 / cols.length))) } // SQLite allows 32,766 parameters
      buf.push(row)
      if (buf.length >= per) flush()
    }
  }
  flush()
  if (statements % 20 !== 0) db.exec('COMMIT')
  console.log(`${table.padEnd(22)} ${String(written).padStart(9)} rows  ${Math.round(performance.now() - started)} ms`)
}

/** A row of the demo to clone (every NOT NULL column filled the way the product fills it). */
const template = (table: string, where = ''): Row => {
  const r = one(`SELECT * FROM ${table} ${where} LIMIT 1`)
  if (!r) throw new Error(`the demo seed has no row in ${table} to clone${where ? ` (${where})` : ''}`)
  delete r.rowid // BIGSERIAL on Postgres, implicit on SQLite
  return r
}

// ---------------------------------------------------------------- what the demo gives us
const pid = seeded.project.id
const ds = one("SELECT * FROM datasets WHERE project_id = ? AND name = 'production'", pid)!
const dsId = ds.id as string
const org = one('SELECT organization_id FROM projects WHERE id = ?', pid)!.organization_id as string
const demoUsers = all('SELECT id, email FROM users').map((u) => ({ id: u.id as string, email: u.email as string }))
const TYPES = ['post', 'page', 'topic', 'guide', 'handbook', 'author', 'contact', 'newsletter']
const docTemplates = new Map<string, Row[]>()
for (const t of TYPES) {
  const rows = all('SELECT * FROM documents WHERE dataset_id = ? AND type = ? AND is_draft = 0 LIMIT 5', dsId, t)
  if (rows.length) docTemplates.set(t, rows)
}
const types = [...docTemplates.keys()]
if (!types.length) throw new Error('the demo seed has no documents to clone')
// Posts and pages dominate, as on a real site.
const typeOf = (i: number) => types[Math.min(types.length - 1, Math.floor(((i * 2654435761) % 1000) / 1000 * (i % 3 === 0 ? types.length : 2)))]
const docId = (i: number) => id('bulk-', i)

// ---------------------------------------------------------------- users, sessions, tokens
const USERS = N(5000)
const userT = template('users', "WHERE is_instance_admin = 0")
insertMany('users', USERS, (i) => ({ ...userT, id: id('usr_bulk', i), email: `bulk-${i}@example.com`, name: `Bulk User ${i}`, password_hash: userT.password_hash, created_at: at(i, USERS), updated_at: at(i, USERS), last_login_at: i % 3 ? at(i, USERS) : null }))
const users = [...demoUsers.map((u) => u.id), ...Array.from({ length: Math.min(USERS, 500) }, (_, i) => id('usr_bulk', i))]
const memT = template('memberships', "WHERE role <> 'owner'")
insertMany('memberships', Math.min(USERS, N(2000)), (i) => ({ ...memT, project_id: pid, user_id: id('usr_bulk', i), created_at: at(i, USERS) }))
insertMany('organization_members', Math.min(USERS, N(2000)), (i) => ({ organization_id: org, user_id: id('usr_bulk', i), role: 'member', created_at: at(i, USERS) }))
const SESSIONS = N(50_000)
insertMany('sessions', SESSIONS, (i) => {
  const created = at(i, SESSIONS)
  // The oldest 80 % have expired, as in a table nobody purged for a while.
  return { id_hash: hex(`session-${i}`), user_id: id('usr_bulk', i % USERS), csrf_token: randomBytes(12).toString('hex'), created_at: created,
    expires_at: new Date(Date.parse(created) + 30 * 86_400_000).toISOString(), last_seen_at: created, ip: `10.${i % 250}.${(i >> 8) % 250}.${i % 199}`, user_agent: 'Mozilla/5.0 (bench)', remember: i % 4 === 0 ? 1 : 0 }
})
const tokT = template('api_tokens')
insertMany('api_tokens', N(2000), (i) => ({ ...tokT, id: id('tok_bulk', i), label: `Bulk token ${i}`, token_hash: hex(`api-token-${i}`), token_prefix: `tsk_b${i}`.slice(0, 12), created_at: at(i, 2000), last_used_at: i % 2 ? at(i, 2000) : null, expires_at: i % 10 === 0 ? at(i, 2000) : null }))
insertMany('personal_tokens', N(5000), (i) => ({ id: id('pat_bulk', i), user_id: id('usr_bulk', i % USERS), kind: i % 5 === 0 ? 'oauth' : 'pat', label: `Bulk PAT ${i}`, token_hash: hex(`personal-token-${i}`), token_prefix: `tsp_b${i}`.slice(0, 12),
  created_at: at(i, 5000), last_used_at: i % 2 ? at(i, 5000) : null, expires_at: i % 10 === 0 ? at(i, 5000) : null, organization_id: org }))

// ---------------------------------------------------------------- documents, revisions, transactions
const stamp = (row: Row, i: number, newId: string, when: string, rev: string): string => {
  const d = JSON.parse(row.doc as string) as Record<string, any>
  d._id = newId; d._rev = rev; d._createdAt = when; d._updatedAt = when
  if (typeof d.title === 'string') d.title = `${d.title} ${i}`
  else if (d.title && typeof d.title === 'object') for (const k of Object.keys(d.title)) if (typeof d.title[k] === 'string') d.title[k] = `${d.title[k]} ${i}`
  if (d.slug?.current) d.slug.current = `${d.slug.current}-${i}`
  if (typeof d.name === 'string') d.name = `${d.name} ${i}`
  return JSON.stringify(d)
}
const revOf = (i: number, k: number) => `r${i.toString(36)}x${k.toString(36)}`.padEnd(22, '0')
const PER_DOC = Math.max(1, Math.round(REVISIONS / DOCS))
insertMany('documents', DOCS, (i) => {
  const t = typeOf(i), row = pick(docTemplates.get(t)!), when = at(i, DOCS), rev = revOf(i, PER_DOC - 1)
  const base = { ...row, id: docId(i), base_id: docId(i), is_draft: 0, rev, created_at: when, updated_at: when, doc: stamp(row, i, docId(i), when, rev), error_count: i % 97 === 0 ? 1 : 0, warning_count: i % 31 === 0 ? 1 : 0 }
  if (i % 7 !== 0) return base
  const drev = revOf(i, PER_DOC)
  return [base, { ...base, id: `drafts.${docId(i)}`, is_draft: 1, rev: drev, doc: stamp(row, i, `drafts.${docId(i)}`, when, drev) }]
})
const KINDS = ['edit', 'edit', 'edit', 'publish', 'edit', 'publish', 'unpublish', 'restore']
insertMany('revisions', DOCS, (i) => {
  const t = typeOf(i), row = docTemplates.get(t)![0], out: Row[] = []
  for (let k = 0; k < PER_DOC; k++) {
    const when = at(i * PER_DOC + k, DOCS * PER_DOC), rev = revOf(i, k)
    // Every 40th document was deleted and purged at some point: revisions without a snapshot.
    out.push({ dataset_id: dsId, document_id: k % 3 === 2 ? `drafts.${docId(i)}` : docId(i), rev, transaction_id: rev, author: skew(users), kind: k === 0 ? 'create' : KINDS[k % KINDS.length],
      snapshot: i % 40 === 0 && k < 2 ? null : stamp(row, i, docId(i), when, rev), created_at: when, agent: k % 11 === 0 ? '{"name":"claude-code","version":"2.1"}' : null })
  }
  return out
})
insertMany('transactions', DOCS * PER_DOC, (n) => {
  const i = Math.floor(n / PER_DOC), k = n % PER_DOC, rev = revOf(i, k)
  return { id: rev, dataset_id: dsId, author: skew(users), mutations: `[{"patch":{"id":"${docId(i)}","set":{"title":"Edit ${k}"}}}]`, document_ids: JSON.stringify([docId(i)]), created_at: at(n, DOCS * PER_DOC), agent: null }
})

// ---------------------------------------------------------------- activity
const ACTIONS: [string, string, string][] = [ // action, category, target type; busiest first
  ['document.edited', 'content', 'document'], ['document.published', 'content', 'document'], ['document.created', 'content', 'document'], ['asset.uploaded', 'media', 'asset'],
  ['mcp.tool', 'agents', 'tool'], ['auth.login', 'security', 'user'], ['document.deleted', 'content', 'document'], ['document.unpublished', 'content', 'document'],
  ['asset.updated', 'media', 'asset'], ['release.document_added', 'content', 'release'], ['automation.run', 'automations', 'automation'], ['token.created', 'access', 'token'],
  ['member.added', 'access', 'user'], ['schema.saved', 'schema', 'schema'], ['auth.login_failed', 'security', 'user'], ['request.denied', 'security', 'request'],
  ['webhook.updated', 'settings', 'webhook'], ['project.updated', 'settings', 'project'], ['plugin.enabled', 'plugins', 'plugin'], ['snapshot.created', 'data', 'snapshot'],
]
const VIAS = ['studio', 'studio', 'studio', 'api', 'mcp', 'plugin', 'system', 'cli']
const audT = template('audit_log', "WHERE action = 'document.edited'")
insertMany('audit_log', ACTIVITY, (i) => {
  const [action, category, targetType] = skew(ACTIONS), d = Math.floor(rnd() * DOCS), user = skew(users), via = skew(VIAS)
  const doc = targetType === 'document'
  const instance = category === 'security' && i % 5 === 0
  return { ...audT, id: id('aud_bulk', i), ts: at(i, ACTIVITY, 60_000), project_id: instance ? null : pid, organization_id: instance ? null : org, dataset: doc ? 'production' : null,
    actor_kind: via === 'mcp' ? 'agent' : via === 'api' ? 'token' : via === 'system' ? 'system' : 'user',
    // TES-716: an agent acts with a person's credential (pat_…) for that person (behalf_user_id), as since 0.121.
    actor_id: via === 'system' ? null : via === 'mcp' ? `pat_bulk${users.indexOf(user) % 40}` : user, actor_label: via === 'system' ? null : via === 'mcp' ? `Agent ${users.indexOf(user) % 40}` : `bulk-${users.indexOf(user)}@example.com`, behalf_user_id: via === 'mcp' ? user : null,
    action, target_type: targetType, target_id: doc ? docId(d) : `${targetType}_${i % 500}`, ip: i % 3 ? `10.0.${i % 250}.${i % 199}` : null, user_agent: i % 3 ? 'Mozilla/5.0 (bench)' : null,
    details: i % 4 === 0 ? `{"documents":[{"id":"${docId(d)}","action":"edited"}]}` : null, category, via, client: via === 'mcp' ? pick(['claude-code/2.1', 'cursor/1.4', 'codex/0.9']) : null,
    request_id: `req-${(i >> 1).toString(36)}`, outcome: action.endsWith('failed') ? 'failed' : action === 'request.denied' ? 'denied' : 'success', target_label: doc ? `Document ${d}` : null,
    doc_type: doc ? typeOf(d) : null, revision: doc ? revOf(d, 0) : null, summary: `${action} ${doc ? `“Document ${d}”` : targetType}`, changes: action === 'document.edited' ? '["title","body"]' : null, count: 1 + (i % 9 === 0 ? 3 : 0), first_ts: null, as_user_id: i % 5000 === 0 ? demoUsers[0].id : null }
})

// One event in a hundred covers several documents (a release, a bulk action, an MCP call): no single target, the
// documents are listed in `details`. The per-document activity of the editor has to find these too.
const BULK = Math.max(1, Math.round(ACTIVITY / 100))
insertMany('audit_log', BULK, (i) => {
  const d = Math.floor(rnd() * (DOCS - 3))
  return { ...audT, id: id('aud_many', i), ts: at(i, BULK, 60_000), project_id: pid, organization_id: org, dataset: 'production', actor_kind: 'user', actor_id: skew(users), actor_label: 'bulk@example.com',
    action: 'document.published', target_type: 'documents', target_id: null, ip: null, user_agent: null,
    details: JSON.stringify({ documents: [0, 1, 2].map((k) => ({ id: docId(d + k), type: typeOf(d + k), action: 'published' })) }), category: 'content', via: 'studio', client: null,
    request_id: `req-many-${i.toString(36)}`, outcome: 'success', target_label: '3 documents', doc_type: null, revision: null, summary: 'Published 3 documents', changes: null, count: 1, first_ts: null, as_user_id: null }
})

// ---------------------------------------------------------------- trash, routes, redirects
const TRASH = Math.max(1, Math.round(DOCS / 10))
insertMany('trash', TRASH, (i) => {
  const t = typeOf(i), row = docTemplates.get(t)![0], when = at(i, TRASH)
  return { dataset_id: dsId, document_id: id('gone-', i), type: t, title: `Deleted document ${i}`, published: stamp(row, i, id('gone-', i), when, revOf(i, 0)), draft: null, transaction_id: revOf(i, 0), deleted_by: skew(users), agent: null, deleted_at: when, children: null }
})
const routeT = template('route_paths')
insertMany('route_paths', DOCS, (i) => (typeOf(i) === 'post' || typeOf(i) === 'page' ? { ...routeT, path: `/bulk/${typeOf(i)}/${i}`, doc_id: docId(i), group_id: docId(i), type: typeOf(i), kind: 'current', updated_at: at(i, DOCS) } : null))
const redT = one('SELECT * FROM redirects LIMIT 1')
if (redT) insertMany('redirects', N(20_000), (i) => ({ ...redT, id: id('red_bulk', i), source: `/old/${i}`, destination: `/bulk/post/${i}`, position: i, doc_id: null, created_at: at(i, 20_000), updated_at: at(i, 20_000) }))

// ---------------------------------------------------------------- webhooks and their deliveries
const hookSecret = 'bench-secret'
insertMany('webhooks', 5, (i) => ({ id: id('whk_bulk', i), project_id: pid, dataset_id: dsId, name: `Bulk hook ${i}`, url: 'https://hooks.invalid/separe', events: '["create","update","delete"]', filter: null, projection: null, headers: '{}',
  secret: hookSecret, enabled: i === 4 ? 0 : 1, consecutive_failures: 0, created_at: at(i, 5), updated_at: at(i, 5), include_private: 0, secret_hint: 'cret' }))
const DELIVERIES = N(300_000)
insertMany('webhook_deliveries', DELIVERIES, (i) => {
  const pending = i > DELIVERIES - 200, when = at(i, DELIVERIES), d = Math.floor(rnd() * DOCS)
  return { id: id('whd_bulk', i), webhook_id: id('whk_bulk', i % 5), transaction_id: revOf(d, 0), document_id: docId(d), operation: pick(['create', 'update', 'update', 'delete']), body: `{"_id":"${docId(d)}","_type":"post"}`,
    status: pending ? 'pending' : i % 50 === 0 ? 'failed' : 'succeeded', attempts: pending ? 0 : 1, next_attempt_at: pending ? when : null, last_status: pending ? null : i % 50 === 0 ? 500 : 200, last_error: null, last_response: null, created_at: when, completed_at: pending ? null : when }
})

// ---------------------------------------------------------------- releases, schedules
const relT = template('releases')
const RELEASES = N(300)
insertMany('releases', RELEASES, (i) => ({ ...relT, dataset_id: dsId, id: id('rel_bulk', i), project_id: pid, title: `Bulk release ${i}`, state: i > RELEASES - 20 ? (i % 2 ? 'scheduled' : 'active') : 'published',
  publish_at: i > RELEASES - 20 && i % 2 ? new Date(END + i * 3_600_000).toISOString() : null, published_at: i > RELEASES - 20 ? null : at(i, RELEASES), created_at: at(i, RELEASES), updated_at: at(i, RELEASES), transaction_id: null, archived_at: null, error: null, reverts: null }))
const rdT = template('release_documents')
insertMany('release_documents', RELEASES * 100, (n) => ({ ...rdT, dataset_id: dsId, release_id: id('rel_bulk', Math.floor(n / 100)), document_id: docId((n * 7919) % DOCS), created_at: at(n, RELEASES * 100), updated_at: at(n, RELEASES * 100) }))
const schT = template('document_schedules')
insertMany('document_schedules', N(5000), (i) => ({ ...schT, id: id('sch_bulk', i), dataset_id: dsId, project_id: pid, document_id: docId((i * 31) % DOCS), state: i > N(5000) - 50 ? 'scheduled' : 'done',
  run_at: i > N(5000) - 50 ? new Date(END + i * 60_000).toISOString() : at(i, 5000), created_at: at(i, 5000), updated_at: at(i, 5000), transaction_id: null, error: null }))

// ---------------------------------------------------------------- email, automation runs, AI calls
const emlT = template('email_messages')
const EMAILS = N(100_000)
insertMany('email_messages', EMAILS, (i) => ({ ...emlT, id: id('eml_bulk', i), idempotency_key: `bulk:${i}`, status: i > EMAILS - 100 ? 'queued' : i % 40 === 0 ? 'failed' : 'sent', next_attempt_at: i > EMAILS - 100 ? at(i, EMAILS) : null,
  provider_message_id: `bulk-${i}`, subject: `Bulk message ${i}`, created_at: at(i, EMAILS), updated_at: at(i, EMAILS), sent_at: i > EMAILS - 100 ? null : at(i, EMAILS) }))
const runT = template('automation_runs')
const RUNS = N(100_000)
insertMany('automation_runs', RUNS, (i) => ({ ...runT, id: id('run_bulk', i), status: i > RUNS - 30 ? 'queued' : i % 25 === 0 ? 'failed' : 'succeeded', document_id: docId((i * 13) % DOCS), waiting: null, due_at: i > RUNS - 30 ? at(i, RUNS) : null,
  dedupe_key: null, lease_holder: null, lease_until: null, started_at: at(i, RUNS), finished_at: i > RUNS - 30 ? null : at(i, RUNS), updated_at: at(i, RUNS) }))
const AI = N(200_000)
insertMany('ai_calls', AI, (i) => ({ id: id('aic_bulk', i), ts: Date.parse(at(i, AI)), project_id: pid, organization_id: org, dataset: 'production', principal_kind: 'user', principal_id: skew(users), principal_label: 'bulk@example.com', user_id: skew(users),
  feature: skew(['assist.text', 'assistant.chat', 'translate', 'seo.insights', 'alt-text']), plugin: null, conversation_id: i % 3 === 0 ? id('aiv_bulk', i % 5000) : null, message_id: null, automation_run_id: null, provider: 'anthropic', connection_id: null,
  model_requested: 'claude-sonnet', model_answered: 'claude-sonnet', fallback: 0, tokens_in: 800 + (i % 900), tokens_out: 200 + (i % 300), tokens_cached: 0, cost_usd: 0.004, latency_ms: 900 + (i % 2000), status: i % 60 === 0 ? 'error' : 'ok', error_code: null, error_message: null,
  request_id: `req-${i.toString(36)}`, details: null }))

// ---------------------------------------------------------------- views and saved filters (both in saved_views)
const viewT = template('saved_views', "WHERE kind = 'documents'")
insertMany('saved_views', N(2000), (i) => ({ ...viewT, id: id('view_bulk', i), type: typeOf(i), name: `Bulk view ${i}`, position: i, owner: i % 2 ? `user:${skew(users)}` : null, created_at: at(i, 2000), updated_at: at(i, 2000) }))
// Every 40th filter (50, the most one person may keep per log) belongs to the demo admin, whom bench/explain.ts signs in as.
const adminId = (one('SELECT id FROM users WHERE email = ?', seeded.admin?.email ?? '')?.id as string | undefined) ?? demoUsers[0].id
insertMany('saved_views', N(2000), (i) => ({ kind: 'activity', scope: `project:${pid}`, id: id('flt_bulk', i), dataset_id: null, owner: `user:${i % 40 === 0 ? adminId : id('usr_bulk', i % USERS)}`, type: null, layout: null, name: `Filter ${i}`,
  config: JSON.stringify({ category: 'content', via: 'mcp' }), position: 0, created_by: null, created_at: at(i, 2000), updated_by: null, updated_at: at(i, 2000) }))

// Fresh statistics, and on Postgres the visibility map too (index-only scans need it; autovacuum would get there later).
db.flush?.()
if (postgres) { const w = (db as unknown as { worker: { call(m: string, a: unknown[]): unknown } }).worker; w.call('exec', ['SET statement_timeout = 0']); w.call('exec', ['VACUUM ANALYZE']) }
else db.exec('ANALYZE')
db.flush?.()
const total = (t: string) => Number(one(`SELECT COUNT(*) AS n FROM ${t}`)!.n)
console.log(`done in ${Math.round((performance.now() - t0) / 1000)} s: ${total('documents')} documents, ${total('revisions')} revisions, ${total('audit_log')} activity events, project ${pid}, dataset ${dsId}`)
console.log(`admin login: ${seeded.admin?.email} / ${seeded.admin?.password}`)
db.close()
process.exit(0)
