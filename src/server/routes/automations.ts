// TES-281 (WS-M): automations API. Written against the AutomationService interface
// (src/automations/definition/types.ts) that the engine implements; implemented by src/automations/service.ts.
//
//   /v1/projects/:pid/automations…            definitions (PUT), on and off (PATCH), versions, hook keys, dry runs, manual runs
//   /v1/projects/:pid/automation-runs…        runs: list (?automationId= for one automation), get, retry, cancel
//   approval steps are tasks in the Tasks queue (src/server/routes/tasks.ts)
//   POST /p/:pid/:ver/automations/:id/hooks/:key   incoming trigger (the key authenticates; generic 404 otherwise;
//                                                  TES-589: a signed trigger also verifies the sender's HMAC, 401 otherwise)
//
// Permissions: automations:read (reads, validation), automations:write (save, delete, enable, disable, dry runs),
// automations:run (manual runs, retry, cancel, and `perform` in dry runs). Bodies are limited to 256 KB, hook bodies
// to 64 KB.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Access } from '../../auth/permissions.ts'
import { can } from '../../auth/permissions.ts'
import { hookNotFound } from '../../auth/project-boundary.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { readPaging, pageInfo, type Paging } from '../../lib/paging.ts' // TES-364
import { RUN_SORTS } from '../../automations/store.ts'
import type { AutomationDefinition, AutomationService, DryRunInput, RunInput, RunStatus } from '../../automations/definition/types.ts'
import { automations } from '../../automations/service.ts'
import { triggerTypes } from '../../automations/definition/registry.ts'
import { definitionSchema, LIMITS, AUTOMATION_ID as AUTOMATION_ID_RE } from '../../automations/definition/schema.ts'

const AUTOMATION_ID = new RegExp(AUTOMATION_ID_RE)
import { validateDefinition } from '../../automations/definition/validate.ts'
import { stepTypesFor } from '../../automations/plugin-steps.ts' // WS-K (0.10)
import { type Env, type Http, type Helpers } from './shared.ts'
import { isObj } from '../../lib/json.ts'
import { moduleEnabled } from '../../modules.ts' // 0.54: the forms module hides form triggers
import { AUTOMATION_RECIPES, installAndTest, recipeView } from '../../ai/recipes.ts' // TES-774: templates are recipes

const RUN_STATUSES: RunStatus[] = ['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled', 'timed_out']

const tooLarge = (max: number) => new SepareError(413, 'payload_too_large', `The request body is larger than ${max / 1024} KB`, {
  details: { maxBytes: max }, hint: max === LIMITS.hookBodyBytes ? 'Send less data in the hook (64 KB at most); pass ids and let the automation query the rest' : 'Definitions are limited to 128 KB and request bodies to 256 KB; trim the sample or split the automation',
})

/** Read a body of at most `max` bytes, counting while it streams (a missing Content-Length cannot get around it). */
async function readRaw(c: Context<Env>, max: number): Promise<Buffer> {
  const declared = Number(c.req.header('content-length'))
  if (Number.isFinite(declared) && declared > max) throw tooLarge(max)
  const stream = c.req.raw.body
  if (!stream) return Buffer.alloc(0)
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) { reader.cancel().catch(() => {}); throw tooLarge(max) }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}
function parseJson(raw: Buffer): unknown {
  const text = raw.toString('utf8').trim()
  if (!text) return {}
  try { return JSON.parse(text) } catch (e) { throw new SepareError(400, 'bad_request', `Invalid JSON: ${(e as Error).message}`, { hint: 'Send a JSON body with Content-Type: application/json' }) }
}
/** Read a JSON body of at most `max` bytes. */
async function readJson(c: Context<Env>, max: number): Promise<unknown> {
  return parseJson(await readRaw(c, max))
}


/** One error shape for invalid definitions, whether static validation or the engine's runtime checks refused them. */
function normalized(e: unknown): unknown {
  if (e instanceof SepareError && e.code === 'invalid_automation' && Array.isArray(e.details)) {
    return new SepareError(400, 'invalid_automation', e.message, { details: { issues: e.details }, hint: e.hint })
  }
  return e
}
/** The service with errors normalized (sync and async methods). */
function service(app: App): AutomationService {
  const svc = automations(app)
  return new Proxy(svc, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv)
      if (typeof v !== 'function') return v
      return (...args: unknown[]) => {
        try {
          const out = v.apply(target, args)
          return out instanceof Promise ? out.catch((e) => { throw normalized(e) }) : out
        } catch (e) { throw normalized(e) }
      }
    },
  })
}

export function registerAutomations(http: Http, app: App, h: Helpers) {
  const r = http.scope({ base: '/v1/projects/:pid' })

  /** Access for a project route; `perm` is required (403 otherwise; 401 for anonymous). */
  const ctxFor = (c: Context<Env>, perm: 'automations:read' | 'automations:write' | 'automations:run'): Ctx => {
    const a = h.access(c, c.req.param('pid')!)
    h.need(a, perm)
    const project = app.project(a.projectId)
    c.header('Cache-Control', 'private, no-store')
    return { project, ds: app.dataset(project, c.req.query('dataset') || undefined), access: a }
  }
  const body = (c: Context<Env>) => readJson(c, LIMITS.bodyBytes)
  const definitionOf = (b: unknown): AutomationDefinition => {
    const def = isObj(b) && isObj(b.definition) ? b.definition : b
    if (!isObj(def)) throw badRequest('Send the automation definition as a JSON object, or { "definition": { … } }')
    return def as unknown as AutomationDefinition
  }
  /** Static validation first, so every save and dry run fails the same way (with the issues) whatever the engine does. */
  const assertValid = (def: AutomationDefinition) => {
    const v = validateDefinition(def)
    if (!v.valid) {
      const first = v.issues.find((i) => i.level === 'error')!
      throw new SepareError(400, 'invalid_automation', `The automation is not valid: ${first.path ? `${first.path}: ` : ''}${first.message}`, { details: { issues: v.issues }, hint: first.hint ?? 'Fix the issues listed in details.issues (POST …/automations/validate checks a definition without saving)' })
    }
    return v
  }
  /** `perform` really runs side effects during a dry run: it needs automations:run, and agents (MCP) never get it. */
  const dryRunInput = (c: Context<Env>, a: Access, b: unknown): DryRunInput => {
    const o = isObj(b) ? b : {}
    const perform = o.perform === undefined ? undefined : Array.isArray(o.perform) && o.perform.every((x) => typeof x === 'string') ? o.perform as string[] : (() => { throw badRequest('perform must be an array of step ids') })()
    if (perform?.length) {
      if (c.get('internal')) throw new SepareError(403, 'perform_not_allowed', 'Agents cannot perform side effects in a dry run', { hint: 'Dry runs over MCP simulate content writes and skip external calls; ask a person to test with "really send" in the Studio' })
      if (!can(a, 'automations:run')) throw new SepareError(403, 'forbidden', 'Missing permission: automations:run (needed for perform)', { details: { required: 'automations:run' }, hint: 'Drop perform to simulate every step, or use a credential with automations:run' })
    }
    if (o.documentId !== undefined && typeof o.documentId !== 'string') throw badRequest('documentId must be a string')
    if (o.ai !== undefined && typeof o.ai !== 'boolean') throw badRequest('ai must be a boolean')
    return { ...(o.sample !== undefined ? { sample: o.sample } : {}), ...(typeof o.documentId === 'string' ? { documentId: o.documentId } : {}), ...(perform?.length ? { perform } : {}),
      ...(o.input !== undefined ? { input: o.input } : {}), ...(o.ai === true ? { ai: true } : {}) }
  }
  const runFilter = (c: Context<Env>) => {
    const status = c.req.query('status')?.split(',').map((s) => s.trim()).filter(Boolean)
    for (const s of status ?? []) if (!RUN_STATUSES.includes(s as RunStatus)) throw badRequest(`status must be one of ${RUN_STATUSES.join(', ')}`)
    // TES-364: page / pageSize / sort (time, status, automation, finished) / order page the list with a total.
    const p = readPaging(c.req.query(), { sorts: RUN_SORTS, defaultSort: 'time' })
    return { status: status as RunStatus[] | undefined, documentId: c.req.query('documentId') || undefined, limit: p.pageSize, page: p, paging: p }
  }
  const runsAnswer = (r: { runs: unknown[]; total?: number }, p: Paging) => ({ runs: r.runs, ...pageInfo(p, r.total ?? 0) })

  // ---------------------------------------------------------------- static: schema, step and trigger types, templates, validation
  r.get('/automations/schema.json', (c) => {
    const a = h.access(c, c.req.param('pid')!)
    if (!can(a, 'automations:read')) h.need(a, 'content:read') // agents may read the format with content:read alone
    c.header('Cache-Control', 'private, max-age=60')
    return c.json(definitionSchema({ stepTypes: stepTypesFor(app, app.project(a.projectId)) })) // WS-K: this project's plugin steps
  })
  r.get('/automations/step-types', (c) => { const ctx = ctxFor(c, 'automations:read'); return c.json({ stepTypes: stepTypesFor(app, ctx.project) }) }) // WS-K: plugin steps of enabled plugins
  r.get('/automations/trigger-types', (c) => {
    const ctx = ctxFor(c, 'automations:read')
    const formsOn = moduleEnabled(app, 'forms', ctx.project.id) // 0.54: form and submission triggers need the forms module
    return c.json({ triggerTypes: triggerTypes().filter((t) => formsOn || !['form.submitted', 'submission.status', 'submission.assigned'].includes(t.type)) })
  })
  r.post('/automations/validate', { whilePaused: true, whileReadOnly: true }, async (c) => {
    const ctx = ctxFor(c, 'automations:read')
    const def = definitionOf(await body(c))
    return c.json(service(app).validate(ctx, def))
  })
  r.post('/automations/dry-run', { whilePaused: true }, async (c) => {
    const ctx = ctxFor(c, 'automations:write')
    const b = await body(c)
    // TES-517: one dry-run route: { id } tests the saved draft, { definition } an unsaved one.
    if (isObj(b) && typeof b.id === 'string' && b.id && !isObj(b.definition)) return c.json(await service(app).dryRun(ctx, b.id, dryRunInput(c, ctx.access, b)))
    const def = definitionOf(isObj(b) && isObj(b.definition) ? b.definition : null)
    assertValid(def)
    return c.json(await service(app).dryRun(ctx, def, dryRunInput(c, ctx.access, b)))
  })

  // ---------------------------------------------------------------- templates (TES-774: recipes that make an automation)
  r.get('/automations/templates', (c) => {
    const ctx = ctxFor(c, 'automations:read')
    return c.json({ templates: AUTOMATION_RECIPES.map((t) => recipeView(app, ctx.project.id, t, ctx.access)) })
  })
  // { params?, id?, title?, dryRun?, test? }: dryRun previews (the definition, its validation, a test run with test); without it the
  // automation is saved as a draft (off). A recipe with agents also installs them (project admin).
  r.post('/automations/templates/:tid', { dryRun: true }, async (c) => {
    const ctx = ctxFor(c, 'automations:write')
    const b = await body(c)
    const o = isObj(b) ? b : {}
    const unknown = Object.keys(o).filter((k) => !['params', 'id', 'title', 'dryRun', 'test'].includes(k))
    if (unknown.length) throw badRequest(`Unknown field: ${unknown.join(', ')}`, { known: ['params', 'id', 'title', 'dryRun', 'test'] })
    if (o.params !== undefined && !isObj(o.params)) throw badRequest('params must be an object of the template\'s parameters')
    if (o.id !== undefined && (typeof o.id !== 'string' || !AUTOMATION_ID.test(o.id))) throw badRequest('id must be lower case letters, digits and dashes (at most 64)')
    if (o.title !== undefined && typeof o.title !== 'string') throw badRequest('title must be a string')
    if (o.test !== undefined && !isObj(o.test)) throw badRequest('test must be { documentId?, sample?, input? }')
    const dryRun = o.dryRun === true || h.bool(c.req.query('dryRun'))
    const test = isObj(o.test) ? dryRunInput(c, ctx.access, { ...o.test, perform: undefined }) : undefined
    const out = await installAndTest(app, ctx.access, c.req.param('tid'), { dryRun, ...(isObj(o.params) ? { params: o.params } : {}), ...(typeof o.id === 'string' ? { id: o.id } : {}), ...(typeof o.title === 'string' ? { title: o.title } : {}), ...(test ? { test } : {}) })
    return c.json(out, dryRun ? 200 : 201)
  })

  // ---------------------------------------------------------------- definitions
  r.get('/automations', (c) => c.json({ automations: service(app).list(ctxFor(c, 'automations:read')) }))
  r.get('/automations/:id', (c) => c.json(service(app).get(ctxFor(c, 'automations:read'), c.req.param('id'))))
  r.put('/automations/:id', { dryRun: true }, async (c) => {
    const ctx = ctxFor(c, 'automations:write')
    const b = await body(c)
    if (!isObj(b) || !isObj(b.definition)) throw badRequest('Body: { "definition": { … }, "ifVersion"?: number, "dryRun"?: boolean }')
    const def = { ...b.definition } as unknown as AutomationDefinition
    const id = c.req.param('id')
    if (def.id === undefined) def.id = id
    if (def.id !== id) throw new SepareError(400, 'id_mismatch', `The definition's id "${def.id}" differs from the URL's "${id}"`, { hint: 'PUT /automations/<id> with the same id in the definition; to rename, save under the new id and delete the old one' })
    if (b.ifVersion !== undefined && (!Number.isInteger(b.ifVersion) || (b.ifVersion as number) < 0)) throw badRequest('ifVersion must be a non-negative integer (the draftVersion you last read)')
    assertValid(def)
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    const saved = service(app).save(ctx, def, { dryRun, ifVersion: b.ifVersion as number | undefined })
    return c.json(saved)
  })
  r.delete('/automations/:id', (c) => {
    const ctx = ctxFor(c, 'automations:write')
    service(app).remove(ctx, c.req.param('id'))
    return c.json({ ok: true, id: c.req.param('id') })
  })
  // 0.121 (HTTP-2): one switch: { enabled: true, version? } activates the draft (or that saved version); { enabled: false }
  // stops new runs (also on an archived project: src/content/archive.ts). The definition changes with PUT.
  // Read-only projects: switching one off is allowed; switching one on is refused in the service (assertWritable).
  r.patch('/automations/:id', { whileReadOnly: true }, async (c) => {
    const ctx = ctxFor(c, 'automations:write')
    const b = await body(c)
    const o = isObj(b) ? b : {}
    const unknown = Object.keys(o).filter((k) => k !== 'enabled' && k !== 'version')
    if (unknown.length) throw badRequest(`Unknown field: ${unknown.join(', ')}`, { known: ['enabled', 'version'] }, 'PATCH switches an automation on or off ({ "enabled": true | false, "version"? }); change the definition with PUT …/automations/<id> { definition }')
    if (typeof o.enabled !== 'boolean') throw badRequest('enabled must be true or false', undefined, '{ "enabled": true } activates the draft (or { "version": n }); { "enabled": false } stops new runs')
    const version = o.version
    if (version !== undefined && (!o.enabled || !Number.isInteger(version) || (version as number) < 1)) throw badRequest('version must be a positive integer, with enabled: true (default: the current draft)', undefined, 'GET …/automations/<id>/versions lists the saved versions')
    if (!o.enabled) return c.json(service(app).disable(ctx, c.req.param('id')))
    return c.json(service(app).enable(ctx, c.req.param('id'), version === undefined ? undefined : { version: version as number }))
  })
  // A new secret key for the incoming hook URL, shown once; the old URL stops working (a lost or leaked key).
  r.post('/automations/:id/hook-key', (c) => {
    const ctx = ctxFor(c, 'automations:write')
    return c.json({ incoming: service(app).rotateHookKey(ctx, c.req.param('id')) })
  })
  // TES-589: the incoming hook's signing secret: { secret } sets the sender's, {} makes a new one (both returned once);
  // DELETE removes it.
  r.post('/automations/:id/hook-secret', async (c) => {
    const ctx = ctxFor(c, 'automations:write')
    const b = await body(c)
    const o = isObj(b) ? b : {}
    return c.json({ signing: service(app).setHookSecret(ctx, c.req.param('id'), { secret: o.secret }) })
  })
  r.delete('/automations/:id/hook-secret', (c) => c.json({ signing: service(app).setHookSecret(ctxFor(c, 'automations:write'), c.req.param('id'), { clear: true }) }))
  r.get('/automations/:id/versions', (c) => c.json({ versions: service(app).versions(ctxFor(c, 'automations:read'), c.req.param('id')) }))
  // TES-774: a readable diff of two versions (?from=&to=: a number, draft or active; default the draft and the version before it).
  r.get('/automations/:id/diff', (c) => c.json(service(app).diff(ctxFor(c, 'automations:read'), c.req.param('id'), { from: c.req.query('from') || undefined, to: c.req.query('to') || undefined })))
  // TES-774: roll back: the version's definition becomes a new draft version ({ dryRun?, ifVersion? }); enabling stays PATCH.
  r.post('/automations/:id/versions/:version/restore', { dryRun: true }, async (c) => {
    const ctx = ctxFor(c, 'automations:write')
    const b = await body(c)
    const o = isObj(b) ? b : {}
    const version = Number(c.req.param('version'))
    if (!Number.isInteger(version) || version < 1) throw badRequest('version must be a positive integer', undefined, 'GET …/automations/<id>/versions lists the saved versions')
    if (o.ifVersion !== undefined && (!Number.isInteger(o.ifVersion) || (o.ifVersion as number) < 0)) throw badRequest('ifVersion must be a non-negative integer (the draftVersion you last read)')
    const dryRun = o.dryRun === true || h.bool(c.req.query('dryRun'))
    return c.json(service(app).restore(ctx, c.req.param('id'), version, { dryRun, ...(o.ifVersion !== undefined ? { ifVersion: o.ifVersion as number } : {}) }))
  })
  r.post('/automations/:id/run', async (c) => {
    const ctx = ctxFor(c, 'automations:run')
    const b = await body(c)
    const o = isObj(b) ? b : {}
    if (o.documentId !== undefined && typeof o.documentId !== 'string') throw badRequest('documentId must be a string')
    if (o.documentIds !== undefined && (!Array.isArray(o.documentIds) || !o.documentIds.every((x) => typeof x === 'string') || o.documentIds.length > 100)) throw badRequest('documentIds must be an array of at most 100 ids')
    const input: RunInput = { ...(o.input !== undefined ? { input: o.input } : {}), ...(typeof o.documentId === 'string' ? { documentId: o.documentId } : {}), ...(Array.isArray(o.documentIds) ? { documentIds: o.documentIds as string[] } : {}) }
    return c.json(await service(app).run(ctx, c.req.param('id'), input), 202)
  })

  // ---------------------------------------------------------------- runs
  r.get('/automation-runs', (c) => {
    const ctx = ctxFor(c, 'automations:read')
    const automationId = c.req.query('automationId') || undefined
    const { paging, ...f } = runFilter(c)
    return c.json(runsAnswer(service(app).runs(ctx, { ...(automationId ? { automationId } : {}), ...f }), paging))
  })
  r.get('/automation-runs/:runId', (c) => c.json(service(app).getRun(ctxFor(c, 'automations:read'), c.req.param('runId'))))
  r.post('/automation-runs/:runId/retry', async (c) => {
    const ctx = ctxFor(c, 'automations:run')
    const b = await body(c)
    const fromStep = isObj(b) ? b.fromStep : undefined
    if (fromStep !== undefined && typeof fromStep !== 'string') throw badRequest('fromStep must be a step id')
    return c.json(await service(app).retry(ctx, c.req.param('runId'), fromStep ? { fromStep } : undefined), 202)
  })
  r.post('/automation-runs/:runId/cancel', { whileReadOnly: true }, (c) => c.json(service(app).cancel(ctxFor(c, 'automations:run'), c.req.param('runId'))))


  // ---------------------------------------------------------------- incoming hook
  // The key authenticates. Unknown project, unknown or disabled automation, a non-incoming trigger, a wrong key and an
  // archived project all get the same 404, so the endpoint reveals nothing; the service compares keys in constant time.
  // whileReadOnly: it answers its generic 404 itself (a 409 would tell a caller without the key that the project exists).
  http.post('/p/:pid/:ver/automations/:id/hooks/:key', { whileReadOnly: true, fromAnywhere: true }, async (c) => {
    if (!/^v(1|\d{4}-\d{2}-\d{2})$/.test(c.req.param('ver'))) throw hookNotFound()
    // TES-915: a body that is too large or not JSON is refused once the key matched: before, the 404 is all there is.
    let raw: Buffer = Buffer.alloc(0), unreadable: unknown = null
    try { raw = await readRaw(c, LIMITS.hookBodyBytes) } catch (e) { unreadable = e }
    const input = () => { if (unreadable) throw unreadable; return parseJson(raw) }
    const pid = c.req.param('pid')
    c.header('Cache-Control', 'no-store')
    if (!app.admin.project(pid) || app.admin.isArchived(pid)) throw hookNotFound()
    const svc = automations(app)
    try {
      // TES-589: the raw bytes and the headers, for a trigger that verifies the sender's signature.
      const out = await svc.incoming(pid, c.req.param('id'), c.req.param('key'), input, { raw, header: (n) => c.req.header(n) }) as { runId: string; resumed?: number; duplicate?: boolean }
      // A repeated signed request (a replay or the sender's retry) starts nothing: 200 with the run the first one started.
      if (out.duplicate) return c.json({ ok: true, runId: out.runId || null, duplicate: true }, 200)
      // runId: the run the hook started (null when the automation only has waitFor steps on its hook); resumed: waiting runs it woke.
      return c.json({ ok: true, runId: out.runId || null, ...(out.resumed ? { resumed: out.resumed } : {}) }, 202)
    } catch (e) {
      // After the key matched, signature, input and rate-limit errors are the caller's to see; anything else is the generic 404.
      if (e instanceof SepareError && [400, 401, 413, 422, 429].includes(e.status) && e.code !== 'not_found') throw e
      if (e instanceof SepareError) throw hookNotFound()
      throw e
    }
  })
}
