// The notifications module (src/notifications/): channels, rules and the delivery log at three levels. The same
// routes under each level's prefix:
//
//   /v1/instance                    instance admins
//   /v1/organizations/:oid          organization administrators (a credential limited to some projects reads only)
//   /v1/projects/:pid               project admins
//
//   GET    …/notification-channels                       { channels }
//   POST   …/notification-channels                       create { name, kind, … } (?dryRun); a signed JSON channel answers its signingSecret once
//   PATCH  …/notification-channels/:id                   change (absent fields keep their value; a secret set to null is removed; paused: false resumes)
//   DELETE …/notification-channels/:id                   delete (rules that sent to it lose it: rulesChanged)
//   POST   …/notification-channels/:id/test              send a test message now: { ok, status, response, error, delivery }
//   GET    …/notification-rules                          { rules }
//   GET    …/notification-rules/actions                  the activity a rule can name, grouped by area, with a sentence each
//   POST   …/notification-rules                          create; dryRun answers the preview (what it would have sent of the last 50 entries)
//   PATCH  …/notification-rules/:id                      change; dryRun previews the changed rule
//   DELETE …/notification-rules/:id
//   GET    …/notification-deliveries                     the delivery log (?channel= &rule= &status= &page= &pageSize=)
//   POST   …/notification-deliveries/:id/retry           send a failed or waiting delivery again now
//
//   GET    /n/:code                                      TES-847: an SMS short link: 302 to the delivery's Studio link
//                                                        while the delivery is kept (30 days), else 404 short_link_not_found
//
// The module gate: project and instance paths are gated in src/modules.ts (404 module_disabled); an organization's
// are checked here at the organization's level.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { dryRunOf, objectBody, queryInt } from './shared.ts'
import type { Principal } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { orgCaller } from '../../organizations/access.ts'
import { moduleDisabled, moduleEnabled } from '../../modules.ts'
import { notifications } from '../../notifications/service.ts'
import { actionCatalog } from '../../notifications/catalog.ts'
import { studio } from '../../email/notices.ts'
import { DELIVERY_STATUSES, type DeliveryStatus, type Level, type Owner } from '../../notifications/types.ts'

interface Target { owner: Owner; manage: boolean; principal: Principal; who: string | null }

export function registerNotificationChannels(http: Http, app: App, h: Helpers) {
  const svc = () => notifications(app)
  const target = (c: Context<Env>, level: Level, write: boolean): Target => {
    const principal = c.get('principal')
    const who = principal.kind === 'user' ? principal.user.name || 'an administrator' : 'an agent'
    if (level === 'project') {
      const a = h.access(c, c.req.param('pid')!)
      h.need(a, 'admin')
      return { owner: { level, projectId: a.projectId, organizationId: null }, manage: true, principal, who }
    }
    if (level === 'organization') {
      const caller = orgCaller(app, principal, c.req.param('oid')!, 'administrator', { limited: !write })
      const oid = caller.organization.id
      if (!moduleEnabled(app, 'notifications', undefined, oid)) throw moduleDisabled('notifications')
      const manage = !caller.readOnly && !caller.projects
      if (write && !manage) throw new SepareError(403, 'forbidden', 'Changing notifications to channels needs an administrator of the organization', { details: { required: 'organization:administrator' }, hint: 'This credential reads them only; ask an administrator of the organization' })
      return { owner: { level, organizationId: oid, projectId: null }, manage, principal, who }
    }
    h.instanceAdmin(c)
    return { owner: { level, organizationId: null, projectId: null }, manage: true, principal, who }
  }

  // TES-847: an SMS short link (channel option shortLinks): the code is a delivery id without its prefix (about 100
  // random bits). It leads only to a Studio link of this server (which asks for a sign-in as any Studio link does),
  // never elsewhere, and ends with the delivery (pruned after 30 days).
  http.get('/n/:code', (c) => {
    const code = c.req.param('code')!
    const d = /^[0-9a-z]{16,32}$/i.test(code) ? svc().store.delivery(`ndl_${code}`) : null
    const url = d?.message.url
    const home = `${studio(app)}/`
    if (!url || !url.startsWith(home)) {
      throw new SepareError(404, 'short_link_not_found', 'This link has expired or does not exist', { hint: 'Short links in text messages work for 30 days; open the Studio and find the change in the activity log' })
    }
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    return c.redirect(url, 302)
  })

  const routes = (prefix: string, level: Level) => {
    const p = (path: string) => `${prefix}${path}`
    http.get(p('/notification-channels'), (c) => { const t = target(c, level, false); return c.json({ level, canManage: t.manage, channels: svc().channels(t.owner) }) })
    http.post(p('/notification-channels'), async (c) => {
      const t = target(c, level, true)
      const { dry, rest } = dryRunOf(c, await objectBody(h, c))
      const r = svc().upsertChannel(t.owner, null, rest, t.principal, dry)
      return c.json(r, dry ? 200 : 201)
    })
    http.patch(p('/notification-channels/:id'), async (c) => {
      const t = target(c, level, true)
      const { dry, rest } = dryRunOf(c, await objectBody(h, c))
      return c.json(svc().upsertChannel(t.owner, c.req.param('id')!, rest, t.principal, dry))
    })
    http.delete(p('/notification-channels/:id'), (c) => { const t = target(c, level, true); return c.json(svc().deleteChannel(t.owner, c.req.param('id')!, t.principal)) })
    http.post(p('/notification-channels/:id/test'), async (c) => { const t = target(c, level, true); return c.json(await svc().testChannel(t.owner, c.req.param('id')!, t.principal, t.who)) })

    http.get(p('/notification-rules'), (c) => { const t = target(c, level, false); return c.json({ level, canManage: t.manage, rules: svc().rules(t.owner) }) })
    // TES-847: with the projects a rule of the organization or the server may name (the Studio's project picker).
    http.get(p('/notification-rules/actions'), (c) => { const t = target(c, level, false); return c.json({ ...actionCatalog(level), ...(level === 'project' ? {} : { projects: svc().projectChoices(t.owner) }) }) })
    http.post(p('/notification-rules'), async (c) => {
      const t = target(c, level, true)
      const { dry, rest } = dryRunOf(c, await objectBody(h, c))
      return c.json(svc().upsertRule(t.owner, null, rest, t.principal, dry), dry ? 200 : 201)
    })
    http.patch(p('/notification-rules/:id'), async (c) => {
      const t = target(c, level, true)
      const { dry, rest } = dryRunOf(c, await objectBody(h, c))
      return c.json(svc().upsertRule(t.owner, c.req.param('id')!, rest, t.principal, dry))
    })
    http.delete(p('/notification-rules/:id'), (c) => { const t = target(c, level, true); return c.json(svc().deleteRule(t.owner, c.req.param('id')!, t.principal)) })

    http.get(p('/notification-deliveries'), (c) => {
      const t = target(c, level, false)
      const status = (c.req.query('status') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
      const wrong = status.find((s) => !(DELIVERY_STATUSES as readonly string[]).includes(s))
      if (wrong) throw new SepareError(400, 'bad_request', `Unknown delivery status ${wrong}`, { hint: `status is one or more of ${DELIVERY_STATUSES.join(', ')}` })
      return c.json(svc().deliveries(t.owner, { channelId: c.req.query('channel') || undefined, ruleId: c.req.query('rule') || undefined, status: status as DeliveryStatus[],
        page: queryInt(c.req.query('page'), { def: 1, min: 1, name: 'page' }), pageSize: queryInt(c.req.query('pageSize'), { def: 50, min: 1, max: 200, name: 'pageSize' }) }))
    })
    http.post(p('/notification-deliveries/:id/retry'), (c) => { const t = target(c, level, true); return c.json(svc().retryDelivery(t.owner, c.req.param('id')!, t.principal)) })
  }
  routes('/v1/instance', 'instance')
  routes('/v1/organizations/:oid', 'organization')
  routes('/v1/projects/:pid', 'project')
}
