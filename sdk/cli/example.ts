// SPDX-License-Identifier: MIT

// TES-780: `separe example [dir]`: the demo project's website (the Next.js example, examples/next-site) next to any
// Separe server, in one command. It downloads the example of the server's release from GitHub (or copies --from a
// folder), pins `separe` to the server's version, creates the read, browser and forms tokens over the API, writes
// .env.local (mode 600; tokens are never printed), allows the CORS origin and runs npm install and npm run dev.
// Creating tokens needs a project admin: an admin token (--token, SEPARE_TOKEN), or this machine's data directory as
// the instance admin where the server is installed (also when --url names this same server). `separe login` never
// holds admin, so with it the tokens are passed with --read-token, --browser-token and --forms-token.
// What the example needs (folder, tokens, secrets, types) is in ./demo-website.ts. docs/reference/cli/server.md#example
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, posix, relative, resolve } from 'node:path'
import type { App } from '../../src/server/context.ts'
import { parseArgs, str } from './args.ts'
import { CliError, printError } from './tty.ts'
import { apiTarget, loadSiteConfig, localApi, remoteToken, siteRemote, type CliApi, type FetchLike } from './remote.ts'
import { hasLocalServer, localServer } from './local-backend.ts'
import type { LoadedConfig } from './config.ts'
import {
  DEMO_PREVIEW_SECRET, DEMO_WEBHOOK_SECRET, EXAMPLE_EXTRAS, EXAMPLE_FOLDER, EXAMPLE_ORIGIN, EXAMPLE_REPOSITORY,
  formTypesOf, hasDemoContentModel, websiteTokens, type WebsiteToken, type WebsiteTokenKey,
} from './demo-website.ts'
import { DEFAULT_ARCHIVE_LIMITS, extractTarGz, writeSafeFile } from './tar.ts'

export const DEFAULT_EXAMPLE_DIR = 'separe-demo-website'

const HELP = `The demo's website: the Next.js example of the server's release, set up and started

  separe example [dir] [--url <server> --project <id>] [--token <admin token>] [--dataset <name>]
                 [--ref <tag> | --from <folder>] [--read-token <t> --browser-token <t> --forms-token <t>]
                 [--force] [--no-install] [--no-start] [--dry-run] [--json]

  Downloads examples/next-site of the server's release (GitHub tag v<version>) into [dir] (${DEFAULT_EXAMPLE_DIR}),
  pins separe to the server's version, creates the website's three tokens (read, browser preview, write-only forms),
  writes .env.local (mode 600, the tokens are not printed), allows the CORS origin ${EXAMPLE_ORIGIN}, then runs
  npm install and npm run dev. The Studio's Preview and Presentation show the website at ${EXAMPLE_ORIGIN}.

  --ref <tag>         another tag or branch of ${EXAMPLE_REPOSITORY} (default v<server version>)
  --from <folder>     copy a local examples/next-site instead of downloading (offline, a checkout)
  --read-token, --browser-token, --forms-token
                      use these tokens instead of creating them (no admin needed for that part)
  --force             write into a folder that is not empty (the example's files and .env.local are replaced)
  --no-install        do not run npm install; --no-start: do not run npm run dev
  --dry-run           show the plan: nothing is downloaded, created or written

  The project must be the demo (separe seed): the example renders the demo's content model.
  Creating tokens needs a project admin: an admin token (--token or SEPARE_TOKEN; Settings › API › Tokens), or run it
  where the server is installed (as the instance admin). separe login never holds admin.

Target: --url <server> --project <id> (else the api block of separe.config.*, then SEPARE_URL, SEPARE_PROJECT_ID,
        SEPARE_TOKEN, then the stored separe login), or local: --project <id> on this machine's data directory.`

const NEEDS_ADMIN_HINT = 'Pass an admin token of the project with --token (Settings › API › Tokens, role Admin), run the command where the server is installed (npx separe-server example …, as the instance admin), or pass the three tokens with --read-token, --browser-token and --forms-token'

export interface ExampleDeps {
  /** Local mode: this App instead of opening the data directory (tests); createHttpApp() must have run. */
  app?: App
  /** HTTP for the server and the GitHub download (tests). */
  fetch?: FetchLike
  cwd?: string
  /** Runs npm (install, run dev); resolves with its exit code. */
  run?: (args: string[], cwd: string, opts: { stdoutToStderr: boolean }) => Promise<number>
  /** With --url and no admin credential, try this machine's data directory (default true). */
  localFallback?: boolean
}

interface ProjectView {
  project: { id: string; name: string; settings: { defaultDataset?: string; sites?: { id: string; url?: string; previewUrl?: string }[]; preview?: { url?: string; secret?: string } } }
  permissions: string[]
  datasets: { name: string }[]
  api?: { url: string }
}

interface Server {
  api: CliApi
  /** SEPARE_URL for the website: the URL given, or the server's own public URL (local). */
  url: string
  via: 'http' | 'local'
  view: ProjectView
}

/** The server's address from its project API URL (`<public URL>/p/<project>/v1`). */
const serverUrlOf = (view: ProjectView) => (view.api?.url ?? '').replace(/\/p\/[^/]+\/v1\/?$/, '')
const originOf = (url: string) => { try { return new URL(url).origin } catch { return '' } }

/** A CliApi over this machine's data directory, when it holds the project of the server at `url` (same public origin). */
async function sameServerLocally(values: Record<string, unknown>, cfg: LoadedConfig | undefined, deps: ExampleDeps, url: string): Promise<{ api: CliApi; view: ProjectView } | null> {
  if (!deps.app) {
    if (!hasLocalServer()) return null
    try { if (!existsSync(localServer('separe example').loadConfig().dataDir)) return null } catch { return null } // never create a data directory here
  }
  let local
  try { local = await localApi(values, cfg, deps, 'separe example') } catch { return null }
  try {
    const project = local.project()
    const view = await local.request<ProjectView>('GET', `/v1/projects/${encodeURIComponent(project)}`)
    if (originOf(serverUrlOf(view)) !== originOf(url)) { local.close(); return null }
    const l = local
    return { view, api: { project, label: `local project ${project}`, close: l.close, request: l.request, upload: l.upload, call: (m, p, b, q) => l.request(m, `/v1/projects/${encodeURIComponent(project)}${p}`, b, q) } }
  } catch { local.close(); return null }
}

/** The server and project to set the example up for, with a credential that may create tokens where possible. */
async function openServer(values: Record<string, unknown>, deps: ExampleDeps, cwd: string): Promise<Server> {
  const cfg = await loadSiteConfig(values, cwd)
  const remote = siteRemote(values, cfg, { local: !!deps.app, fetch: deps.fetch })
  if (!remote) {
    const api = await apiTarget(values, cfg, deps, { command: 'separe example' })
    const view = await api.call<ProjectView>('GET', '')
    return { api, url: serverUrlOf(view), via: 'local', view }
  }
  let http: Server | null = null
  if (remote.token || remote.login) {
    const api = await apiTarget(values, cfg, deps, { command: 'separe example', tokenHint: NEEDS_ADMIN_HINT })
    http = { api, url: remote.url, via: 'http', view: await api.call<ProjectView>('GET', '') }
  }
  if (!http?.view.permissions.includes('admin') && deps.localFallback !== false) {
    const local = await sameServerLocally(values, cfg, deps, remote.url)
    if (local) { http?.api.close(); return { ...local, url: remote.url, via: 'local' } }
  }
  if (!http) remoteToken(remote, NEEDS_ADMIN_HINT) // throws: no credential at all
  return http!
}

/** Files of the example folder that a copy never takes: dependencies, build output, local env files. */
export function skipExamplePath(rel: string): boolean {
  const parts = rel.split('/')
  const name = parts.at(-1)!
  return parts.some((p) => p === 'node_modules' || p.startsWith('.next') || p === '.git') ||
    name === '.env' || /^\.env\..*local$/.test(name) || name === 'next-env.d.ts' || name.endsWith('.tsbuildinfo') || name === '.tsconfig.check.json' || name === '.DS_Store'
}

/** Where an archive path of the repository goes in the copy (null: not part of the example). */
export function examplePathOf(repoPath: string): string | null {
  if (repoPath.startsWith(`${EXAMPLE_FOLDER}/`)) {
    const rel = repoPath.slice(EXAMPLE_FOLDER.length + 1)
    return rel && !skipExamplePath(rel) ? rel : null
  }
  for (const x of EXAMPLE_EXTRAS) {
    const from = posix.normalize(posix.join(EXAMPLE_FOLDER, x.from))
    for (const f of x.files) if (repoPath === `${from}/${f}`) return `${x.to}/${f}`
  }
  return null
}

/** The GitHub source archive of a ref (a tag such as v0.146.0, or a branch). */
export const archiveUrl = (ref: string) => `https://github.com/${EXAMPLE_REPOSITORY}/archive/${ref.split('/').map(encodeURIComponent).join('/')}.tar.gz`

/** Downloads the archive of `ref` and writes the example into `dir`. */
async function download(ref: string, dir: string, f: FetchLike): Promise<number> {
  const url = archiveUrl(ref)
  let res: Response
  try { res = await f(url, { headers: { accept: 'application/gzip' } }) } catch (e) {
    throw new CliError(`Cannot download ${url}: ${(e as Error).message}`, { code: 'example_download_failed', hint: 'Check the internet connection, or copy the example from a checkout with --from <separe>/examples/next-site' })
  }
  if (!res.ok || !res.body) {
    throw new CliError(`Cannot download the example of ${ref}: HTTP ${res.status}`, { code: 'example_download_failed', details: { url, status: res.status },
      hint: res.status === 404 ? `${EXAMPLE_REPOSITORY} has no tag ${ref}: pass --ref <tag> (the releases are on GitHub), or --from <folder>` : 'Try again later, or use --from <folder>' })
  }
  // The archive's top folder is <repository>-<ref> (separe-0.146.0): the paths below it are the repository's.
  const r = await extractTarGz(res.body, dir, (p) => { const i = p.indexOf('/'); return i < 0 ? null : examplePathOf(p.slice(i + 1)) })
  return r.files.length
}

/** Copies a local examples/next-site (and its extras, next to it as in the repository) into `dir`. Symlinks are skipped. */
function copyFrom(from: string, dir: string, warnings: string[]): number {
  if (!existsSync(join(from, 'package.json'))) throw new CliError(`${from} is not the example: it has no package.json`, { code: 'example_not_found', hint: `Pass the example's folder, <separe checkout>/${EXAMPLE_FOLDER}` })
  let files = 0, bytes = 0
  const copy = (src: string, rel: string) => {
    const st = lstatSync(src)
    if (st.isSymbolicLink()) { warnings.push(`Skipped the symlink ${rel}`); return }
    if (!st.isFile()) return
    if (++files > DEFAULT_ARCHIVE_LIMITS.maxFiles || (bytes += st.size) > DEFAULT_ARCHIVE_LIMITS.maxTotalBytes) throw new CliError(`${from} is too large for the example`, { code: 'archive_too_large', hint: `Pass the example's folder, <separe checkout>/${EXAMPLE_FOLDER}` })
    writeSafeFile(dir, rel, readFileSync(src))
  }
  const walk = (abs: string, rel: string) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (skipExamplePath(r)) continue
      if (e.isDirectory()) walk(join(abs, e.name), r)
      else copy(join(abs, e.name), r)
    }
  }
  walk(from, '')
  for (const x of EXAMPLE_EXTRAS) {
    for (const f of x.files) {
      const src = resolve(from, x.from, f)
      if (!existsSync(src)) throw new CliError(`The example needs ${relative(process.cwd(), src) || src}, which is missing`, { code: 'example_not_found', hint: `--from takes ${EXAMPLE_FOLDER} of a checkout, where ${posix.join(EXAMPLE_FOLDER, x.from)} is next to it` })
      copy(src, `${x.to}/${f}`)
    }
  }
  return files
}

/** package.json: `separe` pinned to the server's version; the checkout-only `dev:local` script removed. */
export function pinClient(pkgJson: string, version: string): string {
  const pkg = JSON.parse(pkgJson) as { dependencies?: Record<string, string>; scripts?: Record<string, string> }
  pkg.dependencies = { ...pkg.dependencies, separe: version }
  if (pkg.scripts) delete pkg.scripts['dev:local']
  return `${JSON.stringify(pkg, null, 2)}\n`
}

/** tsconfig.json: the extras' aliases point into the copy. */
function pointAliases(dir: string, warnings: string[]) {
  const file = join(dir, 'tsconfig.json')
  if (!existsSync(file)) return
  try {
    const cfg = JSON.parse(readFileSync(file, 'utf8')) as { compilerOptions?: { paths?: Record<string, string[]> } }
    const paths = (cfg.compilerOptions ??= {}).paths ??= {}
    for (const x of EXAMPLE_EXTRAS) paths[x.alias] = [`./${x.to}/*`]
    writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`)
  } catch { warnings.push('tsconfig.json is not plain JSON: point its paths for the plugins at ./plugins/ yourself') }
}

/** The example's .env.local (docs: examples/next-site/.env.example). */
export function envFileText(o: { url: string; project: string; dataset: string; tokens: Record<WebsiteTokenKey, string>; previewSecret: string; now?: Date }): string {
  const specs = websiteTokens([])
  return [
    `# The Separe demo's website, written by separe example on ${(o.now ?? new Date()).toISOString().slice(0, 10)}. Never commit this file.`,
    `SEPARE_URL=${o.url}`,
    `SEPARE_PROJECT_ID=${o.project}`,
    `SEPARE_DATASET=${o.dataset}`,
    ...specs.map((t) => `# ${t.label}: ${t.about}\n${t.env}=${o.tokens[t.key]}`),
    '# The project\'s preview secret (Settings › Websites › Draft preview): Preview and Presentation',
    `SEPARE_PREVIEW_SECRET=${o.previewSecret}`,
    '# The demo\'s "Next.js revalidation" webhook (switch it on in Settings › API › Webhooks)',
    `SEPARE_WEBHOOK_SECRET=${DEMO_WEBHOOK_SECRET}`,
    '',
  ].join('\n')
}

/** Writes `text` to `file` readable by the owner only (mode 600), also when the file was there. */
export function writePrivateFile(file: string, text: string) {
  writeFileSync(file, text, { mode: 0o600 })
  chmodSync(file, 0o600)
}

/** Runs npm in `cwd`; stdout goes to stderr with --json, so standard output stays one JSON document. */
function runNpm(args: string[], cwd: string, opts: { stdoutToStderr: boolean }): Promise<number> {
  return new Promise((done) => {
    const child = spawn('npm', args, { cwd, stdio: ['inherit', opts.stdoutToStderr ? 2 : 'inherit', 'inherit'], shell: process.platform === 'win32' })
    child.on('error', () => done(127))
    child.on('exit', (code, signal) => done(code ?? (signal ? 130 : 1)))
  })
}

interface TokenPlan extends WebsiteToken { action: 'create' | 'given'; id?: string }

export interface ExamplePlan {
  dryRun: boolean
  server: { url: string; version: string; via: 'http' | 'local' }
  project: { id: string; name: string }
  dataset: string
  source: { kind: 'github'; ref: string; url: string } | { kind: 'folder'; path: string }
  dir: string
  separe: string
  tokens: { key: WebsiteTokenKey; env: string; label: string; permissions: string[]; types?: WebsiteToken['types']; action: 'create' | 'given'; id?: string }[]
  cors: { origin: string; action: 'present' | 'add' | 'unknown' }
  envFile: string
  env: string[]
  install: boolean
  start: boolean
  warnings: string[]
}

/** The checks people need to see: Preview's URL, an https Studio. */
function previewWarnings(view: ProjectView, url: string): string[] {
  const out: string[] = []
  const s = view.project.settings
  const urls = [s.preview?.url, ...(s.sites ?? []).flatMap((x) => [x.previewUrl, x.url])].filter((u): u is string => !!u)
  const port = new URL(EXAMPLE_ORIGIN).port
  const here = (u: string) => { try { const x = new URL(u); return x.port === port && (x.hostname === 'localhost' || x.hostname.endsWith('.localhost')) } catch { return false } }
  if (!urls.some(here)) out.push(`The project's preview URLs do not point at ${EXAMPLE_ORIGIN}, where the example runs: set them in Settings › Websites (the demo's: ${EXAMPLE_ORIGIN}/api/draft-mode/enable?site=main&redirect={path})`)
  if (url.startsWith('https:')) out.push(`The Studio is on https and the website on ${EXAMPLE_ORIGIN}: Preview shows it in a frame from another site, so the browser may block its draft-mode cookie (drafts then do not show). Open the page in its own tab, or run the Studio and the website on the same site (docs/guides/visual-editing.md#troubleshooting). The server's own preview check cannot reach this computer: "the website is not answering" there is expected.`)
  return out
}

export async function exampleCli(argv: string[], print: (line: string) => void = (l) => console.log(l), deps: ExampleDeps = {}): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' }, dataset: { type: 'string' },
      ref: { type: 'string' }, from: { type: 'string' }, 'read-token': { type: 'string' }, 'browser-token': { type: 'string' }, 'forms-token': { type: 'string' },
      force: { type: 'boolean' }, 'no-install': { type: 'boolean' }, 'no-start': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { print }); print(`\n${HELP}`); return 1 }
  const { values: v, positionals } = parsed
  if (v.help) { print(HELP); return 0 }
  const json = !!v.json
  const cwd = deps.cwd ?? process.cwd()
  let server: Server | undefined
  let createdDir: string | null = null
  try {
    if (positionals.length > 1) throw new CliError('separe example takes one folder', { code: 'bad_flag', hint: `separe example [dir] (default ${DEFAULT_EXAMPLE_DIR})` })
    if (str(v.ref) && str(v.from)) throw new CliError('Pass --ref or --from, not both', { code: 'bad_flag', hint: '--ref downloads a tag of the repository; --from copies a folder on this machine' })
    const dir = resolve(cwd, positionals[0] ?? DEFAULT_EXAMPLE_DIR)
    const from = str(v.from) ? resolve(cwd, str(v.from)!) : undefined
    if (from && (dir === from || dir.startsWith(`${from}/`))) throw new CliError('The target folder is inside --from', { code: 'bad_flag', hint: 'Choose a folder outside the example you copy from' })
    const given: Partial<Record<WebsiteTokenKey, string>> = { read: str(v['read-token']), browser: str(v['browser-token']), forms: str(v['forms-token']) }

    // 1. The server: its version, the project, whether it is the demo, and who may do what.
    server = await openServer(v, deps, cwd)
    const { api, view } = server
    const health = await api.request<{ version?: string }>('GET', '/healthz')
    const version = health.version
    if (!version) throw new CliError(`${server.url} did not say its version`, { code: 'not_separe', hint: 'Pass the address of a Separe server (the Studio is at <url>/admin/)' })
    const schema = await api.call<{ schema: { types: { name: string; type?: string; form?: unknown }[] } }>('GET', '/schema')
    const docTypes = schema.schema.types.filter((t) => t.type === 'document').map((t) => t.name)
    if (!hasDemoContentModel(docTypes)) {
      throw new CliError(`Project "${view.project.name}" (${view.project.id}) is not the demo: the example renders the demo's content model`, { status: 409, code: 'example_not_demo',
        hint: 'Run it for the Demo site (separe-server seed creates it; pass its id with --project). For your own project, start from the Next.js guide instead: docs/guides/frameworks/nextjs.md' })
    }
    const dataset = str(v.dataset) ?? view.project.settings.defaultDataset ?? 'production'
    if (!view.datasets.some((d) => d.name === dataset)) throw new CliError(`Project ${view.project.id} has no dataset ${dataset}`, { code: 'bad_flag', hint: `Datasets: ${view.datasets.map((d) => d.name).join(', ')}` })
    const admin = view.permissions.includes('admin')
    const tokens: TokenPlan[] = websiteTokens(formTypesOf(schema.schema.types)).map((t) => ({ ...t, action: given[t.key] ? 'given' : 'create' }))
    const toCreate = tokens.filter((t) => t.action === 'create')
    if (toCreate.length && !admin) {
      throw new CliError(`Creating the website's tokens needs a project admin; ${server.via === 'http' ? 'this credential is not one' : 'this account is not one'}`, { status: 403, code: 'example_needs_admin',
        details: { missing: toCreate.map((t) => t.label), permissions: view.permissions }, hint: NEEDS_ADMIN_HINT })
    }
    const corsOrigins = admin ? (await api.call<{ origins: { origin: string }[] }>('GET', '/cors')).origins.map((o) => o.origin) : null
    const cors: ExamplePlan['cors'] = { origin: EXAMPLE_ORIGIN, action: !corsOrigins ? 'unknown' : corsOrigins.includes(EXAMPLE_ORIGIN) || corsOrigins.includes('*') ? 'present' : 'add' }
    const warnings = previewWarnings(view, server.url)
    if (cors.action === 'unknown') warnings.push(`Could not check the CORS origins (an admin may): live updates need ${EXAMPLE_ORIGIN} in Settings › API › CORS origins`)
    const previewSecret = view.project.settings.preview?.secret
    if (!previewSecret) warnings.push(`The preview secret is not readable here (admins read it): .env.local gets the demo's ${DEMO_PREVIEW_SECRET}; if Preview says "invalid secret", set SEPARE_PREVIEW_SECRET to Settings › Websites › Draft preview`)

    // 2. The folder: new or empty (or --force).
    const exists = existsSync(dir)
    if (exists && !statSync(dir).isDirectory()) throw new CliError(`${dir} is a file`, { code: 'example_dir_not_empty', hint: 'Pass another folder: separe example <dir>' })
    if (exists && readdirSync(dir).length && !v.force) throw new CliError(`${relative(cwd, dir) || '.'} is not empty`, { code: 'example_dir_not_empty', hint: 'Pass a new folder (separe example <dir>), or --force to replace the example\'s files and .env.local there' })

    const ref = str(v.ref) ?? `v${version}`
    const plan: ExamplePlan = {
      dryRun: !!v['dry-run'],
      server: { url: server.url, version, via: server.via },
      project: { id: view.project.id, name: view.project.name },
      dataset,
      source: from ? { kind: 'folder', path: from } : { kind: 'github', ref, url: archiveUrl(ref) },
      dir, separe: version,
      tokens: tokens.map(({ key, env, label, permissions, types, action }) => ({ key, env, label, permissions, ...(types ? { types } : {}), action })),
      cors, envFile: join(dir, '.env.local'),
      env: ['SEPARE_URL', 'SEPARE_PROJECT_ID', 'SEPARE_DATASET', ...tokens.map((t) => t.env), 'SEPARE_PREVIEW_SECRET', 'SEPARE_WEBHOOK_SECRET'],
      install: !v['no-install'], start: !v['no-start'], warnings,
    }
    if (plan.dryRun) { if (json) print(JSON.stringify(plan, null, 2)); else printPlan(plan, cwd, print); return 0 }

    // 3. The files, then the tokens (a failed download leaves nothing on the server).
    const say = (line: string) => { if (!json) print(line) }
    if (!exists) createdDir = dir
    const files = from ? copyFrom(from, dir, warnings) : await download(ref, dir, deps.fetch ?? ((u, i) => globalThis.fetch(u, i)))
    if (!existsSync(join(dir, 'package.json'))) throw new CliError(`The archive of ${ref} has no ${EXAMPLE_FOLDER}`, { code: 'example_not_found', hint: 'Pass a release tag that has the example (--ref v<version>), or --from <folder>' })
    writeFileSync(join(dir, 'package.json'), pinClient(readFileSync(join(dir, 'package.json'), 'utf8'), version))
    pointAliases(dir, warnings)
    say(`✔ ${from ? `Copied ${relative(cwd, from) || from}` : `Downloaded ${EXAMPLE_FOLDER} of ${ref}`} into ${relative(cwd, dir) || dir} (${files} files); separe ${version} in package.json`)
    createdDir = null // from here on the folder is the person's, also when a later step fails

    const secrets: Partial<Record<WebsiteTokenKey, string>> = { ...given }
    for (const t of tokens) {
      if (t.action !== 'create') continue
      const r = await api.call<{ token: { id: string }; secret: string }>('POST', '/tokens', { label: t.label, permissions: t.permissions, ...(t.types ? { types: t.types } : {}) })
      secrets[t.key] = r.secret
      plan.tokens.find((x) => x.key === t.key)!.id = r.token.id
    }
    if (toCreate.length) say(`✔ Created ${toCreate.length} token${toCreate.length === 1 ? '' : 's'} in project ${view.project.id}: ${toCreate.map((t) => t.label).join(', ')}`)
    if (cors.action === 'add') { await api.call('POST', '/cors', { origin: EXAMPLE_ORIGIN, allowCredentials: false }); say(`✔ Allowed the CORS origin ${EXAMPLE_ORIGIN}`) }

    writePrivateFile(plan.envFile, envFileText({ url: server.url, project: view.project.id, dataset, tokens: secrets as Record<WebsiteTokenKey, string>, previewSecret: previewSecret ?? DEMO_PREVIEW_SECRET }))
    say(`✔ Wrote .env.local (mode 600; the tokens are in it, not printed here)`)
    for (const w of warnings) say(`! ${w}`)
    if (json) print(JSON.stringify(plan, null, 2))

    // 4. npm install and npm run dev (it runs until Ctrl+C).
    const run = deps.run ?? runNpm
    const at = relative(cwd, dir) || '.'
    if (plan.install) {
      say('\nInstalling the dependencies (npm install) …')
      const code = await run(['install', '--no-audit', '--no-fund'], dir, { stdoutToStderr: json })
      if (code !== 0) throw new CliError(`npm install failed (exit code ${code})`, { code: 'example_install_failed', hint: `The example is in ${at} with its .env.local: fix the error above, then cd ${at} && npm install && npm run dev` })
    }
    if (!plan.start) {
      say(`\nStart it: cd ${at} && ${plan.install ? '' : 'npm install && '}npm run dev   (${EXAMPLE_ORIGIN}; Preview in the Studio shows it)`)
      return 0
    }
    say(`\nStarting the website at ${EXAMPLE_ORIGIN} (npm run dev; Ctrl+C stops it). Preview and Presentation in the Studio show it.`)
    return await run(['run', 'dev'], dir, { stdoutToStderr: json })
  } catch (e) {
    if (createdDir) rmSync(createdDir, { recursive: true, force: true }) // a download that failed half way leaves nothing
    printError(e, { print, json })
    return 1
  } finally {
    server?.api.close()
  }
}

function printPlan(p: ExamplePlan, cwd: string, print: (line: string) => void) {
  const types = (t: ExamplePlan['tokens'][number]) => t.types?.write.length ? `; creates ${t.types.write.join(', ')}` : ''
  print(`Plan (dry run: nothing is downloaded, created or written)
  Server:      ${p.server.url} (Separe ${p.server.version}${p.server.via === 'local' ? ', this machine\'s data directory' : ''}), project "${p.project.name}" (${p.project.id}), dataset ${p.dataset}
  Example:     ${p.source.kind === 'github' ? `${EXAMPLE_FOLDER} of ${p.source.ref} (${p.source.url})` : `copied from ${p.source.path}`}
  Folder:      ${relative(cwd, p.dir) || '.'}; separe ${p.separe} in package.json
  Tokens:      ${p.tokens.map((t) => `${t.action === 'create' ? 'create' : 'use the given'} "${t.label}" (${t.permissions.join(', ')}${types(t)}) as ${t.env}`).join('\n               ')}
  CORS:        ${p.cors.action === 'present' ? `${p.cors.origin} is allowed` : p.cors.action === 'add' ? `allow ${p.cors.origin}` : `not checked (needs an admin)`}
  .env.local:  ${p.env.join(', ')} (mode 600)
  Then:        ${[p.install && 'npm install', p.start && `npm run dev (${EXAMPLE_ORIGIN})`].filter(Boolean).join(', ') || 'nothing (--no-install --no-start)'}`)
  for (const w of p.warnings) print(`! ${w}`)
}
