// TES-551 (M4): memory as instructions a person accepted (src/ai/memory.ts; docs/guides/ai-instructions.md).
//
//   GET             /v1/auth/ai/export                       your AI data (preferences, proposals, feedback, assistant threads, admin reads)
//   GET             /v1/instance/users/:id/ai/preferences     ?reason= a person's preferences (instance admins; audited: user.ai_preferences_read)
//   POST            /v1/projects/:pid/ai/instructions/propose               { level?, dataset?, agent?, title, body, … } content:write (MCP propose_instruction)
//   (the personal level, accept and reject: the instruction routes of ./ai-instructions.ts, one factory for every level)
//
// A proposal is never in a prompt until it is accepted, and only a person accepts: an agent credential or a token gets
// 403 ai_proposal_needs_person (an agent may reject).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { unauthorized } from '../../lib/errors.ts'
import { requireModule } from '../../modules.ts'
import { accountAiData, proposeInstruction, readUserPreferences } from '../../ai/memory.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { dryRunOf, noStore, objectBody } from './shared.ts'

export function registerAiMemory(http: Http, app: App, h: Helpers) {
  const body = (c: Context<Env>) => objectBody(h, c)
  const dryOf = dryRunOf
  const nocache = noStore

  /** The signed-in person, or the person an agent credential acts for. */
  const me = (c: Context<Env>) => {
    const p = c.get('principal')
    if (p.kind !== 'user') throw unauthorized()
    return p
  }
  http.get('/v1/auth/ai/export', { module: 'core' }, (c) => {
    const p = me(c)
    nocache(c)
    c.header('Content-Disposition', 'attachment; filename="separe-ai-data.json"')
    app.activity.record({ action: 'user.ai_data_exported', actor: p, target: { type: 'user', id: p.user.id }, details: {} })
    return c.json(accountAiData(app, p.user.id))
  })

  // TES-551 (design §7.2): an instance admin reads a person's preferences with a reason; the person sees the read in
  // Account › AI (adminReads). Project and organization admins never read them.
  http.get('/v1/instance/users/:id/ai/preferences', { module: 'core' }, (c) => {
    h.instanceAdmin(c)
    nocache(c)
    return c.json(readUserPreferences(app, c.get('principal'), c.req.param('id'), c.req.query('reason')))
  })

  // ---------------------------------------------------------------------------------------------- project proposals
  const projectAccess = (c: Context<Env>): Access => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw unauthorized()
    requireModule(app, 'ai', a.projectId)
    return a
  }
  const P = '/v1/projects/:pid/ai/instructions'
  http.post(`${P}/propose`, { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    const { dry, rest } = dryOf(c, await body(c))
    const r = proposeInstruction(app, a, rest, { surface: 'mcp' }, { dryRun: dry })
    return c.json(r, dry ? 200 : 201)
  })
}
