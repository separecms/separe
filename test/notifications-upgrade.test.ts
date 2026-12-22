// TES-889: migrations 113 to 115, run as the migration runner runs them on data as release 0.213 stored it, on both
// engines. An upgrade loses nothing (channels, rules, digests, connections, history) and starts nothing: what belonged
// to a module that was off where the joined module is on now is paused, with the reason the Studio shows.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { closeEngines, engines, migrationSql } from './engines.ts'

after(closeEngines)
type Db = { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): any[]; get(...a: unknown[]): any }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
const NOW = '2026-12-01T08:00:00.000Z'
const j = JSON.stringify

for (const e of engines()) {
  /** A database of release 0.213 with these switches: a project with a channel of each kind of then, a rule, a digest with every kind of target, and a chat connection. */
  const upgraded = (o: { instance: object | null; org?: object; project?: object; pauses?: Record<string, unknown>; empty?: boolean }) => {
    const db = e.open() as unknown as Db
    db.exec('DELETE FROM projects'); db.exec('DELETE FROM organizations')
    const run = (sql: string, ...a: unknown[]) => db.prepare(sql).run(...a)
    // The channel table as 0.213 had it.
    const text = migrationSql(e.name, '114_channel_kinds.sql')
    assert.match(text, /google_chat/)
    if (e.name === 'postgres') { db.exec('ALTER TABLE notification_channels DROP CONSTRAINT notification_channels_kind_check'); db.exec("ALTER TABLE notification_channels ADD CONSTRAINT notification_channels_kind_check CHECK (kind IN ('webhook','email','sms','chat'))") }
    else {
      db.exec('PRAGMA foreign_keys = OFF')
      const was = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'notification_channels'").get().sql as string
      db.exec('DROP TABLE notification_channels')
      db.exec(was.replace(/CHECK \(kind IN \([^)]*\)\)/, "CHECK (kind IN ('webhook','email','sms','chat'))"))
    }
    run('INSERT INTO organizations (id, name, slug, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'org_1', 'Org', 'org', j(o.org ? { modules: o.org } : {}), NOW, NOW)
    for (const [id, modules] of [['p1', o.project], ['p2', undefined]] as const) run('INSERT INTO projects (id, name, organization_id, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, id, 'org_1', j(modules ? { modules, keep: 1 } : { keep: 1 }), NOW, NOW)
    run("DELETE FROM meta WHERE key = 'instance.modules' OR key LIKE 'digests:paused:%'")
    if (o.instance) run('INSERT INTO meta (key, value) VALUES (?, ?)', 'instance.modules', j(o.instance))
    for (const [k, v] of Object.entries(o.pauses ?? {})) run('INSERT INTO meta (key, value) VALUES (?, ?)', k, j(v))
    if (!o.empty) {
      const channel = (id: string, kind: string, config: object, more: { url?: string; paused?: string } = {}) => run('INSERT INTO notification_channels (id, project_id, name, kind, config, secrets, paused_at, paused_reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, 'p1', id, kind, j(config), j(more.url ? { url: { value: more.url } } : {}), more.paused ? NOW : null, more.paused ?? null, NOW, NOW)
      channel('nch_json', 'webhook', { format: 'json' }, { url: 'sealed-1' })
      channel('nch_slack', 'webhook', { format: 'slack' }, { url: 'sealed-2' })
      channel('nch_gchat', 'webhook', { format: 'google_chat', threads: false }, { url: 'sealed-3' })
      channel('nch_mail', 'email', { addresses: ['a@example.org'] })
      channel('nch_app', 'chat', { connectionId: 'chc_1', space: 'spaces/A' }, { paused: 'Stopped after 10 failures' })
      run('INSERT INTO chat_connections (id, project_id, platform, name, config, secrets, dataset, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', 'chc_1', 'p1', 'google_chat', 'Team chat', '{}', '{}', 'production', NOW, NOW)
      const targets = [{ channel: 'nch_mail' }, { chat: 'chc_1', space: 'spaces/B' }, { channel: 'nch_json' }]
      run('INSERT INTO digests (id, project_id, name, definition, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)', 'dig_1', 'p1', 'Weekly', j({ name: 'Weekly', targets, audienceRole: 'viewer' }), NOW, NOW)
      run('INSERT INTO digests (id, project_id, name, definition, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)', 'dig_2', 'p1', 'People only', j({ name: 'People only', targets: [] }), NOW, NOW)
      run('INSERT INTO digest_runs (id, digest_id, kind, cutoff, started_at) VALUES (?, ?, ?, ?, ?)', 'run_1', 'dig_1', 'scheduled', NOW, NOW)
      run('INSERT INTO digest_deliveries (id, run_id, digest_id, user_id, target, status, period_from, period_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', 'dd_1', 'run_1', 'dig_1', 'chat:chc_1:spaces/B', 'chat:chc_1:spaces/B', 'sent', NOW, NOW, NOW)
    }
    for (const f of ['113_one_notifications_module.sql', '114_channel_kinds.sql', '115_digest_channels.sql']) {
      const sql = migrationSql(e.name, f)
      if (e.name === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
    }
    const meta = db.prepare("SELECT key, value FROM meta WHERE key = 'instance.modules' OR key LIKE '%:paused:%' ORDER BY key").all()
    const settings = (table: string, id: string) => JSON.parse(db.prepare(`SELECT settings FROM ${table} WHERE id = ?`).get(id).settings)
    const pauses = Object.fromEntries(meta.filter((r) => r.key !== 'instance.modules').map((r) => [r.key.replace('notifications:paused:', ''), JSON.parse(r.value)]))
    return {
      db, pauses, instance: JSON.parse(meta.find((r) => r.key === 'instance.modules')?.value ?? 'null'), held: Object.keys(pauses).filter((k) => pauses[k].reason === 'upgrade').sort(),
      org: settings('organizations', 'org_1').modules, project: settings('projects', 'p1'), other: settings('projects', 'p2'),
      channels: Object.fromEntries(db.prepare('SELECT * FROM notification_channels').all().map((r) => [r.id, { ...r, config: JSON.parse(r.config), secrets: JSON.parse(r.secrets) }])) as Record<string, any>,
    }
  }
  const t = (name: string, fn: () => void) => test(`${e.name}: ${name}`, { skip: e.skip }, fn)

  t('all three were on: on, nothing is paused, every channel keeps its place, secret and state', () => {
    const r = upgraded({ instance: { notifications: true, digests: true, chat: true, ai: true } })
    assert.deepEqual([r.instance, r.held], [{ ai: true, notifications: true }, []])
    assert.deepEqual(r.project, { keep: 1 })
    assert.deepEqual(['nch_json', 'nch_slack', 'nch_gchat', 'nch_mail', 'nch_app'].map((id) => [r.channels[id].kind, r.channels[id].config]), [
      ['webhook', {}], ['slack', {}], ['google_chat', { threads: false }], ['email', { addresses: ['a@example.org'] }], ['google_chat', { connectionId: 'chc_1', space: 'spaces/A' }]])
    assert.deepEqual([r.channels.nch_json.secrets.url.value, r.channels.nch_slack.secrets.url.value, r.channels.nch_gchat.secrets.url.value], ['sealed-1', 'sealed-2', 'sealed-3'])
    assert.deepEqual(['nch_json', 'nch_slack', 'nch_gchat', 'nch_mail'].map((id) => r.channels[id].paused_at), [null, null, null, null])
    assert.equal(r.channels.nch_app.paused_reason, 'Stopped after 10 failures')
    // The digest's chat space is a channel now, in the same place of the list, and its history follows it.
    const made = Object.values(r.channels).find((c) => c.config.space === 'spaces/B')!
    assert.match(made.id, /^nch_[0-9a-z]{20}$/)
    assert.deepEqual([made.kind, made.name, made.project_id, made.enabled, made.paused_at, made.config], ['google_chat', 'Team chat spaces/B', 'p1', 1, null, { threads: true, connectionId: 'chc_1', space: 'spaces/B' }])
    const digest = (id: string) => JSON.parse(r.db.prepare('SELECT definition FROM digests WHERE id = ?').get(id).definition)
    assert.deepEqual(digest('dig_1'), { name: 'Weekly', targets: [{ channel: 'nch_mail' }, { channel: made.id }, { channel: 'nch_json' }], audienceRole: 'viewer' })
    assert.deepEqual(digest('dig_2'), { name: 'People only', targets: [] })
    assert.deepEqual({ ...r.db.prepare('SELECT user_id, target, status FROM digest_deliveries').get() }, { user_id: `channel:${made.id}`, target: `channel:${made.id}`, status: 'sent' })
  })

  t('only notifications was on: rules go on, digests and the chat app are paused on the server', () => {
    const r = upgraded({ instance: { notifications: true, digests: false } })
    assert.deepEqual([r.instance, r.held], [{ notifications: true }, ['chat:instance', 'digests:instance']])
    assert.deepEqual({ ...r.pauses['digests:instance'], at: '' }, { until: null, by: null, at: '', reason: 'upgrade' })
    assert.match(r.pauses['digests:instance'].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    assert.equal(r.channels.nch_mail.paused_at, null)
  })

  t('only digests was on: rules are paused, and so are the channels its digests named without effect', () => {
    const r = upgraded({ instance: { digests: true } })
    assert.deepEqual([r.instance, r.held], [{ notifications: true }, ['chat:instance', 'rules:instance']])
    assert.deepEqual(['nch_mail', 'nch_json'].map((id) => /^Paused by an upgrade/.test(r.channels[id].paused_reason)), [true, true])
    assert.equal(r.channels.nch_slack.paused_at, null, 'no digest names it, and the rules are paused')
    assert.equal(r.channels.nch_app.paused_reason, 'Stopped after 10 failures', 'its own reason stays')
  })

  t('only chat was on; and all three off', () => {
    assert.deepEqual(upgraded({ instance: { chat: true, ai: true } }).held, ['digests:instance', 'rules:instance'])
    const off = upgraded({ instance: { notifications: false, ai: true } })
    assert.deepEqual([off.instance, off.held], [{ ai: true }, []], 'the module stays off, so nothing needs a pause')
    assert.deepEqual([upgraded({ instance: null }).instance, upgraded({ instance: null }).held], [null, []])
  })

  t('an organization or a project that had turned one off: paused there only', () => {
    const r = upgraded({ instance: { notifications: true, digests: true, chat: true }, org: { digests: false, notes: false }, project: { notifications: false } })
    assert.deepEqual([r.org, r.project, r.held], [{ notes: false }, { keep: 1 }, ['digests:organization:org_1', 'rules:project:p1']])
    assert.deepEqual(r.other, { keep: 1 })
  })

  t('a project that had turned off all that was on: the module is off there', () => {
    const r = upgraded({ instance: { notifications: true, digests: true }, project: { notifications: false, digests: false } })
    assert.deepEqual([r.project.modules, r.held], [{ notifications: false }, ['chat:instance']])
    assert.equal(r.other.modules, undefined)
  })

  t('nothing set up: the switches join and no pause is stored; a pause of the digests keeps its end and its person', () => {
    const until = '2099-01-01T00:00:00.000Z'
    const r = upgraded({ instance: { digests: true }, empty: true, pauses: { 'digests:paused:instance': { until: null, by: 'usr_1', at: NOW }, 'digests:paused:project:p1': { until, by: null, at: NOW } } })
    assert.deepEqual([r.instance, r.held], [{ notifications: true }, []])
    assert.deepEqual(r.pauses, { 'digests:instance': { until: null, by: 'usr_1', at: NOW }, 'digests:project:p1': { until, by: null, at: NOW } })
  })
}
