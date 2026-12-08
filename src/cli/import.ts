// TES-482 (N4), TES-654: a Notion export (Markdown & CSV .zip) into one dataset for `separe dataset import <export.zip>`
// (src/cli/dataops.ts detects the zip), on this server's database (local) or through POST /p/:pid/v1/import/:dataset/notion
// (remote: --url --project --token). A dry run prints the mapping report first; the import itself writes drafts
// (--publish publishes them). Importing again (ids notion-<Notion id>) leaves pages unchanged in Notion alone, edits
// made in Separe included. Guide: docs/guides/migrating/notion.md
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { str as s } from '../../sdk/cli/args.ts'
import { CliError } from '../../sdk/cli/tty.ts'
import { remoteJson, remoteProject, remoteToken, type Remote } from '../../sdk/cli/remote.ts'
import type { App } from '../server/context.ts'
import type { NotionImportReport } from '../dataops/notion/import.ts'

/** `separe dataset import <export.zip>`: the flags of the Notion import (--page-type, --publish, --overwrite, --columns). */
export async function importNotionFile(file: string, v: Record<string, unknown>, remote: Remote | null, local: { open: () => Promise<{ app: App; pid: string }> }): Promise<number> {
  for (const flag of ['conflict', 'as', 'schema', 'settings', 'source-dataset', 'allow-remote-assets']) {
    if (v[flag] !== undefined) throw new CliError(`--${flag} is for archives (.tar.gz, NDJSON); a Notion export takes --page-type, --publish, --overwrite and --columns`, { code: 'bad_request' })
  }
  let columns: Record<string, Record<string, string>> | undefined
  const c = s(v.columns)
  if (c) {
    try { columns = JSON.parse(c.startsWith('@') ? readFileSync(resolve(c.slice(1)), 'utf8') : c) } catch (e) { throw new CliError(`--columns is not JSON: ${(e as Error).message}`, { code: 'bad_request' }) }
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
      query: { dryRun: dryRun ? '1' : undefined, pageType: s(v['page-type']), publish: v.publish ? '1' : undefined, overwrite: v.overwrite ? '1' : undefined, columns: columns ? JSON.stringify(columns) : undefined },
      raw: { body: bytes as never, type: 'application/zip' },
    }) as NotionImportReport
  } else {
    const { systemCtx } = await import('../dataops/core.ts')
    const { importNotion } = await import('../dataops/notion/import.ts')
    const { app, pid } = await local.open()
    const project = app.project(pid)
    r = await importNotion(app, systemCtx(app, project, app.dataset(project, s(v.dataset)), 'cli'), bytes, { dryRun, pageType: s(v['page-type']), publish: !!v.publish, overwrite: !!v.overwrite, columns: columns as never })
    if (!r.dryRun) app.activity.record({ action: 'dataops.import_notion', projectId: pid, dataset: r.dataset, details: { documents: r.documents, transactionIds: r.transactionIds ?? [] }, actor: { kind: 'system', id: 'cli', label: 'separe dataset import' } })
  }
  if (v.json) { console.log(JSON.stringify(r, null, 2)); return 0 }
  console.log(printReport(r))
  return 0
}

/** The report for a person: the source, the types (with their fields), the documents, files and what falls back. */
export function printReport(r: NotionImportReport): string {
  const out: string[] = []
  out.push(`${r.dryRun ? 'Dry run (nothing written)' : 'Imported'} into ${r.dataset}: ${r.source.pages} pages, ${r.source.databases} databases (${r.source.rows} rows), ${r.source.files} files in the export`)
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
  if (r.invalid.length) out.push('', `${r.invalid.length} document(s) have validation errors; they are kept as drafts (fix them in the Studio).`)
  if (r.published !== undefined) out.push('', `Published: ${r.published}`)
  return out.join('\n')
}
