// TES-955: migration 133, run as the migration runner runs it on Google Chat links as release 0.213 stored them (one
// link for the whole server), on both engines. A link stays with the connection it was made through; one without that
// connection goes, and no link reaches a connection it was not made through.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { closeEngines, engines, migrationSql } from './engines.ts'

after(closeEngines)
type Db = { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): any[] }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
const NOW = '2026-12-01T08:00:00.000Z'

for (const e of engines()) {
  /** The links [id, user, platform, workspace, account, connection] and threads [connection, user] after the migration. */
  const migrated = (connections: [string, string][], links: [string, string, string, string, string, string | null][], threads: [string, string][] = []) => {
    const db = e.open() as unknown as Db
    const run = (sql: string, ...a: unknown[]) => db.prepare(sql).run(...a)
    run('INSERT INTO organizations (id, name, slug, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'org_1', 'Org', 'org', '{}', NOW, NOW)
    run('INSERT INTO projects (id, name, organization_id, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'p1', 'p1', 'org_1', '{}', NOW, NOW)
    for (const u of ['ann', 'ben', 'cid']) run('INSERT INTO users (id, email, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', u, `${u}@example.org`, u, NOW, NOW)
    for (const [id, platform] of connections) run('INSERT INTO chat_connections (id, project_id, platform, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, 'p1', platform, id, NOW, NOW)
    for (const [id, user, platform, workspace, account, connection] of links) run('INSERT INTO chat_links (id, user_id, platform, workspace, platform_user_id, connection_id, linked_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, user, platform, workspace, account, connection, NOW)
    for (const [connection, user] of threads) run('INSERT INTO chat_threads (connection_id, thread_id, user_id, direct, updated_at) VALUES (?, ?, ?, 1, ?)', connection, `spaces/${user}`, user, NOW)
    const sql = migrationSql(e.name, '133_google_chat_links.sql')
    if (e.name === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
    return {
      links: db.prepare('SELECT id, workspace, connection_id FROM chat_links ORDER BY id').all().map((r) => [r.id, r.workspace, r.connection_id]),
      threads: db.prepare('SELECT connection_id, user_id FROM chat_threads ORDER BY connection_id, user_id').all().map((r) => [r.connection_id, r.user_id]),
    }
  }
  const t = (name: string, fn: () => void) => test(`${e.name}: ${name}`, { skip: e.skip }, fn)

  t('a link holds for the connection it was made through; without one it goes; Slack and Teams stay as they are', () => {
    const r = migrated([['chc_a', 'google_chat'], ['chc_b', 'google_chat'], ['chc_s', 'slack']], [
      ['l1', 'ann', 'google_chat', '', 'users/1', 'chc_a'],
      ['l2', 'ben', 'google_chat', '', 'users/2', null],
      ['l3', 'cid', 'google_chat', '', 'users/3', 'chc_gone'],
      ['l4', 'ann', 'google_chat', '', 'users/4', 'chc_b'],
      ['l5', 'ben', 'slack', 'T1/chc_s', 'U1', 'chc_s'],
    ], [['chc_a', 'ann'], ['chc_a', 'ben'], ['chc_b', 'ann'], ['chc_b', 'cid'], ['chc_s', 'ben']])
    assert.deepEqual(r.links, [['l1', '/chc_a', 'chc_a'], ['l4', '/chc_b', 'chc_b'], ['l5', 'T1/chc_s', 'chc_s']])
    assert.deepEqual(r.threads, [['chc_a', 'ann'], ['chc_b', 'ann'], ['chc_s', 'ben']], 'a thread with an app the person is not linked to goes too')
  })

  t('the only connection left does not inherit the links of a deleted one', () => {
    const r = migrated([['chc_a', 'google_chat']], [
      ['l1', 'ann', 'google_chat', '', 'users/1', 'chc_a'],
      ['l2', 'ben', 'google_chat', '', 'users/2', null],
      ['l3', 'cid', 'google_chat', '', 'users/3', 'chc_gone'],
    ])
    assert.deepEqual(r.links, [['l1', '/chc_a', 'chc_a']])
  })

  t('nothing linked, nothing to do', () => assert.deepEqual(migrated([], []), { links: [], threads: [] }))
}
