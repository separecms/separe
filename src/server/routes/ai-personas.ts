// TES-777: the personas of the AI assistant at each level (src/ai/personas.ts). Reading lists every persona a level
// sees (on or off, with where it comes from and, TES-782, the built-in or plugin guidance) and what the level stores; a
// write changes the level's own personas,
// its switches and its default, with dryRun. Instance admins write the instance level, organization administrators
// their organization's, project admins their project's; editors only pick in the chat. Part of the ai module. An AI
// agent acting for an admin writes here too (update_settings section ai.personas, a card the person runs): a persona
// changes how the assistant answers, never what anyone may do.
//
//   GET|PATCH  /v1/instance/ai/personas          instance admins
//   GET|PATCH  /v1/organizations/:oid/ai/personas read: who sees the organization; write: its administrators
//   GET|PATCH  /v1/projects/:pid/ai/personas      read: content:read; write: admin
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { unauthorized } from '../../lib/errors.ts'
import { requireModule } from '../../modules.ts'
import { orgCaller } from '../../organizations/access.ts'
import { personaRow, personasAt, setPersonas, storedPersonas, type PersonaAt, type PersonaLevel } from '../../ai/personas.ts'
import { validToolsets } from '../../mcp/toolsets.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { dryRunOf, noStore, objectBody } from './shared.ts'

export function registerAiPersonas(http: Http, app: App, h: Helpers) {
  const view = (level: PersonaLevel, id: string | null) => {
    const at: PersonaAt = level === 'project' ? { projectId: id! } : level === 'organization' ? { organizationId: id! } : {}
    const v = personasAt(app, at)
    // TES-782: the settings view also shows a built-in's or a plugin's guidance (its part of the prompt; own personas: null).
    return { level, personas: v.personas.map((p) => ({ ...personaRow(p), guidance: p.guidance || null })), default: v.default, stored: storedPersonas(app, level, id) }
  }
  const write = async (c: Context<Env>, level: PersonaLevel, id: string | null, actor: Parameters<App['activity']['record']>[0]['actor']) => {
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    const r = setPersonas(app, level, id, rest, { dryRun: dry, toolsets: validToolsets(app).filter((t) => t !== 'core' && t !== 'all') })
    if (!dry && r.changed) {
      app.activity.record({ action: 'ai.personas_updated', category: 'settings', projectId: level === 'project' ? id : null, ...(level === 'organization' ? { organizationId: id } : {}), actor,
        target: { type: 'ai_personas', id: level === 'instance' ? 'instance' : id!, label: `AI personas of the ${level === 'instance' ? 'server' : level}` }, summary: `Changed the AI assistant's personas (${level})`, details: { level, personas: r.stored.list.map((p) => p.id), enabled: r.stored.enabled, default: r.stored.default } })
    }
    return c.json({ ...view(level, id), ...(dry ? { dryRun: true, preview: r.stored } : {}), changed: r.changed })
  }

  http.get('/v1/instance/ai/personas', (c) => { h.instanceAdmin(c); requireModule(app, 'ai'); noStore(c); return c.json(view('instance', null)) })
  http.patch('/v1/instance/ai/personas', async (c) => { h.instanceAdmin(c); requireModule(app, 'ai'); return write(c, 'instance', null, c.get('principal')) })

  http.get('/v1/organizations/:oid/ai/personas', (c) => {
    const caller = orgCaller(app, c.get('principal'), c.req.param('oid')!, 'read', { write: false, limited: true }) // a setting, no project data
    requireModule(app, 'ai'); noStore(c)
    return c.json(view('organization', caller.organization.id))
  })
  http.patch('/v1/organizations/:oid/ai/personas', async (c) => {
    const caller = orgCaller(app, c.get('principal'), c.req.param('oid')!, 'administrator', { write: true })
    requireModule(app, 'ai')
    return write(c, 'organization', caller.organization.id, c.get('principal'))
  })

  const projectAccess = (c: Context<Env>) => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw unauthorized()
    requireModule(app, 'ai', a.projectId)
    return a
  }
  http.get('/v1/projects/:pid/ai/personas', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read'); noStore(c)
    return c.json(view('project', a.projectId))
  })
  http.patch('/v1/projects/:pid/ai/personas', async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    return write(c, 'project', a.projectId, a)
  })
}
