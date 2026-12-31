// 0.21 (WS-W): the AI connections of Server admin › AI (src/ai/instance.ts), built like Server admin › Email. Instance admins only.
// TES-864: the same routes for an organization's own connections (Organization settings › AI): its administrators and
// instance admins. Agents read them and test them; changing them is a person's (src/auth/agent-boundaries.ts, 'ai-providers').
//
//   GET    …/ai          the settings (the API key never: set, last four characters) and their source; for an
//                        organization also its projects and whose connection each uses, and the spend against its cap
//   PATCH  …/ai          { providers, models, secrets: { <provider id>: { apiKey, headers } } };
//                        TES-520: purposes { assistant?, translation?: [models] | null }; dryRun?, verify?
//                        an organization: budget { limitUsd, period } | null, the spending cap of its connection
//   DELETE …/ai          back to no LLM (an organization's projects fall back to the server's connection)
//   POST   …/ai/test     one tiny call per model of the LLM in effect (the default chain and the purpose chains); refused
//                        once an organization's cap is reached
//   POST   …/ai/models   0.22: a provider's model list (saved, or from the form before saving)
//
// under /v1/instance and /v1/organizations/:oid.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { instanceLlmView, listInstanceModels, putInstanceLlm, resetInstanceLlm, testCurrentLlm } from '../../ai/instance.ts'
import { allowPrivateNetwork } from '../../lib/outbound.ts'
import { connectionsOfProjects } from '../../ai/connection.ts'
import { organizationBudgetState, overOrganizationBudget } from '../../ai/budget.ts'
import { isObj } from '../../lib/json.ts'
import type { Env, Http, Helpers } from './shared.ts'

export function registerInstanceAi(http: Http, app: App, h: Helpers) {
  const json = async (c: Context<Env>): Promise<Record<string, unknown>> => { const b = await h.body(c); return isObj(b) ? b : {} } // a body that cannot be read is an error, not an empty change
  const flag = (v: unknown, name: string): boolean => {
    if (v === undefined || v === null) return false
    if (typeof v !== 'boolean') throw new SepareError(400, 'bad_request', `${name} must be true or false`)
    return v
  }
  /** Who asks, and whose settings: an organization's id, or null for the server's. */
  const owner = (c: Context<Env>, level: 'instance' | 'organization', write: boolean): { org: string | null; by: string | null } => {
    c.header('Cache-Control', 'private, no-store')
    if (level === 'instance') return { org: null, by: h.instanceAdmin(c).id }
    const t = h.levelCaller(c, 'organization', { write, limited: false, module: 'ai' }).org! // the whole organization's settings: not for a connection limited to some projects
    return { org: t.organization.id, by: t.user?.id ?? (t.token ? `token:${t.token.label}` : null) }
  }
  const view = (org: string | null) => (org ? { ...instanceLlmView(app, org), privateAddresses: allowPrivateNetwork(app.config.publicUrl), usage: organizationBudgetState(app, org), projects: connectionsOfProjects(app, org) } : instanceLlmView(app))
  const record = (c: Context<Env>, org: string | null, what: 'updated' | 'reset', details?: Record<string, unknown>) => app.activity.record({
    action: what === 'updated' ? (org ? 'organization.ai_updated' : 'instance.ai_updated') : (org ? 'organization.ai_reset' : 'instance.ai_reset'), ...(org ? { organizationId: org } : {}), actor: c.get('principal'), target: { type: 'llm', id: org ?? 'instance' }, ...(details ? { details } : {}) })

  for (const level of ['instance', 'organization'] as const) {
    const base = level === 'instance' ? '/v1/instance/ai' : '/v1/organizations/:oid/ai'
    const r = http.scope({ moduleCheck: level === 'organization' ? 'route' : 'gate' }) // an organization's is checked by `owner`, after who asks
    r.get(base, (c) => c.json(view(owner(c, level, false).org)))
    r.patch(base, { dryRun: true }, async (c) => { // TES-517: PATCH merges (the lists it sends replace)
      const { org, by } = owner(c, level, true)
      const { dryRun, verify, ...patch } = await json(c)
      const dry = flag(dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
      const saved = await putInstanceLlm(app, patch, { dryRun: dry, verify: flag(verify, 'verify'), by }, org)
      if (saved.saved) {
        const main = saved.settings.models[0]
        record(c, org, 'updated', { provider: main ? saved.settings.providers.find((p) => p.id === main.provider)?.kind ?? null : 'none', model: main?.model ?? null, fields: saved.fields, ...(saved.fields.includes('budget') ? { budget: saved.settings.budget } : {}), apiKey: saved.key, secrets: saved.secretsChanged, verified: !!saved.verify,
          fallbacks: saved.settings.models.slice(1).map((m) => `${m.provider}:${m.model ?? 'default'}`),
          purposes: Object.fromEntries(Object.entries(saved.settings.purposes).map(([p, list]) => [p, list.map((m) => `${m.provider}:${m.model ?? 'default'}`)])) })
      }
      return c.json({ ...view(org), ...(dry ? { dryRun: true, preview: { settings: saved.settings } } : {}), verify: saved.verify })
    })
    r.delete(base, (c) => {
      const { org } = owner(c, level, true)
      resetInstanceLlm(app, org)
      record(c, org, 'reset')
      return c.json(view(org))
    })
    r.post(`${base}/test`, async (c) => {
      const { org } = owner(c, level, true)
      const spent = overOrganizationBudget(app, org)
      if (spent) throw spent
      return c.json(await testCurrentLlm(app, org))
    })
    r.post(`${base}/models`, async (c) => {
      const { org } = owner(c, level, true)
      return c.json(await listInstanceModels(app, await json(c), org))
    })
  }
}
