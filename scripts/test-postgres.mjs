// The Postgres databases of a test run (scripts/run-tests.mjs), as scripts/test-database.mjs is for SQLite. Each test file
// has a database of its own: a copy of one migrated template (CREATE DATABASE … TEMPLATE), dropped when the file's
// process is gone. Without it every data directory ran every migration and left 160 tables behind in one database.
//
//  - The runner makes the template once (`make`) and preloads this file into every process of the run
//    (NODE_OPTIONS=--import). SEPARE_TEST_PG_RUN is the folder of the run that says where the template is (run.json).
//  - In a test file's own process the database URLs of the run become the URL of the file's database, which the
//    processes it starts inherit. The database is made by the first connection to it, in whatever process that is: a file
//    that opens none costs nothing.
//  - The template holds one migrated schema. The first new schema the server makes in the database takes it over (a
//    rename), and the server goes on as with any existing schema: it finds nothing to migrate. Further schemas of the same
//    file (a second data directory) run the migrations. Nothing in src/ knows about it.
//  - Test files about migrations and schemas themselves get an empty database (REAL_SCHEMA), and so do their processes.
//  - The runner drops the databases whose test file is gone, however it ended (sweep), and what is left at the end.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createRequire, registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { isMainThread } from 'node:worker_threads'

export const REAL_SCHEMA = /\bopenPostgres\b|\brunMigrations\b|\bmigrationsDir\b|_migrations_applied|store\/migrations|postgres\/migrations|'database', 'status'/
/** The migrated schema of the template, until the server takes it over. */
const SCHEMA = 'separe_template'

const quote = (name) => `"${name.replace(/"/g, '""')}"`
const databaseUrl = (url, name) => { const u = new URL(url); u.pathname = `/${name}`; return u.toString() }
const nameOf = (url) => decodeURIComponent(new URL(url).pathname.slice(1))
const pg = () => createRequire(import.meta.url)('pg')

/** Run `fn` with a connection to `url`. */
async function connected(url, fn) {
  const client = new (pg().Client)({ connectionString: url, application_name: 'separe-test-run' })
  client.on('error', () => { /* a query says it */ })
  await client.connect()
  try { return await fn(client) } finally { await client.end().catch(() => {}) }
}

// ---- the runner ------------------------------------------------------------------------------------------------------

/** The databases of a run on the server at `url` are named after its template: `<template>_<pid of the test file>_…`. */
export const templateName = () => `separe_t_${process.pid}_${randomBytes(3).toString('hex')}`

const databasesOf = async (client, template) => (await client.query('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [template])).rows.map((r) => r.datname)
const drop = (client, name) => client.query(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`)
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

/** Drop the databases of test files whose process is gone, every second until the returned function is called. */
export function sweep(url, template) {
  let timer = null, stopped = false
  const round = async () => {
    try {
      await connected(url, async (client) => {
        for (const name of await databasesOf(client, template)) {
          const pid = Number(/^_(\d+)_/.exec(name.slice(template.length))?.[1])
          if (pid && !alive(pid) && !stopped) await drop(client, name)
        }
      })
    } catch { /* the server is busy or gone: the next round, or the end of the run */ }
    if (!stopped) timer = setTimeout(round, 1000).unref()
  }
  timer = setTimeout(round, 1000).unref()
  return () => { stopped = true; clearTimeout(timer) }
}

// node scripts/test-postgres.mjs make <template name> <folder of the run> | drop <template name>, with the server in SEPARE_TEST_PG_URL.
if (import.meta.main) {
  const [cmd, template, folder] = process.argv.slice(2), url = process.env.SEPARE_TEST_PG_URL
  try {
    if (cmd === 'make') await make(url, template, folder)
    else await connected(url, async (client) => { for (const name of await databasesOf(client, template)) await drop(client, name) })
  } catch (e) { console.error(`test-postgres: ${e.message}`); process.exit(1) }
  process.exit(0)
}

async function make(url, template, folder) {
  await connected(url, async (client) => {
    await client.query(`CREATE DATABASE ${quote(template)} TEMPLATE template0`)
    // Copying the files writes 1 MB of WAL for a database, copying through the WAL (the default since Postgres 15) 7 MB.
    const copy = Number((await client.query('SHOW server_version_num')).rows[0].server_version_num) >= 150000 ? 'STRATEGY file_copy' : ''
    writeFileSync(join(folder, 'run.json'), JSON.stringify({ url, template, copy }))
  })
  const { openPostgres } = await import('../src/store/postgres/db.ts')
  try {
    const db = openPostgres(databaseUrl(url, template), { schema: SCHEMA })
    // As the search does on the first start of a server, where the role may.
    try { db.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public') } catch { /* the search works without it */ }
    db.close()
  } catch (e) { console.error(`test-postgres: ${e.message}`) } // migrations that fail say so in every file that opens a database
  // CREATE DATABASE refuses a template somebody is connected to: from here on nobody can be.
  await connected(url, (client) => client.query(`ALTER DATABASE ${quote(template)} WITH ALLOW_CONNECTIONS false`))
}

// ---- the processes of the run ----------------------------------------------------------------------------------------

const dir = process.env.SEPARE_TEST_PG_RUN
const run = dir && !import.meta.main ? JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) : null
const made = (name) => join(dir, name)
if (run) {
  const main = process.argv[1] ? resolve(process.argv[1]) : ''
  if (isMainThread && /\.test\.[cm]?[jt]s$/.test(main)) {
    let real = false
    try { real = REAL_SCHEMA.test(readFileSync(main, 'utf8')) } catch { /* not a file */ }
    useDatabase(`${run.template}_${process.pid}_${randomBytes(3).toString('hex')}${real ? '_empty' : ''}`)
  }
  // When the process loads the driver, not before: most processes never do.
  let patched = false
  registerHooks({ resolve(specifier, context, next) { if (specifier === 'pg' && !patched) { patched = true; patch(pg().Client) } return next(specifier, context) } })
}

/** Point this process, and those it starts from now on, at a database of the run. */
function useDatabase(name, env = process.env) {
  const own = databaseUrl(run.url, name)
  if (env.SEPARE_DATABASE_URL === env.SEPARE_TEST_PG_URL) env.SEPARE_DATABASE_URL = own
  env.SEPARE_TEST_PG_URL = own
  return env
}

function patch(Client) {
  const connect = Client.prototype.connect, query = Client.prototype.query
  const ours = (client) => String(client.database).startsWith(`${run.template}_`)
  Client.prototype.connect = function (callback) {
    if (!ours(this) || existsSync(made(this.database))) return connect.call(this, callback)
    const ready = create(this.database)
    if (!callback) return ready.then(() => connect.call(this))
    ready.then(() => connect.call(this, callback), callback)
  }
  Client.prototype.query = function (text, ...rest) {
    // What src/store/postgres/worker.ts sends for a schema that does not exist yet.
    const schema = this.connectionParameters.application_name === 'separe' && typeof text === 'string' && ours(this) && /^CREATE SCHEMA IF NOT EXISTS "((?:[^"]|"")+)"$/.exec(text)
    return query.call(this, schema ? takeOver(SCHEMA, schema[1].replaceAll('""', '"')) : text, ...rest)
  }
}

const literal = (s) => `'${s.replaceAll("'", "''")}'`
/** SQL: the schema `to` is the schema `from` under its new name, or a new one when `from` is gone. Processes that start at once take turns. */
const takeOver = (from, to) => `DO $take$ BEGIN
  PERFORM pg_advisory_xact_lock(7413900);
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = ${literal(to)}) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = ${literal(from)}) THEN ALTER SCHEMA ${quote(from)} RENAME TO ${quote(to)}; ELSE CREATE SCHEMA ${quote(to)}; END IF;
END $take$`

/** Make a database of the run. Another process may make it at the same moment: then it exists when this returns. */
async function create(name, template = name.endsWith('_empty') ? 'template0' : run.template) {
  await connected(run.url, async (client) => {
    try { await client.query(`CREATE DATABASE ${quote(name)} TEMPLATE ${quote(template)} ${run.copy}`) } catch (e) { if (e.code !== '42P04' && e.code !== '23505') throw e }
  })
  writeFileSync(made(name), '')
}

// ---- the seeded demo (test/demo-seed.ts) ------------------------------------------------------------------------------

const demoDatabase = (demo) => `${run.template}_demo_${demo}`
/** The environment of the process that seeds the demo template `demo`: in a database of its own, kept until the run ends. */
export const demoEnvironment = (demo) => (run ? useDatabase(demoDatabase(demo), { ...process.env }) : process.env)

/** Make this file's database as a copy of a seeded demo, its schema `from` renamed to `to`. False when the file already has one. */
export async function copyDemoDatabase(demo, from, to) {
  const name = nameOf(process.env.SEPARE_TEST_PG_URL)
  if (existsSync(made(name))) return false
  await create(name, demoDatabase(demo))
  await connected(process.env.SEPARE_TEST_PG_URL, (client) => client.query(takeOver(from, to)))
  return true
}
