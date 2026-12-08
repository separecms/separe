// TES-493: "See as another user" (src/identity/see-as.ts; guide: docs/guides/access-control/members.md#see-as-another-user).
//   GET    /v1/see-as   the state of this session ({ seeAs: null } when off); instance admins also get `active`,
//                       every session in the mode on the instance. Any credential may ask (tokens get seeAs: null).
//   POST   /v1/see-as   { userId, projectId? | organizationId?, minutes?, allowChanges? } start. People only: a Studio
//                       session (cookie). Instance admins: anyone. Organization administrators: organizationId.
//                       Project admins: projectId.
//   PATCH  /v1/see-as   { allowChanges: boolean } the explicit switch for changes as the user (recorded)
//   DELETE /v1/see-as   exit (also when nothing is on)
// While the mode is on, the request's principal is the target user, so these routes find the admin through the session.
import type { Context } from 'hono'
import type { Env, Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { SepareError, badRequest, unauthorized } from '../../lib/errors.ts'
import { isSuperadmin } from '../../auth/permissions.ts'
import { endSeeAs, seeAsView, setSeeAsChanges, startSeeAs, SEE_AS_MINUTES } from '../../identity/see-as.ts'

export function registerSeeAs(http: Http, app: App, h: Helpers) {
  const P = '/v1/see-as'
  const store = () => app.identity.seeAs
  const current = (c: Context<Env>) => { const s = c.get('session'); return s ? store().active(s.idHash) : undefined }
  const peopleOnly = () => new SepareError(403, 'see_as_people_only', 'Only a person signed in to the Studio can see Separe as another user', {
    hint: 'Tokens, OAuth grants and agents cannot start it. Sign in to the Studio and use "See as this user" on the user\'s page. To check what a user may do, read their role and permissions (GET /v1/projects/:pid/members, MCP whoami and list_members)' })

  /** The switch and the exit are a Studio session's too: tokens and agents have no mode to change. */
  const session = (c: Context<Env>) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    if (p.kind !== 'user' || p.agent || !c.get('session') || c.get('internal')) throw peopleOnly()
  }

  http.get(P, (c) => {
    c.header('Cache-Control', 'private, no-store')
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    const s = current(c)
    const admin = isSuperadmin(p, { notSeeAs: true, notAgent: true })
    return c.json({ seeAs: s ? seeAsView(app, s) : null, limits: SEE_AS_MINUTES, ...(admin ? { active: store().listCurrent().map((x) => seeAsView(app, x)) } : {}) })
  })

  http.post(P, async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    const session = c.get('session')
    // Nested: the session already sees as someone (the principal is that person, whatever they may do).
    if (p.kind === 'user' && p.seeAs) {
      throw new SepareError(409, 'see_as_active', `You already see Separe as ${p.user.name || p.user.email}`, { details: { seeAs: p.seeAs.id }, hint: 'Exit first (DELETE /v1/see-as, or Exit in the bar), then start again as yourself' })
    }
    if (p.kind !== 'user' || p.agent || !session || c.get('internal')) throw peopleOnly()
    const b = await h.body(c)
    const s = startSeeAs(app, p.user, session.idHash, b)
    return c.json({ seeAs: seeAsView(app, s) }, 201)
  })

  http.patch(P, async (c) => {
    c.header('Cache-Control', 'private, no-store')
    session(c)
    const s = current(c)
    if (!s) throw new SepareError(409, 'see_as_not_active', 'This session does not see Separe as another user', { hint: 'Start it with POST /v1/see-as { "userId": … } from a Studio session' })
    const b = await h.body(c)
    if (typeof b.allowChanges !== 'boolean') throw badRequest('allowChanges must be true or false', undefined, 'Send { "allowChanges": true } to allow changes as the user, false for read-only')
    setSeeAsChanges(app, s, b.allowChanges)
    return c.json({ seeAs: seeAsView(app, s) })
  })

  http.delete(P, (c) => {
    c.header('Cache-Control', 'private, no-store')
    session(c)
    const s = current(c)
    if (s) endSeeAs(app, s, 'exit')
    return c.json({ ok: true, seeAs: null, ended: !!s })
  })
}
