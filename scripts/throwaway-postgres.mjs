#!/usr/bin/env node
// A throwaway Postgres in Docker for tests: started on a free loopback port with a random password, removed afterwards.
// Used by `npm run test:pg` (scripts/run-tests.mjs) and `scripts/gates.sh --postgres`.
//
//   node scripts/throwaway-postgres.mjs start <label> <pid>   # prints "<container name> <postgres url>" when it accepts connections
//   node scripts/throwaway-postgres.mjs stop <container name>
//
// <pid> is the process that uses the database (a shell passes $$): the container's name carries it, and a container whose
// process is gone is removed by the next start (sweepStale). `start` itself exits at once, so its own pid says nothing.
//
// The server trades durability for speed (fsync off): never keep data in it. SEPARE_TEST_PG_IMAGE picks another image
// (default postgres:17), for example postgres:14 to check the oldest supported version; SEPARE_TEST_PG_INITDB_ARGS
// replaces the initdb arguments (default --lc-collate=C).
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'

const IMAGE = process.env.SEPARE_TEST_PG_IMAGE || 'postgres:17'

const docker = (args, opts = {}) => spawnSync('docker', args, { encoding: 'utf8', ...opts })

/**
 * Start the container for the process `owner` and wait until the database answers. Returns { name, url }. Throws with a
 * hint when Docker is missing. `memory`: the data folder is in memory, at most 1 GB with the WAL, for a user that drops
 * its databases as it goes (the unit tests; the e2e servers keep theirs).
 */
export function startPostgres({ label = 'test', owner = process.pid, memory = false } = {}) {
  if (docker(['version', '--format', '{{.Server.Version}}']).status !== 0) {
    throw new Error('Docker is not running. Start Docker, or point SEPARE_TEST_PG_URL at a scratch Postgres database (docs/self-hosting/storage.md#testing)')
  }
  sweepStale()
  const name = `separe-${label}-pg-${owner}-${randomBytes(3).toString('hex')}`
  const password = randomBytes(12).toString('hex')
  const run = docker(['run', '-d', '--rm', '--name', name, '--label', LABEL, '-e', 'POSTGRES_USER=separe', '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=separe',
    // The collation the storage guide recommends (byte order, as on SQLite; docs/self-hosting/storage.md#collation).
    // SEPARE_TEST_PG_INITDB_ARGS='' tests the image's default (en_US.utf8) instead.
    '-e', `POSTGRES_INITDB_ARGS=${process.env.SEPARE_TEST_PG_INITDB_ARGS ?? '--lc-collate=C'}`,
    '-p', '127.0.0.1::5432', '--shm-size=256m',
    // Docker's machine does not follow the low priority of the gates, so the database has a ceiling of its own. It needs
    // about 1 GB; without a ceiling the file cache of what the tests write grew to 4 GB.
    '--cpus', '2', '--memory', '2g',
    // The data folder is a labelled volume, so a run that was killed before it stopped the container leaves nothing
    // that sweepStale() cannot find (an unlabelled anonymous volume outlives such a run unnoticed).
    ...(memory ? ['--tmpfs', '/var/lib/postgresql/data:size=1g'] : ['--mount', `type=volume,dst=/var/lib/postgresql/data,volume-label=${LABEL}`]), IMAGE,
    // Speed over durability, and room for a connection per open test database (each App holds one).
    '-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off', '-c', 'max_connections=500',
    ...(memory ? ['-c', 'max_wal_size=256MB'] : [])])
  if (run.status !== 0) throw new Error(`docker run ${IMAGE} failed: ${run.stderr.trim()}`)
  try {
    const port = docker(['port', name, '5432/tcp']).stdout.trim().split('\n')[0]?.split(':').pop()
    if (!port) throw new Error('the container published no port')
    // The image starts Postgres twice (once to initialize): wait for the real one, which listens on TCP.
    const until = Date.now() + 60_000
    for (;;) {
      if (docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'separe', '-d', 'separe']).status === 0) break
      if (Date.now() > until) throw new Error('Postgres did not accept connections within 60 s')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
    }
    return { name, url: `postgres://separe:${password}@127.0.0.1:${port}/separe` }
  } catch (e) {
    stopPostgres(name)
    throw e
  }
}

const LABEL = 'separe.throwaway=1'

/**
 * Remove what killed runs left behind: containers of this script whose process is gone, then every labelled volume no
 * container uses. A container of a run that is still going (another checkout's gates) is left alone.
 */
export function sweepStale() {
  const rows = docker(['ps', '-a', '--filter', `label=${LABEL}`, '--format', '{{.Names}}']).stdout.trim().split('\n').filter(Boolean)
  for (const n of rows) {
    const pid = Number(/-pg-(\d+)-/.exec(n)?.[1])
    let alive = false
    try { if (pid) { process.kill(pid, 0); alive = true } } catch (e) { alive = e.code === 'EPERM' }
    if (!alive) docker(['rm', '-f', '-v', n])
  }
  docker(['volume', 'prune', '-f', '--filter', `label=${LABEL}`])
}

export function stopPostgres(name) {
  if (!/^separe-[a-z0-9-]+-pg-/.test(name)) throw new Error(`"${name}" is not a container this script started`)
  docker(['rm', '-f', '-v', name])
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, arg, pid] = process.argv.slice(2)
  try {
    if (cmd === 'start' && arg && Number(pid) > 0) { const { name, url } = startPostgres({ label: arg, owner: Number(pid) }); console.log(`${name} ${url}`) }
    else if (cmd === 'stop' && arg) stopPostgres(arg)
    else { console.error('Usage: node scripts/throwaway-postgres.mjs start <label> <pid of the process that uses it> | stop <container name>'); process.exit(2) }
  } catch (e) { console.error(`throwaway-postgres: ${e.message}`); process.exit(1) }
}
