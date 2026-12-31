// TES-925: a project in the trash keeps its rows in every table, so SQL that reads or changes the rows of several
// projects has to leave them out (src/store/live-projects.ts). Code that asks for one project needs nothing: the store
// does not know a project in the trash. This test reads the SQL in src/ and fails on a statement that
//
//   - names the `projects` table (FROM, JOIN, UPDATE) without its deleted_at, or
//   - reads or changes rows of a table that belongs to projects without saying whose (no project, dataset, row id or
//     other key in its conditions) and without notInTrash() / parentNotInTrash().
//
// A new hit is usually a job or a list that would still work for a deleted project: add the condition. When the
// statement is meant to include the trash, add it to MEANT with the reason.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { openDatabase } from '../src/store/sqlite/db.ts'

const root = join(import.meta.dirname, '..')

/** Left out: the activity log and its archives outlive their project by design; presence lives for seconds. */
const APART = new Set(['audit_log', 'activity_archives', 'presence'])

/** Tables whose rows belong to a project: directly, through a dataset, or through a row of such a table. */
function projectTables(): Set<string> {
  const db = openDatabase(':memory:')
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
  const out = new Set<string>()
  const parents = new Map<string, string[]>()
  for (const t of names) {
    const cols = (db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name)
    if (cols.includes('project_id') || cols.includes('dataset_id')) out.add(t)
    parents.set(t, (db.prepare(`PRAGMA foreign_key_list("${t}")`).all() as { table: string }[]).map((f) => f.table))
  }
  for (let more = true; more;) {
    more = false
    for (const t of names) if (!out.has(t) && parents.get(t)!.some((p) => out.has(p))) { out.add(t); more = true }
  }
  db.close()
  for (const t of APART) out.delete(t)
  return out
}

interface Hit { file: string; line: number; sql: string }

function hits(): Hit[] {
  const tables = projectTables()
  const out: Hit[] = []
  const files = (readdirSync(join(root, 'src'), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => join(root, 'src', f))
  for (const file of files.sort()) {
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g)) {
      const sql = m[0].slice(1, -1).replace(/\s+/g, ' ').trim()
      if (!/^(SELECT|UPDATE|DELETE FROM|WITH) /.test(sql)) continue
      if (/deleted_at|otInTrash\(|\$\{(LIVE|DUE_RUN)\}/.test(sql)) continue
      const named = [...sql.matchAll(/\b(?:FROM|JOIN|UPDATE) ([a-z_0-9]+)/g)].map((x) => x[1])
      if (named.includes('projects')) { if (/\b(FROM|UPDATE) projects\b.*WHERE (p\.)?id ?= ?\?/.test(sql)) continue } else {
        if (!named.some((t) => tables.has(t))) continue
        // The condition is built elsewhere (a list with filters): the caller decides what it reads.
        if (/\$\{(?!inSets|[A-Z_]+\})/.test(sql)) continue
        if (/project_id IS NULL|kind = 'server'/.test(sql)) continue // the instance's or an organization's own rows
        // A person's rows go in every project when they delete their account, and a credential past its expiry is dead anyway.
        if (/^(DELETE FROM|UPDATE) .*WHERE (user_id|owner|uploaded_by) = \?/.test(sql) || /^DELETE FROM \w+ WHERE expires_at <=? \?$/.test(sql)) continue
        // Whose rows: a project, a dataset, the row itself or another row it hangs on. A person's rows (user_id, …) are
        // in every project, so they do not count.
        if (/\b(?!(?:user_id|organization_id|created_by|client_id|uploaded_by) )([a-z_]*_id|id|\w*hash|\w*key|run_id|replay_of|batch|scope|dataset) ?(=|IN) ?(\?|\(|\$\{)/i.test(sql)) continue
      }
      out.push({ file: relative(root, file), line: src.slice(0, m.index).split('\n').length, sql })
    }
  }
  return out
}

/** Statements that are right to see a project in the trash: the file, the start of the SQL, and why. */
const MEANT: [file: string, starts: string, why: string][] = [
  // TES-925: the snapshots of projects that are gone: no project in the trash has a row here.
  ['src/backups/kept-store.ts', 'SELECT * FROM kept_snapshots', 'only projects deleted for good have rows'],
  ['src/backups/kept-store.ts', 'UPDATE kept_snapshots', 'one row by its key'],
  ['src/backups/kept-store.ts', 'DELETE FROM kept_snapshots', 'one row by its key'],
  // TES-582: whose account a provider speaks for, and who has left an organization: a project in the trash can come back with its members.
  ['src/store/sqlite/admin-store.ts', 'SELECT organization_id AS id FROM organization_members WHERE user_id = ? UNION', 'a project in the trash still ties the account to its organization'],
  // A person's data and credentials, wherever they are (account deletion, account recovery, the data export).
  ['src/agent/oauth.ts', 'SELECT id FROM oauth_grants WHERE user_id = ?', 'account recovery revokes every connection'],
  ['src/ai/assistant/attachments.ts', 'SELECT * FROM ai_attachments WHERE user_id = ?', 'account deletion'],
  ['src/ai/memory.ts', 'SELECT project_id, target, rating', 'the export of a person\'s data'],
  ['src/ai/memory.ts', 'SELECT id, project_id, dataset, title', 'the export of a person\'s data'],
  ['src/ai/memory.ts', "SELECT id FROM ai_instructions WHERE level <> 'user'", 'account deletion and export'],
  ['src/ai/runtime/store.ts', 'SELECT id FROM ai_runs WHERE user_id = ?', 'account deletion'],
  ['src/workspace/attachments.ts', 'SELECT project_id, file FROM comment_attachments WHERE uploaded_by', 'account deletion'],
  ['src/store/sqlite/admin-store.ts', 'SELECT id FROM ai_threads WHERE user_id = ?', 'account deletion'],
  ['src/organizations/store.ts', 'DELETE FROM memberships WHERE user_id = ?', 'access that was taken away does not come back with a restore'],
  // Organization roles: a change reaches the memberships of a project in the trash, so its restore finds them.
  ['src/store/sqlite/identity-store.ts', 'SELECT p.id AS project_id, p.name AS project_name', 'the memberships a role\'s delete would change'],
  ['src/store/sqlite/identity-store.ts', 'UPDATE memberships SET role = ?', 'the replacement of a deleted role'],
  ['src/store/sqlite/identity-store.ts', 'UPDATE invitations SET role = ?', 'the replacement of a deleted role'],
  ['src/store/sqlite/identity-store.ts', "UPDATE invitations SET status = 'expired'", 'an expiry is a date, whatever happens to the project'],
  ['src/store/sqlite/identity-store.ts', 'SELECT i.*, COALESCE', 'every use adds its own condition'],
  ['src/agent/credentials.ts', "UPDATE agent_approvals SET status = 'expired'", 'an expiry is a date, whatever happens to the project'],
  ['src/agent/oauth.ts', 'DELETE FROM oauth_clients', 'clients no grant names; a grant of a project in the trash still counts'],
  ['src/client-details/record.ts', 'DELETE FROM client_details WHERE kind =', 'the session or token is gone; tokens of a project in the trash still exist'],
  ['src/forms/submit.ts', 'DELETE FROM form_idempotency', 'keys that live for hours'],
  // What the server did or holds.
  ['src/activity/store.ts', 'SELECT DISTINCT project_id AS id FROM audit_log', 'events of projects that are gone; one in the trash is not'],
  ['src/ai/evals/otel.ts', 'SELECT ts, id FROM ai_calls', 'the export of finished calls follows one cursor'],
  ['src/ai/evals/otel.ts', 'SELECT id, ts, project_id', 'the export of finished calls follows one cursor'],
  ['src/ai/instructions/store.ts', 'SELECT * FROM ai_instructions WHERE level = ?', 'asked for the instance and for organizations'],
  ['src/ai/runtime/store.ts', 'SELECT * FROM ai_runs WHERE state IS NOT NULL', 'the kill switches stop runs, they start none'],
  ['src/backups/service.ts', 'SELECT project_id, kind, created_at', 'looked up by the ids of listProjects()'],
  ['src/backups/service.ts', 'SELECT project_id, started_at, error', 'looked up by the ids of listProjects()'],
  ['src/backups/service.ts', 'SELECT project_id, target_id, summary', 'the space snapshots take, for instance admins'],
  ['src/backups/organization-store.ts', 'DELETE FROM organization_backup_state', 'the policy was turned off: a restored project is covered by the policy of that day'],
  ['src/backups/organization-store.ts', 'UPDATE organization_backup_state SET next_run_at = NULL', 'a new schedule; the slot is computed when the project is back'],
  ['src/backups/store.ts', 'SELECT SUBSTR(started_at', 'the backups the server made, per day'],
  ['src/backups/studio-restore.ts', 'SELECT COUNT(*) AS n FROM', 'what a server backup holds'],
  ['src/chat/store.ts', 'DELETE FROM chat_links WHERE connection_id IS NULL', 'links whose connection is gone; a project in the trash still has its connections'],
  ['src/digest/store.ts', 'SELECT digest_id, state FROM digest_subscriptions', 'looked up by the digests of live projects'],
  ['src/email/store.ts', 'SELECT status, COUNT(*) AS n FROM email_messages WHERE organization_id', 'the mail an organization\'s transport sent'],
  ['src/files/holders.ts', 'SELECT 1 AS x FROM', 'the datasets are in the statement (inSets)'],
  ['src/i18n/routeIndex.ts', 'SELECT site_id, origin', 'the caller adds the dataset'],
  ['src/i18n/translation/store.ts', 'SELECT * FROM translation_jobs WHERE status IN', 'marks jobs a restart interrupted; starts none'],
  ['src/mcp-servers/store.ts', 'DELETE FROM mcp_server_usage', 'counts older than a year, whosever they are'],
  ['src/notifications/store.ts', 'SELECT * FROM notification_rules WHERE channels LIKE', 'the rules of one channel'],
  ['src/plugins/jobs.ts', "UPDATE plugin_jobs SET status = 'cancelled'", 'the plugin was uninstalled from the server'],
  ['src/search/sqlite.ts', 'SELECT MAX(rowid) AS n FROM search_docs', 'the size of the index'],
  ['src/setup/heap-estimate.ts', 'SELECT dataset', 'datasets without a name (of a project in the trash) are dropped'],
  ['src/store/document-changes.ts', 'SELECT', 'what another process committed, whichever dataset'],
  ['src/store/postgres/db.ts', 'UPDATE datasets SET content_version …', 'not a statement'],
  ['src/store/sqlite/admin-store.ts', 'SELECT * FROM projects ORDER BY created_at', 'storedProjects()'],
  ['src/store/sqlite/admin-store.ts', 'SELECT id, secret, secret_hint FROM webhooks', 'sealing secrets at rest'],
  ['src/store/sqlite/admin-store.ts', 'SELECT id, headers FROM webhooks', 'sealing secrets at rest'],
  ['src/views/store.ts', 'SELECT * FROM saved_views WHERE kind = ? AND owner = ?', 'filters of the server\'s own lists'],
]

test('SQL over several projects leaves the projects in the trash out, or says why not', () => {
  const found = hits()
  const known = (h: Hit) => MEANT.some(([f, s]) => f === h.file && h.sql.startsWith(s))
  const extra = found.filter((h) => !known(h))
  assert.deepEqual(extra.map((h) => `${h.file}:${h.line} ${h.sql.slice(0, 200)}`), [],
    'Add notInTrash() (src/store/live-projects.ts), or the statement to MEANT with the reason')
  const stale = MEANT.filter(([f, s]) => !found.some((h) => h.file === f && h.sql.startsWith(s)))
  assert.deepEqual(stale.map(([f, s]) => `${f} ${s}`), [], 'These entries of MEANT match nothing any more')
})
