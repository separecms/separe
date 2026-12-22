// Desk structure API (WS-J): read/replace the structure tree and resolve desk paths with dynamic items and badges.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError, badRequest, forbidden, unauthorized } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import { isObj } from '../../lib/json.ts'
import type { Ctx } from '../../content/service.ts'
import { structureService } from '../../structure/service.ts'
import { normalizeStructure } from '../../structure/validate.ts'
import type { StructureIssue } from '../../structure/types.ts'
import type { Env, Http, Helpers } from './shared.ts'

/** 0.121: one body, `{ structure: { items } }` (a reset is DELETE …/structure, the one reset). */
function structureFromBody(b: unknown): unknown {
  if (!isObj(b) || !isObj(b.structure)) {
    throw new SepareError(400, 'bad_request', 'Body must be { "structure": { "title"?, "items": [...] }, "ifVersion"?, "dryRun"? }', {
      hint: isObj(b) && b.structure === null ? 'Reset to the default Structure with DELETE /v1/projects/<project>/structure (dryRun=true first; MCP update_structure { reset: true })' : 'GET /v1/projects/<project>/structure returns the Structure to edit (structure, or custom)',
    })
  }
  return b.structure
}

export function registerStructure(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h
  const svc = structureService(app)

  http.get('/v1/projects/:pid/structure', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json(svc.state(a.projectId, a))
  })
  http.put('/v1/projects/:pid/structure', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const input = structureFromBody(b)
    const opts = { author: a.author, actor: a, dryRun: bool(c.req.query('dryRun')) || (isObj(b) && b.dryRun === true), ifVersion: isObj(b) && typeof b.ifVersion === 'number' ? b.ifVersion : undefined }
    return c.json(svc.save(a.projectId, input, opts))
  })
  // TES-343: ?repair=true also resets a code-owned Structure that points at missing document types (admins only, dry run first).
  http.delete('/v1/projects/:pid/structure', { dryRun: true }, (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    return c.json(svc.reset(a.projectId, { author: a.author, actor: a, dryRun: bool(c.req.query('dryRun')), repair: bool(c.req.query('repair')) }))
  })
  // TES-343: problems of the stored Structure (paths, messages, hints); Settings › Structure and agents read them.
  http.get('/v1/projects/:pid/structure/problems', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const problems = svc.problems(a.projectId)
    return c.json({ problems, owner: app.schemas.owner(a.projectId) })
  })
  http.get('/v1/projects/:pid/structure/versions', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json({ versions: svc.versions(a.projectId) })
  })
  http.get('/v1/projects/:pid/structure/versions/:v', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const v = Number(c.req.param('v'))
    if (!Number.isInteger(v) || v < 0) throw badRequest('The version must be a whole number, e.g. /structure/versions/3')
    const s = svc.version(a.projectId, v)
    if (s === undefined) throw new SepareError(404, 'not_found', `Structure version ${v} not found`, { hint: 'GET /v1/projects/:pid/structure/versions lists the saved versions' })
    return c.json({ version: v, structure: s })
  })

  // ---------------------------------------------------------------- resolve (project API)
  const ctxOf = (c: Context<Env>): Ctx => {
    const ctx = h.pctx(c)
    // The desk is for editors: anonymous readers never get it (not even for public datasets), and private types stay hidden.
    if (ctx.access.principal.kind === 'anonymous') throw unauthorized('The desk structure needs a session or a token with content:read', 'Send a bearer token with content:read (the desk is for editors, also on public datasets)')
    if (!can(ctx.access, 'content:read', ctx.ds.name)) throw forbidden('content:read')
    return ctx
  }
  const pathOf = (raw: unknown): string[] => {
    if (Array.isArray(raw)) return raw.map(String).filter(Boolean)
    const s = typeof raw === 'string' ? raw : ''
    return s.split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x) } catch { return x } }).slice(0, 32)
  }

  http.get('/p/:pid/:ver/structure/:dataset/resolve', (c) => {
    const ctx = ctxOf(c)
    c.header('Cache-Control', 'private, no-store')
    // ?inspect=true (Settings › Structure, tooling): rows carry their JSON `source` path and the result adds `coverage`.
    return c.json(svc.resolve(ctx, pathOf(c.req.query('path')), { site: c.req.query('site'), inspect: bool(c.req.query('inspect')) }))
  })
  // Preview an unsaved structure (the Settings → Structure editor): admin only, nothing is stored.
  http.post('/p/:pid/:ver/structure/:dataset/resolve', { whilePaused: true, whileReadOnly: true }, async (c) => {
    const ctx = ctxOf(c)
    const b = await body(c)
    let structure
    let problems: StructureIssue[] = []
    if (isObj(b) && b.structure !== undefined) {
      if (!can(ctx.access, 'admin')) throw forbidden('admin')
      const all = svc.check(ctx.project.id, b.structure)
      const issues = all.filter((i) => i.level !== 'warning')
      // TES-343: items that only point at missing document types are skipped (like Content does); everything else blocks the preview.
      const blocking = issues.filter((i) => i.code !== 'unknown_type')
      if (blocking.length) {
        throw new SepareError(422, 'invalid_structure', `Structure has ${issues.length} problem(s)`, { details: issues,
          hint: 'Fix the listed paths (docs/guides/structure.md#problems-and-stale-items). Item kinds: group, type, list, document, dynamic, divider, link, tool, documentTypes' })
      }
      structure = normalizeStructure(b.structure)!
      problems = all
    }
    c.header('Cache-Control', 'private, no-store')
    const r = svc.resolve(ctx, pathOf(isObj(b) ? b.path : ''), { site: isObj(b) && typeof b.site === 'string' ? b.site : undefined, structure, inspect: isObj(b) && b.inspect === true })
    if (problems.length) r.warnings = [...problems, ...(r.warnings ?? [])]
    return c.json(r)
  })
}
