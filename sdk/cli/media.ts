// SPDX-License-Identifier: MIT

// TES-707: `separe media warm`: make the image sizes websites ask for before the first visitor does (after an import,
// a restore, or in a deploy). Remote over HTTP (POST /p/:projectId/v1/assets/:dataset/warm, a token with assets:write)
// or local on this machine's data directory, where the command waits until the sizes are made (no server keeps going
// after it). docs/guides/images-and-media/delivery.md#sizes-before-the-first-visitor
// TES-705: `separe media upload <file…>`: each file to POST /p/:projectId/v1/assets/{images|files}/:dataset (images by
// their extension, --kind to choose), printing the asset ids to reference. docs/reference/cli/content.md#media
import { readFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import { parseArgs, refuseFlags, str } from './args.ts'
import type { App } from '../../src/server/context.ts'
import { CliError, printError, formatHelp, say } from './tty.ts'
import { apiTarget, loadSiteConfig, type CliApi } from './remote.ts'

export const MEDIA_SUBCOMMANDS = ['warm', 'upload']
/** The flags of one subcommand only (refuseFlags). */
const MEDIA_FLAGS: Record<string, string[]> = {
  alt: ['upload'], title: ['upload'], folder: ['upload'], kind: ['upload'],
  document: ['warm'], assets: ['warm'], all: ['warm'], 'dry-run': ['warm'], wait: ['warm'],
}

const HELP = `Media

  separe media upload <file> [<file> …] [--alt <text>] [--title <text>] [--folder <id or path>] [--kind image|file] [--dataset <name>] [--json]

  Uploads each file to the media library and prints its asset id (image-… or file-…), the id a document's
  image or file field references. Images (jpg, png, webp, avif, gif, svg) become image assets, everything
  else file assets; --kind chooses. The same bytes uploaded again give the existing asset. --alt and --title
  apply to every file; --folder puts new files in a media folder ("Brand/Campaign" or its fld_ id).

  separe media warm --document <id> | --assets <id,id,…> | --all [--dataset <name>] [--dry-run] [--wait] [--json]

  Makes the image sizes websites ask for (the width ladder as AVIF and WebP, field crops, the plain URL's rendition)
  in the background on the server, behind visitors. --dry-run counts the sizes that would be made. --wait answers
  when they are made (always on a local data directory).

Target: --url <cms> --project <id> --token <token with assets:write> (both subcommands) (else the api block of separe.config.*, then SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_TOKEN)
        or local: --project <id> on this machine's data directory (as the instance admin).
--dataset defaults to SEPARE_DATASET, else production.`

interface WarmReport {
  dryRun: boolean; dataset: string; images: number; sizes: number; cached: number; toMake?: number
  queued?: number; pending?: number; dropped?: number; cacheFull?: number; made?: number
  skipped: { id: string; reason: string }[]; skippedCount: number
}

export interface MediaCliDeps {
  app?: App
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  cwd?: string
  /** Where the errors of `upload` go (default: standard error, so `separe media upload … --json > out.json` never hides them). */
  error?: (line: string) => void
}

export async function mediaCli(argv: string[], print: (line: string) => void = say, deps: MediaCliDeps = {}): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' }, dataset: { type: 'string' },
      document: { type: 'string' }, assets: { type: 'string' }, all: { type: 'boolean' },
      'dry-run': { type: 'boolean' }, wait: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      alt: { type: 'string' }, title: { type: 'string' }, folder: { type: 'string' }, kind: { type: 'string' },
    } })
  } catch (e) { printError(e, { print }); return 1 }
  const { values: v, positionals } = parsed
  const [sub, ...files] = positionals
  if (v.help || !sub) { print(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (!MEDIA_SUBCOMMANDS.includes(sub)) { printError(new CliError(`Unknown command: separe media ${sub}`, { code: 'unknown_command', hint: `separe media --help shows the subcommands and options` }), { print }); return 1 }
  if (sub === 'upload') return upload(files, v, print, deps)
  let api: CliApi | undefined
  try {
    refuseFlags(v, 'media', sub, MEDIA_FLAGS)
    const picked = [str(v.document) ? 'document' : '', str(v.assets) ? 'assets' : '', v.all ? 'all' : ''].filter(Boolean)
    if (picked.length !== 1) throw new CliError('Say which images to warm: --document <id>, --assets <id,id,…> or --all', { code: 'bad_request', hint: 'separe media warm --all --dry-run counts the sizes of every published image of the dataset' })
    const dataset = encodeURIComponent(str(v.dataset) ?? process.env.SEPARE_DATASET ?? 'production')
    api = await apiTarget(v, await loadSiteConfig(v, deps.cwd ?? process.cwd()), deps, { tokenHint: 'Warming image sizes needs a token with assets:write (an editor token): pass --token, or set SEPARE_TOKEN', command: 'separe media warm' })
    const local = api.label.startsWith('local ')
    const dryRun = !!v['dry-run']
    const body = {
      ...(str(v.document) ? { documentId: str(v.document) } : {}),
      ...(str(v.assets) ? { assetIds: str(v.assets)!.split(',').map((x) => x.trim()).filter(Boolean) } : {}),
      ...(v.all ? { all: true } : {}),
      ...(dryRun ? { dryRun: true } : {}),
      ...(!dryRun && (v.wait || local) ? { wait: true } : {}),
    }
    const r = await api.request<WarmReport>('POST', `/p/${encodeURIComponent(api.project)}/v1/assets/${dataset}/warm`, body)
    if (v.json) { print(JSON.stringify(r, null, 2)); return 0 }
    print(summary(r, api.label))
    return 0
  } catch (e) {
    printError(e, { print })
    return 1
  } finally {
    api?.close()
  }
}

function summary(r: WarmReport, label: string): string {
  const lines = [`${r.images} image${r.images === 1 ? '' : 's'} in ${r.dataset} (${label}): ${r.sizes} size${r.sizes === 1 ? '' : 's'}, ${r.cached} already made`]
  if (r.dryRun) lines.push(`Dry run: ${r.toMake ?? 0} would be made`)
  else {
    lines.push(`✓ Queued ${r.queued ?? 0}${r.pending ? `, ${r.pending} already queued` : ''}${r.made !== undefined ? `; made ${r.made}` : ''}`)
    if (r.dropped) lines.push(`! ${r.dropped} not queued: the background queue is full. Run the command again later.`)
    if (r.cacheFull) lines.push(`! ${r.cacheFull} not queued: the image cache is above 80 % of SEPARE_IMAGE_CACHE_MB. Give it more room, or these are made on request.`)
  }
  if (r.skippedCount) lines.push(`Skipped ${r.skippedCount}: ${r.skipped.slice(0, 5).map((s) => `${s.id} (${s.reason})`).join(', ')}${r.skippedCount > 5 ? ', …' : ''}`)
  return lines.join('\n')
}

// ------------------------------------------------------------------------------------------------ upload

/** The extensions uploaded as images (what the server accepts as one: jpeg, png, webp, avif, gif, svg). */
const IMAGE_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml' }
const FILE_TYPES: Record<string, string> = { '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json', '.zip': 'application/zip' }

interface Uploaded { file: string; id?: string; url?: string; deduplicated?: boolean; document?: Record<string, unknown>; error?: { code?: string; message: string; hint?: string } }

async function upload(files: string[], v: Record<string, unknown>, print: (line: string) => void, deps: MediaCliDeps): Promise<number> {
  let api: CliApi | undefined
  const error = deps.error ? { print: deps.error } : {}
  try {
    refuseFlags(v, 'media', 'upload', MEDIA_FLAGS, { 'dry-run': 'An upload has no dry run: the same bytes uploaded twice give one asset' })
    if (!files.length) throw new CliError('Usage: separe media upload <file> [<file> …]', { code: 'bad_request', hint: 'Pass the files to upload, e.g. separe media upload hero.jpg brochure.pdf --alt "…"' })
    const kind = str(v.kind)
    if (kind && kind !== 'image' && kind !== 'file') throw new CliError(`--kind ${kind}: expected image or file`, { code: 'bad_flag', hint: 'Without --kind, images go by their extension (jpg, png, webp, avif, gif, svg) and the rest as files' })
    const cwd = deps.cwd ?? process.cwd()
    // Read every file first, so a typo in the last name uploads nothing.
    const inputs = files.map((f) => {
      try { return { file: f, bytes: new Uint8Array(readFileSync(resolve(cwd, f))) } } catch (e) {
        throw new CliError(`Cannot read ${f}: ${(e as Error).message}`, { code: 'bad_request', hint: 'Pass paths of files that exist (relative to this folder)' })
      }
    })
    const dataset = encodeURIComponent(str(v.dataset) ?? process.env.SEPARE_DATASET ?? 'production')
    api = await apiTarget(v, await loadSiteConfig(v, cwd), deps, { tokenHint: 'Uploading needs a token with assets:write (an editor token): pass --token, or set SEPARE_TOKEN', command: 'separe media upload' })
    const out: Uploaded[] = []
    for (const { file, bytes } of inputs) {
      const ext = extname(file).toLowerCase()
      const asImage = kind ? kind === 'image' : ext in IMAGE_TYPES
      const query = { filename: basename(file), altText: str(v.alt), title: str(v.title), folder: str(v.folder) }
      try {
        const r = await api.upload<{ document: Record<string, unknown>; deduplicated?: boolean }>('POST', `/p/${encodeURIComponent(api.project)}/v1/assets/${asImage ? 'images' : 'files'}/${dataset}`,
          { body: bytes, type: IMAGE_TYPES[ext] ?? FILE_TYPES[ext] ?? 'application/octet-stream' }, query)
        out.push({ file, id: String(r.document._id), url: typeof r.document.url === 'string' ? r.document.url : undefined, deduplicated: !!r.deduplicated, document: r.document })
        if (!v.json) print(`✓ ${String(r.document._id)}  ${file}${r.deduplicated ? ' (already in the library)' : ''}`)
      } catch (e) {
        const err = e as CliError
        out.push({ file, error: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) } })
        if (!v.json) printError(new CliError(`${file}: ${err.message}`, { status: err.status, code: err.code, hint: err.hint, details: err.details }), error)
      }
    }
    const failed = out.filter((x) => x.error).length
    if (v.json) print(JSON.stringify(out, null, 2))
    else print(`${out.length - failed} of ${out.length} uploaded to ${decodeURIComponent(dataset)} (${api.label})`)
    return failed ? 1 : 0
  } catch (e) {
    printError(e, { ...error, json: !!v.json })
    return 1
  } finally {
    api?.close()
  }
}
