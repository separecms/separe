// CLI for data ops, grouped like Sanity's CLI (0.17):
//   separe dataset   list | export | import | promote
//   separe backup    create | list | inspect | diff | download | delete | restore | prune | send | targets … | schedule …
//   separe migration run | rename-field
// Local mode works on the data dir (SEPARE_DATA_DIR), also while a server runs on the same database: the server's
// document mirror follows writes by other processes, and a write of either process that started from a version the
// other replaced meanwhile is refused (2026-12-02, src/store/document-changes.ts). Remote mode: --url + --token (an
// admin token of the project).
import { parseArgs } from '../../sdk/cli/args.ts'
import { createReadStream, createWriteStream, existsSync, statSync, mkdtempSync, rmSync, openSync, readSync, closeSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { resolve, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { loadConfig } from '../config.ts'
import { App } from '../server/context.ts'
import { dataops } from '../dataops/service.ts'
import { streamExport } from '../dataops/archive.ts'
import { importNotionFile } from './import.ts' // TES-654: Notion exports
import { resolveSelection } from '../dataops/selection.ts'
import { systemCtx } from '../dataops/core.ts'
import { putToUrl } from '../dataops/targets/http-util.ts'
import { loadMigration, runMigration, localAdapter, renameField, type MigrationAdapter, type MigrationSummary } from '../dataops/migrate.ts'
import { localProjectId } from './local.ts'
import { CliError, printError, formatHelp, plural, say, success, printTable, withProgress } from '../../sdk/cli/tty.ts'
import { str as s, list, datasetsFlag, numberFlag, readJsonFile, outPath } from '../../sdk/cli/args.ts'
import { confirmDestructive, CANCELLED } from './confirm.ts'
import { serverRemote, remoteFetch, remoteJson, remoteProject, remoteToken, projectPath, type Remote } from '../../sdk/cli/remote.ts'

export const DATASET_SUBCOMMANDS = ['list', 'export', 'import', 'promote']
export const BACKUP_SUBCOMMANDS = ['create', 'list', 'inspect', 'diff', 'download', 'delete', 'restore', 'prune', 'send', 'targets', 'schedule', 'server']
export const MIGRATION_SUBCOMMANDS = ['run', 'rename-field']

/** Exports and snapshots hold everything of a project (drafts, private types, form entries): readable by the owner only. */
const PRIVATE_FILE = { mode: 0o600 }

const COMMON = `Common: --project <id> (local) | --url <server> --project <id> --token <admin token> (remote; SEPARE_TOKEN) | --json`

const HELP: Record<string, string> = {
  dataset: `Datasets

  separe dataset list
  separe dataset export [<dataset>] [--dataset <name> | --datasets a,b] [--no-assets] [--no-drafts] [--types post,author] [--with-comments] [--out file.tar.gz] [--put <presigned URL>]
  separe dataset export <dataset> --ids a,b | --query '<GROQ>' [--references direct] [--types …]   a selection: those documents and the media they use
  separe dataset import <file> [--dataset <name>] [--conflict skip|overwrite|newIds] [--as draft|published|archive] [--source-dataset <name>]
                         [--schema] [--settings] [--no-comments] [--allow-remote-assets] [--dry-run] [--yes]
                         a Separe or Sanity export (.tar.gz) or NDJSON into one dataset, through the write pipeline
                         (content:write; --schema and --settings apply the archive's schema and settings and need admin)
  separe dataset import <export.zip> [--dataset <name>] [--page-type <type>] [--publish] [--overwrite] [--columns <JSON | @file.json>] [--dry-run]
                         a Notion export (Markdown & CSV), detected from the file: pages as a page tree, databases as
                         types, files into the media library (docs/guides/migrating/notion.md)
  separe dataset promote --from <dataset> --to <dataset> [--mode published|all] [--delete-missing] [--ids a,b] [--no-redirects | --redirects] [--dry-run] [--yes]
                         the managed redirects go along (merged; the target keeps its own), except with --ids or --no-redirects

  --conflict overwrite and --delete-missing overwrite or delete documents: they ask on a terminal, and need --yes otherwise.

${COMMON}`,
  backup: `Backups (snapshots)

  separe backup create [--label <text>] [--datasets a,b] [--target <name>]
  separe backup list [--target <name>] [--rescan]
  separe backup inspect|diff|download <id> [--target <name>] [--against live|<id>] [--out file]
  separe backup delete <id> [--target <name>] [--yes]
  separe backup restore <id> [--datasets a,b] [--ids a,b] [--no-schema] [--settings] [--no-redirects] [--target <name>] [--dry-run] [--yes]
  separe backup prune [--target <name>] [--keep-last N] [--keep-hourly N] [--keep-daily N] [--keep-weekly N] [--keep-monthly N] [--yes]
  separe backup send --target <separe target> [--datasets a,b] [--snapshot <id>] [--no-schema] [--no-settings] [--dry-run]
  separe backup targets list | add --name <n> --kind <local|s3|sftp|ftp|rclone|separe> --config '<json>|@file.json' [--encrypt] | test <name> | remove <name>
  separe backup schedule list | add --name <n> --cron "0 3 * * *" [--target <name>] [--keep-last N …] | run <id> | remove <id>
  separe backup server create|list|status|verify|restore    the whole server (separe backup server --help)

${COMMON}
targets and schedule run on the server only (local mode).
delete, prune and restore delete or overwrite data: they ask on a terminal, and need --yes otherwise (cron, CI).`,
  migration: `Content migrations

  separe migration run <migration.js> [--dataset <name> | --datasets a,b] [--dry-run]
  separe migration rename-field --type <type> --from <field> --to <field> [--datasets a,b] [--no-schema] [--dry-run]

${COMMON}`,
}

const SUBCOMMANDS: Record<string, string[]> = { dataset: DATASET_SUBCOMMANDS, backup: BACKUP_SUBCOMMANDS, migration: MIGRATION_SUBCOMMANDS }

type Vals = Record<string, string | string[] | boolean | undefined>

const OPTIONS = {
  project: { type: 'string' }, url: { type: 'string' }, token: { type: 'string' }, json: { type: 'boolean' },
  dataset: { type: 'string' }, datasets: { type: 'string', multiple: true }, 'source-dataset': { type: 'string' }, out: { type: 'string' }, put: { type: 'string' },
  'no-assets': { type: 'boolean' }, 'no-drafts': { type: 'boolean' }, 'with-comments': { type: 'boolean' }, 'no-comments': { type: 'boolean' }, types: { type: 'string' }, mode: { type: 'string' }, schema: { type: 'boolean' },
  'no-schema': { type: 'boolean' }, 'no-settings': { type: 'boolean' }, settings: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean' }, label: { type: 'string' },
  target: { type: 'string' }, rescan: { type: 'boolean' }, against: { type: 'string' }, ids: { type: 'string' }, name: { type: 'string' }, kind: { type: 'string' },
  config: { type: 'string' }, encrypt: { type: 'boolean' }, cron: { type: 'string' }, 'keep-last': { type: 'string' }, 'keep-hourly': { type: 'string' },
  'keep-daily': { type: 'string' }, 'keep-weekly': { type: 'string' }, 'keep-monthly': { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
  'delete-missing': { type: 'boolean' }, snapshot: { type: 'string' }, type: { type: 'string' }, redirects: { type: 'boolean' }, 'no-redirects': { type: 'boolean' }, // TES-744
  query: { type: 'string' }, references: { type: 'string' }, conflict: { type: 'string' }, as: { type: 'string' }, 'allow-remote-assets': { type: 'boolean' }, // TES-517 C13, TES-622
  'page-type': { type: 'string' }, publish: { type: 'boolean' }, overwrite: { type: 'boolean' }, columns: { type: 'string' }, // TES-654: Notion exports
  help: { type: 'boolean', short: 'h' },
} as const

/** `separe dataset …`, `separe backup …` or `separe migration …`. Exit code 1 on errors and on a destructive step nobody confirmed (TES-467). */
export async function dataopsCli(group: 'dataset' | 'backup' | 'migration', argv: string[]): Promise<number> {
  // TES-430: server backups have their own options: src/cli/server-backup.ts.
  if (group === 'backup' && argv[0] === 'server') return (await import('./server-backup.ts')).serverBackupCli(argv.slice(1))
  let parsed
  try { parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: OPTIONS }) } catch (e) { printError(e); return 1 }
  const v = parsed.values as Vals
  const [sub, ...pos] = parsed.positionals
  if (v.help || !sub) { console.log(formatHelp(HELP[group])); return v.help ? 0 : 1 }
  if (!SUBCOMMANDS[group].includes(sub)) { printError(new CliError(`Unknown command: separe ${group} ${sub}`, { code: 'unknown_command', hint: `separe ${group} --help shows the subcommands and options` })); return 1 }
  try {
    const r = serverRemote(v)
    if (r) { remoteProject(r, 'Remote mode needs --url, --project and --token (or SEPARE_TOKEN)'); remoteToken(r, 'Remote mode needs an admin token of the project') }
    if (group === 'dataset') return await datasetCmd(sub, pos, v, r)
    if (group === 'migration') return await migrationCmd(sub, pos, v, r)
    if (sub === 'targets') return await targetsCmd(pos, v, r)
    if (sub === 'schedule') return await scheduleCmd(pos, v, r)
    if (sub === 'send') return await sendCmd(v, r)
    return await backupCmd(sub, pos[0], v, r)
  } catch (e) {
    printError(e)
    return 1
  } finally {
    // TES-541: an import, promotion or restore of more than 500 documents validates them in the background; the
    // command exits (process.exit) only when that is done, or the issues report would stay incomplete.
    for (const app of opened.splice(0)) await app.content.validationIdle()
  }
}

/** TES-312: retention flags (`--keep-last` …) as whole numbers ≥ 0; undefined when none is given. */
export function retentionFlags(v: Record<string, unknown>): Record<string, number> | undefined {
  const r: Record<string, number> = {}
  for (const k of ['last', 'hourly', 'daily', 'weekly', 'monthly']) {
    const n = numberFlag(v[`keep-${k}`], `--keep-${k}`)
    if (n !== undefined) r[`keep${k[0].toUpperCase()}${k.slice(1)}`] = n
  }
  return Object.keys(r).length ? r : undefined
}

function print(v: Vals, data: unknown, human?: string) {
  if (v.json || !human) console.log(JSON.stringify(data, null, 2))
  else say(human) // TES-811: wrapped to the terminal, glyphs and URLs coloured
}

/** The local servers this command opened (their background validation is awaited before it returns). */
const opened: App[] = []
async function openApp(v: Vals): Promise<{ app: App; pid: string }> {
  const app = new App(loadConfig())
  // The plugins of the server: without their types and validators a restore, an import or a field rename would
  // validate documents against half the schema and store "unknown type" errors in the issues report.
  await app.plugins.loadFromEnv()
  opened.push(app)
  const pid = localProjectId(app, s(v.project))
  app.project(pid)
  return { app, pid }
}

const need = (x: string | undefined, usage: string): string => {
  if (!x) throw new CliError(`Usage: separe ${usage}`, { code: 'bad_request' })
  return x
}

// ------------------------------------------------------------------------------------------------ dataset

async function datasetCmd(sub: string, pos: string[], v: Vals, r: Remote | null): Promise<number> {
  const dryRun = !!v['dry-run']
  switch (sub) {
    case 'list': {
      const datasets: { name: string; visibility?: string }[] = r ? (await remoteJson(r, 'GET', projectPath(r, '/datasets'))).datasets : await (async () => { const { app, pid } = await openApp(v); return app.admin.datasets(pid) })()
      print(v, datasets, datasets.map((d) => `${d.name.padEnd(24)} ${d.visibility ?? ''}`.trimEnd()).join('\n') || 'No datasets')
      return 0
    }
    case 'export': {
      const single = pos[0] ?? s(v.dataset)
      const datasets = single ? [single] : list(v.datasets)
      const name = `separe-${single ?? 'project'}-${new Date().toISOString().slice(0, 10)}.tar.gz`
      // TES-473: --out into a missing folder creates it; --out <folder>/ writes the default name there.
      const tmp = s(v.put) ? join(mkdtempSync(join(tmpdir(), 'separe-export-')), 'export.tar.gz') : outPath(s(v.out) ?? name, name)
      const out = s(v.put) ? '' : relative(process.cwd(), tmp) || tmp
      try {
      // TES-517 C13: a selection of one dataset (ids, a GROQ-lite query, their direct references).
      const pick = { ids: list(v.ids), query: s(v.query), references: s(v.references) }
      const selecting = !!(pick.ids || pick.query)
      if (selecting && !single) throw new CliError('--ids and --query select documents of one dataset', { code: 'bad_request', hint: 'Name it: separe dataset export <dataset> --ids a,b' })
      if (r) {
        const query = { ...(single ? { dataset: single } : datasets ? { datasets: datasets.join(',') } : {}), assets: v['no-assets'] ? '0' : undefined, drafts: v['no-drafts'] ? '0' : undefined, types: s(v.types), comments: v['with-comments'] ? '1' : undefined }
        // POST: a long id list or query does not fit a URL.
        const res = await remoteFetch(r, 'POST', projectPath(r, '/export'), { query, body: selecting ? pick : {}, headers: { accept: 'application/gzip' } })
        await pipeline(Readable.fromWeb(res.body as never), createWriteStream(tmp, PRIVATE_FILE))
      } else {
        const { app, pid } = await openApp(v)
        const project = app.project(pid)
        const selection = selecting ? resolveSelection(app, systemCtx(app, project, app.dataset(project, single)!, 'cli'), pick) : undefined
        const { stream, done } = dataops(app).export(pid, { datasets, kind: single ? 'dataset' : 'project', assets: !v['no-assets'], drafts: !v['no-drafts'], types: list(v.types), selection, ...(v['with-comments'] ? { comments: { admin: true } } : {}) })
        await pipeline(stream, createWriteStream(tmp, PRIVATE_FILE))
        const m = await done
        console.error(`Exported ${m.datasets.map((d) => `${d.name} (${d.documents} docs, ${d.drafts} drafts)`).join(', ')}, ${plural(m.assets.length, 'asset file')}${m.missingAssets.length ? `, ${m.missingAssets.length} missing` : ''}`)
      }
      if (s(v.put)) { await putToUrl(s(v.put)!, tmp); console.log('Uploaded to the presigned URL') }
      else console.log(`Wrote ${out} (${Math.round(statSync(tmp).size / 1024)} KB)`)
      } finally { if (s(v.put)) rmSync(join(tmp, '..'), { recursive: true, force: true }) } // the temporary copy goes also when the export or the upload fails
      return 0
    }
    case 'import': {
      const file = pos[0]
      if (!file || !existsSync(file)) throw new CliError(file ? `No such file: ${file}` : 'Usage: separe dataset import <file.tar.gz | file.ndjson | notion-export.zip>', { code: 'bad_request' })
      // TES-654: a Notion export is a .zip (Markdown & CSV); everything else is an archive (Separe, Sanity, NDJSON).
      if (isZip(file)) return await importNotionFile(file, v, r, { open: () => openApp(v) })
      return await importCmd(file, v, r)
    }
    case 'promote': {
      const from = s(v.from), to = s(v.to)
      if (!from || !to) throw new CliError('Usage: separe dataset promote --from <dataset> --to <dataset>', { code: 'bad_request' })
      if (v['delete-missing'] && !(await confirmDestructive(`the documents of ${to} that ${from} does not have (--delete-missing; a safety snapshot is taken first)`, { yes: !!v.yes, dryRun, json: !!v.json, command: 'separe dataset promote --delete-missing', preview: true }))) { console.error(CANCELLED); return 1 }
      const body = { to, mode: s(v.mode), deleteMissing: !!v['delete-missing'], ids: list(v.ids), dryRun, ...(v['no-redirects'] ? { redirects: false } : v.redirects ? { redirects: true } : {}) }
      const res = r ? await remoteJson(r, 'POST', projectPath(r, `/datasets/${encodeURIComponent(from)}/promote`), { body }) : await (async () => { const { app, pid } = await openApp(v); return dataops(app).promote(pid, from, to, { ...body, mode: body.mode as 'published', author: 'cli' }) })()
      const d = res.diff
      // TES-744: what happens to the redirects and the drafts is part of the summary.
      const rd = res.redirects
      const redirectLine = !rd ? '' : rd.carried ? `\n  redirects: ${rd.created} added, ${rd.updated} changed, ${rd.unchanged} unchanged, ${rd.kept} of ${to} kept${rd.conflicts?.length ? ` (${rd.conflicts.length} with another destination in ${to}: ${from} wins)` : ''}`
        : `\n  redirects: not promoted, ${rd.left} stay in ${from}`
      const draftLine = res.draftsLeft ? `\n  drafts: ${res.draftsLeft} stay in ${from} (--mode all copies them)` : ''
      print(v, res, `${dryRun ? '[dry run] ' : ''}${from} → ${to}: ${d.added} added, ${d.changed} changed, ${d.removed} removed, ${d.unchanged} unchanged${redirectLine}${draftLine}${res.safetySnapshot ? `\n  safety snapshot: ${res.safetySnapshot}` : ''}\n` +
        d.changes.slice(0, 30).map((c: any) => `  ${c.op.padEnd(8)} ${c.id}${c.fields ? ` (${c.fields.join(', ')})` : ''}`).join('\n'))
      return 0
    }
  }
  return 1
}

/** TES-654: does the file start with the zip signature (a Notion export)? */
function isZip(file: string): boolean {
  const fd = openSync(file, 'r')
  try { const b = Buffer.alloc(4); return readSync(fd, b, 0, 4, 0) === 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 } finally { closeSync(fd) }
}

/**
 * TES-517 C13, TES-622: `separe dataset import <archive>`: a Separe or Sanity export (or NDJSON) into one dataset through
 * the write pipeline (POST /p/:pid/v1/import/:dataset), with a plan per item. Exit code 1 when an item fails.
 */
async function importCmd(file: string, v: Vals, r: Remote | null): Promise<number> {
  const dryRun = !!v['dry-run']
  const opts = { dryRun, conflict: s(v.conflict) ?? 'skip', as: s(v.as) ?? 'draft', sourceDataset: s(v['source-dataset']), schema: !!v.schema, settings: !!v.settings,
    allowRemoteAssets: !!v['allow-remote-assets'], ...(v['no-comments'] ? { comments: false } : {}) }
  if (opts.conflict === 'overwrite' && !(await confirmDestructive(`the documents of ${s(v.dataset) ?? 'the dataset'} that ${file} also has (--conflict overwrite; a safety snapshot is taken first)`, { yes: !!v.yes, dryRun, json: !!v.json, command: 'separe dataset import --conflict overwrite', preview: true }))) { console.error(CANCELLED); return 1 }
  let res: any
  if (r) {
    const pid = remoteProject(r, 'Pass --project')
    // Without --dataset: the project's default dataset, as the local import and the other commands use.
    const dataset = s(v.dataset) ?? (await remoteJson<{ project: { settings: { defaultDataset: string } } }>(r, 'GET', `/v1/projects/${encodeURIComponent(pid)}`, { authHint: 'Finding the default dataset needs content:read; or pass --dataset' })).project.settings.defaultDataset
    res = await remoteJson(r, 'POST', `/p/${encodeURIComponent(pid)}/v1/import/${encodeURIComponent(dataset)}`, {
      query: { dryRun: dryRun ? '1' : undefined, conflict: opts.conflict, as: opts.as, sourceDataset: opts.sourceDataset, schema: opts.schema ? '1' : undefined, settings: opts.settings ? '1' : undefined,
        allowRemoteAssets: opts.allowRemoteAssets ? '1' : undefined, comments: v['no-comments'] ? '0' : undefined },
      raw: { body: Readable.toWeb(createReadStream(file)) as never, type: 'application/gzip' },
    })
  } else {
    const { app, pid } = await openApp(v)
    const project = app.project(pid)
    res = await dataops(app).import(systemCtx(app, project, app.dataset(project, s(v.dataset)), 'cli'), createReadStream(file), opts)
    if (!res.dryRun) app.activity.record({ action: 'dataops.import', projectId: pid, dataset: res.dataset, details: { format: res.format, counts: res.counts, conflict: res.conflict, as: res.as, schema: res.schema.applied, settings: res.settings }, actor: { kind: 'system', id: 'cli', label: 'separe dataset import' } })
  }
  if (v.json) { console.log(JSON.stringify(res, null, 2)); return res.counts.error ? 1 : 0 }
  for (const i of res.items as { kind: string; id: string; targetId: string; title: string | null; status: string; message?: string; issues?: { path: string; level: string; message: string }[] }[]) {
    const id = i.targetId !== i.id ? `${i.id} → ${i.targetId}` : i.id
    console.log(`${i.status.padEnd(9)} ${i.kind.padEnd(8)} ${id}${i.title ? `  ${i.title}` : ''}${i.message ? `  (${i.message})` : ''}`)
    for (const x of i.issues ?? []) console.log(`          ${x.level} ${x.path}: ${x.message}`)
  }
  for (const m of res.missingReferences) console.log(`missing reference ${m.from} → ${m.to}`)
  for (const w of res.warnings) console.log(`warning: ${w}`)
  const c = res.counts
  const extra = [res.schema.applied !== 'none' ? `schema ${res.schema.applied}` : '', res.settings ? 'settings applied' : '', res.comments ? `${plural(res.comments.restored, 'comment')}` : '', res.safetySnapshot ? `safety snapshot ${res.safetySnapshot}` : ''].filter(Boolean)
  console.log(`\n${res.dryRun ? 'Dry run (nothing written): ' : `Imported ${res.format} archive into ${res.dataset}: `}${c.create} create, ${c.update} update, ${c.unchanged} unchanged, ${c.skip} skip, ${c.error} error${extra.length ? `; ${extra.join(', ')}` : ''}`)
  return c.error ? 1 : 0
}

// ------------------------------------------------------------------------------------------------ backup

async function backupCmd(sub: string, id: string | undefined, v: Vals, r: Remote | null): Promise<number> {
  const target = s(v.target) ?? 'local'
  const dryRun = !!v['dry-run']
  if (['inspect', 'diff', 'download', 'delete', 'restore'].includes(sub)) need(id, `backup ${sub} <id>`)
  const retention = sub === 'prune' ? retentionFlags(v) : undefined
  const local = r ? null : await openApp(v)
  const ops = local ? dataops(local.app) : null
  const pid = local?.pid ?? r!.project!
  const p = (path: string) => projectPath(r!, path)
  const enc = encodeURIComponent
  switch (sub) {
    case 'create': {
      const make = async () => (r ? (await remoteJson(r, 'POST', p('/snapshots'), { body: { target, datasets: list(v.datasets), label: s(v.label) } })).snapshot : await ops!.snapshots.create(pid, { target, datasets: list(v.datasets), label: s(v.label) }))
      const snap = v.json ? await make() : await withProgress('Taking a snapshot', make, 'Took the snapshot')
      print(v, snap, success(`Created snapshot ${snap.id} on ${target}`) + `\n  ${snap.summary.datasets.map((d: any) => `${d.name} (${plural(d.documents, 'document')})`).join(', ')}, ${plural(snap.summary.assets, 'asset')}` + (snap.uploadedAssets !== undefined ? ` (${snap.uploadedAssets} uploaded, ${snap.reusedAssets} already on the target)` : ''))
      return 0
    }
    case 'list': {
      const all = r ? (await remoteJson(r, 'GET', p('/snapshots'), { query: { target: s(v.target), rescan: v.rescan ? '1' : undefined } })).snapshots : await ops!.snapshots.list(pid, { target: s(v.target), rescan: !!v.rescan })
      if (v.json || !all.length) print(v, all, 'No snapshots')
      else printTable(all.map((x: any) => [x.id, x.targetId, x.kind, x.createdAt ? String(x.createdAt).slice(0, 16).replace('T', ' ') : '', x.summary.datasets.map((d: any) => `${d.name}:${d.documents}`).join(' '), x.label ?? '']), { header: ['ID', 'TARGET', 'KIND', 'CREATED', 'DOCUMENTS', 'LABEL'] })
      return 0
    }
    case 'inspect': print(v, r ? await remoteJson(r, 'GET', p(`/snapshots/${enc(id!)}`), { query: { target } }) : await ops!.snapshots.inspect(pid, id!, target)); return 0
    case 'diff': {
      const against = s(v.against) ?? 'live'
      const d = r ? await remoteJson(r, 'GET', p(`/snapshots/${enc(id!)}/diff`), { query: { target, against } }) : await ops!.snapshots.diff(pid, id!, { target, against })
      print(v, d, `${id} → ${against}: schema ${plural(d.schema.changes, 'change')}${d.schema.breaking ? ' (breaking)' : ''}\n` + d.datasets.map((x: any) => `  ${x.name}: ${x.added} added, ${x.changed} changed, ${x.removed} removed, ${x.unchanged} unchanged\n` +
        x.changes.slice(0, 20).map((c: any) => `    ${c.op.padEnd(8)} ${c.id}${c.fields ? ` (${c.fields.join(', ')})` : ''}`).join('\n')).join('\n'))
      return 0
    }
    case 'restore': {
      // TES-467: the one confirmation rule (src/cli/confirm.ts); before 0.59 this exited 2 without --dry-run or --yes.
      if (!(await confirmDestructive(`the content of ${list(v.datasets)?.join(', ') ?? 'the snapshot\'s datasets'} with snapshot ${id} (a safety snapshot is taken first)`, { yes: !!v.yes, dryRun, json: !!v.json, command: 'separe backup restore', preview: true }))) { console.error(CANCELLED); return 1 }
      const body = { target, datasets: list(v.datasets), ids: list(v.ids), schema: v['no-schema'] ? false : undefined, settings: !!v.settings, dryRun, ...(v['no-redirects'] ? { redirects: false } : {}) } // TES-750
      const res = r ? await remoteJson(r, 'POST', p(`/snapshots/${enc(id!)}/restore`), { body }) : await ops!.restore(pid, id!, { ...body, author: 'cli' })
      print(v, res, `${dryRun ? '[dry run] ' : ''}Restore of ${id}: schema ${res.schema}${res.safetySnapshot ? `, safety snapshot ${res.safetySnapshot}` : ''}\n` +
        res.datasets.map((d: any) => `  ${d.dataset}: ${d.upserted} upserted, ${d.deleted} deleted, ${d.unchanged} unchanged${d.comments ? `; comments ${d.comments.restored} restored, ${d.comments.skipped} skipped, ${d.comments.removed} removed` : ''}${d.redirects ? `; redirects ${d.redirects.restored} restored, ${d.redirects.removed} removed, ${d.redirects.unchanged} unchanged` : ''}`).join('\n'))
      return 0
    }
    case 'delete':
      if (!(await confirmDestructive(`snapshot ${id} on target ${target}`, { yes: !!v.yes, json: !!v.json, command: 'separe backup delete' }))) { console.error(CANCELLED); return 1 }
      if (r) await remoteJson(r, 'DELETE', p(`/snapshots/${enc(id!)}`), { query: { target } }); else await ops!.snapshots.delete(pid, id!, target)
      console.log(`Deleted ${id}`)
      return 0
    case 'prune': {
      const what = retention ? `the snapshots on target ${target} beyond ${Object.entries(retention).map(([k, n]) => `${k.replace(/^keep/, 'keep-').toLowerCase()} ${n}`).join(', ')}, and the files no snapshot uses` : `the files on target ${target} that no snapshot uses`
      if (!(await confirmDestructive(what, { yes: !!v.yes, json: !!v.json, command: 'separe backup prune' }))) { console.error(CANCELLED); return 1 }
      const res = r ? await remoteJson(r, 'POST', p('/snapshots/prune'), { body: { target, retention } }) : { retention: retention ? await ops!.snapshots.enforceRetention(pid, target, retention) : undefined, ...(await ops!.snapshots.prune(pid, target)) }
      print(v, res, `${res.retention ? `Deleted ${plural(res.retention.deleted.length, 'snapshot')}; ` : ''}removed ${plural(res.deletedBlobs, 'unreferenced blob')}, kept ${res.keptBlobs}${res.skipped ? ` (${res.skipped})` : ''}`)
      return 0
    }
    case 'download': {
      const out = outPath(s(v.out) ?? `snapshot-${id}.tar.gz`, `snapshot-${id}.tar.gz`)
      if (r) { const res = await remoteFetch(r, 'GET', p(`/snapshots/${enc(id!)}/download`), { query: { target }, headers: { accept: 'application/gzip' } }); await pipeline(Readable.fromWeb(res.body as never), createWriteStream(out, PRIVATE_FILE)) }
      else {
        const { source, cleanup } = await ops!.snapshots.exportSource(pid, id!, target)
        try { const { stream, done } = streamExport(source); await pipeline(stream, createWriteStream(out, PRIVATE_FILE)); await done } finally { cleanup() }
      }
      console.log(`Wrote ${out}`)
      return 0
    }
  }
  return 1
}

/** `backup send`: a snapshot to another Separe server through a `separe` target (restored there). */
async function sendCmd(v: Vals, r: Remote | null): Promise<number> {
  const target = s(v.target)
  if (!target) throw new CliError('Usage: separe backup send --target <name of a "separe" target>', { code: 'bad_request' })
  const dryRun = !!v['dry-run']
  const body = { target, datasets: list(v.datasets), snapshotId: s(v.snapshot), schema: !v['no-schema'], settings: !v['no-settings'], dryRun }
  const res = r ? await remoteJson(r, 'POST', projectPath(r, '/copy-to-server'), { body }) : await (async () => { const { app, pid } = await openApp(v); return dataops(app).copyToServer(pid, target, body) })()
  print(v, res, `${dryRun ? '[dry run] ' : ''}Sent snapshot ${res.snapshotId} to ${res.target}\n` + (res.remote.datasets ?? []).map((d: any) => `  ${d.dataset}: ${d.upserted} upserted, ${d.deleted} deleted, ${d.unchanged} unchanged`).join('\n') +
    (res.remote.safetySnapshot ? `\n  remote safety snapshot: ${res.remote.safetySnapshot}` : ''))
  return 0
}

async function targetsCmd(pos: string[], v: Vals, r: Remote | null): Promise<number> {
  if (r) throw new CliError('backup targets: run on the server (local mode)', { code: 'bad_request', hint: 'Over HTTP: /v1/projects/:projectId/targets' })
  const [sub, name] = pos
  if (!['list', 'add', 'test', 'remove'].includes(sub ?? '')) { console.error(HELP.backup); return 1 }
  const { app, pid } = await openApp(v)
  const ops = dataops(app)
  if (sub === 'list') { const all = ops.listTargets(pid); print(v, all, all.map((t) => `${t.name.padEnd(24)} ${t.kind.padEnd(8)} ${t.encrypt ? 'encrypted ' : ''}${t.lastTest ? (t.lastTest.ok ? 'ok' : `failing: ${t.lastTest.message}`) : ''}`).join('\n') || 'No targets'); return 0 }
  if (sub === 'add') {
    const cfg = s(v.config)
    const config = !cfg ? {} : cfg.startsWith('@') ? readJsonFile(resolve(cfg.slice(1)), cfg.slice(1)) : (() => { try { return JSON.parse(cfg) } catch (e) { throw new CliError(`--config is not valid JSON: ${(e as Error).message}`, { code: 'bad_flag', hint: "Pass --config '{\"bucket\":\"…\"}' or --config @target.json" }) } })()
    const t = ops.createTarget(pid, { name: s(v.name), kind: s(v.kind), encrypt: !!v.encrypt, config: config as Record<string, unknown> })
    print(v, t, `Added target ${t.name} (${t.kind})`)
    return 0
  }
  if (sub === 'test') { const t = await ops.testTarget(pid, name ?? 'local'); print(v, t, `${t.ok ? 'OK' : 'FAILED'}: ${t.message}`); return t.ok ? 0 : 1 }
  ops.deleteTarget(pid, need(name, 'backup targets remove <name>'))
  console.log(`Removed ${name}`)
  return 0
}

async function scheduleCmd(pos: string[], v: Vals, r: Remote | null): Promise<number> {
  if (r) throw new CliError('backup schedule: run on the server (local mode)', { code: 'bad_request', hint: 'Over HTTP: /v1/projects/:projectId/schedules' })
  const [sub, id] = pos
  if (!['list', 'add', 'run', 'remove'].includes(sub ?? '')) { console.error(HELP.backup); return 1 }
  const retention = retentionFlags(v)
  const { app, pid } = await openApp(v)
  const ops = dataops(app)
  if (sub === 'list') { const all = ops.listSchedules(pid); print(v, all, all.map((x) => `${x.id}  ${x.name}  ${x.cron}  → ${x.targetId}  next ${x.nextRunAt ?? '-'}  last ${x.lastStatus ?? '-'}`).join('\n') || 'No schedules'); return 0 }
  if (sub === 'add') { const x = ops.createSchedule(pid, { name: s(v.name), cron: s(v.cron), target: s(v.target), datasets: list(v.datasets), retention }); print(v, x, `Added schedule ${x.id} (${x.cron}), next run ${x.nextRunAt}`); return 0 }
  if (sub === 'run') {
    const x = ops.store.schedule(pid, need(id, 'backup schedule run <id>'))
    if (!x) throw new CliError(`Schedule ${id} not found`, { code: 'not_found', hint: 'separe backup schedule list shows the ids' })
    const snap = await ops.runSchedule(x)
    print(v, snap, success(`Created snapshot ${snap?.id}`))
    return 0
  }
  ops.deleteSchedule(pid, need(id, 'backup schedule remove <id>'))
  console.log(`Removed ${id}`)
  return 0
}

// ------------------------------------------------------------------------------------------------ migration

async function migrationCmd(sub: string, pos: string[], v: Vals, r: Remote | null): Promise<number> {
  const dryRun = !!v['dry-run']
  if (sub === 'run') {
    const file = pos[0]
    if (!file || !existsSync(file)) throw new CliError(file ? `No such file: ${file}` : 'Usage: separe migration run <migration.js>', { code: 'bad_request' })
    const def = await loadMigration(file)
    let adapter, datasets: string[]
    if (r) {
      adapter = remoteAdapter(r)
      datasets = datasetsFlag(v) ?? ['production']
    } else {
      const { app, pid } = await openApp(v)
      adapter = localAdapter(app, pid, 'cli:migration')
      datasets = datasetsFlag(v) ?? [app.project(pid).settings.defaultDataset]
    }
    let failed = false
    for (const ds of datasets) {
      const sum = await runMigration(def, adapter, { dataset: ds, dryRun })
      failed ||= sum.errors.length > 0
      print(v, sum, summaryText(sum))
    }
    return failed ? 1 : 0
  }
  const type = s(v.type), from = s(v.from), to = s(v.to)
  if (!type || !from || !to) throw new CliError('Usage: separe migration rename-field --type <type> --from <field> --to <field>', { code: 'bad_request' })
  const body = { type, from, to, datasets: datasetsFlag(v), schema: !v['no-schema'], dryRun }
  const res = r ? await remoteJson(r, 'POST', projectPath(r, '/migrate/rename-field'), { body }) : await (async () => { const { app, pid } = await openApp(v); return renameField(app, pid, { ...body, author: 'cli' }) })()
  print(v, res, `${dryRun ? '[dry run] ' : ''}${type}.${from} → ${to}${res.snapshot ? ` (snapshot ${res.snapshot})` : ''}${res.schemaUpdated ? ', schema updated' : ''}\n` + res.datasets.map((d: MigrationSummary) => `  ${summaryText(d)}`).join('\n'))
  return res.datasets.some((d: MigrationSummary) => d.errors.length) ? 1 : 0
}

/**
 * TES-313: the migration runner against a remote server, over the CLI's remote client (the token needs content:read,
 * content:write and content:publish; admin for the safety snapshot). Errors are CliErrors with the server's status and code.
 */
export function remoteAdapter(r: Remote, o: { /** tests */ renewMs?: number; /** tests: what an interrupt does after the freeze is ended */ exit?: (code: number) => void } = {}): MigrationAdapter {
  const projectId = remoteProject(r)
  const p = encodeURIComponent(projectId)
  const call = (path: string, body: unknown, headers?: Record<string, string>) => remoteJson(r, 'POST', path, { body, headers })
  /** TES-531: the operation freeze this run holds per dataset; its writes carry it (X-Separe-Freeze). */
  const held = new Map<string, string>()
  return {
    projectId,
    fetch: async (dataset, query, params = {}) => (await call(`/p/${p}/v1/data/query/${encodeURIComponent(dataset)}`, { query, params, perspective: 'raw' })).result,
    mutate: (dataset, mutations, m) => call(`/p/${p}/v1/data/mutate/${encodeURIComponent(dataset)}`, { mutations, dryRun: m.dryRun }, held.has(dataset) ? { 'x-separe-freeze': held.get(dataset)! } : undefined),
    snapshot: async (datasets, label) => (await call(`/v1/projects/${p}/snapshots`, { datasets, label, kind: 'migration' })).snapshot?.id,
    // TES-531: the dataset is frozen on the server from the snapshot to the last batch, as a server-side migration is.
    // The freeze is renewed while the run goes on and ended when it finishes, fails or is interrupted (Ctrl+C,
    // SIGTERM); a CLI that is killed leaves a freeze that ends by itself ten minutes after its last renewal.
    exclusive: async (dataset, label, fn) => {
      const base = `/v1/projects/${p}/datasets/${encodeURIComponent(dataset)}/operation-freeze`
      const started = await call(base, { label })
      const id = String(started.operation.id)
      held.set(dataset, id)
      let ended: Promise<unknown> | null = null
      const end = () => (ended ??= remoteJson(r, 'DELETE', `${base}/${encodeURIComponent(id)}`).catch((e) => {
        console.error(`Could not end the freeze of ${dataset}: ${(e as Error).message}. It ends by itself within ten minutes, or an admin unfreezes the dataset.`)
      }))
      const renew = setInterval(() => { remoteJson(r, 'PUT', `${base}/${encodeURIComponent(id)}`).catch(() => { /* the next write fails with freeze_lost and stops the run */ }) }, o.renewMs ?? 60_000)
      renew.unref?.()
      const interrupted = (signal: NodeJS.Signals) => {
        console.error(`\n${signal}: ending the freeze of ${dataset}; batches already applied stay (restore the snapshot to roll back)`)
        clearInterval(renew)
        void end().finally(() => (o.exit ?? process.exit)(signal === 'SIGINT' ? 130 : 143))
      }
      process.once('SIGINT', interrupted)
      process.once('SIGTERM', interrupted)
      try {
        return await fn()
      } finally {
        clearInterval(renew)
        process.off('SIGINT', interrupted)
        process.off('SIGTERM', interrupted)
        held.delete(dataset)
        await end()
      }
    },
  }
}

function summaryText(s: MigrationSummary): string {
  return `${s.dryRun ? '[dry run] ' : ''}${s.title} on ${s.dataset}: ${s.scanned} scanned, ${s.changed} changed, ${plural(s.mutations, 'mutation')} in ${plural(s.transactions, 'transaction')}` +
    (s.snapshot ? `, snapshot ${s.snapshot}` : '') + (s.errors.length ? `\n  errors:\n    ${s.errors.slice(0, 20).map((e) => `${e.id ? `${e.id}: ` : ''}${e.message}`).join('\n    ')}` : '')
}
