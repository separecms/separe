// 0.17: `separe storage move --to <postgres://…|s3>`: one command for every storage move.
//   --to postgres://…  the SQLite database → an empty Postgres database (P, TES-013)
//   --to s3         the local blob directory → the bucket of SEPARE_S3_* (P, TES-013): every file, the media library and
//                   the private files of every file source (TES-587: test/other-files-storage.test.ts)
// Stop the server first: a running server keeps content in memory.
import { parseArgs } from '../../sdk/cli/args.ts'
import { join, resolve } from 'node:path'
import { loadConfig } from '../config.ts'
import { CliError, printError, formatHelp } from '../../sdk/cli/tty.ts'
import { str } from '../../sdk/cli/args.ts'

const HELP = `Storage

  separe storage move --to postgres://… [--from sqlite:<separe.db>] [--schema <name>] [--dry-run]
      copy every table into an empty Postgres database (default --from: sqlite:$SEPARE_DATA_DIR/separe.db)
  separe storage move --to s3 [--from local:<blobs dir>] [--dry-run]
      upload every stored file to the bucket of SEPARE_S3_*: the media library, form uploads, comment attachments and
      private files (default --from: local:$SEPARE_DATA_DIR/blobs; missing objects only)

  --dry-run  show what would be copied; change nothing
  --json     print the report as JSON
Stop the server first.`

export async function storageCli(argv: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      to: { type: 'string' }, from: { type: 'string' }, schema: { type: 'string' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e); return 1 }
  const { values, positionals } = parsed
  const [sub] = positionals
  const to = str(values.to)
  if (values.help || !sub) { console.log(formatHelp(HELP)); return values.help ? 0 : 1 }
  if (sub !== 'move') { printError(new CliError(`Unknown command: separe storage ${sub}`, { code: 'unknown_command', hint: `separe storage --help shows the subcommands and options` })); return 1 }
  if (!to) { printError(new CliError(`separe storage move needs --to <postgres://…|s3>`, { code: 'bad_request', hint: `separe storage --help shows the subcommands and options` })); return 1 }
  const json = !!values.json
  const dryRun = !!values['dry-run']
  try {
    const config = loadConfig()
    const log = json ? () => {} : (l: string) => console.log(`  ${l}`)
    if (/^postgres(ql)?:\/\//i.test(to)) {
      const { migrateDatabase } = await import('../store/migrate.ts')
      const from = str(values.from) ?? `sqlite:${join(config.dataDir, 'separe.db')}`
      const r = migrateDatabase({ from: resolve(from.replace(/^sqlite:(\/\/)?/i, '')), to, schema: str(values.schema) ?? config.databaseSchema, dryRun, log })
      if (json) console.log(JSON.stringify(r, null, 2))
      else {
        const rows = r.tables.reduce((n, t) => n + t.source, 0)
        console.log(`${dryRun ? 'Dry run: would copy' : 'Copied'} ${rows} row(s) in ${r.tables.length} table(s) from ${r.from} to ${r.to}${dryRun ? '' : ', counts verified'}`)
        for (const w of r.warnings) console.log(`  warning: ${w}`)
        if (!dryRun) console.log(`Next: set SEPARE_DATABASE_URL (and SEPARE_DATABASE_SCHEMA if you used --schema) and start Separe. Analytics and the firewall's shared state stay in SQLite files in SEPARE_DATA_DIR.`)
      }
      return r.ok ? 0 : 1
    }
    if (to === 's3' || /^s3:\/\//i.test(to)) {
      if (!config.s3) throw new CliError('S3 is not configured', { code: 's3_misconfigured', hint: 'Set SEPARE_S3_URL=s3://ACCESS_KEY:SECRET@endpoint-host/bucket?region=… (docs/self-hosting/storage.md)' })
      const { migrateMedia } = await import('../store/migrate.ts')
      const from = str(values.from) ?? `local:${join(config.dataDir, 'blobs')}`
      const r = await migrateMedia({ from: resolve(from.replace(/^local:(\/\/)?/i, '')), s3: config.s3, cacheDir: join(config.dataDir, 'cache', 'blobs'), dryRun, log })
      if (json) console.log(JSON.stringify(r, null, 2))
      else {
        console.log(`${dryRun ? 'Dry run: would upload' : 'Uploaded'} ${dryRun ? r.files - r.existing : r.uploaded} of ${r.files} file(s) (${(r.bytes / 1048576).toFixed(1)} MB) from ${r.from} to ${r.to}; ${r.existing} already there`)
        if (!dryRun) console.log(r.ok ? `Verified: all ${r.verified} file(s) are in the bucket. Set SEPARE_S3_URL on the server and restart.` : `Missing after upload: ${r.missing.slice(0, 10).join(', ')}${r.missing.length > 10 ? ', …' : ''}`)
      }
      return r.ok ? 0 : 1
    }
    throw new CliError(`Unknown --to ${JSON.stringify(to)}`, { code: 'bad_request', hint: 'Use --to postgres://… or --to s3' })
  } catch (e) {
    printError(e, json ? { json: true, print: (l) => console.log(l) } : {})
    return 1
  }
}
