// WS-X: Postgres bench mode. Each generated SQLite dataset is copied once into a template database with
// `separe instance move`; every server run gets a fresh database created from that template (a file copy inside
// Postgres, a second or two at 50k), so write scenarios never change the template and both backends see the same data.
//
//   npm run bench -- --pg postgres://separe:separe@127.0.0.1:5471/separe
//   SEPARE_BENCH_PG=postgres://… npm run bench
//
// `pg` must be installed (npm i --no-save pg); the bench loads it the same way the server does.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, mkdtempSync, copyFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BenchInfo } from '../generate.ts'

async function client(url: string) {
  const mod = 'pg'
  const pg = (await import(mod)).default
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  return c
}

const withDb = (url: string, db: string) => { const u = new URL(url); u.pathname = `/${db}`; return u.toString() }
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`

/**
 * The template database for a generated dataset, made by `root`'s `separe instance move` when missing. Keyed by the dataset and
 * root's Postgres migrations, so a baseline checkout (--server-root) gets a template with only its own migrations.
 */
export async function pgTemplate(url: string, info: BenchInfo, root: string): Promise<string> {
  const migrations = readdirSync(join(root, 'src/store/postgres/migrations')).sort().join(',')
  const stamp = createHash('sha256').update(readFileSync(join(info.dir, 'bench.json'))).update(migrations).digest('hex').slice(0, 10)
  const name = `separe_bench_${info.size}_${stamp}`
  const c = await client(url)
  try {
    const exists = (await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount
    if (exists) return name
    await c.query(`CREATE DATABASE ${ident(name)}`)
  } finally { await c.end() }
  const t0 = performance.now()
  // storage move applies pending SQLite migrations to its source: copy, so the generated dataset stays as generated.
  const tmp = mkdtempSync(join(tmpdir(), 'separe-bench-pg-'))
  for (const f of ['separe.db', 'separe.db-wal']) if (existsSync(join(info.dir, f))) copyFileSync(join(info.dir, f), join(tmp, f))
  try {
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(root, 'src/cli.ts'), 'instance', 'move', '--from', `sqlite:${join(tmp, 'separe.db')}`, '--to', withDb(url, name)],
      { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, SEPARE_DATA_DIR: tmp } })
  } catch (e) {
    await dropDb(url, name)
    throw e
  } finally { rmSync(tmp, { recursive: true, force: true }) }
  const a = await client(withDb(url, name))
  try { await a.query('VACUUM ANALYZE') } finally { await a.end() }
  console.log(`  postgres template ${name} (${Math.round(performance.now() - t0)} ms)`)
  return name
}

/** A fresh database for one server run, copied from the template. Returns its URL. */
export async function pgRunDb(url: string, template: string, name: string): Promise<string> {
  const c = await client(url)
  try {
    await c.query(`DROP DATABASE IF EXISTS ${ident(name)} WITH (FORCE)`)
    await c.query(`CREATE DATABASE ${ident(name)} TEMPLATE ${ident(template)}`)
  } finally { await c.end() }
  return withDb(url, name)
}

export async function dropDb(url: string, name: string) {
  const c = await client(url)
  try { await c.query(`DROP DATABASE IF EXISTS ${ident(name)} WITH (FORCE)`) } finally { await c.end() }
}
