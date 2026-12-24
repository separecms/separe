// TES-430: `separe-server backup server …`, server backups from the terminal.
//   create    make a server backup now (the server may run)
//   list      the archives
//   status    settings, last and next run, warnings
//   verify    an archive by id (from its target) or a file (checksums, then the databases in a temp directory)
//   restore   put an archive back, with the server stopped (verifies first; --dry-run shows the plan)
// Guide: docs/self-hosting/server-backups.md.
import { parseArgs, refuseFlags } from '../../sdk/cli/args.ts'
import { env } from '../config.ts'
import { readFileSync, rmSync, mkdtempSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadConfig } from '../config.ts'
import { CliError, FAIL_GLYPH, answer, minute, plural, printError, printTable, say, sayErr, success, withProgress } from '../../sdk/cli/tty.ts'
import { confirmDestructive, CANCELLED } from '../../sdk/cli/confirm.ts'
import { str as s } from '../../sdk/cli/args.ts'
import { fmtBytes } from '../backups/service.ts'
import { helpText } from './help.ts'

export const SERVER_BACKUP_SUBCOMMANDS = ['create', 'list', 'status', 'verify', 'restore']

function passphrase(v: Record<string, unknown>): string | undefined {
  const f = s(v['passphrase-file'])
  if (f) {
    if (!existsSync(f)) throw new CliError(`--passphrase-file ${f} does not exist`, { code: 'bad_request' })
    return readFileSync(f, 'utf8').replace(/\r?\n$/, '')
  }
  return env.secret('SEPARE_BACKUP_PASSPHRASE')
}

/**
 * TES-750: the archive runs of this server that a target other than the server disk holds (none on a server without a
 * database yet, as in a move to a new server). Read only; never fails the restore.
 */
async function heldBeforeRestore(config: ReturnType<typeof loadConfig>) {
  if (!config.databaseUrl && !existsSync(join(config.dataDir, 'separe.db'))) return []
  try {
    const { App } = await import('../server/context.ts')
    const { serverBackups } = await import('../backups/service.ts')
    const { heldArchiveRuns } = await import('../backups/studio-restore.ts')
    const app = new App(config)
    try { return heldArchiveRuns(serverBackups(app)) } finally { (app.admin.db as unknown as { close(): void }).close() }
  } catch { return [] }
}

export async function serverBackupCli(argv: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean' }, force: { type: 'boolean' }, 'passphrase-file': { type: 'string' }, upgrade: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e); return 1 }
  const v = parsed.values as Record<string, unknown>
  const [sub, arg] = parsed.positionals
  if (v.help || !sub) { console.log(helpText('backup server')); return v.help ? 0 : 1 }
  if (!SERVER_BACKUP_SUBCOMMANDS.includes(sub)) { printError(new CliError(`Unknown command: separe backup server ${sub}`, { code: 'unknown_command', hint: `separe backup server --help shows the subcommands and options` })); return 1 }
  // TES-977: `create --dry-run` made a backup. A flag that would do nothing is refused.
  try { refuseFlags(v, 'backup server', sub, { 'dry-run': ['restore'] }) } catch (e) { printError(e); return 1 }
  const json = !!v.json
  const out = (data: unknown, human: string | (() => void)) => answer(json, data, human)
  const damaged = (problems: string[]) => `${FAIL_GLYPH} The archive is damaged:\n${problems.map((p) => `  ${p}`).join('\n')}`
  const config = loadConfig()
  try {
    if (sub === 'restore') {
      const { restoreServer, findArchive } = await import('../backups/restore.ts')
      if (!arg) throw new CliError('Usage: separe backup server restore <id|file> [--dry-run] [--yes]', { code: 'bad_request' })
      if (!(await confirmDestructive(`the databases, media and secret key of this server with ${arg}`, { yes: !!v.yes, dryRun: !!v['dry-run'], json: !!v.json, command: 'separe backup server restore', preview: true }))) { console.error(CANCELLED); return 1 }
      const { backupDirFor } = await import('../backups/service.ts')
      // TES-441: a restore started in the Studio is applied at the next start; two restores at once would race.
      const { readPending, homeOf, PENDING_FILE } = await import('../backups/studio-restore.ts')
      const pending = readPending(config)
      if (pending && !v['dry-run']) throw new CliError(`A restore from the Studio waits for the next start of the server (${pending.archiveFile}, requested by ${pending.requestedBy.email})`, { code: 'restore_pending', hint: `Start the server to apply it, or delete ${join(homeOf(config), PENDING_FILE)} to cancel it, then run this command again` })
      const file = findArchive(arg, backupDirFor(config))
      // TES-750: this server's records of where its archives are stored, before the restore replaces its database.
      const held = v['dry-run'] ? [] : await heldBeforeRestore(config)
      const r = await restoreServer(config, file, { passphrase: passphrase(v), dryRun: !!v['dry-run'], force: !!v.force, log: json ? undefined : (l) => sayErr(`  ${l}`) })
      if (!r.dryRun) {
        // TES-450: the restored database does not know the archives on the server disk made after it, and its copy of
        // the restored archive's own run still says "running": register them again, as a restore from the Studio does.
        try {
          const { App } = await import('../server/context.ts')
          const { serverBackups } = await import('../backups/service.ts')
          const { adoptDiskArchives } = await import('../backups/studio-restore.ts')
          const app = new App(config)
          try { adoptDiskArchives(serverBackups(app), held) } finally { (app.admin.db as unknown as { close(): void }).close() }
        } catch (e) { r.warnings.push(`The archives on the server disk could not be registered again: ${(e as Error).message}`) }
      }
      const lines = [
        `${r.dryRun ? 'Dry run: would restore' : '✓ Restored'} ${r.id} (${r.createdAt}, Separe ${r.separeVersion}, ${r.manifest.database}${r.manifest.media.included ? ', with media' : ', without media'})`,
        ...r.plan.map((p) => `  ${p.action.padEnd(8)} ${p.path}${p.detail ? `  (${p.detail})` : ''}`),
        ...r.warnings.map((w) => `! ${w}`),
        r.dryRun ? 'Nothing was changed. Stop the server and run again with --yes.' : `The previous files are in ${r.safetyDir}. Start the server, check it, then delete that directory.`,
      ]
      out(r, lines.join('\n'))
      return 0
    }
    if (sub === 'verify' && arg && existsSync(arg)) {
      // A file: check it without a server or a database.
      const { readServerArchive } = await import('../backups/archive.ts')
      const { sqliteProblem } = await import('../backups/database.ts')
      const dir = mkdtempSync(join(tmpdir(), 'separe-verify-'))
      try {
        const r = await readServerArchive(resolve(arg), { passphrase: passphrase(v), dir, extract: (n) => n.startsWith('db/') })
        const problems = [...r.problems, ...[...r.files].map(([n, f]) => { const p = sqliteProblem(f); return p ? `${n}: ${p}` : null }).filter((x): x is string => !!x)]
        out({ ok: !problems.length, problems, entries: r.manifest.entries.length, id: r.manifest.id }, problems.length ? damaged(problems) : success(`The archive ${r.manifest.id} is whole: ${plural(r.manifest.entries.length, 'entry', 'entries')}, every checksum and database checked`))
        return problems.length ? 1 : 0
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
    const { App } = await import('../server/context.ts')
    const { serverBackups } = await import('../backups/service.ts')
    const app = new App(config)
    const svc = serverBackups(app)
    /** The archive's path on the Server disk target (`<data>/backups/server/<file>`), when that target holds it. */
    const pathOf = (a: { file: string; targets: { id: string; ok: boolean }[] }): string | null =>
      a.file && a.targets.some((t) => t.id === 'local' && t.ok) && existsSync(join(svc.archiveDir, a.file)) ? join(svc.archiveDir, a.file) : null
    switch (sub) {
      case 'create': {
        const make = async () => (await svc.run(v.upgrade ? { source: 'upgrade', actor: 'cli', media: false } : { source: 'cli', actor: 'cli' })).done
        const r = json ? await make() : await withProgress('Backing up the server', make, 'Backed up the server')
        const a = svc.archives().find((x) => x.id === r.id)
        // TES-435: a backup before an upgrade must be on this machine for the rollback (fetched from a target when the
        // server disk target is off); `localFile` names it (the installer reads it).
        const localFile = v.upgrade ? (await svc.localCopy(r, join(svc.backupDir, 'upgrade'))).file : undefined
        // TES-745: the archive's file name and, on the Server disk target, its path (docker compose cp needs it).
        const file = String(r.details.file ?? a?.file ?? '')
        const path = a ? pathOf(a) : null
        const elsewhere = (a?.targets ?? []).filter((t) => t.ok && t.id !== 'local').map((t) => t.name)
        const where = path ? `\n  path: ${path}` : elsewhere.length ? ` (on ${elsewhere.join(', ')}, as server/${file})` : ''
        out(a ? { ...a, path, ...(localFile ? { localFile } : {}) } : r, `${r.status === 'error' ? FAIL_GLYPH : '✓'} Server backup ${r.id}: ${fmtBytes(r.bytes ?? 0)} (${fmtBytes(r.originalBytes ?? 0)} before compression) in ${((r.durationMs ?? 0) / 1000).toFixed(1)} s on ${(a?.targets ?? []).filter((t) => t.ok).map((t) => t.name).join(', ')}${a?.encrypted ? ', encrypted' : ''}${a?.secretKey ? ', with the secret key' : ''}${r.error ? `\n! ${r.error}` : ''}${file ? `\n  file: ${file}${where}` : ''}${localFile && localFile !== path ? `\n  copy for the rollback: ${localFile}` : ''}`)
        return 0
      }
      case 'list': {
        const list = svc.archives().map((a) => ({ ...a, path: pathOf(a) }))
        // TES-745: where the Server disk archives are, and which archive an upgrade made.
        out(list, !list.length ? 'No server backups yet' : () => {
          if (list.some((a) => a.path)) say(`Server disk: ${svc.archiveDir}\n`)
          // The file name has the date. A failed check comes first: it must show on a narrow terminal too.
          const notes = (a: typeof list[number]) => [a.verify && (a.verify.status === 'ok' ? 'verified' : `verify ${a.verify.status}`), a.source === 'upgrade' && 'before upgrade', a.encrypted && 'encrypted', !a.media && 'no media'].filter(Boolean).join(', ')
          printTable(list.map((a) => [a.id, a.file, fmtBytes(a.bytes ?? 0), notes(a)]), { header: ['ID', 'FILE', 'SIZE', 'NOTES'] })
        })
        return 0
      }
      case 'status': {
        const view = svc.view()
        out(view, [`Schedule: ${view.schedule}${view.nextRunAt ? `, next ${minute(view.nextRunAt)} UTC` : ''}`, `Last: ${view.last ? `${view.last.status} at ${minute(view.last.at)} UTC${view.last.error ? ` (${view.last.error})` : ''}` : 'never'}`,
          `Targets: ${view.targets.filter((t) => t.enabled).map((t) => t.name).join(', ')}`, ...view.warnings.map((w) => `! ${w.message}`)].join('\n'))
        return 0
      }
      case 'verify': {
        // TES-690: without an id, the newest archive (the list is newest first).
        const id = arg ?? svc.archives()[0]?.id
        if (!id) throw new CliError('No server backups to verify', { code: 'not_found', hint: 'Make one with separe backup server create, or pass an archive file: separe backup server verify <id|file>' })
        if (!arg && !json) sayErr(`  Verifying the newest archive, ${id}…`)
        const r = await svc.verify(id, 'cli')
        out(r, r.ok ? success(`The archive ${id} is whole: ${plural(r.entries, 'entry', 'entries')}, ${r.databases.map((d) => `${d.name} (${plural(d.tables, 'table')}, ${plural(d.rows, 'row')})`).join(', ')}`) : damaged(r.problems))
        return r.ok ? 0 : 1
      }
    }
    return 1
  } catch (e) {
    printError(e, json ? { json: true, print: (l) => console.log(l) } : {})
    return 1
  }
}
