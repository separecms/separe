// TES-551 (M6, design §5.3): organization agent templates. An organization's administrators define custom agents once;
// a project admin of any of its projects copies one into the project ("copies, not links"): the copy is an ordinary
// custom agent the project owns (its role, tools, limits and budget are the project's to change), and remembers where it
// came from (ai_agents.template). The template's instructions may be locked (the M1 lock rule): while the template
// exists and stays locked, the copy's agent instructions are binding (src/ai/agent-template-lock.ts) and change only
// with "update from template".
//
// Update from template (the override rule): it takes the template's current description, icon, role, tools, autonomy,
// ask-first list, budget, limits and instructions. A field the project changed since it last took the template's
// values (the copy remembers them: ai_agents.template.base) is the project's override and is kept, unless the update
// names it in `take`. Locked instructions are always taken. The name, slug, datasets and types, models and the on/off
// switch are always the project's. The dry run lists every field that differs and what the update does with it.
//
// A template has no datasets or types scope and no models (those belong to a project and to the instance); the copy
// starts turned off unless `enabled: true` is sent, and like any agent it never reaches more than whoever copies it.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { principalKey } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { isObj, parseJsonColumn } from '../lib/json.ts'
import { stmt } from '../store/sqlite/db.ts'
import { requireModule } from '../modules.ts'
import { createHash } from 'node:crypto'
import { getAgent, type AgentProfile, type TemplateBase } from './agents.ts'
import { agentInstructions, createAgent, customView, updateCustomAgent, validate } from './custom-agents.ts'
import { withTemplateWrite } from './agent-template-lock.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

/** The fields a template holds (an agent's, without the project's scope, models and switch). */
export const TEMPLATE_FIELDS = ['slug', 'name', 'description', 'icon', 'role', 'tools', 'autonomy', 'requireApproval', 'budget', 'limits', 'instructions', 'instructionsLocked'] as const
/** Templates per organization. */
export const MAX_TEMPLATES = 50

export interface AgentTemplate {
  id: string; organizationId: string; slug: string; name: string; description: string
  data: { icon: string | null; role: string; tools: AgentProfile['tools']; autonomy: string; requireApproval: string[]; budget: AgentProfile['budget']; limits: AgentProfile['limits']; instructions: string }
  instructionsLocked: boolean; version: number; createdBy: string | null; updatedBy: string | null; createdAt: string; updatedAt: string
}

type Row = Record<string, unknown>
const fromRow = (r: Row): AgentTemplate => ({
  id: String(r.id), organizationId: String(r.organization_id), slug: String(r.slug), name: String(r.name), description: String(r.description ?? ''),
  data: parseJsonColumn(r.data, {} as AgentTemplate['data']), instructionsLocked: Number(r.instructions_locked) === 1 || r.instructions_locked === true,
  version: Number(r.version ?? 1), createdBy: (r.created_by as string | null) ?? null, updatedBy: (r.updated_by as string | null) ?? null, createdAt: String(r.created_at), updatedAt: String(r.updated_at),
})

const notFound = (id: string) => new SepareError(404, 'ai_agent_template_not_found', `No agent template ${JSON.stringify(id)} in this organization`, { hint: 'GET /v1/organizations/<organization>/ai/agent-templates (or …/projects/<project>/ai/agent-templates) lists them' })
const bad = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_ai_agent_template', `${field}: ${message}`, { details: { field }, hint: hint ?? `Fields: ${TEMPLATE_FIELDS.join(', ')}` })

export function listTemplates(app: App, organizationId: string): AgentTemplate[] {
  return (stmt(app.admin.db, 'SELECT * FROM ai_agent_templates WHERE organization_id = ? ORDER BY name, id').all(organizationId) as Row[]).map(fromRow)
}
export function getTemplate(app: App, organizationId: string, idOrSlug: string): AgentTemplate {
  const r = stmt(app.admin.db, 'SELECT * FROM ai_agent_templates WHERE organization_id = ? AND (id = ? OR slug = ?)').get(organizationId, idOrSlug, idOrSlug) as Row | undefined
  if (!r) throw notFound(idOrSlug)
  return fromRow(r)
}

/** What a reader sees: the template, and for organization administrators how many projects have a copy. */
export function templateView(app: App, t: AgentTemplate, o: { copies?: boolean } = {}) {
  const { data, ...rest } = t
  return { ...rest, ...data, ...(o.copies ? { copies: copiesOf(app, t.id).length } : {}) }
}

/** The custom agents copied from a template (every project). */
export function copiesOf(app: App, templateId: string): { projectId: string; agentId: string; slug: string; version: number }[] {
  // template is JSON text; the id is unique enough to find it with LIKE, then checked exactly.
  const rows = stmt(app.admin.db, `SELECT id, project_id, slug, template FROM ai_agents WHERE template LIKE ? AND ${notInTrash()}`).all(`%${templateId}%`) as Row[]
  return rows.map((r) => ({ r, t: parseJsonColumn<{ templateId?: string; version?: number } | null>(r.template, null) }))
    .filter((x) => x.t?.templateId === templateId).map((x) => ({ projectId: String(x.r.project_id), agentId: String(x.r.id), slug: String(x.r.slug), version: Number(x.t!.version ?? 1) }))
}

/**
 * Check a template body (create: prev null; update: the stored template). Uses the agent validation for the fields an
 * agent has, so a template never holds what a copy would refuse.
 */
function checkTemplate(app: App, principal: Principal, b: Record<string, unknown>, prev: AgentTemplate | null) {
  const unknown = Object.keys(b).filter((k) => !(TEMPLATE_FIELDS as readonly string[]).includes(k) && !['id', 'organizationId', 'version', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'copies'].includes(k))
  if (unknown.length) throw bad(unknown[0], ['scope', 'models', 'enabled'].includes(unknown[0]) ? 'is set per project, on the copy' : 'unknown field')
  if (prev && b.slug !== undefined && b.slug !== prev.slug) throw bad('slug', 'cannot change (the copies name it)', 'Create a new template with the new slug, then delete this one')
  if (b.instructionsLocked !== undefined && typeof b.instructionsLocked !== 'boolean') throw bad('instructionsLocked', 'must be true or false')
  const { instructionsLocked, ...fields } = b
  // The agent validation, without a project: no scope, no models (refused above), so no project lookups happen.
  const base = prev ? { slug: prev.slug, name: prev.name, description: prev.description, ...prev.data } : {}
  // Limits merge with the stored ones, as on an agent (a change of one limit keeps the others).
  const limits = prev && isObj(fields.limits) ? { ...prev.data.limits, ...fields.limits } : fields.limits
  const input = validate(app, { principal, projectId: '' } as unknown as Access, { ...base, ...fields, ...(limits !== undefined ? { limits } : {}) }, null)
  const instructions = typeof fields.instructions === 'string' ? fields.instructions : prev?.data.instructions ?? ''
  return {
    slug: input.slug, name: input.name, description: input.description,
    data: { icon: input.icon, role: input.role, tools: input.tools, autonomy: input.autonomy, requireApproval: input.requireApproval, budget: input.budget, limits: input.limits, instructions } as AgentTemplate['data'],
    instructionsLocked: typeof instructionsLocked === 'boolean' ? instructionsLocked : prev?.instructionsLocked ?? false,
  }
}

const by = (p: Principal) => principalKey(p) ?? null

/** Create a template (organization administrators; the caller checked). dryRun saves nothing. */
export function createTemplate(app: App, principal: Principal, organizationId: string, b: Record<string, unknown>, o: { dryRun?: boolean } = {}) {
  const c = checkTemplate(app, principal, b, null)
  if (listTemplates(app, organizationId).some((t) => t.slug === c.slug)) {
    throw new SepareError(409, 'ai_agent_template_slug_taken', `The organization has a template "${c.slug}"`, { details: { slug: c.slug }, hint: 'Pick another slug, or change that template' })
  }
  if (listTemplates(app, organizationId).length >= MAX_TEMPLATES) throw new SepareError(409, 'ai_agent_template_limit', `An organization keeps at most ${MAX_TEMPLATES} agent templates`, { hint: 'Delete templates nobody copies any more' })
  const now = nowIso()
  const t: AgentTemplate = { id: o.dryRun ? '(new)' : newId('agtpl'), organizationId, slug: c.slug, name: c.name, description: c.description, data: c.data, instructionsLocked: c.instructionsLocked, version: 1,
    createdBy: by(principal), updatedBy: by(principal), createdAt: now, updatedAt: now }
  if (o.dryRun) return { template: templateView(app, t), created: true, dryRun: true }
  stmt(app.admin.db, `INSERT INTO ai_agent_templates (id, organization_id, slug, name, description, data, instructions_locked, version, created_by, updated_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,1,?,?,?,?)`).run(t.id, organizationId, t.slug, t.name, t.description, JSON.stringify(t.data), t.instructionsLocked ? 1 : 0, t.createdBy, t.updatedBy, now, now)
  record(app, principal, 'ai.agent_template_created', t)
  return { template: templateView(app, t, { copies: true }), created: true }
}

/** Change a template: a new version. Copies keep what they copied (they take a newer text with updateFromTemplate). */
export function updateTemplate(app: App, principal: Principal, organizationId: string, idOrSlug: string, b: Record<string, unknown>, o: { dryRun?: boolean } = {}) {
  const prev = getTemplate(app, organizationId, idOrSlug)
  const c = checkTemplate(app, principal, b, prev)
  const changed = JSON.stringify([c.name, c.description, c.data, c.instructionsLocked]) !== JSON.stringify([prev.name, prev.description, prev.data, prev.instructionsLocked])
  const next: AgentTemplate = changed ? { ...prev, name: c.name, description: c.description, data: c.data, instructionsLocked: c.instructionsLocked, version: prev.version + 1, updatedBy: by(principal), updatedAt: nowIso() } : prev
  if (o.dryRun || !changed) return { template: templateView(app, next, { copies: true }), changed, ...(o.dryRun ? { dryRun: true } : {}) }
  stmt(app.admin.db, 'UPDATE ai_agent_templates SET name = ?, description = ?, data = ?, instructions_locked = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?')
    .run(next.name, next.description, JSON.stringify(next.data), next.instructionsLocked ? 1 : 0, next.version, next.updatedBy, next.updatedAt, prev.id)
  record(app, principal, 'ai.agent_template_updated', next, { locked: next.instructionsLocked })
  return { template: templateView(app, next, { copies: true }), changed }
}

/** Delete a template. Its copies stay as ordinary agents of their projects, and their instructions are no longer locked. */
export function deleteTemplate(app: App, principal: Principal, organizationId: string, idOrSlug: string, o: { dryRun?: boolean } = {}) {
  const t = getTemplate(app, organizationId, idOrSlug)
  const copies = copiesOf(app, t.id).length
  if (o.dryRun) return { deleted: false, dryRun: true, template: templateView(app, t), copies }
  stmt(app.admin.db, 'DELETE FROM ai_agent_templates WHERE id = ?').run(t.id)
  record(app, principal, 'ai.agent_template_deleted', t, { copies })
  return { deleted: true, id: t.id, slug: t.slug, copies }
}

function record(app: App, principal: Principal, action: 'ai.agent_template_created' | 'ai.agent_template_updated' | 'ai.agent_template_deleted', t: AgentTemplate, extra: Record<string, unknown> = {}) {
  app.activity.record({ action, category: 'settings', projectId: null, organizationId: t.organizationId, actor: principal, target: { type: 'ai_agent_template', id: t.id, label: t.name },
    details: { slug: t.slug, version: t.version, locked: t.instructionsLocked, ...extra } })
}

// ------------------------------------------------------------------------------------------------ in a project

/** The templates a project can copy: its organization's (none for a project without one). */
export function projectTemplates(app: App, projectId: string): AgentTemplate[] {
  const oid = app.admin.project(projectId)?.organizationId
  return oid ? listTemplates(app, oid) : []
}

/**
 * Copy a template into the project as a custom agent (project admins: createAgent checks the rest, including that the
 * agent never reaches more than the caller). `slug`, `name` and `enabled` may differ from the template's.
 */
export function instantiateTemplate(app: App, access: Access, b: Record<string, unknown>, o: { dryRun?: boolean } = {}) {
  requireModule(app, 'agents', access.projectId)
  const oid = app.admin.project(access.projectId)?.organizationId
  if (typeof b.template !== 'string' || !b.template) throw new SepareError(400, 'bad_request', 'template is required', { hint: 'The id or slug of one of the organization\'s agent templates (GET …/ai/agent-templates)' })
  const extra = Object.keys(b).filter((k) => !['template', 'slug', 'name', 'enabled'].includes(k))
  if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field ${extra[0]}`, { hint: 'template, slug, name, enabled; change the rest on the agent afterwards' })
  if (!oid) throw notFound(b.template)
  const t = getTemplate(app, oid, b.template)
  const body: Record<string, unknown> = { slug: b.slug ?? t.slug, name: b.name ?? t.name, description: t.description, enabled: b.enabled ?? false, ...t.data }
  const ref = { templateId: t.id, organizationId: oid, slug: t.slug, version: t.version, base: baseOf(t) }
  const r = withTemplateWrite(() => createAgent(app, access, body, { dryRun: o.dryRun, template: ref }))
  if (!o.dryRun) {
    app.activity.record({ action: 'ai.agent_template_copied', category: 'settings', projectId: access.projectId, organizationId: oid, actor: access, target: { type: 'ai_agent', id: r.agent.id, label: r.agent.name },
      details: { template: t.slug, templateId: t.id, version: t.version, agent: r.agent.slug, locked: t.instructionsLocked } })
  }
  return { ...r, template: { id: t.id, slug: t.slug, version: t.version, instructionsLocked: t.instructionsLocked } }
}

// ------------------------------------------------------------------------------------------------ update from template

/** The fields an update from the template takes (the rest of an agent is the project's). */
export const SYNCED_FIELDS = ['description', 'icon', 'role', 'tools', 'autonomy', 'requireApproval', 'budget', 'limits', 'instructions'] as const
export type SyncedField = (typeof SYNCED_FIELDS)[number]

const hashText = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex').slice(0, 32)}`
/** What a copy takes from a template now (instructions as a hash). */
export const baseOf = (t: AgentTemplate): TemplateBase => ({
  description: t.description, icon: t.data.icon ?? null, role: t.data.role, tools: t.data.tools, autonomy: t.data.autonomy, requireApproval: t.data.requireApproval,
  budget: t.data.budget ?? null, limits: t.data.limits ?? {}, instructions: hashText(t.data.instructions ?? ''),
})
/** The same fields of the agent now. */
const currentOf = (app: App, a: AgentProfile): Record<SyncedField, unknown> => ({
  description: a.description, icon: a.icon, role: a.role, tools: a.tools, autonomy: a.autonomy, requireApproval: a.requireApproval, budget: a.budget, limits: a.limits, instructions: agentInstructions(app, a.id),
})
/** Key order and the stored defaults do not make a difference. */
const norm = (field: SyncedField, v: unknown): string => {
  if (field === 'limits') { const o = (v ?? {}) as Record<string, unknown>; return JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]])) }
  if (field === 'tools') { const o = (v ?? {}) as AgentProfile['tools']; return JSON.stringify([o.toolsets ?? [], o.allow ?? [], o.deny ?? []]) }
  return JSON.stringify(v ?? null)
}
/** Limits are compared on the template's keys: a copy holds every limit, a template only those it sets. */
const sameValue = (field: SyncedField, a: unknown, b: unknown, keys?: string[]): boolean => {
  if (field === 'limits' && keys) { const pick = (o: unknown) => Object.fromEntries(keys.map((k) => [k, (o as Record<string, unknown> | null)?.[k]])); return norm(field, pick(a)) === norm(field, pick(b)) }
  return norm(field, a) === norm(field, b)
}

/**
 * What the copy last took: its recorded base, or for a copy made before bases were recorded its first saved version
 * (the template's values when it was copied). Instructions without a base count as not changed by the project (an
 * update always took them before).
 */
function baseFor(app: App, agent: AgentProfile): (Omit<TemplateBase, 'instructions'> & { instructions: string | null }) | null {
  if (agent.template?.base) return agent.template.base
  const r = stmt(app.admin.db, 'SELECT data FROM ai_agent_versions WHERE agent_id = ? ORDER BY version ASC LIMIT 1').get(agent.id) as { data: unknown } | undefined
  const v = parseJsonColumn<AgentProfile | null>(r?.data, null)
  if (!v) return null
  return { description: v.description, icon: v.icon, role: String(v.role ?? ''), tools: v.tools, autonomy: v.autonomy, requireApproval: v.requireApproval, budget: v.budget, limits: v.limits, instructions: null }
}

export interface TemplateChange { field: SyncedField; project: unknown; template: unknown; action: 'take' | 'keep'; why: 'template_changed' | 'project_override' | 'locked' | 'taken' }

/**
 * Update a copy from its template (project admins; the route checked admin and that the caller is not an agent). The
 * override rule is in this file's header. `take`: fields to take although the project changed them (or "all"). dryRun
 * checks the update with the agent's own validation and says what would change.
 */
export function updateFromTemplate(app: App, access: Access, agent: AgentProfile, o: { dryRun?: boolean; take?: unknown } = {}) {
  requireModule(app, 'agents', access.projectId)
  if (!agent.template) throw new SepareError(409, 'ai_agent_not_from_template', `The ${agent.name} agent was not copied from a template`, { hint: 'Change it on the agent' })
  const take = readTake(o.take)
  const t = getTemplate(app, agent.template.organizationId, agent.template.templateId)
  const tpl: Record<SyncedField, unknown> = { ...baseOf(t), instructions: t.data.instructions ?? '' }
  const now = currentOf(app, agent)
  const base = baseFor(app, agent)
  const limitKeys = Object.keys(t.data.limits ?? {})
  const changes: TemplateChange[] = []
  for (const field of SYNCED_FIELDS) {
    if (sameValue(field, now[field], tpl[field], limitKeys)) continue
    const baseValue = base ? (field === 'instructions' ? base.instructions : base[field]) : undefined
    const overridden = field === 'instructions'
      ? baseValue !== null && baseValue !== undefined && hashText(String(now.instructions)) !== baseValue
      : baseValue === undefined || !sameValue(field, now[field], baseValue, limitKeys)
    const locked = field === 'instructions' && t.instructionsLocked
    const action: TemplateChange['action'] = locked || !overridden || take === 'all' || take.includes(field) ? 'take' : 'keep'
    const why: TemplateChange['why'] = locked ? 'locked' : !overridden ? 'template_changed' : action === 'take' ? 'taken' : 'project_override'
    changes.push({ field, project: now[field], template: field === 'limits' ? { ...(now.limits as object), ...(tpl.limits as object) } : tpl[field], action, why })
  }
  const body: Record<string, unknown> = Object.fromEntries(changes.filter((c) => c.action === 'take').map((c) => [c.field, c.template]))
  const out = { from: agent.template.version, to: t.version, locked: t.instructionsLocked, changes, taken: changes.filter((c) => c.action === 'take').map((c) => c.field), kept: changes.filter((c) => c.action === 'keep').map((c) => c.field),
    instructionsChanged: changes.some((c) => c.field === 'instructions' && c.action === 'take') }
  const changed = out.taken.length > 0 || agent.template.version !== t.version
  // The agent's own checks (role within yours, autonomy auto only for an editor, …), on the dry run too.
  const via = { slug: t.slug, version: t.version }
  const r = withTemplateWrite(() => updateCustomAgent(app, access, agent, body, { dryRun: true, fromTemplate: via }))
  if (o.dryRun || !changed) return { ...out, changed, ...(o.dryRun ? { dryRun: true, agent: r.agent } : {}) }
  withTemplateWrite(() => updateCustomAgent(app, access, agent, body, { fromTemplate: via }))
  stmt(app.admin.db, 'UPDATE ai_agents SET template = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ ...agent.template, version: t.version, base: baseOf(t) }), nowIso(), agent.id)
  if (!out.taken.length) {
    // Nothing to take (every difference is the project's): the copy records the version it is up to date with.
    app.activity.record({ action: 'ai.agent_updated', category: 'settings', projectId: agent.projectId, actor: access, target: { type: 'ai_agent', id: agent.id, label: agent.name },
      summary: `Updated the ${agent.name} agent to version ${t.version} of its organization template (kept: ${out.kept.join(', ') || 'nothing'})`, details: { agent: agent.slug, fields: [], kept: out.kept, template: t.slug, templateVersion: t.version } })
  }
  return { ...out, changed, agent: customView(app, getAgent(app, agent.projectId, agent.id), access) }
}

function readTake(v: unknown): SyncedField[] | 'all' {
  if (v === undefined || v === null) return []
  if (v === 'all') return 'all'
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !(SYNCED_FIELDS as readonly string[]).includes(x))) {
    throw new SepareError(400, 'bad_request', 'take must be "all" or a list of fields', { details: { field: 'take' }, hint: `Fields: ${SYNCED_FIELDS.join(', ')}. The dry run lists which ones the project changed (action "keep")` })
  }
  return v as SyncedField[]
}

/** Is `b` a template body (an object)? For the routes. */
export const templateBody = (b: unknown): Record<string, unknown> => (isObj(b) ? b : {})
