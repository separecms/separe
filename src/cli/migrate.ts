// 0.84 (W-H), TES-654: `separe-server database migrations`, the schema migrations of the server's database: what it
// has applied, what the next start applies, the squashed baselines it is stamped to, and what this version does not
// know (then the server refuses to start). Read-only: the database is opened without migrating it, as `separe doctor`
// does. The migrations themselves run when the server starts (src/store/migrations.ts). In Docker:
//   docker compose exec separe separe-server database migrations
// Content migrations (defineMigration) are `separe migration run`.
import { printError, CliError } from '../../sdk/cli/tty.ts'

/** Prints the status (JSON with `json`); exit code 1 when the server would refuse the database. */
export async function migrationsStatus(v: { json?: unknown }): Promise<number> {

  const { loadConfig } = await import('../config.ts')
  const { cliProbe } = await import('../setup/doctor.ts')
  const { migrationStatus, migrationsDir, migrationNames, describeApplied, isSquashMarker } = await import('../store/migrations.ts')
  const config = loadConfig()
  let probe: ReturnType<typeof cliProbe>
  try { probe = cliProbe(config) } catch (e) {
    printError(new CliError(`The database cannot be opened: ${(e as Error).message}`, { code: 'database_unavailable', hint: (e as { hint?: string }).hint ?? 'Check SEPARE_DATABASE_URL (separe-server doctor --only database)' }))
    return 1
  }
  if (!probe) {
    const files = migrationNames(migrationsDir('sqlite'))
    const out = { database: null, engine: 'sqlite', state: 'empty', applied: [], pending: files, squashes: [], unknown: [], baseline: null }
    if (v.json) console.log(JSON.stringify(out, null, 2))
    else console.log(`No database yet: the server creates it on the first start, with ${files.length} migration(s) (${files.join(', ')}).`)
    return 0
  }
  try {
    let rows: { name: string; applied_at: string | null }[]
    try { rows = probe.all('SELECT name, applied_at FROM _migrations_applied').map((r) => ({ name: String(r.name), applied_at: r.applied_at === null ? null : String(r.applied_at) })) } catch { rows = [] }
    const s = migrationStatus(rows, migrationsDir(probe.kind), probe.kind, () => probe!.checksum())
    if (v.json) { console.log(JSON.stringify({ database: probe.label, engine: probe.kind, ...s }, null, 2)); return s.state === 'unknown' ? 1 : 0 }
    const lines = [`Database: ${probe.label}`, '']
    lines.push(`Applied (${s.applied.length}):`)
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
    console.log(lines.join('\n'))
    return s.state === 'unknown' ? 1 : 0
  } finally { probe.close() }
}
