// TES-483: user profiles (the `profiles` module; src/profiles/service.ts, docs/guides/profiles.md).
//   /v1/profiles/…                 the account part: the basic fields, their visibility and the avatar
//   /v1/projects/:pid/profiles/…   profiles in a project (the Studio, agents): public, slug and the custom fields
//   /p/:pid/:ver/profiles/…        the website: public profiles and author archives, the public view only
// While the module is off every route here answers 404 module_disabled (its scope in src/server/http.ts).
import type { Context } from 'hono'
import { readFileSync } from 'node:fs'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can } from '../../auth/permissions.ts'
import { reachesRow } from '../../auth/sso/reach.ts' // TES-582
import { SepareError, forbidden, notFound, unauthorized } from '../../lib/errors.ts'
import type { Obj } from '../../lib/json.ts'
import type { User } from '../../store/types.ts'
import type { Ctx } from '../../content/service.ts'
import { readRefusal } from '../../content/views.ts' // TES-450
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'
import { readPaging, MAX_PAGE_SIZE, pageArray, pageInfo } from '../../lib/paging.ts'
import { applyCacheHeaders, surrogateKeys } from '../../cache/http.ts'
import { etagOf } from '../../cache/query-cache.ts'
import { profiles, MAX_AVATAR_BYTES, type ProfileView } from '../../profiles/service.ts'
import { moduleEnabled } from '../../modules.ts'

const PROFILE_SORTS = ['name', 'updated'] as const

export function registerProfiles(http: Http, app: App, h: Helpers) {
  const svc = profiles(app)
  const { access, need, body, bool } = h

  /** The custom fields of a project, as the Studio and agents list them (the definition itself is in the schema). */
  const definitionOf = (pid: string) => {
    const def = svc.definition(pid)
    return def ? { type: def.name, title: def.title ?? def.name, fields: svc.customFields(pid) } : null
  }
  const signedIn = (c: Context<Env>) => {
    const p = c.get('principal')
    if (!svc.personOf(p)) throw p.kind === 'anonymous' ? unauthorized() : new SepareError(403, 'forbidden', 'A profile belongs to a person: sign in, or use an agent credential that acts as a person', { hint: 'Project tokens read and change profiles of a project at /v1/projects/<projectId>/profiles (MCP list_profiles, get_profile, update_profile)' })
    return p
  }
  /**
   * TES-528 (TES-504): an agent credential that acts as a person changes a profile only with content:write (in the
   * project of the call, or of the credential's per-project view on the account routes). People are not limited.
   */
  const agentMayWrite = (c: Context<Env>, a?: Access) => {
    const p = c.get('principal')
    if (!svc.isAgentOfPerson(p)) return
    const acc = a ?? (p.kind === 'token' ? access(c, p.token.projectId) : null)
    if (!acc || !can(acc, 'content:write')) {
      throw new SepareError(403, 'forbidden', 'An agent credential changes a profile only with content:write', {
        details: { required: 'content:write' }, hint: 'Give the agent a role that writes drafts (contributor or more), or change the profile yourself in the Studio (Account › Profile)' })
    }
  }
  const matches = (p: ProfileView, q: string) => !q || [p.name, p.title, p.slug].some((v) => typeof v === 'string' && v.toLowerCase().includes(q))

  // ================================================================ avatars (the file name is random; public, immutable)
  http.get('/v1/profiles/avatars/:file', { fromAnywhere: true }, async (c) => {
    const path = await svc.avatarPath(c.req.param('file'))
    if (!path) throw notFound('Avatar')
    return c.body(readFileSync(path), 200, {
      'content-type': 'image/webp', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'cross-origin', 'content-security-policy': "default-src 'none'",
    })
  })

  // ================================================================ the account part
  http.get('/v1/profiles/:uid', (c) => {
    const p = signedIn(c)
    const { user, viewer } = svc.target(p, c.req.param('uid'))
    c.header('Cache-Control', 'private, no-store')
    // TES-528: an organization administrator who may change the basic fields gets the form's values too.
    if (viewer !== 'owner' && !svc.canEditAccount(p, user.id)) return c.json({ profile: svc.accountView(user, viewer) })
    // The person and instance admins also get what the form needs, and the projects where the profile has a project part.
    const projects = app.identity.store.userProjects(user.id).filter((m) => reachesRow(app, p, m.id) && moduleEnabled(app, 'profiles', m.id)).map((m) => {
      const part = svc.store.project(m.id, user.id)
      return { id: m.id, name: m.name, public: part.public, slug: part.slug, customFields: svc.customFields(m.id).length }
    })
    return c.json({ profile: svc.accountView(user, 'owner'), edit: svc.editBlock(user, { account: svc.canEditAccount(p, user.id), project: false }), projects })
  })

  http.patch('/v1/profiles/:uid', async (c) => {
    const p = signedIn(c)
    const { user } = svc.target(p, c.req.param('uid'))
    // Checked before the body is read: the answer carries the owner's view of the profile, so a colleague's request
    // that changes nothing (an empty body, a dry run) must not get one either.
    if (!svc.canEditAccount(p, user.id)) {
      throw new SepareError(403, 'forbidden', 'Only the person, instance admins and the administrators of the person\'s only organization change the basic profile fields', {
        hint: 'A project admin changes the project part of a member (public, slug, fields): PATCH /v1/projects/<projectId>/profiles/<userId> (MCP update_profile)' })
    }
    agentMayWrite(c)
    const b = await body<Obj>(c)
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    const r = await svc.change(user, b, { actor: p, allow: { account: true, project: false }, dryRun })
    return c.json({ ok: true, ...r, profile: svc.accountView(user, 'owner') })
  })

  http.put('/v1/profiles/:uid/avatar', async (c) => {
    const p = signedIn(c)
    const { user } = svc.target(p, c.req.param('uid'))
    if (!svc.canEditAccount(p, user.id)) throw new SepareError(403, 'forbidden', 'Only the person, instance admins and the administrators of the person\'s only organization change a profile picture')
    agentMayWrite(c)
    const declared = Number(c.req.header('content-length'))
    if (Number.isFinite(declared) && declared > MAX_AVATAR_BYTES) throw new SepareError(413, 'payload_too_large', `An avatar is at most ${MAX_AVATAR_BYTES / 1024 / 1024} MB`, { details: { maxBytes: MAX_AVATAR_BYTES } })
    const avatar = await svc.setAvatar(user, new Uint8Array(await c.req.arrayBuffer()), p)
    return c.json({ ok: true, avatar })
  })

  http.delete('/v1/profiles/:uid/avatar', (c) => {
    const p = signedIn(c)
    const { user } = svc.target(p, c.req.param('uid'))
    if (!svc.canEditAccount(p, user.id)) throw new SepareError(403, 'forbidden', 'Only the person, instance admins and the administrators of the person\'s only organization change a profile picture')
    agentMayWrite(c)
    return c.json({ ok: true, removed: svc.removeAvatar(user, p) })
  })

  // ================================================================ profiles in a project (Studio, agents)
  /** A member of the project by user id, `me` or profile slug. */
  // One answer for "no such member" and "a member whose profile you may not see": a project token never learns who
  // works on a project, or which slugs its members chose, from the difference.
  const noProfile = () => new SepareError(404, 'not_found', 'Profile not found', { hint: 'GET /v1/projects/<projectId>/profiles (MCP list_profiles) lists the profiles you may see: the members\' for people and admins, the public ones for a project token' })
  const memberOf = (a: Access, key: string): User => {
    const id = key === 'me' ? svc.personOf(a.principal)?.id : key
    const user = id ? svc.member(a.projectId, id) : undefined
    if (!user) throw noProfile()
    return user
  }
  const oneInProject = (a: Access, user: User) => {
    const project = app.project(a.projectId)
    const viewer = svc.viewerInProject(a, user.id)
    const profile = svc.projectView(project, user, viewer)
    if (!profile) throw noProfile()
    const canEdit = { account: svc.canEditAccount(a.principal, user.id), project: svc.canEditProject(a, user.id) }
    // The person and instance admins get the form's values; a project admin only what they may change (never the
    // account part's stored values: a field the person keeps private stays private).
    const edit = viewer === 'owner' ? svc.editBlock(user, canEdit) : viewer === 'admin' ? { can: canEdit } : undefined
    return { profile, ...(edit ? { edit } : {}), definition: definitionOf(a.projectId) }
  }

  http.get('/v1/projects/:pid/profiles', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const q = c.req.query()
    const text = (q.q ?? '').trim().toLowerCase()
    let list = svc.list(app.project(a.projectId), (uid) => svc.viewerInProject(a, uid)).filter((p) => matches(p, text))
    if (q.public !== undefined) list = list.filter((p) => (p.public ?? true) === bool(q.public))
    c.header('Cache-Control', 'private, no-store')
    const p = readPaging(q, { sorts: PROFILE_SORTS, defaultSort: 'name', defaultOrder: 'asc', defaultPageSize: MAX_PAGE_SIZE })
    const { rows, ...info } = pageArray(list, p, { name: (x) => x.name ?? '', updated: (x) => x.updatedAt ?? '' })
    return c.json({ profiles: rows, ...info, definition: definitionOf(a.projectId) })
  })

  http.get('/v1/projects/:pid/profiles/:uid', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    const user = memberOf(a, c.req.param('uid'))
    const one = oneInProject(a, user)
    if (!bool(c.req.query('content'))) return c.json(one)
    // The author archive, read as the caller reads the dataset (published perspective).
    const project = app.project(a.projectId)
    const ds = app.dataset(project, c.req.query('dataset') || undefined)
    need(a, 'content:read', ds.name)
    const types = (c.req.query('type') ?? '').split(',').map((t) => t.trim()).filter(Boolean)
    return c.json({ ...one, content: svc.content({ project, ds, access: a }, user.id, { types, limit: queryInt(c.req.query('limit'), { def: 50, max: 200 }), offset: queryInt(c.req.query('offset'), { def: 0, min: 0, name: 'offset' }) }) })
  })

  http.patch('/v1/projects/:pid/profiles/:uid', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    // A credential that is nobody's and not an admin's changes no profile: refused before the member is looked up.
    if (!svc.personOf(a.principal) && !can(a, 'admin')) throw forbidden('admin')
    const user = memberOf(a, c.req.param('uid'))
    const allow = { account: svc.canEditAccount(a.principal, user.id), project: svc.canEditProject(a, user.id) }
    if (!allow.account && !allow.project) throw forbidden('admin')
    agentMayWrite(c, a)
    const b = await body<Obj>(c)
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    const r = await svc.change(user, b, { actor: a, allow, project: app.project(a.projectId), dryRun })
    return c.json({ ok: true, ...r, ...oneInProject(a, user) })
  })

  // ================================================================ the website: public profiles and author archives
  const p = http.scope({ base: '/p/:pid/:ver' })
  /** A website read of a dataset: anonymous on a public dataset, or a credential with content:read (or any on a public one). */
  const siteCtx = (c: Context<Env>): { ctx: Ctx; shared: boolean } => {
    const ctx = h.pctx(c)
    const anonymous = ctx.access.principal.kind === 'anonymous'
    if (anonymous) { if (ctx.ds.visibility !== 'public') throw readRefusal.privateDataset(ctx.ds.name) }
    else if (!can(ctx.access, 'content:read', ctx.ds.name) && ctx.ds.visibility !== 'public') throw forbidden('content:read')
    return { ctx, shared: anonymous && ctx.ds.visibility === 'public' }
  }
  const send = (c: Context<Env>, s: { ctx: Ctx; shared: boolean }, payload: unknown) => {
    const json = JSON.stringify(payload)
    const notModified = applyCacheHeaders(c, { shared: s.shared, settings: s.ctx.project.settings, etag: etagOf(c.req.path, json, ''),
      tags: s.shared ? surrogateKeys(s.ctx.project.id, s.ctx.ds.name, []) : undefined })
    return notModified ?? c.body(json, 200, { 'content-type': 'application/json' })
  }
  const publicProfile = (ctx: Ctx, key: string): { user: User; profile: ProfileView } => {
    const user = svc.member(ctx.project.id, key)
    const profile = user ? svc.projectView(ctx.project, user, 'public') : null
    // One answer for "no such member" and "not public": a website never learns who works on a project.
    if (!user || !profile) throw new SepareError(404, 'not_found', 'Profile not found', { hint: 'Only profiles that are public in the project are readable here; a person or a project admin makes one public in the Studio (MCP update_profile)' })
    return { user, profile }
  }

  p.get('/profiles/:dataset', (c) => {
    const s = siteCtx(c)
    const all = svc.list(s.ctx.project, () => 'public')
    // TES-517: the paging contract (page, pageSize; by name).
    const pg = readPaging(c.req.query(), { sorts: ['name'] as const, defaultOrder: 'asc', defaultPageSize: 100 })
    return send(c, s, { profiles: all.slice(pg.offset, pg.offset + pg.pageSize), ...pageInfo(pg, all.length) })
  })
  p.get('/profiles/:dataset/:key', (c) => {
    const s = siteCtx(c)
    return send(c, s, { profile: publicProfile(s.ctx, c.req.param('key')).profile })
  })
  p.get('/profiles/:dataset/:key/content', (c) => {
    const s = siteCtx(c)
    const { user, profile } = publicProfile(s.ctx, c.req.param('key'))
    const types = (c.req.query('type') ?? '').split(',').map((t) => t.trim()).filter(Boolean)
    const pg = readPaging(c.req.query(), { sorts: ['date'] as const, maxPageSize: 200 })
    const r = svc.content(s.ctx, user.id, { types, limit: pg.pageSize, offset: pg.offset })
    return send(c, s, { profile, ...r, ...pageInfo(pg, r.total) })
  })
}
