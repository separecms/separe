// TES-694 (0.122): approvals without a project (src/agent/approvals.ts). An agent call held by its policy that acts
// outside every project waits at its organization or at the instance; the administrators of that level decide it.
//   GET  /v1/instance/approvals?status=open|closed|all         instance admins: the instance's queue
//   GET  /v1/instance/approvals/:id
//   POST /v1/instance/approvals/:id/decide { decision, comment? }
//   GET  /v1/organizations/:oid/approvals?status=…              organization administrators (and instance admins)
//   GET  /v1/organizations/:oid/approvals/:id
//   POST /v1/organizations/:oid/approvals/:id/decide { decision, comment? }
// People who administer the level see and decide everything; an agent credential (an organization token, a person's
// agent acting through call_api) sees only its own requests and may only withdraw them (decision "cancel"); a
// connection limited to some projects is refused. MCP: list_approvals, decide_approval. Guide: docs/guides/approvals.md#approvals-outside-projects.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Principal } from '../../auth/permissions.ts'
import { badRequest, forbidden, unauthorized } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { orgCaller } from '../../organizations/access.ts'
import { organizationPrincipal } from './organizations.ts'
import { APPROVAL_VIEWS, decideApprovalOutside, getApprovalOutside, listApprovalsOutside, viewerOf, type ApprovalHome, type ApprovalView } from '../../agent/approvals.ts'
import { queryInt, type Env, type Http, type Helpers } from './shared.ts'

export function registerApprovals(http: Http, app: App, h: Helpers) {
  /** The level of the request and the caller there (anonymous: 401; outsiders of an organization: 404). */
  const at = (c: Context<Env>): { home: ApprovalHome; p: Principal } => {
    c.header('Cache-Control', 'private, no-store')
    const oid = c.req.param('oid')
    const p = organizationPrincipal(app, c.get('principal'))
    if (p.kind === 'anonymous') throw unauthorized('Authentication required', 'Sign in to the Studio as an administrator of the organization or the server')
    if (!oid) {
      if (p.kind === 'instance' || p.kind === 'token') throw forbidden('instance:admin')
      return { home: { scope: 'instance' }, p }
    }
    orgCaller(app, p, oid) // 404 organization_not_found for callers who cannot see it
    return { home: { scope: 'organization', organizationId: oid }, p }
  }
  const view = (raw: string | undefined): ApprovalView => {
    const v = (raw || 'open') as ApprovalView
    if (!APPROVAL_VIEWS.includes(v)) throw badRequest(`status must be one of ${APPROVAL_VIEWS.join(', ')}`, { status: raw }, 'Pass status=open (default), closed or all')
    return v
  }
  const decision = (b: unknown): { decision: 'approve' | 'reject' | 'cancel'; comment?: string } => {
    if (!isObj(b) || !['approve', 'reject', 'cancel'].includes(b.decision as string)) throw badRequest('decision must be "approve", "reject" or "cancel"', undefined, 'Body: { "decision": "approve" | "reject" | "cancel", "comment"?: string }')
    if (b.comment !== undefined && b.comment !== null && typeof b.comment !== 'string') throw badRequest('comment must be a string')
    return { decision: b.decision as 'approve' | 'reject' | 'cancel', ...(typeof b.comment === 'string' ? { comment: b.comment } : {}) }
  }

  for (const base of ['/v1/instance/approvals', '/v1/organizations/:oid/approvals']) {
    http.get(base, (c) => {
      const { home, p } = at(c)
      return c.json(listApprovalsOutside(app, home, viewerOf(app, p, home), { view: view(c.req.query('status')), limit: queryInt(c.req.query('limit'), { def: 100, max: 200 }) }))
    })
    http.get(`${base}/:id`, (c) => {
      const { home, p } = at(c)
      return c.json({ approval: getApprovalOutside(app, c.req.param('id'), viewerOf(app, p, home), home) })
    })
    http.post(`${base}/:id/decide`, async (c) => {
      const { home, p } = at(c)
      const viewer = viewerOf(app, p, home)
      const d = decision(await h.body(c))
      return c.json({ approval: await decideApprovalOutside(app, c.req.param('id'), viewer, d, p, home) })
    })
  }
}
