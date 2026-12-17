// TES-475: instance tokens (tsi_…), Server admin › Security › Tokens. Instance admins only (a person, or their instance-scope
// agent credential through list_tokens in src/mcp/tools/admin.ts; TES-856: changes are Studio only). Only a person creates one (TES-528),
// after the step-up confirmation (TES-596: { currentPassword?, code?, recoveryCode? } or a confirmed session).
// The secret is returned once, on create.
//   GET    /v1/instance/tokens          every token with its status (active, expired, revoked), newest first
//   POST   /v1/instance/tokens          { scope, expiresInDays, label?, description?, organizations?, types?, allowedIps?, rateLimit? }
//   GET    /v1/instance/tokens/:id      one token
//   DELETE /v1/instance/tokens/:id      revoke at once (the row stays, with revokedAt)
// What a token may do: src/identity/instance-tokens.ts. Guide: docs/guides/access-control/tokens.md#instance-tokens.
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { SepareError, notFound } from '../../lib/errors.ts'
import { requireStepUp } from '../../auth/step-up.ts' // TES-596
import { noticeTokenCreator } from '../../auth/credential-power.ts'
import { studio } from '../../email/notices.ts'
import { assertCallerLive } from '../../auth/credential-recovery.ts' // TES-597 (review M1)
import { INSTANCE_TOKEN_DEFAULT_DAYS, INSTANCE_TOKEN_MAX_DAYS, INSTANCE_TOKEN_SCOPES, instanceTokenStatus, parseInstanceTokenInput, type InstanceToken } from '../../identity/instance-tokens.ts'

/** The API view of a token: never the secret or its hash; who created and revoked it by email. */
function instanceTokenOut(app: App, t: InstanceToken) {
  const email = (id: string | null) => (id ? app.admin.userById(id)?.email ?? null : null)
  return { ...t, status: instanceTokenStatus(t), createdByEmail: email(t.createdBy), revokedByEmail: email(t.revokedBy) }
}

export function registerInstanceTokens(http: Http, app: App, h: Helpers) {
  const T = '/v1/instance/tokens'
  const store = () => app.identity.instanceTokens
  const admin = (c: Parameters<Helpers['instanceAdmin']>[0]) => { const u = h.instanceAdmin(c); c.header('Cache-Control', 'private, no-store'); return u }

  http.get(T, (c) => {
    admin(c)
    return c.json({ tokens: store().list().map((t) => instanceTokenOut(app, t)), scopes: INSTANCE_TOKEN_SCOPES, maxDays: INSTANCE_TOKEN_MAX_DAYS, defaultDays: INSTANCE_TOKEN_DEFAULT_DAYS })
  })

  http.get(`${T}/:id`, (c) => {
    admin(c)
    const t = store().get(c.req.param('id'))
    if (!t) throw notFound('Instance token', 'list_tokens { scope: "instance" } lists the instance tokens (itk_…)')
    return c.json({ token: instanceTokenOut(app, t) })
  })

  http.post(T, async (c) => {
    const u = admin(c)
    // TES-528 (TES-498): people only, like organization tokens. An instance admin's agent credential (a personal agent
    // token or an OAuth grant, through MCP) may list and revoke instance tokens, never create one.
    const p = c.get('principal')
    if (p.kind !== 'user' || p.agent) {
      throw new SepareError(403, 'human_required', 'Creating an instance token needs a person signed in to the Studio; agents cannot do this', { hint: 'Ask an instance admin to create it under Server admin › Security › Tokens' })
    }
    // TES-596: a new instance token is a lasting credential for the whole server: "Confirm it's you" (after the checks).
    const { currentPassword, code, recoveryCode, ...b } = await h.body<Record<string, unknown>>(c)
    const input = parseInstanceTokenInput(b, (id) => !!app.identity.orgs.get(id))
    await requireStepUp(c, app, h, u, { currentPassword, code, recoveryCode }, { always: true }) // TES-693: a credential for the whole server always asks
    assertCallerLive(c, app) // TES-597 (review M1): no await from here to the insert
    const { token, secret } = store().create({ ...input, createdBy: u.id })
    // TES-597 (review M2): the person whose session made it hears about it.
    noticeTokenCreator(c, app, `An instance token "${token.label}" was created`, `The instance token "${token.label}" (${token.prefix}…, scope ${token.scope}) was created for the whole server from your session.`, `${studio(app)}/instance/tokens`)
    app.activity.record({ action: 'instance_token.created', actor: c.get('principal'), target: { type: 'instance_token', id: token.id, label: token.label },
      details: { label: token.label, scope: token.scope, prefix: token.prefix, expiresAt: token.expiresAt, organizations: token.organizations, types: token.types, allowedIps: token.allowedIps, rateLimit: token.rateLimit } })
    return c.json({ token: instanceTokenOut(app, token), secret, mcp: app.mcpSnippet(secret) }, 201)
  })

  http.delete(`${T}/:id`, (c) => {
    const u = admin(c)
    const t = store().get(c.req.param('id'))
    if (!t) throw notFound('Instance token', 'list_tokens { scope: "instance" } lists the instance tokens (itk_…)')
    // Revoking twice changes nothing (and records nothing).
    if (store().revoke(t.id, u.id)) {
      app.activity.record({ action: 'instance_token.revoked', actor: c.get('principal'), target: { type: 'instance_token', id: t.id, label: t.label },
        details: { label: t.label, scope: t.scope, prefix: t.prefix } })
    }
    return c.json({ token: instanceTokenOut(app, store().get(t.id)!) })
  })
}
