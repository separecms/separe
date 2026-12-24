// 0.84 (W-H), TES-654, TES-818: the schema migrations part of `separe-server database status`: what the database has
// applied, what the next start applies, the squashed baselines it is stamped to, and what this version does not know
// (then the server refuses to start). Read-only: the database is opened without migrating it, as `separe doctor` does.
// The migrations themselves run when the server starts (src/store/migrations.ts).
// Content migrations (defineMigration) are `separe migration run`.
import { CliError, plural } from '../../sdk/cli/tty.ts'

/** The migrations report: `json` for --json, `lines` for the terminal, `state` (current, pending, empty, unknown or none: no database yet). */
export interface MigrationsReport { json: Record<string, unknown>; lines: string[]; state: string }

/** The status of the schema migrations; throws database_unavailable when the database cannot be opened. */
export async function migrationsReport(): Promise<MigrationsReport> {

  const { loadConfig } = await import('../config.ts')
  const { cliProbe } = await import('../setup/doctor.ts')
  const { migrationStatus, migrationsDir, migrationNames, describeApplied, isSquashMarker } = await import('../store/migrations.ts')
  const config = loadConfig()
  let probe: ReturnType<typeof cliProbe>
  try { probe = cliProbe(config) } catch (e) {
    throw new CliError(`The database cannot be opened: ${(e as Error).message}`, { code: 'database_unavailable', hint: (e as { hint?: string }).hint ?? 'Check SEPARE_DATABASE_URL (separe-server doctor --only database)' })
  }
  if (!probe) {
    const files = migrationNames(migrationsDir('sqlite'))
    return { state: 'none', json: { database: null, engine: 'sqlite', state: 'empty', applied: [], pending: files, squashes: [], unknown: [], baseline: null },
      lines: [`No database yet: the server creates it on the first start, with ${plural(files.length, 'migration')} (${files.join(', ')}).`] }
  }
  try {
    let rows: { name: string; applied_at: string | null }[]
    try { rows = probe.all('SELECT name, applied_at FROM _migrations_applied').map((r) => ({ name: String(r.name), applied_at: r.applied_at === null ? null : String(r.applied_at) })) } catch { rows = [] }
    const s = migrationStatus(rows, migrationsDir(probe.kind), probe.kind, () => probe!.checksum())
    const lines = [`Database: ${probe.label}`, '']
    lines.push(`Migrations applied (${s.applied.length}):`)
    for (const a of s.applied) lines.push(`  ${a.name.padEnd(40)} ${a.appliedAt ?? ''}${isSquashMarker(a.name) ? '  (stamped: 000_baseline.sql is the baseline of this release)' : ''}`)
    if (!s.applied.length) lines.push('  none')
    lines.push('', `Pending (${s.pending.length}):`)
    for (const p of s.pending) lines.push(`  ${p}`)
    if (!s.pending.length) lines.push('  none')
    for (const q of s.squashes) {
      lines.push('', `Squashed baseline ${q.version}: the next start ${q.run.length ? `runs ${q.run.join(', ')} from the squash record, then ` : ''}stamps the database to it`)
      if (q.schema === 'differs') lines.push('  The schema does not match the squash record: the server refuses to start (database_schema_unknown).')
    }
    if (s.baseline === 'differs') lines.push('', 'Schema: the database records only 000_baseline.sql, but its schema is not that baseline\'s.', '  It was not made by a release, or it was changed outside the migrations: the server refuses to start (database_schema_unknown).', '  Start on a new database and import the content into it.')
    if (s.unknown.length) lines.push('', `Unknown to this version (${s.unknown.length}): ${s.unknown.join(', ')}`, '  The server refuses to start (database_schema_unknown): a database of a newer Separe needs that release.')
    lines.push('', s.state === 'current' ? `Up to date: ${describeApplied(s.applied.map((a) => a.name))}. The next start has nothing to migrate.`
      : s.state === 'pending' ? 'The next start migrates the database. separe-server upgrade and the install script back it up first; after any other upgrade, back it up before you start.'
        : s.state === 'empty' ? 'An empty database: the next start creates the schema.'
          : 'The server will not start on this database. separe-server doctor --only migrations has the hint.')
    return { state: s.state, json: { database: probe.label, engine: probe.kind, ...s }, lines }
  } finally { probe.close() }
}
