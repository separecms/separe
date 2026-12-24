// SPDX-License-Identifier: MIT

// CLI for data ops, grouped like Sanity's CLI (0.17); TES-818: in both CLIs (the separe package over HTTP).
//   separe dataset   list | export | import | promote
//   separe backup    create | list | show | delete | restore | prune | send | targets … | schedule … | server …
//   separe migration run | rename-field | import-acf
// Remote mode: --url + --token (an admin token of the project), the same routes the Studio uses. Local mode (the server
// CLI without --url) works on the data dir (SEPARE_DATA_DIR) through the server's own code (./local-backend.ts), also
// while a server runs on the same database: the server's document mirror follows writes by other processes, and a write
// of either process that started from a version the other replaced meanwhile is refused (2026-12-02,
// src/store/document-changes.ts). targets, schedule, server, `migration run` and import-acf need the server package.
import { parseArgs } from './args.ts'
import { createReadStream, createWriteStream, existsSync, statSync, mkdtempSync, rmSync, openSync, readSync, closeSync, readFileSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { resolve, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { CliError, FAIL_GLYPH, answer, minute, printError, plural, say, sayErr, success, printTable, withProgress } from './tty.ts'
import { str as s, list, datasetsFlag, numberFlag, readJsonFile, outPath, refuseFlags } from './args.ts'
import { confirmDestructive, CANCELLED } from './confirm.ts'
import { serverRemote, remoteFetch, remoteJson, remoteProject, remoteToken, projectPath, type Remote } from './remote.ts'
import { localServer, localEngine } from './local-backend.ts'
import { unknownSubcommand } from './commands.ts'
import { helpText } from './help.ts'
import type { App } from '../../src/server/context.ts'
import type { MigrationAdapter, MigrationSummary } from '../../src/dataops/migrate.ts'
import type { NotionImportReport } from '../../src/dataops/notion/import.ts'

export const DATASET_SUBCOMMANDS = ['list', 'export', 'import', 'promote']
export const BACKUP_SUBCOMMANDS = ['create', 'list', 'show', 'delete', 'restore', 'prune', 'send', 'targets', 'schedule', 'server']
export const MIGRATION_SUBCOMMANDS = ['run', 'rename-field', 'import-acf']

/** Exports and snapshots hold everything of a project (drafts, private types, form entries): readable by the owner only. */
const PRIVATE_FILE = { mode: 0o600 }

const SUBCOMMANDS: Record<string, string[]> = { dataset: DATASET_SUBCOMMANDS, backup: BACKUP_SUBCOMMANDS, migration: MIGRATION_SUBCOMMANDS }

type Vals = Record<string, string | string[] | boolean | undefined>

/** TES-977: the subcommands with a dry run. The others refuse --dry-run: ignoring it would run the real thing. */
const DRY_RUN: Record<string, string[]> = { dataset: ['import', 'promote'], backup: ['restore', 'send'], migration: ['run', 'rename-field'] }

const OPTIONS = {
  project: { type: 'string' }, url: { type: 'string' }, token: { type: 'string' }, json: { type: 'boolean' },
  dataset: { type: 'string' }, datasets: { type: 'string', multiple: true }, 'source-dataset': { type: 'string' }, out: { type: 'string' }, put: { type: 'string' },
  'no-assets': { type: 'boolean' }, 'no-drafts': { type: 'boolean' }, 'with-comments': { type: 'boolean' }, 'no-comments': { type: 'boolean' }, types: { type: 'string' }, mode: { type: 'string' }, schema: { type: 'boolean' },
  'no-schema': { type: 'boolean' }, 'no-settings': { type: 'boolean' }, settings: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean' }, label: { type: 'string' },
  target: { type: 'string' }, rescan: { type: 'boolean' }, against: { type: 'string' }, ids: { type: 'string' }, name: { type: 'string' }, kind: { type: 'string' },
  config: { type: 'string' }, encrypt: { type: 'boolean' }, cron: { type: 'string' }, 'keep-last': { type: 'string' }, 'keep-hourly': { type: 'string' },
  'keep-daily': { type: 'string' }, 'keep-weekly': { type: 'string' }, 'keep-monthly': { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
  'delete-missing': { type: 'boolean' }, snapshot: { type: 'string' }, type: { type: 'string' }, 'no-redirects': { type: 'boolean' }, // TES-744
  query: { type: 'string' }, references: { type: 'string' }, conflict: { type: 'string' }, as: { type: 'string' }, 'allow-remote-assets': { type: 'boolean' }, // TES-517 C13, TES-622
  'new-project': { type: 'boolean' }, organization: { type: 'string' }, // TES-925: backup restore --new-project
  'page-type': { type: 'string' }, columns: { type: 'string' }, // TES-654: Notion exports
  help: { type: 'boolean', short: 'h' },
} as const

/** `separe dataset …`, `separe backup …` or `separe migration …`. Exit code 1 on errors and on a destructive step nobody confirmed (TES-467). */
export async function dataopsCli(group: 'dataset' | 'backup' | 'migration', argv: string[]): Promise<number> {
  // TES-430: server backups have their own options: src/cli/server-backup.ts.
  if (group === 'backup' && argv[0] === 'server') {
    if (argv.includes('--help') || argv.includes('-h') || argv.length === 1) { console.log(helpText('backup server')); return argv.length === 1 ? 1 : 0 }
    try { return await localServer('separe backup server').serverBackupCli(argv.slice(1)) } catch (e) { printError(e); return 1 }
  }
  let parsed
  try { parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: OPTIONS }) } catch (e) { printError(e); return 1 }
  const v = parsed.values as Vals
  const [sub, ...pos] = parsed.positionals
  if (v.help || !sub) { console.log(helpText(group)); return v.help ? 0 : 1 }
  if (!SUBCOMMANDS[group].includes(sub)) { const u = unknownSubcommand(group, sub); printError(new CliError(u.message, u)); return 1 }
  try {
    refuseFlags(v, group, sub, { 'dry-run': DRY_RUN[group] })
    if (group === 'migration' && sub === 'import-acf') return localEngine('separe migration import-acf').importAcfCli(pos[0], { out: s(v.out), json: !!v.json }, (x = '') => console.log(x))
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

const print = (v: Vals, data: unknown, human: string | (() => void)): void => answer(v.json, data, human)

const kb = (bytes: number): string => `${Math.round(bytes / 1024).toLocaleString('en')} KB`

/** The local servers this command opened (their background validation is awaited before it returns). */
const opened: App[] = []
async function openApp(v: Vals, what = 'This command without --url'): Promise<{ app: App; pid: string }> {
  const app = await openServer(what)
  const pid = localServer(what).localProjectId(app, s(v.project))
  app.project(pid)
  return { app, pid }
}
async function openServer(what: string): Promise<App> {
  const { App, loadConfig } = localServer(what)
  const app = new App(loadConfig())
  // The plugins of the server: without their types and validators a restore, an import or a field rename would
  // validate documents against half the schema and store "unknown type" errors in the issues report.
  await app.plugins.loadFromEnv()
  opened.push(app)
  return app
}

const need = (x: string | undefined, usage: string): string => {
  if (!x) throw new CliError(`separe ${usage.replace(/ <.*/, '')} needs ${usage.match(/<([^>]+)>/)?.[1] ?? 'more'}`, { code: 'bad_request', hint: `separe ${usage}` })
  return x
}

/** The server's data operations on this machine (local mode). */
const srv = (what: string) => localServer(what)

// ------------------------------------------------------------------------------------------------ dataset

async function datasetCmd(sub: string, pos: string[], v: Vals, r: Remote | null): Promise<number> {
  const dryRun = !!v['dry-run']
  switch (sub) {
    case 'list': {
      const datasets: { name: string; visibility?: string }[] = r ? (await remoteJson(r, 'GET', projectPath(r, '/datasets'))).datasets : await (async () => { const { app, pid } = await openApp(v, 'separe dataset list without --url'); return app.admin.datasets(pid) })()
      print(v, datasets, datasets.length ? () => printTable(datasets.map((d) => [d.name, d.visibility ?? '']), { header: ['DATASET', 'VISIBILITY'] }) : 'No datasets')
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
      let holds: Record<string, unknown> = {}
      if (selecting && !single) throw new CliError('--ids and --query select documents of one dataset', { code: 'bad_request', hint: 'Name it: separe dataset export <dataset> --ids a,b' })
      if (r) {
        const query = { ...(single ? { dataset: single } : datasets ? { datasets: datasets.join(',') } : {}), assets: v['no-assets'] ? '0' : undefined, drafts: v['no-drafts'] ? '0' : undefined, types: s(v.types), comments: v['with-comments'] ? '1' : undefined }
        // POST: a long id list or query does not fit a URL.
        const res = await remoteFetch(r, 'POST', projectPath(r, '/export'), { query, body: selecting ? pick : {}, headers: { accept: 'application/gzip' } })
        await pipeline(Readable.fromWeb(res.body as never), createWriteStream(tmp, PRIVATE_FILE))
      } else {
        const { app, pid } = await openApp(v, 'separe dataset export without --url')
        const { dataops, resolveSelection, systemCtx } = srv('separe dataset export')
        const project = app.project(pid)
        const selection = selecting ? resolveSelection(app, systemCtx(app, project, app.dataset(project, single)!, 'cli'), pick) : undefined
        const { stream, done } = dataops(app).export(pid, { datasets, kind: single ? 'dataset' : 'project', assets: !v['no-assets'], drafts: !v['no-drafts'], types: list(v.types), selection, ...(v['with-comments'] ? { comments: { admin: true } } : {}) })
        await pipeline(stream, createWriteStream(tmp, PRIVATE_FILE))
        const m = await done
        holds = { datasets: m.datasets.map((d) => ({ name: d.name, documents: d.documents, drafts: d.drafts })), assets: m.assets.length, missingAssets: m.missingAssets.length }
        if (!v.json) sayErr(`Exported ${m.datasets.map((d) => `${d.name} (${plural(d.documents, 'document')}, ${plural(d.drafts, 'draft')})`).join(', ')}, ${plural(m.assets.length, 'asset file')}${m.missingAssets.length ? `, ${m.missingAssets.length} missing` : ''}`)
      }
      const bytes = statSync(tmp).size
      if (s(v.put)) await putToUrl(s(v.put)!, tmp)
      print(v, { ...(s(v.put) ? { uploaded: true } : { file: out }), bytes, ...holds }, success(s(v.put) ? `Uploaded the export to the presigned URL (${kb(bytes)})` : `Wrote ${out} (${kb(bytes)})`))
      } finally { if (s(v.put)) rmSync(join(tmp, '..'), { recursive: true, force: true }) } // the temporary copy goes also when the export or the upload fails
      return 0
    }
    case 'import': {
      const file = pos[0]
      if (!file || !existsSync(file)) throw new CliError(file ? `No such file: ${file}` : 'separe dataset import needs a file: an export (.tar.gz), NDJSON or a Notion export (.zip)', { code: 'bad_request', hint: 'separe dataset import site.tar.gz --dataset staging --dry-run' })
      // TES-654: a Notion export is a .zip (Markdown & CSV); everything else is an archive (Separe, Sanity, NDJSON).
      if (isZip(file)) return await importNotionFile(file, v, r)
      return await importCmd(file, v, r)
    }
    case 'promote': {
      const from = s(v.from), to = s(v.to)
      if (!from || !to) throw new CliError('separe dataset promote needs --from and --to', { code: 'bad_request', hint: 'separe dataset promote --from staging --to production --dry-run' })
      if (v['delete-missing'] && !(await confirmDestructive(`the documents of ${to} that ${from} does not have (--delete-missing; a safety snapshot is taken first)`, { yes: !!v.yes, dryRun, json: !!v.json, command: 'separe dataset promote --delete-missing', preview: true }))) { console.error(CANCELLED); return 1 }
      const body = { to, mode: s(v.mode), deleteMissing: !!v['delete-missing'], ids: list(v.ids), dryRun, ...(v['no-redirects'] ? { redirects: false } : {}) }
      const res = r ? await remoteJson(r, 'POST', projectPath(r, `/datasets/${encodeURIComponent(from)}/promote`), { body }) : await (async () => { const { app, pid } = await openApp(v, 'separe dataset promote without --url'); return srv('separe dataset promote').dataops(app).promote(pid, from, to, { ...body, mode: body.mode as 'published', author: 'cli' }) })()
      const d = res.diff
      // TES-744: what happens to the redirects and the drafts is part of the summary.
      const rd = res.redirects
      const redirectLine = !rd ? '' : rd.carried ? `\n  redirects: ${rd.created} added, ${rd.updated} changed, ${rd.unchanged} unchanged, ${rd.kept} of ${to} kept${rd.conflicts?.length ? ` (${rd.conflicts.length} with another destination in ${to}: ${from} wins)` : ''}`
        : `\n  redirects: not promoted, ${rd.left} stay in ${from}`
      const draftLine = res.draftsLeft ? `\n  drafts: ${res.draftsLeft} stay in ${from} (--mode all copies them)` : ''
      print(v, res, `${dryRun ? `Dry run (nothing written): ${from} → ${to}: ` : success(`Promoted ${from} to ${to}: `)}${d.added} added, ${d.changed} changed, ${d.removed} removed, ${d.unchanged} unchanged${redirectLine}${draftLine}${res.safetySnapshot ? `\n  safety snapshot: ${res.safetySnapshot}` : ''}` +
        d.changes.slice(0, 30).map((c: any) => `\n  ${c.op.padEnd(8)} ${c.id}${c.fields ? ` (${c.fields.join(', ')})` : ''}`).join(''))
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
    const { app, pid } = await openApp(v, 'separe dataset import without --url')
    const { dataops, systemCtx } = srv('separe dataset import')
    const project = app.project(pid)
    res = await dataops(app).import(systemCtx(app, project, app.dataset(project, s(v.dataset)), 'cli'), createReadStream(file), opts)
    if (!res.dryRun) app.activity.record({ action: 'dataops.import', projectId: pid, dataset: res.dataset, details: { format: res.format, counts: res.counts, conflict: res.conflict, as: res.as, schema: res.schema.applied, settings: res.settings }, actor: { kind: 'system', id: 'cli', label: 'separe dataset import' } })
  }
  if (v.json) { print(v, res, ''); return res.counts.error ? 1 : 0 }
  // One row per item, then what is wrong with the ones that have a problem.
  const items = res.items as { kind: string; id: string; targetId: string; title: string | null; status: string; message?: string; issues?: { path: string; level: string; message: string }[] }[]
  if (items.length) { printTable(items.map((i) => [i.status, i.kind, i.targetId !== i.id ? `${i.id} → ${i.targetId}` : i.id, i.title ?? '']), { header: ['STATUS', 'KIND', 'ID', 'TITLE'], status: [0] }); say() }
  for (const i of items) {
    if (i.message) say(`${i.status === 'error' ? FAIL_GLYPH : '!'} ${i.id}: ${i.message}`)
    for (const x of i.issues ?? []) say(`${x.level === 'error' ? FAIL_GLYPH : '!'} ${i.id}  ${x.path}: ${x.message}`)
  }
  for (const m of res.missingReferences) say(`! Missing reference: ${m.from} → ${m.to}`)
  for (const w of res.warnings) say(`! ${w}`)
  const c = res.counts
  const extra = [res.schema.applied !== 'none' ? `schema ${res.schema.applied}` : '', res.settings ? 'settings applied' : '', res.comments ? `${plural(res.comments.restored, 'comment')}` : '', res.safetySnapshot ? `safety snapshot ${res.safetySnapshot}` : ''].filter(Boolean)
  say(`${res.dryRun ? 'Dry run (nothing written): ' : `${c.error ? FAIL_GLYPH : '✓'} Imported ${res.format} archive into ${res.dataset}: `}${c.create} create, ${c.update} update, ${c.unchanged} unchanged, ${c.skip} skip, ${c.error} error${extra.length ? `; ${extra.join(', ')}` : ''}`)
  return c.error ? 1 : 0
}

// ------------------------------------------------------------------------------------------------ backup

async function backupCmd(sub: string, id: string | undefined, v: Vals, r: Remote | null): Promise<number> {
  // Without --target: a snapshot's own target; for a new one, the server disk or the first target of the organization's
  // backup policy (TES-925). The server decides.
  const target = s(v.target)
  const dryRun = !!v['dry-run']
  if (['show', 'delete', 'restore'].includes(sub)) need(id, `backup ${sub} <id>`)
  if (sub === 'restore' && v['new-project']) return newProjectCmd(id!, v, r)
  if (sub === 'list' && !r && s(v.project)) { const n = await deletedSnapshotsCmd(v); if (n !== null) return n }
  const retention = sub === 'prune' ? retentionFlags(v) : undefined
  const local = r ? null : await openApp(v, `separe backup ${sub} without --url`)
  const ops = local ? srv('separe backup').dataops(local.app) : null
  const pid = local?.pid ?? r!.project!
  const p = (path: string) => projectPath(r!, path)
  const enc = encodeURIComponent
  const holds = () => ops!.snapshots.holding(pid, id!, target)
  switch (sub) {
    case 'create': {
      const make = async () => (r ? (await remoteJson(r, 'POST', p('/snapshots'), { body: { target, datasets: list(v.datasets), label: s(v.label) } })).snapshot : await ops!.snapshots.create(pid, { target, datasets: list(v.datasets), label: s(v.label) }))
      const snap = v.json ? await make() : await withProgress('Taking a snapshot', make, 'Took the snapshot')
      print(v, snap, success(`Created snapshot ${snap.id} on ${target ?? snap.targetId}`) + `\n  ${snap.summary.datasets.map((d: any) => `${d.name} (${plural(d.documents, 'document')})`).join(', ')}, ${plural(snap.summary.assets, 'asset')}` + (snap.uploadedAssets !== undefined ? ` (${snap.uploadedAssets} uploaded, ${snap.reusedAssets} already on the target)` : ''))
      return 0
    }
    case 'list': {
      const all = r ? (await remoteJson(r, 'GET', p('/snapshots'), { query: { target: s(v.target), rescan: v.rescan ? '1' : undefined } })).snapshots : await ops!.snapshots.list(pid, { target: s(v.target), rescan: !!v.rescan })
      if (v.json || !all.length) print(v, all, 'No snapshots')
      else printTable(all.map((x: any) => [x.id, x.targetId, x.kind, minute(x.createdAt), x.summary.datasets.map((d: any) => `${d.name}:${d.documents}`).join(' '), x.label ?? '']), { header: ['ID', 'TARGET', 'KIND', 'CREATED', 'DOCUMENTS', 'LABEL'] })
      return 0
    }
    case 'show': {
      // TES-818: one command for a snapshot: what it holds, how it differs (--against), the archive itself (--out).
      if (s(v.out)) {
        const out = outPath(s(v.out)!, `snapshot-${id}.tar.gz`)
        if (r) { const res = await remoteFetch(r, 'GET', p(`/snapshots/${enc(id!)}/download`), { query: { target }, headers: { accept: 'application/gzip' } }); await pipeline(Readable.fromWeb(res.body as never), createWriteStream(out, PRIVATE_FILE)) }
        else {
          const { source, cleanup } = await ops!.snapshots.exportSource(pid, id!, holds())
          try { const { stream, done } = srv('separe backup show').streamExport(source); await pipeline(stream, createWriteStream(out, PRIVATE_FILE)); await done } finally { cleanup() }
        }
        print(v, { id, file: out, bytes: statSync(out).size }, success(`Wrote ${out} (${kb(statSync(out).size)})`))
        return 0
      }
      const against = s(v.against)
      if (!against) {
        const x = r ? await remoteJson(r, 'GET', p(`/snapshots/${enc(id!)}`), { query: { target } }) : await ops!.snapshots.inspect(pid, id!, holds())
        print(v, x, renderSnapshot(x))
        return 0
      }
      const d = r ? await remoteJson(r, 'GET', p(`/snapshots/${enc(id!)}/diff`), { query: { target, against } }) : await ops!.snapshots.diff(pid, id!, { target: holds(), against })
      print(v, d, `${id} → ${against}: schema ${plural(d.schema.changes, 'change')}${d.schema.breaking ? ' (breaking)' : ''}\n` + d.datasets.map((x: any) => `  ${x.name}: ${x.added} added, ${x.changed} changed, ${x.removed} removed, ${x.unchanged} unchanged\n` +
        x.changes.slice(0, 20).map((c: any) => `    ${c.op.padEnd(8)} ${c.id}${c.fields ? ` (${c.fields.join(', ')})` : ''}`).join('\n')).join('\n'))
      return 0
    }
    case 'restore': {
      // TES-467: the one confirmation rule (src/cli/confirm.ts); before 0.59 this exited 2 without --dry-run or --yes.
      if (!(await confirmDestructive(`the content of ${list(v.datasets)?.join(', ') ?? 'the snapshot\'s datasets'} with snapshot ${id} (a safety snapshot is taken first)`, { yes: !!v.yes, dryRun, json: !!v.json, command: 'separe backup restore', preview: true }))) { console.error(CANCELLED); return 1 }
      const body = { target, datasets: list(v.datasets), ids: list(v.ids), schema: v['no-schema'] ? false : undefined, settings: !!v.settings, dryRun, ...(v['no-redirects'] ? { redirects: false } : {}) } // TES-750
      const res = r ? await remoteJson(r, 'POST', p(`/snapshots/${enc(id!)}/restore`), { body }) : await ops!.restore(pid, id!, { ...body, target: holds(), author: 'cli' })
      print(v, res, `${dryRun ? `Dry run (nothing written): the restore of ${id}` : success(`Restored ${id}`)}\n  schema: ${res.schema}\n${res.safetySnapshot ? `  safety snapshot: ${res.safetySnapshot}\n` : ''}` +
        res.datasets.map((d: any) => `  ${d.dataset}: ${d.upserted} upserted, ${d.deleted} deleted, ${d.unchanged} unchanged${d.comments ? `; comments ${d.comments.restored} restored, ${d.comments.skipped} skipped, ${d.comments.removed} removed` : ''}${d.redirects ? `; redirects ${d.redirects.restored} restored, ${d.redirects.removed} removed, ${d.redirects.unchanged} unchanged` : ''}`).join('\n'))
      return 0
    }
    case 'delete': {
      const at = target ?? (ops ? holds() : undefined)
      if (!(await confirmDestructive(`snapshot ${id}${at ? ` on target ${at}` : ''}`, { yes: !!v.yes, json: !!v.json, command: 'separe backup delete' }))) { console.error(CANCELLED); return 1 }
      if (r) await remoteJson(r, 'DELETE', p(`/snapshots/${enc(id!)}`), { query: { target } }); else await ops!.snapshots.delete(pid, id!, holds(), { organizationAdmin: true }) // the server's operator
      print(v, { deleted: { id, ...(at ? { target: at } : {}) } }, success(`Deleted snapshot ${id}${at ? ` on ${at}` : ''}`))
      return 0
    }
    case 'prune': {
      const what = retention ? `the snapshots on target ${target ?? 'local'} beyond ${Object.entries(retention).map(([k, n]) => `${k.replace(/^keep/, 'keep-').toLowerCase()} ${n}`).join(', ')}, and the files no snapshot uses` : `the files on target ${target ?? 'local'} that no snapshot uses`
      if (!(await confirmDestructive(what, { yes: !!v.yes, json: !!v.json, command: 'separe backup prune' }))) { console.error(CANCELLED); return 1 }
      const res = r ? await remoteJson(r, 'POST', p('/snapshots/prune'), { body: { target, retention } }) : await ops!.prune(pid, target ?? 'local', { retention, organizationAdmin: true })
      print(v, res, success(`${res.retention ? `Deleted ${plural(res.retention.deleted.length, 'snapshot')} and removed` : 'Removed'} ${plural(res.deletedBlobs, 'unreferenced file')}, kept ${res.keptBlobs}${res.skipped ? ` (${res.skipped})` : ''}`))
      return 0
    }
  }
  return 1
}

/** TES-925: who asks on the server's own command line: its operator, for the organization the server's records name. */
async function operator(app: App, v: Vals, project: string): Promise<{ organizationId: string; instanceAdmin: true }> {
  const { orgs } = app.identity, named = s(v.organization)
  const org = named ? orgs.get(named) ?? orgs.bySlug(named) : undefined
  if (named && !org) throw new CliError(`Organization ${named} not found`, { code: 'not_found', hint: `Organizations: ${orgs.list().map((o) => `${o.slug} (${o.name})`).join(', ')}` })
  const id = org?.id ?? await srv('separe backup').organizationOfSource(app, project) ?? (orgs.count() === 1 ? orgs.list()[0].id : null)
  if (!id) throw new CliError(`Nothing on this server says which organization project ${project} belonged to`, { code: 'bad_request', hint: `Pass --organization: ${orgs.list().map((o) => o.slug).join(', ')}` })
  return { organizationId: id, instanceAdmin: true }
}

/** TES-925: `backup restore <id> --new-project`: a new project from a snapshot, also of a project that is deleted. */
async function newProjectCmd(id: string, v: Vals, r: Remote | null): Promise<number> {
  if (r) throw new CliError('A new project from a snapshot is made in the Studio, or on the server itself', { code: 'server_only', hint: 'Studio: Organization settings › Backups. On the server: separe-server backup restore <id> --project <id> --new-project' })
  const wrong = ['datasets', 'ids', 'no-schema', 'settings', 'no-redirects'].filter((k) => v[k] !== undefined)
  if (wrong.length) throw new CliError(`--${wrong[0]} does not go with --new-project`, { code: 'bad_request', hint: 'A new project gets the whole snapshot. Options: --name, --project, --organization, --target, --dry-run, --json' })
  const what = 'separe backup restore --new-project', app = await openServer(what), dryRun = !!v['dry-run']
  const project = s(v.project) ?? localServer(what).localProjectId(app, undefined)
  const res = await srv(what).newProjectFromSnapshot(app, await operator(app, v, project), { projectId: project, snapshotId: id, target: s(v.target), name: s(v.name), dryRun, owner: null, author: 'cli', actor: { kind: 'system', id: null, label: 'CLI' } })
  const b = res.brings, lines = (items: typeof res.off) => items.map((x) => `  ${x.title}${x.count ? ` (${x.count} in the original)` : ''}: ${x.note}`)
  print(v, res, [
    dryRun ? `Dry run (nothing written): a new project "${res.name}" from ${id} of ${res.source.name}` : success(`Made the project "${res.name}" (${res.project!.id}) from ${id} of ${res.source.name}`),
    'Comes along:',
    ...b.datasets.map((d) => `  Dataset ${d.name} (${d.visibility}): ${plural(d.documents, 'document')}${d.drafts ? `, ${plural(d.drafts, 'draft')}` : ''}`),
    `  Project: ${plural(b.types, 'type')}, ${plural(b.files, 'file')}, ${plural(b.comments, 'comment')}, ${plural(b.discussions, 'discussion')}, ${plural(b.redirects, 'redirect')}, ${plural(b.roles, 'custom role')}`,
    ...(res.filesMissing ? [`  ${plural(res.filesMissing, 'file')} of the snapshot ${res.filesMissing === 1 ? 'is' : 'are'} missing`] : []),
    'Off in the new project:', ...lines(res.off), 'Not in the new project:', ...lines(res.notBrought),
    ...res.warnings.map((w) => `! ${w}`), ...(res.project ? [`Open it: ${res.project.url}`] : []),
  ].join('\n'))
  return 0
}

/** TES-925: the snapshots of a project that is deleted, which `backup restore --new-project` can use; null for a live one. */
async function deletedSnapshotsCmd(v: Vals): Promise<number | null> {
  const what = 'separe backup list without --url', app = await openServer(what), project = s(v.project)!
  if (app.admin.project(project) || (!s(v.organization) && !await srv(what).organizationOfSource(app, project))) return null
  const by = await operator(app, v, project), { snapshots, unreadable } = await srv(what).sourceSnapshots(app, by, await srv(what).sourceProject(app, by, project))
  if (v.json || !snapshots.length) print(v, snapshots, 'No snapshots')
  else printTable(snapshots.map((x) => [x.id, x.targetId, x.kind, minute(x.createdAt), x.datasets.map((d) => `${d.name}:${d.documents}`).join(' '), x.label]), { header: ['ID', 'TARGET', 'KIND', 'CREATED', 'DOCUMENTS', 'LABEL'] })
  for (const u of unreadable) console.error(`Target ${u.name} did not answer: ${u.error}`)
  return 0
}

/** `backup send`: a snapshot to another Separe server through a `separe` target (restored there). */
async function sendCmd(v: Vals, r: Remote | null): Promise<number> {
  const target = s(v.target)
  if (!target) throw new CliError('separe backup send needs --target: the name of a "separe" target', { code: 'bad_request', hint: 'separe backup send --target staging-server --dry-run' })
  const dryRun = !!v['dry-run']
  const body = { target, datasets: list(v.datasets), snapshotId: s(v.snapshot), schema: !v['no-schema'], settings: !v['no-settings'], dryRun }
  const res = r ? await remoteJson(r, 'POST', projectPath(r, '/copy-to-server'), { body }) : await (async () => { const { app, pid } = await openApp(v, 'separe backup send without --url'); return srv('separe backup send').dataops(app).copyToServer(pid, target, body) })()
  print(v, res, `${dryRun ? `Dry run (nothing written there): snapshot ${res.snapshotId} to ${res.target}` : success(`Sent snapshot ${res.snapshotId} to ${res.target}`)}\n` + (res.remote.datasets ?? []).map((d: any) => `  ${d.dataset}: ${d.upserted} upserted, ${d.deleted} deleted, ${d.unchanged} unchanged`).join('\n') +
    (res.remote.safetySnapshot ? `\n  remote safety snapshot: ${res.remote.safetySnapshot}` : ''))
  return 0
}

/** Whether `backup targets|schedule` got one of its actions; without one it prints the group's help, a wrong one is an error. */
function subOf(group: string, sub: string | undefined, actions: string[]): void {
  if (!sub) throw new CliError(`separe backup ${group} needs an action`, { code: 'bad_request', hint: `separe backup ${group} ${actions.join(' | ')}; separe backup --help shows the options` })
  if (!actions.includes(sub)) throw new CliError(`Unknown command: separe backup ${group} ${sub}`, { code: 'unknown_command', hint: `separe backup ${group} ${actions.join(' | ')}; separe backup --help shows the options` })
}

async function targetsCmd(pos: string[], v: Vals, r: Remote | null): Promise<number> {
  if (r) throw new CliError('separe backup targets runs where the server is installed', { code: 'server_only', hint: 'Over HTTP: separe api GET targets (or POST, DELETE targets/<name>)' })
  const [sub, name] = pos
  subOf('targets', sub, ['list', 'add', 'test', 'remove'])
  const { app, pid } = await openApp(v, 'separe backup targets')
  const ops = srv('separe backup targets').dataops(app)
  if (sub === 'list') { const all = ops.listTargets(pid); print(v, all, all.length ? () => printTable(all.map((t) => [t.name, t.kind, t.encrypt ? 'yes' : 'no', t.lastTest ? (t.lastTest.ok ? 'ok' : 'failed') : 'never', t.lastTest && !t.lastTest.ok ? t.lastTest.message : '']), { header: ['NAME', 'KIND', 'ENCRYPTED', 'TEST', 'PROBLEM'], status: [3] }) : 'No targets'); return 0 }
  if (sub === 'add') {
    const cfg = s(v.config)
    const config = !cfg ? {} : cfg.startsWith('@') ? readJsonFile(resolve(cfg.slice(1)), cfg.slice(1)) : (() => { try { return JSON.parse(cfg) } catch (e) { throw new CliError(`--config is not valid JSON: ${(e as Error).message}`, { code: 'bad_flag', hint: "Pass --config '{\"bucket\":\"…\"}' or --config @target.json" }) } })()
    const t = ops.createTarget(pid, { name: s(v.name), kind: s(v.kind), encrypt: !!v.encrypt, config: config as Record<string, unknown> })
    print(v, t, success(`Added the target ${t.name} (${t.kind})`))
    return 0
  }
  if (sub === 'test') { const t = await ops.testTarget(pid, name ?? 'local'); print(v, t, t.ok ? success(`The target ${name ?? 'local'} works: ${t.message}`) : `${FAIL_GLYPH} The target ${name ?? 'local'} failed: ${t.message}`); return t.ok ? 0 : 1 }
  ops.deleteTarget(pid, need(name, 'backup targets remove <name>'))
  print(v, { removed: { name } }, success(`Removed the target ${name}`))
  return 0
}

async function scheduleCmd(pos: string[], v: Vals, r: Remote | null): Promise<number> {
  if (r) throw new CliError('separe backup schedule runs where the server is installed', { code: 'server_only', hint: 'Over HTTP: separe api GET schedules (or POST, DELETE schedules/<id>)' })
  const [sub, id] = pos
  subOf('schedule', sub, ['list', 'add', 'run', 'remove'])
  const retention = retentionFlags(v)
  const { app, pid } = await openApp(v, 'separe backup schedule')
  const ops = srv('separe backup schedule').dataops(app)
  if (sub === 'list') { const all = ops.listSchedules(pid); print(v, all, all.length ? () => printTable(all.map((x) => [x.id, x.name, x.cron, x.targetId, minute(x.nextRunAt) || '-', x.lastStatus ?? '-']), { header: ['ID', 'NAME', 'CRON', 'TARGET', 'NEXT RUN', 'LAST'], status: [5] }) : 'No schedules'); return 0 }
  if (sub === 'add') { const x = ops.createSchedule(pid, { name: s(v.name), cron: s(v.cron), target: s(v.target), datasets: list(v.datasets), retention }); print(v, x, success(`Added the schedule ${x.id} (${x.cron}), next run ${minute(x.nextRunAt)} UTC`)); return 0 }
  if (sub === 'run') {
    const x = ops.store.schedule(pid, need(id, 'backup schedule run <id>'))
    if (!x) throw new CliError(`Schedule ${id} not found`, { code: 'not_found', hint: 'separe backup schedule list shows the ids' })
    const snap = await ops.runScheduleNow(x)
    print(v, snap, success(`Created snapshot ${snap?.id}`))
    return 0
  }
  ops.deleteSchedule(pid, need(id, 'backup schedule remove <id>'))
  print(v, { removed: { id } }, success(`Removed the schedule ${id}`))
  return 0
}

// ------------------------------------------------------------------------------------------------ migration

async function migrationCmd(sub: string, pos: string[], v: Vals, r: Remote | null): Promise<number> {
  const dryRun = !!v['dry-run']
  if (sub === 'run') {
    const file = pos[0]
    if (!file || !existsSync(file)) throw new CliError(file ? `No such file: ${file}` : 'separe migration run needs a defineMigration() module', { code: 'bad_request', hint: 'separe migration run migrations/split-name.js --dry-run' })
    const { loadMigration, runMigration, localAdapter } = localEngine('separe migration run', 'separe migration rename-field runs over HTTP.')
    const def = await loadMigration(file)
    let adapter, datasets: string[]
    if (r) {
      adapter = remoteAdapter(r)
      datasets = datasetsFlag(v) ?? ['production']
    } else {
      const { app, pid } = await openApp(v, 'separe migration run without --url')
      adapter = localAdapter(app, pid, 'cli:migration')
      datasets = datasetsFlag(v) ?? [app.project(pid).settings.defaultDataset]
    }
    const sums: MigrationSummary[] = []
    try {
      for (const ds of datasets) {
        sums.push(await runMigration(def, adapter, { dataset: ds, dryRun }))
        if (!v.json) say(summaryText(sums.at(-1)!))
      }
    } finally {
      // One JSON document: the summary of the one dataset, or { datasets } with a summary each (also of the ones done
      // before a later one failed).
      if (v.json && sums.length) print(v, datasets.length === 1 ? sums[0] : { datasets: sums }, '')
    }
    return sums.some((x) => x.errors.length) ? 1 : 0
  }
  const type = s(v.type), from = s(v.from), to = s(v.to)
  if (!type || !from || !to) throw new CliError('separe migration rename-field needs --type, --from and --to', { code: 'bad_request', hint: 'separe migration rename-field --type post --from summary --to excerpt --dry-run' })
  const body = { type, from, to, datasets: datasetsFlag(v), schema: !v['no-schema'], dryRun }
  const res = r ? await remoteJson(r, 'POST', projectPath(r, '/migrate/rename-field'), { body }) : await (async () => { const { app, pid } = await openApp(v, 'separe migration rename-field without --url'); return srv('separe migration rename-field').renameField(app, pid, { ...body, author: 'cli' }) })()
  const failed = res.datasets.some((d: MigrationSummary) => d.errors.length)
  print(v, res, [`${dryRun ? `Dry run (nothing written): ${type}.${from} → ${to}` : `${failed ? FAIL_GLYPH : '✓'} Renamed ${type}.${from} to ${to}`}${res.snapshot ? ` (snapshot ${res.snapshot})` : ''}${res.schemaUpdated ? ', schema updated' : ''}`, ...res.datasets.map((d: MigrationSummary) => summaryLines(d, '  '))].join('\n'))
  return failed ? 1 : 0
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

/** What a content migration did to one dataset: `<dataset>: <counts>`, and an error per line under it. */
function summaryLines(s: MigrationSummary, indent = ''): string {
  return [`${indent}${s.dataset}: ${s.scanned} scanned, ${s.changed} changed, ${plural(s.mutations, 'mutation')} in ${plural(s.transactions, 'transaction')}${s.snapshot ? `, snapshot ${s.snapshot}` : ''}`,
    ...s.errors.slice(0, 20).map((e) => `${indent}  ${FAIL_GLYPH} ${e.id ? `${e.id}: ` : ''}${e.message}`), ...(s.errors.length > 20 ? [`${indent}  … and ${s.errors.length - 20} more (--json prints them all)`] : [])].join('\n')
}
/** The result line of `migration run` for one dataset. */
const summaryText = (s: MigrationSummary): string => (s.dryRun ? `Dry run (nothing written): ${s.title} on ` : `${s.errors.length ? FAIL_GLYPH : '✓'} ${s.title} on `) + summaryLines(s)

/** What a snapshot holds, for a person (the JSON with --json). */
function renderSnapshot(x: any): string {
  const snap = x.snapshot ?? x
  const lines = [`Snapshot ${snap.id ?? ''}${snap.label ? ` "${snap.label}"` : ''} on ${snap.targetId ?? ''}${snap.createdAt ? `, ${minute(snap.createdAt)}` : ''}`]
  for (const d of snap.summary?.datasets ?? []) lines.push(`  ${d.name}: ${plural(d.documents, 'document')}`)
  if (snap.summary?.assets !== undefined) lines.push(`  ${plural(snap.summary.assets, 'asset')}`)
  lines.push(`Next: separe backup show ${snap.id ?? '<id>'} --against live (what a restore changes)`)
  return lines.join('\n')
}

/** Uploads a file to a presigned URL (PUT, the bytes as they are): `separe dataset export --put`. */
async function putToUrl(url: string, file: string): Promise<void> {
  const res = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/gzip' }, body: new Uint8Array(readFileSync(file)) as BodyInit })
  await res.body?.cancel()
  if (!res.ok) throw new CliError(`PUT to the presigned URL failed: HTTP ${res.status}`, { code: 'upload_failed', hint: 'Check that the URL is presigned for PUT and has not expired' })
}

// ------------------------------------------------------------------------------------------------ Notion (TES-482, TES-654)

/**
 * `separe dataset import <export.zip>`: a Notion export (Markdown & CSV) into one dataset, on this server's database
 * (local) or through POST /p/:pid/v1/import/:dataset/notion (remote). A dry run prints the mapping report first; the
 * import writes drafts (--as published publishes them). Importing again (ids notion-<Notion id>) leaves pages unchanged
 * in Notion alone, edits made in Separe included (--conflict overwrite replaces them). Guide: docs/guides/migrating/notion.md
 */
export async function importNotionFile(file: string, v: Vals, remote: Remote | null): Promise<number> {
  for (const flag of ['schema', 'settings', 'source-dataset', 'allow-remote-assets']) {
    if (v[flag] !== undefined) throw new CliError(`--${flag} is for archives (.tar.gz, NDJSON)`, { code: 'bad_request', hint: 'A Notion export takes --page-type, --columns, --conflict overwrite and --as published' })
  }
  const conflict = s(v.conflict), as = s(v.as)
  if (conflict && conflict !== 'skip' && conflict !== 'overwrite') throw new CliError(`--conflict ${conflict} is for archives; a Notion export takes skip or overwrite`, { code: 'bad_flag', hint: 'separe dataset import export.zip --conflict overwrite' })
  if (as && as !== 'draft' && as !== 'published') throw new CliError(`--as ${as} is for archives; a Notion export takes draft or published`, { code: 'bad_flag', hint: 'separe dataset import export.zip --as published' })
  const publish = as === 'published', overwrite = conflict === 'overwrite'
  if (overwrite && !(await confirmDestructive(`the documents an earlier import of ${file} created, edits made in Separe included (--conflict overwrite)`, { yes: !!v.yes, dryRun: !!v['dry-run'], json: !!v.json, command: 'separe dataset import --conflict overwrite', preview: true }))) { console.error(CANCELLED); return 1 }
  let columns: Record<string, Record<string, string>> | undefined
  const c = s(v.columns)
  if (c) {
    try { columns = JSON.parse(c.startsWith('@') ? readFileSync(resolve(c.slice(1)), 'utf8') : c) } catch (e) { throw new CliError(`--columns is not JSON: ${(e as Error).message}`, { code: 'bad_request', hint: '--columns \'{"Tasks": {"Status": "status"}}\' or --columns @columns.json' }) }
  }
  const dryRun = !!v['dry-run']
  const bytes = new Uint8Array(readFileSync(file))
  let r: NotionImportReport
  if (remote) {
    const pid = remoteProject(remote, 'Remote mode needs --url, --project and --token (or SEPARE_TOKEN)')
    remoteToken(remote, 'Remote mode needs a token with content:write')
    // Without --dataset: the project's default dataset, as the local import and the other commands use.
    const dataset = s(v.dataset) ?? (await remoteJson<{ project: { settings: { defaultDataset: string } } }>(remote, 'GET', `/v1/projects/${encodeURIComponent(pid)}`, { authHint: 'Finding the default dataset needs content:read; or pass --dataset' })).project.settings.defaultDataset
    r = await remoteJson(remote, 'POST', `/p/${encodeURIComponent(pid)}/v1/import/${encodeURIComponent(dataset)}/notion`, {
      query: { dryRun: dryRun ? '1' : undefined, pageType: s(v['page-type']), publish: publish ? '1' : undefined, overwrite: overwrite ? '1' : undefined, columns: columns ? JSON.stringify(columns) : undefined },
      raw: { body: bytes as never, type: 'application/zip' },
    }) as NotionImportReport
  } else {
    const { app, pid } = await openApp(v, 'separe dataset import without --url')
    const { systemCtx, importNotion } = srv('separe dataset import')
    const project = app.project(pid)
    r = await importNotion(app, systemCtx(app, project, app.dataset(project, s(v.dataset)), 'cli'), bytes, { dryRun, pageType: s(v['page-type']), publish, overwrite, columns: columns as never })
    if (!r.dryRun) app.activity.record({ action: 'dataops.import_notion', projectId: pid, dataset: r.dataset, details: { documents: r.documents, transactionIds: r.transactionIds ?? [] }, actor: { kind: 'system', id: 'cli', label: 'separe dataset import' } })
  }
  print(v, r, notionReport(r))
  return 0
}

/** The report for a person: the source, the types (with their fields), the documents, files and what falls back. */
export function notionReport(r: NotionImportReport): string {
  const out: string[] = []
  out.push(`${r.dryRun ? 'Dry run (nothing written)' : '✓ Imported'} into ${r.dataset}: ${r.source.pages} pages, ${r.source.databases} databases (${r.source.rows} rows), ${r.source.files} files in the export`)
  out.push('', 'Types:')
  for (const t of r.types) {
    out.push(`  ${t.action === 'create' ? '+' : '='} ${t.name} (${t.source === 'pages' ? 'pages' : `database “${t.title}”`})${t.action === 'reuse' ? ', exists' : ''}`)
    for (const f of t.fields) if (f.column || t.action === 'create') out.push(`      ${f.name.padEnd(22)} ${f.type}${f.column ? `  ← ${f.column}${f.kind ? ` (${f.kind})` : ''}` : ''}`)
  }
  const d = r.documents
  out.push('', `Documents: ${d.create} create, ${d.update} update, ${d.unchanged} unchanged, ${d.conflict} conflict (${Object.entries(d.byType).map(([t, n]) => `${t} ${n}`).join(', ')})`)
  out.push(`Files: ${r.assets.files} (${r.assets.images} images, ${Math.round(r.assets.bytes / 1024)} KB)${r.dryRun ? '' : `, ${r.assets.uploaded} uploaded`}`)
  out.push(`Links: ${r.links.rewritten} to imported pages, ${r.links.unresolved} not resolved`)
  const u = Object.entries(r.unsupported)
  if (u.length) { out.push('', 'Fell back or left out:'); for (const [k, x] of u) out.push(`  ${k.padEnd(24)} ${String(x.count).padStart(4)}  e.g. ${x.example}`) }
  if (r.warnings.length) { out.push('', 'Warnings:'); for (const w of r.warnings) out.push(`  ${w.code}: ${w.message}`) }
  if (r.source.skipped.length) { out.push('', 'Skipped:'); for (const x of r.source.skipped) out.push(`  ${x.reason}: ${x.path}`) }
  if (r.invalid.length) out.push('', `! ${plural(r.invalid.length, 'document')} with validation errors: kept as ${r.invalid.length === 1 ? 'a draft' : 'drafts'} (fix ${r.invalid.length === 1 ? 'it' : 'them'} in the Studio).`)
  if (r.published !== undefined) out.push('', `Published: ${r.published}`)
  return out.join('\n')
}
