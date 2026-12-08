// WS-F (TES-269): rate-limit buckets, bans and settings changes shared by several Separe processes on one host
// (SEPARE_FIREWALL_SHARED=sqlite), e.g. a few Node processes behind a load balancer on the same data directory.
//
// The request path never touches the disk. Each process keeps its in-memory token buckets and counts what it consumed
// per key; a timer (every 250 ms) pushes those counts to a small SQLite file next to the
// database in one short transaction, takes back the merged balance, and pulls what the other processes changed since
// the last sync (buckets, bans, unbans, settings and list changes). A client spreading requests over N processes can
// therefore overshoot a limit by at most what it sends within one sync interval; after that the shared balance (which
// may go negative and then refills at the rule's rate) applies everywhere.
//
// The file uses WAL, synchronous=OFF (it is a cache: losing it on a power cut only resets counters) and a 50 ms busy
// timeout; a sync that cannot get the write lock is skipped and its counts are carried to the next one.
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { TokenBuckets } from '../../sdk/firewall.js'
import { migrateSideDb, sideDir } from '../store/side-migrations.ts'

interface Pending { n: number; cap: number; rate: number }

/** Token buckets that remember what this process consumed since the last sync. */
export class SharedBuckets extends TokenBuckets {
  pending = new Map<string, Pending>()
  take(key: string, capacity: number, windowMs: number, now = Date.now()) {
    const r = super.take(key, capacity, windowMs, now)
    if (r.ok) {
      const p = this.pending.get(key)
      if (p) p.n++
      else this.pending.set(key, { n: 1, cap: capacity, rate: capacity / windowMs })
    }
    return r
  }
  clear() { super.clear(); this.pending.clear() }
}

export interface SharedBan { scope: string; ip: string; reason: string; auto: boolean; createdAt: number; until: number }
interface SharedApply {
  ban(b: SharedBan): void
  unban(scope: string, ip: string): void
  /** Settings of a scope ('*', a project id) or the curated lists ('#lists') changed in another process. */
  changed(scope: string): void
}
export interface SharedStats { backend: 'sqlite'; file: string; origin: string; intervalMs: number; syncs: number; skipped: number; errors: number; pushed: number; pulled: number; lastSyncAt: string | null; lastSyncMs: number }

/** Bound the work of one sync (it runs on the event loop): about 4 µs per pushed key and 1 µs per pulled row. */
const PUSH_LIMIT = 2_000
const PULL_LIMIT = 5_000
const isBusy = (e: unknown) => /SQLITE_BUSY|database is locked/i.test(String((e as Error)?.message ?? e))

export class SharedState {
  readonly file: string
  readonly origin = `${process.pid}-${randomBytes(4).toString('hex')}`
  readonly intervalMs: number
  #db: DatabaseSync
  #st: Record<string, StatementSync>
  #bans: ({ ban: SharedBan } | { unban: { scope: string; ip: string } })[] = []
  #changes = new Set<string>()
  #bucketSeq = 0
  #banSeq = 0
  #changeId = 0
  #lastCleanup = 0
  #lastErrorLog = 0
  #stats = { syncs: 0, skipped: 0, errors: 0, pushed: 0, pulled: 0, lastSyncAt: 0, lastSyncMs: 0 }

  constructor(file: string, intervalMs = 250) {
    this.file = file
    this.intervalMs = intervalMs
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    const db = (this.#db = new DatabaseSync(file))
    // The migration waits up to 5 s for another process that sets the file up; then syncs give up after 50 ms (isBusy).
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA busy_timeout = 5000;')
    // TES-555: the tables come from the versioned steps in src/firewall/migrations/.
    migrateSideDb(db, sideDir('firewall'), 'the firewall shared state')
    db.exec('PRAGMA busy_timeout = 50;')
    // The token balance after refilling to `now` and taking `n`; it may go below zero (requests other processes let
    // through before they learned the balance), which delays the next token.
    const refilled = 'MIN(excluded.cap, buckets.tokens + MAX(0, excluded.at - buckets.at) * excluded.rate) - $n'
    this.#st = {
      seq: db.prepare("UPDATE meta SET v = v + 1 WHERE k = 'seq' RETURNING v"),
      bucket: db.prepare(`INSERT INTO buckets (key, tokens, at, cap, rate, seq, origin, expires) VALUES ($key, $cap - $n, $now, $cap, $rate, $seq, $origin, $now + $n / $rate)
        ON CONFLICT(key) DO UPDATE SET tokens = ${refilled}, at = excluded.at, cap = excluded.cap, rate = excluded.rate, seq = excluded.seq, origin = excluded.origin,
          expires = excluded.at + MAX(0, excluded.cap - (${refilled})) / excluded.rate
        RETURNING tokens`),
      ban: db.prepare(`INSERT INTO bans (scope, ip, reason, auto, created_at, until, deleted, seq, origin) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(scope, ip) DO UPDATE SET reason = excluded.reason, auto = excluded.auto, created_at = excluded.created_at, until = excluded.until, deleted = 0, seq = excluded.seq, origin = excluded.origin`),
      unban: db.prepare('UPDATE bans SET deleted = 1, seq = ?, origin = ? WHERE scope = ? AND ip = ?'),
      change: db.prepare('INSERT INTO changes (scope, origin, at) VALUES (?, ?, ?)'),
      pullBuckets: db.prepare('SELECT key, tokens, at, cap, rate, seq FROM buckets WHERE seq > ? AND origin <> ? AND expires > ? ORDER BY seq LIMIT ' + PULL_LIMIT),
      pullBans: db.prepare('SELECT scope, ip, reason, auto, created_at, until, deleted, seq FROM bans WHERE seq > ? AND origin <> ? AND until > ? ORDER BY seq LIMIT ' + PULL_LIMIT),
      pullChanges: db.prepare('SELECT id, scope FROM changes WHERE id > ? AND origin <> ? ORDER BY id LIMIT 1000'),
    }
    // Settings changes made before this process started are already in what it loaded.
    this.#changeId = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM changes').get() as { id: number }).id
  }

  queueBan(b: SharedBan) { this.#bans.push({ ban: b }); this.#cap() }
  queueUnban(scope: string, ip: string) { this.#bans.push({ unban: { scope, ip } }); this.#cap() }
  queueChange(scope: string) { this.#changes.add(scope) }
  #cap() { if (this.#bans.length > 100_000) this.#bans.splice(0, this.#bans.length - 100_000) }

  /** Push this process's consumption, bans and changes; pull everyone else's. Returns false when the sync was skipped. */
  sync(buckets: SharedBuckets, apply: SharedApply, now = Date.now()): boolean {
    const t0 = performance.now()
    let pending = buckets.pending
    buckets.pending = new Map()
    if (pending.size > PUSH_LIMIT) { // the rest waits for the next sync (a burst from many clients at once)
      const batch: Map<string, Pending> = new Map()
      for (const [k, p] of pending) { if (batch.size < PUSH_LIMIT) batch.set(k, p); else buckets.pending.set(k, p) }
      pending = batch
    }
    const bans = this.#bans.splice(0)
    const changes = [...this.#changes]
    this.#changes.clear()
    const db = this.#db, st = this.#st
    try {
      if (pending.size || bans.length || changes.length || now - this.#lastCleanup > 60_000) {
        db.exec('BEGIN IMMEDIATE')
        try {
          const seq = pending.size || bans.length ? (st.seq.get() as { v: number }).v : 0
          for (const [key, p] of pending) {
            const r = st.bucket.get({ key, n: p.n, cap: p.cap, rate: p.rate, now, seq, origin: this.origin }) as { tokens: number } | undefined
            const local = buckets.map.get(key)
            if (local && r) { local.t = Math.min(r.tokens, local.cap); local.at = now }
          }
          for (const x of bans) {
            if ('ban' in x) st.ban.run(x.ban.scope, x.ban.ip, x.ban.reason, x.ban.auto ? 1 : 0, x.ban.createdAt, x.ban.until, seq, this.origin)
            else st.unban.run(seq, this.origin, x.unban.scope, x.unban.ip)
          }
          for (const s of changes) st.change.run(s, this.origin, now)
          if (now - this.#lastCleanup > 60_000) {
            this.#lastCleanup = now
            db.prepare('DELETE FROM buckets WHERE expires < ?').run(now - 1000)
            db.prepare('DELETE FROM bans WHERE until < ?').run(now)
            db.prepare('DELETE FROM changes WHERE at < ?').run(now - 3600_000)
          }
          db.exec('COMMIT')
        } catch (e) { try { db.exec('ROLLBACK') } catch { /* already rolled back */ } throw e }
        this.#stats.pushed += pending.size + bans.length
      }
    } catch (e) {
      // Carry everything over to the next sync (the lock holder is another process's short transaction).
      for (const [k, p] of pending) { const q = buckets.pending.get(k); if (q) q.n += p.n; else buckets.pending.set(k, p) }
      this.#bans.unshift(...bans)
      for (const s of changes) this.#changes.add(s)
      if (isBusy(e)) { this.#stats.skipped++; return false }
      this.#stats.errors++
      if (now - this.#lastErrorLog > 60_000) { this.#lastErrorLog = now; console.error('[separe] firewall: shared state sync failed', e) }
      if (buckets.pending.size > 200_000) buckets.pending.clear()
      return false
    }
    try {
      this.#pull(buckets, apply, now)
    } catch (e) {
      if (!isBusy(e)) { this.#stats.errors++; if (now - this.#lastErrorLog > 60_000) { this.#lastErrorLog = now; console.error('[separe] firewall: shared state pull failed', e) } }
    }
    this.#stats.syncs++
    this.#stats.lastSyncAt = now
    this.#stats.lastSyncMs = Math.round((performance.now() - t0) * 100) / 100
    return true
  }

  #pull(buckets: SharedBuckets, apply: SharedApply, now: number) {
    const st = this.#st
    const rows = st.pullBuckets.all(this.#bucketSeq, this.origin, now) as { key: string; tokens: number; at: number; cap: number; rate: number; seq: number }[]
    for (const r of rows) {
      const t = Math.min(r.cap, r.tokens + Math.max(0, now - r.at) * r.rate)
      const local = buckets.map.get(r.key)
      if (local) { local.t = t; local.at = now; local.cap = r.cap; local.rate = r.rate }
      else if (buckets.map.size < buckets.maxKeys && t < r.cap) buckets.map.set(r.key, { t, at: now, cap: r.cap, rate: r.rate })
    }
    // A cut inside one transaction's rows is read again next time (applying a row twice is harmless).
    if (rows.length) this.#bucketSeq = rows.length === PULL_LIMIT && rows[0].seq !== rows[rows.length - 1].seq ? rows[rows.length - 1].seq - 1 : rows[rows.length - 1].seq
    const bans = st.pullBans.all(this.#banSeq, this.origin, now) as { scope: string; ip: string; reason: string; auto: number; created_at: number; until: number; deleted: number; seq: number }[]
    for (const b of bans) {
      if (b.deleted) apply.unban(b.scope, b.ip)
      else apply.ban({ scope: b.scope, ip: b.ip, reason: b.reason, auto: !!b.auto, createdAt: b.created_at, until: b.until })
    }
    if (bans.length) this.#banSeq = bans.length === PULL_LIMIT && bans[0].seq !== bans[bans.length - 1].seq ? bans[bans.length - 1].seq - 1 : bans[bans.length - 1].seq
    const changes = st.pullChanges.all(this.#changeId, this.origin) as { id: number; scope: string }[]
    const scopes = new Set<string>()
    for (const c of changes) { scopes.add(c.scope); this.#changeId = c.id }
    for (const s of scopes) apply.changed(s)
    this.#stats.pulled += rows.length + bans.length + changes.length
  }

  stats(): SharedStats {
    const s = this.#stats
    return { backend: 'sqlite', file: this.file, origin: this.origin, intervalMs: this.intervalMs, syncs: s.syncs, skipped: s.skipped, errors: s.errors, pushed: s.pushed, pulled: s.pulled,
      lastSyncAt: s.lastSyncAt ? new Date(s.lastSyncAt).toISOString() : null, lastSyncMs: s.lastSyncMs }
  }

  close() { try { this.#db.close() } catch { /* already closed */ } }
}
