// The scheduler leases (src/store/leases.ts): the release and automation schedulers take theirs with the default rule
// (another holder holds until its expiry, unless its process on this host is gone).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { hostname, tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { acquireLease, holderId, parseHolder, pidCheck, readLease, releaseLease, renewLease } from '../src/store/leases.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-leases-'))
const db = openDatabase(join(dir, 'separe.db'))
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('a live holder keeps the lease until its expiry; then another takes it; release frees it', () => {
  const now = Date.now()
  const a = holderId('sched-a'), b = holderId('sched-b')
  assert.ok(acquireLease(db, 'test.live', a, 60_000, now))
  assert.equal(acquireLease(db, 'test.live', b, 60_000, now), false, 'a holder of this process that took it holds it')
  assert.ok(acquireLease(db, 'test.live', a, 60_000, now + 1000), 'taking it again renews it')
  assert.equal(readLease(db, 'test.live')?.expires_at, now + 61_000)
  renewLease(db, 'test.live', b, 60_000, now)
  assert.equal(readLease(db, 'test.live')?.expires_at, now + 61_000, 'another holder cannot renew it')
  assert.ok(acquireLease(db, 'test.live', b, 60_000, now + 62_000), 'expired: another holder takes it')
  releaseLease(db, 'test.live', a)
  assert.equal(readLease(db, 'test.live')?.holder, b, 'a former holder cannot release it')
  releaseLease(db, 'test.live', b)
  assert.equal(readLease(db, 'test.live'), undefined)
})

test('a holder on this host whose process is gone holds nothing, whatever its expiry', () => {
  const now = Date.now()
  const dead = `${hostname()}:999999:sched-dead::${now}`
  db.prepare('INSERT INTO scheduler_leases (name, holder, expires_at) VALUES (?,?,?)').run('test.dead', dead, now + 3600e3)
  pidCheck.alive = (pid) => pid !== 999999
  try { assert.ok(acquireLease(db, 'test.dead', holderId('sched-c'), 60_000, now)) } finally { pidCheck.alive = null }
  // This process's pid, but not a holder it took (a container restarted with the same pid): gone too.
  const stale = `${hostname()}:${process.pid}:sched-old::${now}`
  db.prepare('UPDATE scheduler_leases SET holder = ?, expires_at = ? WHERE name = ?').run(stale, now + 3600e3, 'test.dead')
  assert.ok(acquireLease(db, 'test.dead', holderId('sched-d'), 60_000, now))
})

test('holders on other hosts, and holder strings of another form, count until their expiry', () => {
  const now = Date.now()
  const elsewhere = holderId('sched-x').replace(/^[^:]*/, 'another-host')
  assert.equal(parseHolder(elsewhere)?.host, 'another-host')
  db.prepare('INSERT INTO scheduler_leases (name, holder, expires_at) VALUES (?,?,?)').run('test.remote', elsewhere, now + 60_000)
  assert.equal(acquireLease(db, 'test.remote', holderId('sched-e'), 60_000, now), false)
  assert.ok(acquireLease(db, 'test.remote', holderId('sched-e'), 60_000, now + 61_000))
  assert.ok(acquireLease(db, 'test.plain', 'proc-a', 60_000, now))
  assert.equal(acquireLease(db, 'test.plain', 'proc-b', 60_000, now), false)
  assert.ok(acquireLease(db, 'test.plain', 'proc-b', 60_000, now + 61_000))
})
