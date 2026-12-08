// Starts the servers the specs run against and signs the demo admin in once (storage state).
//  - seeded: scripts/serve-seeded.ts with the demo project and the example plugins (SEPARE_CONFIG=e2e/support/separe.config.mjs)
//  - empty, empty2: scripts/serve-seeded.ts --no-seed, for the first-run setup wizard (desktop and 375 px)
// Both pick a free port. Connection details go to .tmp/servers.json, logs to .tmp/<name>.log.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { request, type FullConfig } from '@playwright/test'
import { E2E_DIR, ROOT, TMP, AUTH_FILE, SERVERS_FILE, type ServerInfo } from './support/paths.ts'
import { startPreviewSite, PREVIEW_ORIGIN, PREVIEW_SECRET } from './support/preview-site.ts' // TES-009
import { UPDATE_SOURCE_PATH } from './support/update-source.ts' // TES-355

async function startServer(name: string, extraArgs: string[], env: Record<string, string> = {}): Promise<ServerInfo & { pid: number }> {
  const out = join(TMP, `${name}.json`)
  rmSync(out, { force: true })
  const log = openSync(join(TMP, `${name}.log`), 'w')
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--data-dir', join(TMP, `data-${name}`), '--out', out, ...extraArgs], {
    cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', log, log], detached: true,
  })
  child.unref()
  const until = Date.now() + 90_000
  while (!existsSync(out)) {
    if (child.exitCode !== null) throw new Error(`e2e: ${name} server exited with ${child.exitCode}; see e2e/.tmp/${name}.log:\n${readFileSync(join(TMP, `${name}.log`), 'utf8').slice(-2000)}`)
    if (Date.now() > until) throw new Error(`e2e: ${name} server did not start; see e2e/.tmp/${name}.log`)
    await new Promise((r) => setTimeout(r, 200))
  }
  return { ...(JSON.parse(readFileSync(out, 'utf8')) as ServerInfo), pid: child.pid!, log: join(TMP, `${name}.log`) }
}

/** The newest Studio source file (admin/src, index.html, vite.config.ts) and its modification time. */
function newestStudioSource(): { path: string; mtime: number } {
  const admin = join(ROOT, 'admin')
  let newest = { path: '', mtime: 0 }
  const see = (path: string) => { const m = statSync(path).mtimeMs; if (m > newest.mtime) newest = { path, mtime: m } }
  for (const f of ['index.html', 'vite.config.ts']) if (existsSync(join(admin, f))) see(join(admin, f))
  for (const e of readdirSync(join(admin, 'src'), { recursive: true, withFileTypes: true })) if (e.isFile()) see(join(e.parentPath, e.name))
  return newest
}

/**
 * TES-537: a server for the sign-in specs: its first admin (set up with a password, as on a new server) and the magic
 * link on. Its email transport is stored at start (serve-seeded --email): the dev inbox, or Mailpit's SMTP. The admin's login goes into servers.json.
 */
async function prepareSignInServer(info: ServerInfo & { pid: number }, name: string) {
  const ctx = await request.newContext({ baseURL: info.url })
  const admin = { email: `admin@${name}.e2e.test`, password: `${name}-admin-password-1` }
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, ...admin, name: 'Sign-in admin' } })
  if (!setup.ok()) throw new Error(`e2e: ${name} setup failed: ${setup.status()} ${await setup.text()}`)
  const headers = { 'x-csrf-token': (await setup.json()).csrfToken as string }
  const on = await ctx.patch('/v1/instance/sign-in-methods', { headers, data: { methods: { magic_link: true } } })
  if (!on.ok()) throw new Error(`e2e: ${name} sign-in methods: ${on.status()} ${await on.text()}`)
  await ctx.dispose()
  info.admin = admin
}

export default async function globalSetup(_config: FullConfig) {
  const index = join(ROOT, 'admin', 'dist', 'index.html')
  if (!existsSync(index)) {
    throw new Error('e2e: admin/dist is missing. Build the Studio first: npm --prefix admin ci && npm --prefix admin run build')
  }
  // 0.22: the servers serve admin/dist, so a build older than the Studio sources tests the old Studio (a full run after
  // the TES-341 merge failed on the old ⌘K palette that way). Refuse instead of reporting confusing failures.
  const src = newestStudioSource()
  if (src.mtime > statSync(index).mtimeMs + 1000) {
    throw new Error(`e2e: admin/dist is older than the Studio sources (${relative(ROOT, src.path)} changed after the last build). Rebuild it first: npm run -s build:admin`)
  }
  // Postgres (scripts/gates.sh --postgres --e2e …): each server needs a schema of its own, named after its data
  // directory. A fixed schema (or none) would put three servers on one set of tables, and the specs into a real database.
  if (process.env.SEPARE_DATABASE_URL && !process.env.SEPARE_DATABASE_SCHEMA?.includes('*')) {
    throw new Error("e2e: SEPARE_DATABASE_URL is set without SEPARE_DATABASE_SCHEMA='e2e_*'. Run the specs on Postgres with scripts/gates.sh --postgres --e2e <spec>, or unset SEPARE_DATABASE_URL for SQLite")
  }
  rmSync(TMP, { recursive: true, force: true })
  mkdirSync(TMP, { recursive: true })
  mkdirSync(join(E2E_DIR, '.auth'), { recursive: true })

  const mailpit = process.env.SEPARE_TEST_MAILPIT === '1' // TES-537: the opt-in spec against a real SMTP server (magic-link-mailpit.spec.ts)
  const [seeded, empty, empty2, signin, mailpitServer] = await Promise.all([
    // TES-237: the URL-import flow downloads from this same local server, which the SSRF guard refuses by default.
    // TES-281: a fixed test key, so automation secrets can be stored (the server refuses credentials without one).
    // 0.20 (S): e2e/support/separe.config.mjs = the demo plugins plus the example plugins (see that file).
    // TES-355: the update check asks the mocked source on the preview site (lazily, after it started), never npm.
    startServer('seeded', [], { SEPARE_CONFIG: 'e2e/support/separe.config.mjs', SEPARE_AI_ASSETS_MOCK: '1', SEPARE_SEO_INSIGHTS_MOCK: '1', SEPARE_ALLOW_PRIVATE_NETWORK: '1', SEPARE_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'), SEPARE_UPDATE_URL: `${PREVIEW_ORIGIN}${UPDATE_SOURCE_PATH}` }),
    // TES-396: the address is a setting there (as the installer stores it), so the wizard's site step can change it.
    startServer('empty', ['--no-seed', '--site-address-setting'], { SEPARE_UPDATE_CHECK: '0' }),
    startServer('empty2', ['--no-seed', '--site-address-setting'], { SEPARE_UPDATE_CHECK: '0' }), // WS-O: the setup wizard runs once per instance; the 375 px run gets its own
    // TES-537: sign-in methods change instance-wide settings (the methods, the email transport), so they get servers of
    // their own: `signin` with the dev inbox (the spec reads the links from its log), `mailpit` with a real SMTP server.
    startServer('signin', ['--no-seed', '--email', 'capture'], { SEPARE_UPDATE_CHECK: '0' }),
    mailpit ? startServer('mailpit', ['--no-seed', '--email', 'smtp://127.0.0.1:1025'], { SEPARE_UPDATE_CHECK: '0' }) : Promise.resolve(null),
  ])
  await prepareSignInServer(signin, 'signin')
  if (mailpitServer) await prepareSignInServer(mailpitServer, 'mailpit')
  writeFileSync(SERVERS_FILE, JSON.stringify({ seeded, empty, empty2, signin, ...(mailpitServer ? { mailpit: mailpitServer } : {}) }, null, 2))

  // Sign the demo admin in once; specs reuse the session cookie.
  const ctx = await request.newContext({ baseURL: seeded.url })
  const res = await ctx.post('/v1/auth/login', { data: seeded.admin })
  if (!res.ok()) throw new Error(`e2e: admin login failed: ${res.status()} ${await res.text()}`)
  await ctx.storageState({ path: AUTH_FILE })

  // TES-009: the demo project previews on a tiny site (support/preview-site.ts) for the Presentation spec.
  const csrf = (await res.json()).csrfToken as string
  const patch = await ctx.patch(`/v1/projects/${seeded.projectId}`, { headers: { 'x-csrf-token': csrf },
    data: { settings: { preview: { url: `${PREVIEW_ORIGIN}/api/draft-mode/enable?redirect={path}`, secret: PREVIEW_SECRET } } } })
  if (!patch.ok()) throw new Error(`e2e: preview settings: ${patch.status()} ${await patch.text()}`)
  // The demo sites preview on the Next example (:3000); point their draft-mode routes at the tiny site too.
  const sites = (await (await ctx.get(`/v1/projects/${seeded.projectId}/sites`)).json()).sites as { id: string; previewUrl?: string }[]
  const put = await ctx.put(`/v1/projects/${seeded.projectId}/sites`, { headers: { 'x-csrf-token': csrf },
    data: { sites: sites.map((x) => ({ ...x, previewUrl: `${PREVIEW_ORIGIN}/api/draft-mode/enable?site=${x.id}&redirect={path}` })) } })
  if (!put.ok()) throw new Error(`e2e: preview sites: ${put.status()} ${await put.text()}`)
  // The demo has English and German. The localization specs (translation, dictionary, multisite, Languages & URLs) add
  // Czech, falling back to German.
  const languages = await ctx.patch(`/v1/projects/${seeded.projectId}/i18n`, { headers: { 'x-csrf-token': csrf }, data: { i18n: {
    languages: [
      { id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', flag: 'us', enabled: true },
      { id: 'de', tag: 'de-DE', title: 'German', nativeName: 'Deutsch', flag: 'de', enabled: true },
      { id: 'cs', tag: 'cs-CZ', title: 'Czech', nativeName: 'Čeština', flag: 'cz', enabled: true },
    ],
    fallbacks: { cs: ['de'] },
  } } })
  if (!languages.ok()) throw new Error(`e2e: languages: ${languages.status()} ${await languages.text()}`)
  await ctx.dispose()
  const previewSite = await startPreviewSite({ cmsUrl: seeded.url, projectId: seeded.projectId!, readToken: seeded.tokens!.read })

  return async () => { await new Promise((r) => previewSite.close(r)) /* the CMS servers stop in global-teardown.ts */ }
}
