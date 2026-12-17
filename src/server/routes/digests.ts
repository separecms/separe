// TES-819: the digests module (src/digest/service.ts). Digests an administrator defines, under each level's prefix:
//
//   /v1/projects/:pid               project admins (admin permission)
//   /v1/organizations/:oid          organization administrators (a credential limited to some projects reads only)
//   /v1/instance                    instance admins (the server's own digests: health, backups, storage, updates)
//
//   GET    …/digest-sources                    the sections a digest can have (dashboard widgets with a digest adapter);
//                                              a project's also: targets (channels, chat spaces, audience roles), aiSummary
//   GET    …/digests                           { digests, canManage, pause: { own, effective } }
//   PUT    …/digests/pause                     { paused, until? }: pause or resume every digest of the place at once
//   POST   …/digests                           create { name, sections, recipients, schedule, … } (?dryRun: the preview and the next runs)
//   POST   …/digests/preview                   preview a definition that is not saved { definition, as? }
//   GET    …/digests/:id                       one digest
//   PATCH  …/digests/:id                       change (absent fields keep their value; dryRun previews)
//   DELETE …/digests/:id                       delete it with its history
//   POST   …/digests/:id/preview               the email as you get it, or { as: userId } as one recipient gets it
//   POST   …/digests/:id/test                  send your own rendering to yourself, marked [Test]
//   POST   …/digests/:id/send                  send it now to every recipient (dryRun: who would get it)
//   GET    …/digests/:id/runs                  the history: runs with each recipient's outcome (?page= &pageSize=)
//
// A person's own side (any signed-in person; agents with a personal connection):
//
//   GET    /v1/auth/digests                    the digests they get or may subscribe to
//   PUT    /v1/auth/digests/:id/subscription   { subscribed: true | false }: only they can make this choice
//
// The module gate: project paths are gated in src/modules.ts (404 module_disabled); an organization's and the
// server's are checked here at their level, and a person's list leaves out digests where the module is off.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { dryRunOf, objectBody, queryInt } from './shared.ts'
import type { Principal } from '../../auth/permissions.ts'
import { personOf } from '../../auth/permissions.ts'
import type { User } from '../../store/types.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { orgCaller } from '../../organizations/access.ts'
import { moduleDisabled, moduleEnabled } from '../../modules.ts'
import { digests } from '../../digest/service.ts'
import type { DigestOwner } from '../../digest/definition.ts'
import type { DashboardPlace } from '../../dashboards/service.ts'
import { targetChoices } from '../../digest/targets.ts'
import { summaryStatus } from '../../digest/summary.ts'

interface Target { owner: DigestOwner; manage: boolean; place: DashboardPlace; principal: Principal; user: User | null }

export function registerDigests(http: Http, app: App, h: Helpers) {
  const svc = () => digests(app)
  const target = (c: Context<Env>, level: DigestOwner['level'], write: boolean): Target => {
    const principal = c.get('principal')
    if (level === 'instance') {
      const user = h.instanceAdmin(c)
      if (!moduleEnabled(app, 'digests')) throw moduleDisabled('digests')
      return { owner: { level, projectId: null, organizationId: null }, manage: true, place: svc().instancePlace(principal, user), principal, user }
    }
    if (level === 'project') {
      const a = h.access(c, c.req.param('pid')!)
      h.need(a, 'admin')
      const owner: DigestOwner = { level, projectId: a.projectId, organizationId: null }
      const place = svc().projectPlace(a.projectId, null, a, personOf(a))
      if (!place) throw new SepareError(403, 'forbidden', 'This credential cannot read the project\'s default dataset', { hint: 'Digests are defined by a project admin with access to its default dataset' })
      return { owner, manage: true, place, principal: a.principal, user: a.principal.kind === 'user' ? a.principal.user : null }
    }
    const caller = orgCaller(app, principal, c.req.param('oid')!, 'administrator', { limited: !write })
    const oid = caller.organization.id
    if (!moduleEnabled(app, 'digests', undefined, oid)) throw moduleDisabled('digests')
    const manage = !caller.readOnly && !caller.projects
    if (write && !manage) throw new SepareError(403, 'forbidden', 'Changing digests needs an administrator of the organization', { details: { required: 'organization:administrator' }, hint: 'This credential reads them only; ask an administrator of the organization' })
    return { owner: { level, organizationId: oid, projectId: null }, manage, place: svc().organizationPlace(caller, principal), principal, user: caller.user ?? null }
  }
  /** The digest's own place for the caller (a project digest reads its own dataset). */
  const placeFor = (t: Target, d: { projectId: string | null; definition: { dataset: string | null } }) => {
    if (t.owner.level !== 'project' || !t.place.projectAccess) return t.place
    const p = svc().projectPlace(d.projectId!, d.definition.dataset, t.place.projectAccess, t.place.person)
    if (!p) throw new SepareError(403, 'forbidden', `This credential cannot read the dataset "${d.definition.dataset}"`, { details: { dataset: d.definition.dataset }, hint: 'Preview it with a credential that reads that dataset' })
    return p
  }
  const caller = (t: Target, d: Parameters<typeof placeFor>[1]) => ({ place: placeFor(t, d), principal: t.principal, user: t.user })

  const routes = (prefix: string, level: DigestOwner['level']) => {
    const p = (path: string) => `${prefix}${path}`
    // TES-819: a project's answer also lists what a digest can go to besides people (channels, chat spaces, the audience
    // roles) and whether it can have an AI summary now.
    http.get(p('/digest-sources'), (c) => {
      const t = target(c, level, false)
      const pid = t.owner.projectId
      return c.json({ level, sources: svc().sources(level, t.place), ...(pid ? { targets: targetChoices(app, pid), aiSummary: summaryStatus(app, pid) } : {}) })
    })
    http.get(p('/digests'), (c) => { const t = target(c, level, false); return c.json({ level, canManage: t.manage, pause: svc().pauseState(t.owner), digests: svc().list(t.owner) }) })
    // Before /digests/:id: "pause" is not an id.
    http.put(p('/digests/pause'), async (c) => {
      const t = target(c, level, true)
      return c.json(svc().pause(t.owner, await objectBody(h, c), t.principal))
    })
    http.post(p('/digests'), async (c) => {
      const t = target(c, level, true)
      const { dry, rest } = dryRunOf(c, await objectBody(h, c))
      const r = await svc().upsert(t.owner, null, rest, caller(t, { projectId: t.owner.projectId, definition: { dataset: typeof rest.dataset === 'string' ? rest.dataset : null } }), dry)
      return c.json(r, dry ? 200 : 201)
    })
    // Before /digests/:id: "preview" is not an id.
    http.post(p('/digests/preview'), async (c) => {
      const t = target(c, level, false)
      const b = await objectBody(h, c)
      const draft = svc().draft(t.owner, b.definition ?? {}, t.place)
      return c.json(await svc().preview(draft, caller(t, draft), { as: typeof b.as === 'string' ? b.as : null }))
    })
    http.get(p('/digests/:id'), (c) => {
      const t = target(c, level, false)
      const d = svc().get(t.owner, c.req.param('id')!)
      return c.json({ digest: svc().view(d) })
    })
    http.patch(p('/digests/:id'), async (c) => {
      const t = target(c, level, true)
      const { dry, rest } = dryRunOf(c, await objectBody(h, c))
      const d = svc().get(t.owner, c.req.param('id')!)
      const dataset = rest.dataset !== undefined ? (typeof rest.dataset === 'string' ? rest.dataset : null) : d.definition.dataset
      return c.json(await svc().upsert(t.owner, d.id, rest, caller(t, { projectId: d.projectId, definition: { dataset } }), dry))
    })
    http.delete(p('/digests/:id'), (c) => { const t = target(c, level, true); return c.json(svc().remove(t.owner, c.req.param('id')!, t.principal)) })
    http.post(p('/digests/:id/preview'), async (c) => {
      const t = target(c, level, false)
      const b = await objectBody(h, c)
      if (b.as !== undefined && b.as !== null && typeof b.as !== 'string') throw badRequest('as must be a user id', { field: 'as' }, 'Leave it out to preview the digest as you get it')
      const d = svc().get(t.owner, c.req.param('id')!)
      return c.json(await svc().preview(d, caller(t, d), { as: (b.as as string | undefined) ?? null }))
    })
    http.post(p('/digests/:id/test'), async (c) => {
      const t = target(c, level, true)
      const d = svc().get(t.owner, c.req.param('id')!)
      return c.json(await svc().test(d, caller(t, d)))
    })
    http.post(p('/digests/:id/send'), async (c) => {
      const t = target(c, level, true)
      const { dry } = dryRunOf(c, await objectBody(h, c))
      const d = svc().get(t.owner, c.req.param('id')!)
      if (!d.definition.enabled && !dry) throw new SepareError(409, 'conflict', 'This digest is switched off', { hint: 'Switch it on (enabled: true) first, or send yourself a test (POST …/test)' })
      const r = await svc().send(d, { kind: 'manual', principal: t.principal, dryRun: dry })
      if (!r) throw new SepareError(409, 'conflict', 'This digest is being sent right now', { hint: 'Wait a moment and read its history (GET …/runs)' })
      return c.json(r)
    })
    http.get(p('/digests/:id/runs'), (c) => {
      const t = target(c, level, false)
      const d = svc().get(t.owner, c.req.param('id')!)
      return c.json(svc().history(d, queryInt(c.req.query('page'), { def: 1, min: 1, name: 'page' }), queryInt(c.req.query('pageSize'), { def: 20, min: 1, max: 100, name: 'pageSize' })))
    })
  }
  routes('/v1/organizations/:oid', 'organization')
  routes('/v1/projects/:pid', 'project')
  routes('/v1/instance', 'instance')

  // ---------------------------------------------------------------- a person's own digests
  http.get('/v1/auth/digests', (c) => { c.header('Cache-Control', 'private, no-store'); return c.json(svc().mine(h.userOf(c))) })
  http.put('/v1/auth/digests/:id/subscription', async (c) => {
    const user = h.userOf(c)
    const b = await objectBody(h, c)
    if (typeof b.subscribed !== 'boolean') throw badRequest('subscribed must be true or false', { field: 'subscribed' }, '{ "subscribed": false } unsubscribes you; true subscribes you (again)')
    const r = svc().choose(user, c.req.param('id')!, b.subscribed)
    return c.json({ id: r.digest.id, subscribed: b.subscribed, changed: r.changed })
  })
}
