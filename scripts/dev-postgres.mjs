#!/usr/bin/env node
// Postgres for local development (`npm run dev:pg`, CONTRIBUTING § Development setup): one Docker container with a
// named volume, reachable on loopback only, and its SEPARE_DATABASE_URL in an env file OUTSIDE the checkout
// (~/.config/separe/dev.env). Not ./.env: every CLI started in the checkout reads ./.env, the client CLI and the CLIs
// the unit tests start included, so a development database there leaks into tests. `run` starts a command with
// SEPARE_ENV_FILE pointing at the file (`npm run dev:pg`, `npm run separe:pg -- seed`).
//
//   node scripts/dev-postgres.mjs up        # create or start the container, wait for it, write the URL to the env file if missing
//   node scripts/dev-postgres.mjs run <command …>   # up, then the command with SEPARE_ENV_FILE set
//   node scripts/dev-postgres.mjs status    # running or not, the URL (password hidden), the server version
//   node scripts/dev-postgres.mjs psql      # a psql prompt in the container
//   node scripts/dev-postgres.mjs down      # stop the container (the data stays in the volume)
//   node scripts/dev-postgres.mjs reset --yes   # remove the container and its volume (all development data)
//
// Names and port: container separe-dev-pg, volume separe-dev-pg-data, 127.0.0.1:5432 (SEPARE_DEV_PG_PORT picks another
// port when 5432 is taken; it applies when the container is created). An existing container is used as it is.
// A second checkout (a worktree) gets its own database with SEPARE_DEV_PG_NAME=separe-dev-pg-<name> and its own port;
// its env file is ~/.config/separe/<name>.env. SEPARE_DEV_ENV_FILE names another file.
// Tests never use this database: `npm test` pins SQLite and `npm run test:pg` starts its own throwaway server.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const NAME = process.env.SEPARE_DEV_PG_NAME || 'separe-dev-pg', VOLUME = `${NAME}-data`, IMAGE = 'postgres:17'
if (!/^separe-dev-pg[a-z0-9-]*$/.test(NAME)) { console.error('dev-postgres: SEPARE_DEV_PG_NAME must start with separe-dev-pg (lowercase letters, numbers, hyphens)'); process.exit(2) }
const ENV_FILE = process.env.SEPARE_DEV_ENV_FILE || join(homedir(), '.config', 'separe', NAME === 'separe-dev-pg' ? 'dev.env' : `${NAME}.env`)
const docker = (args, opts = {}) => spawnSync('docker', args, { encoding: 'utf8', ...opts })
const fail = (message, hint) => { console.error(`dev-postgres: ${message}${hint ? `\n  ${hint}` : ''}`); process.exit(1) }
const redact = (url) => url.replace(/:\/\/([^:/@]+):[^@]*@/, '://$1:***@')

function inspect() {
  const r = docker(['inspect', NAME])
  if (r.status !== 0) return null
  const c = JSON.parse(r.stdout)[0]
  const env = Object.fromEntries(c.Config.Env.map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]))
  const port = c.HostConfig.PortBindings?.['5432/tcp']?.[0]?.HostPort
  return { running: c.State.Running, port, user: env.POSTGRES_USER || 'postgres', password: env.POSTGRES_PASSWORD || '', database: env.POSTGRES_DB || env.POSTGRES_USER || 'postgres' }
}
const urlOf = (c) => `postgres://${encodeURIComponent(c.user)}:${encodeURIComponent(c.password)}@127.0.0.1:${c.port}/${c.database}`
/** SEPARE_DATABASE_URL of the env file, when it has one. */
const envFileUrl = () => (existsSync(ENV_FILE) ? /^SEPARE_DATABASE_URL=(.+)$/m.exec(readFileSync(ENV_FILE, 'utf8'))?.[1].trim().replace(/^(['"])(.*)\1$/, '$2') : undefined)

function up() {
  if (docker(['version', '--format', '{{.Server.Version}}']).status !== 0) fail('Docker is not running', `Start Docker, or use your own Postgres: put SEPARE_DATABASE_URL=postgres://… in ${ENV_FILE} (docs/self-hosting/storage.md#postgres)`)
  let c = inspect()
  if (!c) {
    const port = process.env.SEPARE_DEV_PG_PORT || '5432'
    const r = docker(['run', '-d', '--name', NAME, '--restart', 'unless-stopped', '-p', `127.0.0.1:${port}:5432`, '-v', `${VOLUME}:/var/lib/postgresql/data`,
      '-e', 'POSTGRES_USER=separe', '-e', `POSTGRES_PASSWORD=${randomBytes(12).toString('hex')}`, '-e', 'POSTGRES_DB=separe',
      '-e', 'POSTGRES_INITDB_ARGS=--lc-collate=C', IMAGE]) // byte-order collation: docs/self-hosting/storage.md#collation
    if (r.status !== 0) {
      docker(['rm', '-f', NAME])
      fail(`could not start ${IMAGE}: ${r.stderr.trim().split('\n').pop()}`, /port is already allocated|address already in use/.test(r.stderr) ? `Port ${port} is taken (another Postgres?). Pick another: SEPARE_DEV_PG_PORT=5433 npm run dev:pg` : undefined)
    }
    c = inspect()
    console.log(`dev-postgres: created ${NAME} (${IMAGE}, 127.0.0.1:${c.port}, volume ${VOLUME})`)
  } else if (!c.running) {
    if (docker(['start', NAME]).status !== 0) fail(`could not start the existing container ${NAME}`, `See: docker logs ${NAME}`)
  }
  const until = Date.now() + 60_000
  while (docker(['exec', NAME, 'pg_isready', '-h', '127.0.0.1', '-U', c.user, '-d', c.database]).status !== 0) {
    if (Date.now() > until) fail('Postgres did not accept connections within 60 s', `See: docker logs ${NAME}`)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
  }
  const existing = envFileUrl()
  if (existing) {
    if (!/^postgres(ql)?:/i.test(existing)) console.log(`dev-postgres: ${ENV_FILE} sets SEPARE_DATABASE_URL=${existing}, so SQLite is used. Remove that line to use ${NAME}.`)
    else console.log(`dev-postgres: ready. ${ENV_FILE} points at ${redact(existing)}`)
  } else {
    mkdirSync(dirname(ENV_FILE), { recursive: true, mode: 0o700 })
    const text = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : ''
    appendFileSync(ENV_FILE, `${text && !text.endsWith('\n') ? '\n' : ''}# Local development on Postgres (npm run dev:pg; the container ${NAME}).\nSEPARE_DATABASE_URL=${urlOf(c)}\n`, { mode: 0o600 })
    console.log(`dev-postgres: ready. Wrote SEPARE_DATABASE_URL=${redact(urlOf(c))} to ${ENV_FILE}`)
  }
  if (existsSync('.env') && /^SEPARE_DATABASE_URL=postgres/m.test(readFileSync('.env', 'utf8'))) console.log('dev-postgres: warning: ./.env also sets SEPARE_DATABASE_URL. Every CLI started in this checkout reads ./.env, tests included: move the line out of the checkout.')
}

const [cmd, flag, ...rest] = process.argv.slice(2)
if (cmd === 'up') up()
else if (cmd === 'run') {
  if (!flag) fail('run needs a command', 'For example: node scripts/dev-postgres.mjs run node src/cli.ts seed')
  up()
  const child = spawnSync(flag, rest, { stdio: 'inherit', env: { ...process.env, SEPARE_ENV_FILE: ENV_FILE } })
  process.exit(child.status ?? (child.signal ? 130 : 1))
}
else if (cmd === 'status') {
  const c = inspect()
  if (!c) console.log(`${NAME}: not created (npm run dev:pg creates it)`)
  else {
    const v = c.running ? docker(['exec', NAME, 'psql', '-U', c.user, '-d', c.database, '-Atc', 'SHOW server_version']).stdout.trim() : ''
    console.log(`${NAME}: ${c.running ? `running, Postgres ${v}` : 'stopped'}\n  container: ${redact(urlOf(c))}\n  env file:  ${ENV_FILE}: ${envFileUrl() ? redact(envFileUrl()) : 'no SEPARE_DATABASE_URL yet (npm run dev:pg writes it)'}`)
  }
} else if (cmd === 'psql') {
  const c = inspect()
  if (!c?.running) fail(`${NAME} is not running`, 'Start it: node scripts/dev-postgres.mjs up')
  process.exit(spawnSync('docker', ['exec', '-it', NAME, 'psql', '-U', c.user, '-d', c.database], { stdio: 'inherit' }).status ?? 1)
} else if (cmd === 'down') {
  docker(['stop', NAME])
  console.log(`dev-postgres: stopped ${NAME} (the data stays in the volume ${VOLUME})`)
} else if (cmd === 'reset') {
  if (flag !== '--yes') fail(`reset removes the container ${NAME} and the volume ${VOLUME} with all development data`, 'Run it again with --yes')
  docker(['rm', '-f', NAME]); docker(['volume', 'rm', VOLUME])
  console.log(`dev-postgres: removed ${NAME} and ${VOLUME}. Remove SEPARE_DATABASE_URL from ${ENV_FILE} (the password is gone with the container), then npm run dev:pg`)
} else {
  console.error('Usage: node scripts/dev-postgres.mjs up | run <command …> | status | psql | down | reset --yes')
  process.exit(2)
}
