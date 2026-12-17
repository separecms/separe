// TES-281: content steps. Every write goes through ContentService with the run-as credential's access (permissions,
// dataset and type scopes, private types), tagged with the automation (loop protection), under a transaction id
// derived from the step's idempotency key: a resumed attempt that already committed fails as `transaction_exists`
// and is reported as replayed instead of writing twice. Dry runs use the write pipeline's dry run.
import { createHash } from 'node:crypto'
import { SepareError } from '../../lib/errors.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { assertCan } from '../../auth/permissions.ts'
import type { Action, WriteResult } from '../../content/service.ts'
import { releases } from '../../releases/service.ts'
import { invalidateProject } from '../../cache/index.ts'
import { assertNoSecrets, evaluateCondition } from '../expr.ts'
import { defineStepRunner, type StepContext } from './index.ts'
import { upsertDocuments, type UpsertReport } from '../../content/upsert.ts' // TES-488
import { baseOf } from '../../lib/names.ts'

const PERSPECTIVES = ['published', 'drafts', 'raw']

/** A document id that is the same for every attempt of one step (and iteration) of one run. */
function stableId(key: string): string {
  const h = createHash('sha256').update(key).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

function idOf(v: unknown, field = 'id'): string {
  if (typeof v !== 'string' || !v) throw new SepareError(422, 'invalid_input', `${field} must be a document id`, { details: { [field]: v ?? null } })
  return baseOf(v)
}

/** Run actions through the write pipeline (dry run when the step must not write); a replayed attempt is not an error. */
function write(ctx: StepContext, actions: Action[]): (WriteResult & { replayed?: boolean }) | null {
  if (ctx.dryRun) ctx.mark('simulated')
  try {
    return ctx.app.content.actions(ctx.ctx, actions, { dryRun: ctx.dryRun, transactionId: ctx.dryRun ? undefined : ctx.transactionId, agent: ctx.tag, strict: false })
  } catch (e) {
    if (e instanceof SepareError && e.code === 'transaction_exists') return { transactionId: ctx.transactionId, dryRun: false, results: [], validation: [], replayed: true }
    throw e
  }
}

function out(ctx: StepContext, id: string, r: ReturnType<typeof write>, extra: Obj = {}): Obj {
  const o: Obj = { id, transactionId: r?.transactionId || null, ...extra }
  if (r?.replayed) o.replayed = true
  if (ctx.dryRun) {
    o.dryRun = true
    const v = r?.validation.filter((x) => baseOf(x.id) === id) ?? []
    if (v.length) o.validation = v.map((x) => ({ id: x.id, valid: x.valid, errors: x.errors }))
    const doc = r?.documents?.find((d) => baseOf(d._id) === id && d._id.startsWith('drafts.')) ?? r?.documents?.find((d) => baseOf(d._id) === id)
    if (doc) o.document = doc
  }
  return o
}

defineStepRunner('query', (ctx, input) => {
  if (typeof input.query !== 'string') throw new SepareError(422, 'invalid_input', 'query.query must be a GROQ string')
  const perspective = typeof input.perspective === 'string' ? input.perspective : 'published'
  if (!PERSPECTIVES.includes(perspective)) throw new SepareError(422, 'invalid_input', 'perspective must be published, drafts or raw')
  assertNoSecrets(input.params, 'query')
  const r = ctx.app.content.query(ctx.ctx, input.query, isObj(input.params) ? input.params : {}, perspective as 'published')
  return { result: r.result }
})

// TES-857: Find documents: a type, conditions on the document's own fields, an order and a limit (no GROQ to write).
const FIELD_PATH = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*$/
defineStepRunner('content.find', (ctx, input) => {
  const type = typeof input.type === 'string' ? input.type.trim() : ''
  if (!type) throw new SepareError(422, 'invalid_input', 'content.find needs a document type')
  const orderBy = typeof input.orderBy === 'string' && input.orderBy ? input.orderBy : '_updatedAt'
  if (!FIELD_PATH.test(orderBy)) throw new SepareError(422, 'invalid_input', `Cannot sort by "${orderBy}"`, { hint: 'Give a field name such as "_updatedAt" or "seo.title"' })
  const dir = input.order === 'asc' ? 'asc' : 'desc'
  const limit = Math.min(Math.max(Math.floor(Number(input.limit ?? 20)) || 20, 1), 1000)
  const r = ctx.app.content.query(ctx.ctx, `*[_type == $type] | order(${orderBy} ${dir})`, { type }, input.drafts === true ? 'drafts' : 'published')
  const all = Array.isArray(r.result) ? r.result as Obj[] : []
  const where = ctx.step.with?.where
  const documents: Obj[] = []
  for (const doc of all) {
    if (where !== undefined && where !== null && where !== true && !evaluateCondition(where, ctx.scope, ctx.expr, doc)) continue
    documents.push(doc)
    if (documents.length >= limit) break
  }
  return { documents, count: documents.length, first: documents[0] ?? null }
})

defineStepRunner('content.create', (ctx, input) => {
  assertNoSecrets(input, 'content.create')
  if (typeof input.type !== 'string' || !input.type) throw new SepareError(422, 'invalid_input', 'content.create needs with.type')
  const attrs = (isObj(input.document) ? input.document : isObj(input.attributes) ? input.attributes : {}) as Obj
  const id = typeof input.id === 'string' && input.id ? baseOf(input.id) : stableId(ctx.stableKey)
  const actions: Action[] = [{ actionType: 'create', type: input.type, id, attributes: attrs }]
  const publish = input.publish === true
  if (publish) actions.push({ actionType: 'publish', id })
  return out(ctx, id, write(ctx, actions), { published: publish })
})

defineStepRunner('content.patch', (ctx, input) => {
  assertNoSecrets(input, 'content.patch')
  const id = idOf(input.id)
  const patch: Record<string, unknown> = {}
  for (const k of ['set', 'setIfMissing', 'inc', 'dec'] as const) if (isObj(input[k])) patch[k] = input[k]
  if (Array.isArray(input.unset)) patch.unset = input.unset.map(String)
  const actions: Action[] = [{ actionType: 'edit', id, patch }]
  if (isObj(input.append)) {
    for (const [path, items] of Object.entries(input.append)) {
      const list = Array.isArray(items) ? items : [items]
      // An append to a missing array creates it; insert needs an existing one.
      actions.push({ actionType: 'edit', id, patch: { setIfMissing: { [path]: [] } } }, { actionType: 'edit', id, patch: { insert: { after: `${path}[-1]`, items: list } } })
    }
  }
  if (!Object.keys(patch).length && actions.length === 1 && input.publish !== true) throw new SepareError(422, 'invalid_input', 'content.patch needs set, unset, setIfMissing, inc, dec or append')
  if (!Object.keys(patch).length) actions.shift()
  const publish = input.publish === true
  if (publish) actions.push({ actionType: 'publish', id })
  return out(ctx, id, write(ctx, actions), { published: publish })
})

// TES-488: create, or update the document matched by a unique field (src/content/upsert.ts).
defineStepRunner('content.upsert', (ctx, input) => {
  assertNoSecrets(input, 'content.upsert')
  if (typeof input.type !== 'string' || !input.type) throw new SepareError(422, 'invalid_input', 'content.upsert needs with.type')
  if (typeof input.matchBy !== 'string' || !input.matchBy) throw new SepareError(422, 'invalid_input', 'content.upsert needs with.matchBy (a unique field)')
  if (!isObj(input.document)) throw new SepareError(422, 'invalid_input', 'content.upsert needs with.document (the field values)')
  const publish = input.publish === true
  if (ctx.dryRun) ctx.mark('simulated')
  let r: UpsertReport
  try {
    r = upsertDocuments(ctx.app, ctx.ctx, { type: input.type, matchBy: input.matchBy, documents: [input.document as Obj], publish, dryRun: ctx.dryRun,
      newId: () => stableId(ctx.stableKey), transactionId: ctx.dryRun ? undefined : ctx.transactionId, agent: ctx.tag })
  } catch (e) {
    // A resumed attempt that already committed: the document exists now, so it is reported as an update of it.
    if (e instanceof SepareError && e.code === 'transaction_exists') return { id: stableId(ctx.stableKey), transactionId: ctx.transactionId, created: true, published: publish, replayed: true }
    if (e instanceof SepareError && e.code === 'upsert_failed') {
      const first = (e.details as { code: string; message: string; path?: string }[] | undefined)?.[0]
      throw new SepareError(422, first?.code ?? 'validation_failed', first?.message ?? e.message, { details: e.details, hint: e.hint })
    }
    throw e
  }
  const row = r.rows[0]
  if (row.action === 'error') {
    const first = row.errors![0]
    if (!ctx.dryRun) throw new SepareError(422, first.code, first.message, { details: row.errors })
    return { id: row.id ?? null, transactionId: null, created: false, published: publish, dryRun: true, errors: row.errors }
  }
  return { id: row.id, transactionId: r.transactionId, created: row.action === 'create', published: publish, ...(ctx.dryRun ? { dryRun: true } : {}) }
})

defineStepRunner('content.publish', (ctx, input) => {
  const id = idOf(input.id)
  return out(ctx, id, write(ctx, [{ actionType: 'publish', id }]), { published: true })
})

defineStepRunner('content.unpublish', (ctx, input) => {
  const id = idOf(input.id)
  return out(ctx, id, write(ctx, [{ actionType: 'unpublish', id }]), { published: false })
})

defineStepRunner('content.delete', (ctx, input) => {
  const id = idOf(input.id)
  return out(ctx, id, write(ctx, [{ actionType: 'delete', id, force: input.force === true }]), { deleted: true })
})

defineStepRunner('content.duplicate', (ctx, input) => {
  assertNoSecrets(input, 'content.duplicate')
  const id = idOf(input.id)
  const newId = typeof input.newId === 'string' && input.newId ? baseOf(input.newId) : stableId(ctx.stableKey)
  const r = write(ctx, [{ actionType: 'duplicate', id, newId, attributes: isObj(input.attributes) ? input.attributes : undefined }])
  return { ...out(ctx, newId, r), source: id }
})

// TES-482 (N1): a new draft from a template (child pages too); with the schedule trigger, a repeating template.
defineStepRunner('content.from_template', (ctx, input) => {
  assertNoSecrets(input, 'content.from_template')
  const template = idOf(input.template, 'template')
  if (input.attributes !== undefined && !isObj(input.attributes)) throw new SepareError(422, 'invalid_input', 'content.from_template: attributes must be an object of field values')
  const id = typeof input.id === 'string' && input.id ? baseOf(input.id) : stableId(ctx.stableKey)
  const parent = typeof input.parent === 'string' && input.parent ? baseOf(input.parent) : null
  // An automation is nobody: "@me" stays empty, in a dry run (run as the person testing it) as in a real run.
  const actions: Action[] = [{ actionType: 'useTemplate', template, id, parent, attributes: isObj(input.attributes) ? input.attributes : undefined, nobody: true }]
  const publish = input.publish === true
  if (publish) actions.push({ actionType: 'publish', id })
  return out(ctx, id, write(ctx, actions), { template, published: publish })
})

defineStepRunner('release.add', (ctx, input) => {
  assertNoSecrets(input, 'release.add')
  if (typeof input.release !== 'string' || !input.release) throw new SepareError(422, 'invalid_input', 'release.add needs with.release (a release id)')
  const id = idOf(input.id)
  const svc = releases(ctx.app)
  if (ctx.dryRun) {
    ctx.mark('simulated')
    assertCan(ctx.ctx.access, 'content:write', ctx.ctx.ds.name)
    const r = svc.get(ctx.ctx, input.release) // 404 for an unknown release
    return { release: input.release, documentId: id, dryRun: true, state: r.state }
  }
  const v = svc.putVersion(ctx.ctx, input.release, id, {
    document: isObj(input.document) ? input.document : undefined, patch: isObj(input.patch) ? input.patch as never : undefined,
    from: input.from === 'published' ? 'published' : input.from === 'draft' ? 'draft' : undefined, action: input.action === 'unpublish' ? 'unpublish' : undefined,
    type: typeof input.type === 'string' ? input.type : undefined,
  })
  return { release: input.release, documentId: id, rev: v.rev, created: v.created }
})

defineStepRunner('schedule.document', (ctx, input) => {
  const id = idOf(input.id)
  const action = input.action === 'unpublish' ? 'unpublish' : 'publish'
  const at = typeof input.at === 'string' ? input.at : ''
  const runAt = Number.isFinite(Date.parse(at)) ? new Date(Date.parse(at)).toISOString() : at
  const svc = releases(ctx.app)
  if (ctx.dryRun) {
    ctx.mark('simulated')
    assertCan(ctx.ctx.access, 'content:publish', ctx.ctx.ds.name)
    if (!Number.isFinite(Date.parse(at))) throw new SepareError(422, 'invalid_date', 'schedule.document.at must be an ISO date-time')
    return { scheduleId: null, runAt, dryRun: true }
  }
  // At least once: a resumed attempt finds the schedule the first one created.
  const same = svc.listSchedules(ctx.ctx, { documentId: id, states: ['scheduled'] }).find((s) => s.action === action && s.runAt === runAt)
  if (same) return { scheduleId: same.id, runAt: same.runAt, replayed: true }
  const s = svc.scheduleDocument(ctx.ctx, { documentId: id, action, at, timezone: typeof input.timezone === 'string' ? input.timezone : null })
  return { scheduleId: s.id, runAt: s.runAt }
})

defineStepRunner('cache.revalidate', async (ctx, input) => {
  assertCan(ctx.ctx.access, 'content:publish', ctx.ctx.ds.name)
  if (ctx.dryRun) { ctx.mark('simulated'); return { dropped: 0, purged: [], dryRun: true } }
  const r = await invalidateProject(ctx.app, ctx.ctx.project, { dataset: ctx.ctx.ds.name, purgeCdn: input.purgeCdn === true })
  return { dropped: r.dropped, purged: r.purged }
})
