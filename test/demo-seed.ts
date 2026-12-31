// The seeded demo for tests that run against it, without seeding it again in every file (4-9 s each).
//
// scripts/run-tests.mjs sets SEPARE_TEST_SEED_CACHE to a folder of the run. The first file that asks for a variant
// (a public URL: the seed stores it in asset URLs and names the demo organization after it) seeds a template there in its
// own process (test/demo-seed-template.ts, as `separe seed` does); files that ask at the same time wait for it. Every file then gets its own copy: the data
// directory's files (SQLite databases, blobs, snapshots) and, on Postgres, its database as a copy of the template's
// (scripts/test-postgres.mjs). Nothing is shared between files after the copy. Without SEPARE_TEST_SEED_CACHE
// (`node --test` on one file) the demo is seeded in this process.
//
// The real seed still runs end to end: in the template process here (seed-demo-fields.test.ts checks that it fetched
// nothing), in cli-ux.test.ts (`separe demo` spawned) and in seed-organization.test.ts (in-process, in an organization).
import { spawn } from 'node:child_process'
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { seed } from '../src/cli/seed.ts'
import { databaseSchemaFor } from '../src/store/schema-name.ts'
import { copyDemoDatabase, demoEnvironment } from '../scripts/test-postgres.mjs'

export type DemoSeed = Awaited<ReturnType<typeof seed>>
export interface DemoOptions {
  /** Default http://cms.test. Another address is another template: use one only when the test is about the address. */
  publicUrl?: string
  /** The data directory of the copy (default: a new temporary folder). */
  dataDir?: string
}

const TEMPLATE_SCRIPT = join(import.meta.dirname, 'demo-seed-template.ts')
const BLOCKS_KIT = join(import.meta.dirname, '..', 'examples', 'plugins', 'blocks-kit', 'index.js')

/**
 * The plugins a seeded demo runs with: the built-in ones (as a server loads them) and, TES-555, the Blocks kit example
 * of the demo config (plugins/separe.config.mjs, off in new projects), which the seed turns on in the Demo site and
 * uses. SEO insights, the config's other plugin, stays out: its routes, tools and jobs are not part of the seed.
 */
export async function loadDemoPlugins(app: App): Promise<void> {
  if (!app.plugins.plugins.size) await app.plugins.loadFromEnv()
  if (!app.plugins.plugins.has('blocks-kit')) await app.plugins.register([{ use: BLOCKS_KIT, enabled: false }])
}
const WAIT_MS = 180_000

/** Seeds the demo without a network: what the seed returned and the addresses it asked for (each one was refused). */
export async function seedOffline(app: App): Promise<{ seeded: DemoSeed; fetched: string[] }> {
  const realFetch = globalThis.fetch, fetched: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in the seed') }) as typeof fetch
  try { await loadDemoPlugins(app); const seeded = await seed(app, { quiet: true }); await app.content.validationIdle(); return { seeded, fetched } } finally { globalThis.fetch = realFetch }
}

/** A data directory with the demo seeded, an App on it, what the seed returned and the addresses it asked for. */
export async function seededDemo(opts: DemoOptions = {}): Promise<{ app: App; seeded: DemoSeed; fetched: string[]; dir: string }> {
  const publicUrl = opts.publicUrl ?? 'http://cms.test'
  const dir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'separe-demo-'))
  mkdirSync(dir, { recursive: true })
  const cache = process.env.SEPARE_TEST_SEED_CACHE
  const template = cache ? await ensureTemplate(cache, publicUrl) : null
  if (!template || !(await copyTemplate(template, dir))) {
    for (const e of readdirSync(dir)) rmSync(join(dir, e), { recursive: true, force: true }) // a copy that stopped half-way
    const app = new App(loadConfig({ dataDir: dir, publicUrl }))
    const log = console.log
    console.log = () => {}
    try { return { app, ...await seedOffline(app), dir } } finally { console.log = log }
  }
  const app = new App(loadConfig({ dataDir: dir, publicUrl }))
  // The seed loads the built-in plugins into its App (src/cli/seed.ts), as a server does when it starts.
  await loadDemoPlugins(app)
  return { app, ...JSON.parse(readFileSync(join(template, '.seed.json'), 'utf8')) as { seeded: DemoSeed; fetched: string[] }, dir }
}

/** The template's folder once it is seeded; null when it could not be made (the caller seeds itself). */
async function ensureTemplate(cache: string, publicUrl: string): Promise<string | null> {
  const name = `demo-${createHash('sha256').update(publicUrl).digest('hex').slice(0, 10)}`
  const template = join(cache, name), ready = join(cache, `${name}.ready`), failed = join(cache, `${name}.failed`)
  mkdirSync(cache, { recursive: true })
  let mine = false
  try { mkdirSync(join(cache, `${name}.lock`)); mine = true } catch { /* another file seeds it */ }
  if (mine) {
    mkdirSync(template, { recursive: true })
    const code = await new Promise<number>((done) => {
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', TEMPLATE_SCRIPT, template, publicUrl], { stdio: ['ignore', 'ignore', 'pipe'], env: demoEnvironment(name) })
      let err = ''
      child.stderr.on('data', (d) => { err += d })
      child.on('close', (c) => { if (c !== 0) writeFileSync(failed, err); done(c ?? 1) })
    })
    if (code === 0) writeFileSync(ready, '')
    return code === 0 ? template : null
  }
  for (const end = Date.now() + WAIT_MS; Date.now() < end;) {
    if (existsSync(ready)) return template
    if (existsSync(failed)) return null
    await new Promise((r) => setTimeout(r, 100))
  }
  return null
}

/** Copy the template into `dir`: its files, and on Postgres its database. False when that is not possible. */
async function copyTemplate(template: string, dir: string): Promise<boolean> {
  copyDir(template, dir)
  const url = process.env.SEPARE_DATABASE_URL
  if (!url || url.startsWith('sqlite')) return true
  const databaseSchema = process.env.SEPARE_DATABASE_SCHEMA
  const from = databaseSchemaFor({ databaseSchema, dataDir: template }), to = databaseSchemaFor({ databaseSchema, dataDir: dir })
  return !!from && !!to && await copyDemoDatabase(basename(template), from, to)
}

/** Copy a folder; on APFS and Btrfs each file is a clone (analytics.db alone is ~85 MB). */
function copyDir(from: string, to: string) {
  mkdirSync(to, { recursive: true })
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.name === '.seed.json') continue
    const a = join(from, e.name), b = join(to, e.name)
    if (e.isDirectory()) copyDir(a, b)
    else copyFileSync(a, b, constants.COPYFILE_FICLONE)
  }
}
