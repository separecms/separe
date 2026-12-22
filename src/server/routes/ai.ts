// 0.21 (WS-W): Server admin › AI, the server's LLM (src/ai/instance.ts), built like Server admin › Email. Instance admins only.
//
//   GET    /v1/instance/ai          the settings (the API key never: set, last four characters) and their source
//   PATCH  /v1/instance/ai          { providers, models, secrets: { <provider id>: { apiKey, headers } } };
//                                   TES-520: purposes { assistant?, translation?: [models] | null }; dryRun?, verify?
//   DELETE /v1/instance/ai          back to no LLM
//   POST   /v1/instance/ai/test     one tiny call per model of the LLM in effect (the default chain and the purpose chains)
//   POST   /v1/instance/ai/models   0.22: a provider's model list (saved, or from the form before saving)
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { instanceLlmView, listInstanceModels, putInstanceLlm, resetInstanceLlm, testCurrentLlm } from '../../ai/instance.ts'
import type { Env, Http, Helpers } from './shared.ts'

export function registerInstanceAi(http: Http, app: App, h: Helpers) {
  const json = async (c: Context<Env>): Promise<Record<string, unknown>> => { const b = await h.body(c).catch(() => ({})); return isObj(b) ? b : {} }
  const flag = (v: unknown, name: string): boolean => {
    if (v === undefined || v === null) return false
    if (typeof v !== 'boolean') throw new SepareError(400, 'bad_request', `${name} must be true or false`)
    return v
  }
  http.get('/v1/instance/ai', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(instanceLlmView(app))
  })
  http.patch('/v1/instance/ai', { dryRun: true }, async (c) => { // TES-517: PATCH merges (the lists it sends replace)
    const me = h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const { dryRun, verify, ...patch } = await json(c)
    const dry = flag(dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    const r = await putInstanceLlm(app, patch, { dryRun: dry, verify: flag(verify, 'verify'), by: me.id })
    if (r.saved) {
      const main = r.settings.models[0]
      app.activity.record({ action: 'instance.ai_updated', actor: c.get('principal'), target: { type: 'llm', id: 'instance' },
        details: { provider: main ? r.settings.providers.find((p) => p.id === main.provider)?.kind ?? null : 'none', model: main?.model ?? null, fields: r.fields, apiKey: r.key, secrets: r.secretsChanged, verified: !!r.verify,
          fallbacks: r.settings.models.slice(1).map((m) => `${m.provider}:${m.model ?? 'default'}`),
          purposes: Object.fromEntries(Object.entries(r.settings.purposes).map(([p, list]) => [p, list.map((m) => `${m.provider}:${m.model ?? 'default'}`)])) } })
    }
    return c.json({ ...instanceLlmView(app), ...(dry ? { dryRun: true, preview: { settings: r.settings } } : {}), verify: r.verify })
  })
  http.delete('/v1/instance/ai', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    resetInstanceLlm(app)
    app.activity.record({ action: 'instance.ai_reset', actor: c.get('principal'), target: { type: 'llm', id: 'instance' } })
    return c.json(instanceLlmView(app))
  })
  http.post('/v1/instance/ai/test', async (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await testCurrentLlm(app))
  })
  http.post('/v1/instance/ai/models', async (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await listInstanceModels(app, await json(c)))
  })
}
