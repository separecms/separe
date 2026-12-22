// TES-892: 118_ai_tags_in_core, run as the migration runner runs it, on what a server of the released version stored for
// the plugin ai-assets: options, suggestions, waiting jobs, agents and policies. Tagging stays on only where it ran.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, migrationSql } from './engines.ts'
import { aiTagSettings, normalizeMediaSettings } from '../src/media/settings.ts'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const h = await securityHarness({})
const { app, pid } = h
after(() => h.cleanup())
const db = app.admin.db as unknown as { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): Any; all(...a: unknown[]): Any[] }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
function migrate() {
  db.exec('DROP TABLE asset_ai_tags')
  const sql = migrationSql(ENGINE, '118_ai_tags_in_core.sql')
  if (ENGINE === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
}
const oid = app.admin.project(pid)!.organizationId!
const now = new Date().toISOString()
const settingsOf = () => JSON.parse(db.prepare('SELECT settings FROM projects WHERE id = ?').get(pid).settings)
const put = (table: string, key: string, value: unknown) => { db.prepare(`DELETE FROM ${table} WHERE key = ?`).run(key); if (value !== undefined) db.prepare(`INSERT INTO ${table} (key, value) VALUES (?, ?)`).run(key, JSON.stringify(value)) }
const kv = (key: string, value: unknown) => db.prepare('INSERT INTO plugin_kv (plugin, project_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?)').run('ai-assets', pid, key, JSON.stringify(value), now)
const base = settingsOf()

interface Case { entry: Any; media?: Any; installed?: boolean; server?: boolean; org?: boolean; usedDaysAgo?: number }
function moved(c: Case) {
  db.prepare("DELETE FROM plugin_kv WHERE plugin = 'ai-assets'").run()
  db.prepare('UPDATE projects SET settings = ? WHERE id = ?').run(JSON.stringify({ ...base, ...(c.media ? { media: c.media } : {}), plugins: { 'ai-assets': c.entry, other: { enabled: true } } }), pid)
  put('meta', 'instance.plugins', c.server === undefined ? undefined : { 'ai-assets': c.server })
  put('meta', 'instance.plugin-settings', c.installed === undefined ? undefined : { 'ai-assets': { installed: c.installed } })
  db.prepare('UPDATE organizations SET settings = ? WHERE id = ?').run(JSON.stringify(c.org === undefined ? {} : { plugins: { 'ai-assets': c.org } }), oid)
  if (c.usedDaysAgo !== undefined) kv(`usage:${new Date(Date.now() - c.usedDaysAgo * 86_400_000).toISOString().slice(0, 10)}`, { images: 1, autoTags: 3 })
  migrate()
  return settingsOf()
}

test('tagging on upload stays on where it ran, and never starts where it did not', () => {
  const on = { enabled: true, options: { uploadTags: 'apply', maxTags: 5, maxAutoTagsPerDay: 0, perLocaleAltText: false, maxImagesPerDay: 9 } }
  const mode = (c: Case) => aiTagSettings(moved(c).media).onUpload
  assert.equal(mode({ entry: on, installed: true }), 'apply')
  assert.equal(mode({ entry: { ...on, options: { uploadTags: 'suggest' } }, installed: true, server: true, org: true }), 'suggest')
  assert.equal(mode({ entry: on, usedDaysAgo: 3 }), 'apply', 'a plugin of the config file that tagged an upload')
  assert.equal(mode({ entry: { options: on.options }, usedDaysAgo: 3 }), 'apply', 'on through the config file')
  for (const [why, c] of Object.entries({
    'off in the project': { entry: { ...on, enabled: false }, installed: true, usedDaysAgo: 3 },
    'never switched on': { entry: { options: on.options }, installed: true },
    'not installed': { entry: on },
    'uninstalled': { entry: on, installed: false },
    'used long ago, not installed': { entry: on, usedDaysAgo: 30 },
    'off on the server': { entry: on, installed: true, server: false },
    'off in the organization': { entry: on, installed: true, org: false },
    'the option was off': { entry: { enabled: true, options: { uploadTags: 'off' } }, installed: true, usedDaysAgo: 1 },
  } satisfies Record<string, Case>)) assert.equal(mode(c), 'off', why)
})

test('the limits move, valid for the setting; the plugin keeps its own options; other media settings stay', () => {
  const s = moved({ entry: { enabled: true, options: { uploadTags: 'apply', maxTags: 5, maxAutoTagsPerDay: 0, perLocaleAltText: false, maxImagesPerDay: 9 } }, media: { altText: 'required' }, installed: true })
  assert.deepEqual(s.media, { altText: 'required', aiTags: { onUpload: 'apply', max: 5, perDay: 0 } })
  assert.deepEqual(normalizeMediaSettings(s.media), s.media)
  assert.deepEqual(s.plugins, { 'ai-assets': { enabled: true, options: { maxImagesPerDay: 9 } }, other: { enabled: true } })
  assert.deepEqual(moved({ entry: { enabled: false, options: { maxTags: 99, maxAutoTagsPerDay: 50 } } }).media, { aiTags: { perDay: 50 } })
  assert.equal(moved({ entry: { enabled: true } }).media?.aiTags, undefined)
})

test('waiting suggestions and waiting tag jobs move with the image; other data of the plugin stays', () => {
  moved({ entry: { enabled: true } })
  kv('tags:production:image-aa-1x1-png', { tags: ['sea', 'boat'], model: 'm1', at: now })
  kv('tags:gone:image-bb-1x1-png', { tags: ['lost'], at: now })
  kv(`usage:${now.slice(0, 10)}`, { images: 2 })
  const cols = 'id, plugin, project_id, name, dataset, payload, run_as, status, attempts, max_attempts, backoff_ms, next_attempt_at, created_at, updated_at'
  const job = (id: string, name: string, status: string, asset: string) => db.prepare(`INSERT INTO plugin_jobs (${cols}) VALUES (?, 'ai-assets', ?, ?, 'production', ?, ?, ?, 1, 3, '[]', ?, ?, ?)`).run(id, pid, name, JSON.stringify({ assetId: asset }), JSON.stringify({ kind: 'user', id: 'u1' }), status, now, now, now)
  job('j1', 'tags', 'pending', 'image-cc-1x1-png')
  job('j2', 'tags', 'pending', 'image-aa-1x1-png')
  job('j3', 'tags', 'done', 'image-dd-1x1-png')
  migrate()
  const rows = db.prepare('SELECT asset_id, status, tags, model, run_as, attempts FROM asset_ai_tags WHERE project_id = ? ORDER BY asset_id').all(pid).map((r) => ({ ...r, tags: JSON.parse(r.tags) }))
  assert.deepEqual(rows, [
    { asset_id: 'image-aa-1x1-png', status: 'done', tags: ['sea', 'boat'], model: 'm1', run_as: null, attempts: 0 },
    { asset_id: 'image-cc-1x1-png', status: 'waiting', tags: [], model: null, run_as: JSON.stringify({ kind: 'user', id: 'u1' }), attempts: 1 },
  ])
  assert.deepEqual(db.prepare("SELECT key FROM plugin_kv WHERE plugin = 'ai-assets'").all().map((r) => r.key), [`usage:${now.slice(0, 10)}`])
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM plugin_jobs WHERE plugin = 'ai-assets'").get().n, 0)
})

test('the removed tools leave the policies and the agents; everything else stays', () => {
  const t = app.admin.createToken({ projectId: pid, label: 'p', permissions: ['content:read'] }).token
  const only = app.admin.createToken({ projectId: pid, label: 'q', permissions: ['content:read'] }).token
  const policy = (id: string, names: string[]) => db.prepare('UPDATE api_tokens SET agent_policy = ? WHERE id = ?').run(JSON.stringify({ requireApproval: names }), id)
  policy(t.id, ['ai_assets_describe_image', 'publish_documents', 'ai_assets_generate_image']); policy(only.id, ['ai_assets_suggest_tags'])
  db.prepare("INSERT INTO ai_agents (id, project_id, slug, name, kind, tools, require_approval, trust, created_at, updated_at) VALUES ('a1', ?, 'a1', 'A1', 'custom', ?, ?, ?, ?, ?)").run(pid,
    JSON.stringify({ allow: ['ai_assets_suggest_hotspot', 'ai_assets_status'], deny: ['ai_assets_suggest_tags'] }), JSON.stringify(['ai_assets_describe_image', 'delete_assets']),
    JSON.stringify({ ai_assets_suggest_tags: { level: 'auto' } }), now, now)
  migrate()
  const p = (id: string) => db.prepare('SELECT agent_policy FROM api_tokens WHERE id = ?').get(id).agent_policy
  assert.deepEqual(JSON.parse(p(t.id)), { requireApproval: ['publish_documents', 'ai_assets_generate_image'] })
  assert.equal(p(only.id), null)
  const a = db.prepare('SELECT tools, require_approval, trust FROM ai_agents WHERE id = ?').get('a1')
  assert.deepEqual([JSON.parse(a.tools), JSON.parse(a.require_approval), a.trust], [{ allow: ['ai_assets_status'], deny: [] }, ['delete_assets'], null])
})
