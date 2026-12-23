// WS-I: erasure of submissions (a delete in Submissions, the retention job): the documents, their revision history, the
// transaction payloads that contained them, and private files nobody else references.
import type { App } from '../server/context.ts'
import { UNRESTRICTED, type Access } from '../auth/permissions.ts'
import { NO_WRITE_SCOPES } from '../auth/write-scope.ts' // TES-583
import type { Ctx } from '../content/service.ts'
import { collectRefs } from '../content/service.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import type { Doc } from '../query/index.ts'
import { newTxId, nowIso } from '../lib/ids.ts'
import { privateBlobKey } from './signed.ts'
import { assertWritable } from '../content/archive.ts'
import { eraseClientDetails, submissionRef } from '../client-details/record.ts' // TES-700

interface FormsAuditEvent { action: 'submissions.erased'; projectId: string; dataset: string; type: string; count: number; reason: 'retention' | 'api' | 'mcp'; actor: string; at: string
  /** Who erased (undefined = the system retention job). */
  access?: Access }

// Wired to the WS-B audit log in src/forms/wire.ts; the default only logs counts (never content).
let auditSink = (e: FormsAuditEvent, _app: App): void => console.log(`[separe] audit ${e.action} ${e.projectId}/${e.dataset} ${e.type}: ${e.count} (${e.reason}, ${e.actor})`)
export function setFormsAuditSink(fn: (e: FormsAuditEvent, app: App) => void) { auditSink = fn }

/**
 * Commit server-managed changes to private documents (status changes, erasure). Unlike systemCommit this never
 * moves the public content version on: anonymous readers cannot see these documents, so their caches stay valid.
 */
export function commitPrivate(app: App, ctx: Ctx, upserts: Doc[], kind: string, deletes: string[] = [], opts: { erasure?: 'retention'; quiet?: boolean } = {}): string {
  const txId = newTxId()
  const now = nowIso()
  const raw = app.store.load(ctx.ds)
  const ups = upserts.map((d) => ({ ...d, _rev: txId, _updatedAt: now, _createdAt: raw.get(d._id)?._createdAt ?? now }) as Doc)
  const dels = deletes.filter((id) => raw.has(id))
  const before = new Map(dels.map((id) => [id, raw.get(id)!]))
  // Opted-in (includePrivate) webhooks still hear about it; the outbox filters per hook (TES-147: in the same transaction).
  // 0.20 (WS-V, R-10): `quiet` (retention inside a read-only project) sends no webhooks and no live events.
  const events = opts.quiet ? [] : [
    ...ups.filter((d) => !d._id.startsWith('drafts.')).map((d) => ({ op: 'published' as const, doc: d, transactionId: txId, before: raw.get(d._id) ?? null })),
    ...dels.filter((id) => !id.startsWith('drafts.') && !ASSET_TYPES.has(before.get(id)!._type)).map((id) => ({ op: 'deleted' as const, doc: before.get(id)!, transactionId: txId, before: before.get(id) ?? null })),
  ]
  app.content.commit(ctx, {
    transactionId: txId, author: ctx.access.author, upserts: ups, deletes: dels, validation: new Map(), mutations: [{ system: kind }],
    kinds: new Map([...ups.map((d) => [d._id, kind] as const), ...dels.map((id) => [id, 'delete'] as const)]), schemaVersion: 0,
    previous: new Map([...ups.map((d) => [d._id, raw.get(d._id) ?? null] as const), ...dels.map((id) => [id, raw.get(id) ?? null] as const)]), // TES-450: for the commit listeners
    ...(opts.erasure ? { erasure: opts.erasure } : {}),
    // TES-589: an agent's or an automation's triage carries its tag, like systemCommit: the history names it, and an
    // automation's submission.update counts as its own write (no self-trigger; chains stop at the depth limit).
    ...(ctx.access.agent ? { agent: ctx.access.agent } : {}),
  }, { events, quiet: opts.quiet })
  return txId
}

/** Permanently erase submissions of `type` (published + draft), their history and their now-unreferenced private files. */
export function eraseSubmissions(app: App, ctx: Ctx, type: string, ids: string[], reason: FormsAuditEvent['reason']): number {
  const raw = app.store.load(ctx.ds)
  const targets = new Set<string>()
  const assets = new Set<string>()
  for (const id of ids) {
    const base = id.replace(/^drafts\./, '')
    for (const x of [base, `drafts.${base}`]) {
      const d = raw.get(x)
      if (!d || d._type !== type) continue
      targets.add(x)
      for (const r of collectRefs(d)) if (raw.get(r.id)?.private === true) assets.add(r.id)
    }
  }
  if (!targets.size) return 0
  // A private file can be shared (deduplicated) by several submissions: only erase it when nothing else uses it.
  const orphaned = [...assets].filter((a) => app.content.referrers(ctx.ds, a).every((src) => targets.has(src)))
  const paths = new Map(orphaned.map((a) => [a, String(raw.get(a)?.path ?? '')])) // read before commit: the map is live
  // 0.20 (WS-V, R-10): the retention job erases in archived projects and in suspended organizations too (the store
  // backstop lets its deletes through); there it stays quiet: no webhooks or live events leave a read-only project.
  const erasure = reason === 'retention' ? { erasure: 'retention' as const, quiet: !writable(app, ctx.project.id) } : {}
  commitPrivate(app, ctx, [], 'erase', [...targets, ...orphaned], erasure)
  for (const a of orphaned) {
    const path = paths.get(a)!
    const still = app.admin.datasets(ctx.project.id).some((d) => d.id !== ctx.ds.id && app.store.load(d).has(a))
    if (!still && path) app.privateBlobs.delete(privateBlobKey(ctx.project.id, path.replace(/^private\//, '')))
  }
  app.store.purgeHistory(ctx.ds, [...targets, ...orphaned])
  eraseClientDetails(app, 'submission', [...new Set([...targets].map((x) => submissionRef(ctx.ds.id, x)))]) // TES-700: the client details go with it
  const count = [...targets].filter((x) => !x.startsWith('drafts.')).length || targets.size
  auditSink({ action: 'submissions.erased', projectId: ctx.project.id, dataset: ctx.ds.name, type, count, reason, actor: ctx.access.author, at: nowIso(), access: reason === 'retention' ? undefined : ctx.access }, app)
  return count
}

const writable = (app: App, projectId: string) => { try { assertWritable(app.admin, projectId); return true } catch { return false } }

/**
 * Delete submissions older than their type's `form.retentionDays`. Returns per type/dataset counts. 0.20 (WS-V, R-10):
 * archived projects and the projects of suspended organizations are included; only the erasure itself runs there.
 */
export function runRetention(app: App, now = Date.now()): { project: string; dataset: string; type: string; deleted: number }[] {
  const out: { project: string; dataset: string; type: string; deleted: number }[] = []
  for (const project of app.admin.listProjects()) {
    // WS-O3 (O3-12): one project that cannot be written (archived, or its organization suspended) must not stop the
    // erasure for the projects after it, which may belong to other organizations.
    try { retainProject(project) } catch (e) { console.error(`[separe] retention job: project ${project.id}:`, (e as Error).message) }
  }
  return out

  function retainProject(project: ReturnType<App['admin']['listProjects']>[number]) {
    const types = app.schemas.get(project.id).documentTypes().filter((t) => t.visibility === 'private' && t.form?.retentionDays)
    if (!types.length) return
    for (const ds of app.admin.datasets(project.id)) {
      const ctx: Ctx = { project, ds, access: { principal: { kind: 'anonymous' }, projectId: project.id, perms: new Set(), datasets: null, types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: 'system:retention' } }
      for (const t of types) {
        const cutoff = new Date(now - t.form!.retentionDays! * 864e5).toISOString()
        const old = [...app.store.load(ds).values()].filter((d) => d._type === t.name && !d._id.startsWith('drafts.')
          && String((d._submission as { receivedAt?: string } | undefined)?.receivedAt ?? d._createdAt) < cutoff).map((d) => d._id)
        if (old.length) out.push({ project: project.id, dataset: ds.name, type: t.name, deleted: eraseSubmissions(app, ctx, t.name, old, 'retention') })
      }
    }
  }
}

/** Daily retention job (first run one minute after boot). */
export function startRetentionJob(app: App, intervalMs = 24 * 3600e3): () => void {
  return app.jobs.every('form-retention', { intervalMs, firstMs: 60_000, run: () => runRetention(app) })
}
