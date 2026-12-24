// The seeded demo for tests that run against it, without seeding it again in every file (4-9 s each).
//
// scripts/run-tests.mjs sets SEPARE_TEST_SEED_CACHE to a folder of the run. The first file that asks for a variant
// (public URL, second organization) seeds a template there in its own process (test/demo-seed-template.ts, as
// `separe seed` does); files that ask at the same time wait for it. Every file then gets its own copy: the data
// directory's files (SQLite databases, blobs, snapshots) and, on Postgres, the template schema's rows in a schema of
// its own. Nothing is shared between files after the copy. Without SEPARE_TEST_SEED_CACHE (`node --test` on one file)
// the demo is seeded in this process, as before.
//
// The real seed still runs end to end: in the template process here, in cli-ux.test.ts (`separe seed` spawned) and in
// seed-demo-fields.test.ts (in-process, which checks that the seed fetches nothing).
import { spawn } from 'node:child_process'
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { seed } from '../src/cli/seed.ts'
import { databaseSchemaFor } from '../src/store/schema-name.ts'
import { openPostgres } from '../src/store/postgres/db.ts'

export type DemoSeed = Awaited<ReturnType<typeof seed>>
export interface DemoOptions {
  publicUrl?: string
  /** The second organization (Acme Agency) with its project; seed()'s default is true. */
  secondOrganization?: boolean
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

/** A data directory with the demo seeded, an App on it and what the seed returned. */
export async function seededDemo(opts: DemoOptions = {}): Promise<{ app: App; seeded: DemoSeed; dir: string }> {
  const publicUrl = opts.publicUrl ?? 'http://cms.test'
  const second = opts.secondOrganization ?? true
  const dir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'separe-demo-'))
  mkdirSync(dir, { recursive: true })
  const cache = process.env.SEPARE_TEST_SEED_CACHE
  const template = cache ? await ensureTemplate(cache, publicUrl, second) : null
  if (!template || !copyTemplate(template, dir)) {
    for (const e of readdirSync(dir)) rmSync(join(dir, e), { recursive: true, force: true }) // a copy that stopped half-way
    const app = new App(loadConfig({ dataDir: dir, publicUrl }))
    const log = console.log
    console.log = () => {}
    try { await loadDemoPlugins(app); return { app, seeded: await seed(app, { quiet: true, secondOrganization: second }), dir } } finally { console.log = log }
  }
  const app = new App(loadConfig({ dataDir: dir, publicUrl }))
  // The seed loads the built-in plugins into its App (src/cli/seed.ts), as a server does when it starts.
  await loadDemoPlugins(app)
  return { app, seeded: JSON.parse(readFileSync(join(template, '.seed.json'), 'utf8')) as DemoSeed, dir }
}

/** The template's folder once it is seeded; null when it could not be made (the caller seeds itself). */
async function ensureTemplate(cache: string, publicUrl: string, second: boolean): Promise<string | null> {
  const name = `demo-${createHash('sha256').update(`${publicUrl}|${second}`).digest('hex').slice(0, 10)}`
  const template = join(cache, name), ready = join(cache, `${name}.ready`), failed = join(cache, `${name}.failed`)
  mkdirSync(cache, { recursive: true })
  let mine = false
  try { mkdirSync(join(cache, `${name}.lock`)); mine = true } catch { /* another file seeds it */ }
  if (mine) {
    mkdirSync(template, { recursive: true })
    const code = await new Promise<number>((done) => {
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', TEMPLATE_SCRIPT, template, publicUrl, second ? '1' : '0'], { stdio: ['ignore', 'ignore', 'pipe'] })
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

/** Copy the template into `dir`: its files, and on Postgres its schema's rows. False when that is not possible. */
function copyTemplate(template: string, dir: string): boolean {
  copyDir(template, dir)
  const url = process.env.SEPARE_DATABASE_URL
  if (!url || url.startsWith('sqlite')) return true
  const pattern = process.env.SEPARE_DATABASE_SCHEMA
  const from = databaseSchemaFor({ databaseSchema: pattern, dataDir: template }), to = databaseSchemaFor({ databaseSchema: pattern, dataDir: dir })
  if (!from || !to || from === to) return false
  // The copy's schema with its tables, functions and triggers: the baseline, as for any new data directory.
  new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' })).admin.db.close()
  const db = openPostgres(url, { schema: to })
  const q = (sql: string, params: unknown[] = []) => db.query(sql, params).rows as Record<string, unknown>[]
  const id = (s: string) => `"${s.replace(/"/g, '""')}"`
  try {
    const tables = q(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY 1`, [from]).map((r) => String(r.t))
    // replica: no triggers (the change notifications) and no foreign key checks while the rows go in, in any order.
    q('SET session_replication_role = replica')
    q(`TRUNCATE ${tables.map((t) => `${id(to)}.${id(t)}`).join(', ')}`)
    for (const t of tables) {
      const cols = q(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND is_generated = 'NEVER' ORDER BY ordinal_position`, [from, t]).map((r) => id(String(r.c))).join(', ')
      q(`INSERT INTO ${id(to)}.${id(t)} (${cols}) SELECT ${cols} FROM ${id(from)}.${id(t)}`)
    }
    for (const r of q(`SELECT sequence_name AS s FROM information_schema.sequences WHERE sequence_schema = $1`, [from])) {
      const s = String(r.s)
      const [v] = q(`SELECT last_value, is_called FROM ${id(from)}.${id(s)}`)
      q(`SELECT setval($1, $2, $3)`, [`${id(to)}.${id(s)}`, v.last_value, v.is_called])
    }
    q('SET session_replication_role = DEFAULT')
    return true
  } catch (e) {
    console.error(`[test] demo template not copied to Postgres (${(e as Error).message}); seeding instead`)
    return false
  } finally { db.close() }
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
