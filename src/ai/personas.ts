// TES-777: personas of the Studio assistant. A persona changes how the assistant answers and what it starts with:
// its guidance, the toolsets it loads first, its starter prompts and the model effort. It never changes who acts: the
// same person's access, the same autonomy (edits are proposals, other changes cards). Custom agents stay agents.
//
//   - Built-in (code): Separe (the default, always on), Short, Detailed and Technical. All ship on.
//   - Plugins: `provides.personas` in a plugin's manifest, only where the plugin is on (projects).
//   - Own: instance, organization and project admins define their own at their level; editors only pick.
//
// Behaviour beyond the built-in guidance lives in ordinary instructions with `appliesTo.personas` (versions, levels,
// locking and the one compiler). The on/off switch is the three-level switch of src/lib/switches.ts (one stored shape,
// `{ "<persona>": true | false }`); the default is set at the same levels, the most specific level wins.
//
//   instance      app.admin.settings `instance.personas`   { list?, enabled?, default? }
//   organization  organization.settings.personas
//   project       project.settings.personas
//
// The instance scope of the assistant (outside projects) offers the built-ins and the instance's own personas.
// The person's choice is stored on the conversation (ai_threads.persona); their last choice is their default.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { mergeSwitchMap, organizationOfProject, organizationSwitchMap, readSwitchMap, resolveSwitch, type SwitchMap, type SwitchSource } from '../lib/switches.ts'
import { pluginEnabled } from '../plugins/enablement.ts'

export type PersonaEffort = 'low' | 'medium' | 'high'
export const PERSONA_EFFORTS: readonly PersonaEffort[] = ['low', 'medium', 'high']
export type PersonaLevel = 'instance' | 'organization' | 'project'
export type PersonaSource = 'builtin' | 'plugin' | PersonaLevel

/** What a persona is: the record an admin defines (and a plugin or the platform ships). */
export interface PersonaDef {
  id: string
  name: string
  description: string
  icon?: string | null
  effort?: PersonaEffort | null
  /** Toolsets loaded from the first message (load_tools without the call). */
  toolsets?: string[]
  /** Starter prompts of the empty chat. */
  starters?: string[]
}
/** A persona as a level sees it: where it comes from, whether it is on, and its built-in guidance. */
export interface Persona extends PersonaDef {
  source: PersonaSource
  plugin?: string
  /** The built-in or plugin guidance in the prompt (own personas have their instructions instead). */
  guidance?: string
  enabled: boolean
  /** The level that decided `enabled`. */
  switchSource: SwitchSource
}
interface Stored { list?: PersonaDef[]; enabled?: SwitchMap; default?: string }

export const DEFAULT_PERSONA = 'separe'
const ID = /^[a-z][a-z0-9-]{1,39}$/
const MAX_OWN = 20
const MAX_STARTERS = 6
const MAX_TEXT = { name: 40, description: 160, starter: 160, icon: 40 } as const

/** The built-ins: Separe is the platform's own voice (no guidance beyond the platform rules). */
export const BUILTIN_PERSONAS: readonly (PersonaDef & { guidance: string })[] = [
  { id: 'separe', name: 'Separe', description: 'Universal: short and to the point', icon: 'sparkles', guidance: '' },
  { id: 'short', name: 'Short', description: 'One-line answers', icon: 'zap', effort: 'low',
    guidance: 'Answer in one or two sentences. No lists, headings, preambles or summaries unless the person asks; offer more only when they ask for it.' },
  { id: 'detailed', name: 'Detailed', description: 'Explains and teaches', icon: 'book-open', effort: 'high',
    guidance: 'Explain the why and the how: the steps in order, a short example, and the trade-offs worth knowing. Name the Separe documentation you used. Use short sections when the answer is long.',
    starters: ['Explain how drafts and publishing work', 'How do releases work?', 'What can the assistant do for me?'] },
  { id: 'technical', name: 'Technical', description: 'Ids, GROQ, API and schema', icon: 'code', toolsets: ['schema'],
    guidance: 'Answer for a developer: name document and type ids, field paths, GROQ queries, HTTP routes and MCP tools, with code blocks. Skip the basics.',
    starters: ['Write a GROQ query for the latest published posts', 'Which HTTP route lists documents?', 'Show the fields of the post type'] },
]
const BUILTIN_IDS = new Set(BUILTIN_PERSONAS.map((p) => p.id))

const invalid = (field: string, message: string, hint?: string) =>
  new SepareError(400, 'invalid_persona', `${field}: ${message}`, { details: { field }, hint: hint ?? 'A persona is { id, name, description, icon?, effort?: low | medium | high, toolsets?, starters? }' })

function strList(field: string, v: unknown, max: number, maxLen: number): string[] | undefined {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw invalid(field, 'must be a list of strings')
  const l = (v as string[]).map((x) => x.trim()).filter(Boolean)
  if (l.length > max) throw invalid(field, `at most ${max}`)
  const long = l.find((x) => x.length > maxLen)
  if (long) throw invalid(field, `each at most ${maxLen} characters`)
  return l.length ? l : undefined
}

/** Check one persona an admin defines. `toolsets`: the valid toolset names (null: not checked, for a stored entry). */
export function checkPersona(v: unknown, toolsets: readonly string[] | null): PersonaDef {
  if (!isObj(v)) throw invalid('persona', 'must be an object')
  const extra = Object.keys(v).filter((k) => !['id', 'name', 'description', 'icon', 'effort', 'toolsets', 'starters'].includes(k))
  if (extra.length) throw invalid(extra[0], 'unknown field')
  const id = String(v.id ?? '').trim()
  if (!ID.test(id)) throw invalid('id', 'lower-case letters, digits and hyphens, 2 to 40, starting with a letter', 'For example "seo-writer"')
  if (BUILTIN_IDS.has(id)) throw invalid('id', `"${id}" is a built-in persona`, 'Pick another id; add instructions with appliesTo.personas to change how a built-in answers')
  const name = typeof v.name === 'string' ? v.name.trim() : ''
  if (!name || name.length > MAX_TEXT.name) throw invalid('name', `required, at most ${MAX_TEXT.name} characters`)
  const description = typeof v.description === 'string' ? v.description.trim() : ''
  if (description.length > MAX_TEXT.description) throw invalid('description', `at most ${MAX_TEXT.description} characters`)
  if (v.icon !== undefined && v.icon !== null && (typeof v.icon !== 'string' || v.icon.length > MAX_TEXT.icon)) throw invalid('icon', `a short icon name, at most ${MAX_TEXT.icon} characters`)
  if (v.effort !== undefined && v.effort !== null && !PERSONA_EFFORTS.includes(v.effort as PersonaEffort)) throw invalid('effort', 'low, medium or high', 'Leave it out for the model\'s default')
  const ts = strList('toolsets', v.toolsets, 8, 40)
  const unknown = toolsets ? ts?.find((t) => !toolsets.includes(t)) : undefined
  if (unknown) throw invalid('toolsets', `unknown toolset "${unknown}"`, `Toolsets: ${toolsets!.join(', ')}`)
  const starters = strList('starters', v.starters, MAX_STARTERS, MAX_TEXT.starter)
  return { id, name, description, ...(v.icon ? { icon: String(v.icon) } : {}), ...(v.effort ? { effort: v.effort as PersonaEffort } : {}), ...(ts ? { toolsets: ts } : {}), ...(starters ? { starters } : {}) }
}

/** A stored level, read defensively (an entry that no longer checks is skipped). */
function readStored(v: unknown): Stored {
  if (!isObj(v)) return {}
  const list: PersonaDef[] = []
  if (Array.isArray(v.list)) for (const x of v.list) { try { list.push(checkPersona(x, null)) } catch { /* skipped */ } }
  return { ...(list.length ? { list } : {}), ...(readSwitchMap(v.enabled) ? { enabled: readSwitchMap(v.enabled)! } : {}), ...(typeof v.default === 'string' && v.default ? { default: v.default } : {}) }
}

const INSTANCE_KEY = 'instance.personas'
const storedAt = (app: App, level: PersonaLevel, id: string | null): Stored => {
  if (level === 'instance') return readStored(app.admin.settings.get(INSTANCE_KEY))
  if (level === 'organization') return readStored(id ? app.identity?.orgs.get(id)?.settings.personas : null)
  return readStored(id ? app.admin.project(id)?.settings.personas : null)
}

/** A plugin's personas (its manifest's provides.personas), checked like an admin's. */
function pluginPersonas(app: App, projectId: string): Persona[] {
  const out: Persona[] = []
  for (const [name, lp] of app.plugins.plugins) {
    const list = isObj(lp.manifest?.provides) ? (lp.manifest!.provides as Record<string, unknown>).personas : undefined
    if (!Array.isArray(list) || !pluginEnabled(app, name, { projectId })) continue
    for (const x of list) {
      try {
        const def = checkPersona(isObj(x) ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'guidance')) : x, null)
        out.push({ ...def, source: 'plugin', plugin: name, guidance: isObj(x) && typeof x.guidance === 'string' ? x.guidance.slice(0, 2000) : '', enabled: true, switchSource: 'default' })
      } catch { /* a bad entry is skipped (the plugin's own check reports it) */ }
    }
  }
  return out
}

/** Where personas are asked for: a project (with its organization), an organization, or the instance. */
export type PersonaAt = { projectId: string } | { organizationId: string } | Record<string, never>

export interface PersonaView {
  /** Every persona at this place, on or off, in order: built-ins, plugins, the server's, the organization's, the project's. */
  personas: Persona[]
  /** The default of this place (an enabled persona; Separe when the stored one is off or gone). */
  default: string
}

/** The personas of a place, resolved across the levels. */
export function personasAt(app: App, at: PersonaAt): PersonaView {
  const projectId = 'projectId' in at ? at.projectId : null
  const organizationId = projectId ? organizationOfProject(app, projectId) : 'organizationId' in at ? at.organizationId : null
  const inst = storedAt(app, 'instance', null)
  const org = organizationId ? storedAt(app, 'organization', organizationId) : null
  const proj = projectId ? storedAt(app, 'project', projectId) : null
  const defs: Persona[] = [
    ...BUILTIN_PERSONAS.map((p) => ({ ...p, source: 'builtin' as const })),
    ...(projectId ? pluginPersonas(app, projectId) : []),
    ...(inst.list ?? []).map((p) => ({ ...p, source: 'instance' as const })),
    ...(org?.list ?? []).map((p) => ({ ...p, source: 'organization' as const })),
    ...(proj?.list ?? []).map((p) => ({ ...p, source: 'project' as const })),
  ].map((p) => ({ ...p, enabled: true, switchSource: 'default' as SwitchSource }))
  const seen = new Set<string>()
  const personas: Persona[] = []
  for (const p of defs) {
    if (seen.has(p.id)) continue // the first wins: a built-in, then the higher level
    seen.add(p.id)
    const s = p.id === DEFAULT_PERSONA ? { enabled: true, source: 'default' as SwitchSource }
      : resolveSwitch(p.id, { instance: inst.enabled ?? null, ...(organizationId ? { organization: org?.enabled ?? null } : {}), ...(projectId ? { project: proj?.enabled ?? null } : {}) }, { instance: true })
    personas.push({ ...p, enabled: s.enabled, switchSource: s.source })
  }
  const on = (id: string | undefined) => (id && personas.some((p) => p.id === id && p.enabled) ? id : undefined)
  return { personas, default: on(proj?.default) ?? on(org?.default) ?? on(inst.default) ?? DEFAULT_PERSONA }
}

/** The instance scope of the assistant: the built-ins and the server's own personas. */
export const instancePersonas = (app: App): PersonaView => personasAt(app, {})

/** What one level stores, for its settings screen. */
export function storedPersonas(app: App, level: PersonaLevel, id: string | null): Required<Pick<Stored, 'list' | 'enabled'>> & { default: string | null } {
  const s = storedAt(app, level, id)
  return { list: s.list ?? [], enabled: s.enabled ?? {}, default: s.default ?? null }
}

export interface PersonaChange {
  /** This level's own personas (replaces the list). */
  personas?: unknown
  /** `{ "<persona>": true | false | null }`: null removes this level's decision. */
  enabled?: unknown
  /** The default of this level; null removes it. */
  default?: unknown
}

/** Change one level's personas: validated against what the level sees; `dryRun` saves nothing. */
export function setPersonas(app: App, level: PersonaLevel, id: string | null, change: PersonaChange, o: { dryRun?: boolean; /** The valid toolset names (null: not checked). */ toolsets: readonly string[] | null }) {
  const extra = Object.keys(change).filter((k) => !['personas', 'enabled', 'default'].includes(k))
  if (extra.length) throw invalid(extra[0], 'unknown field', 'Send { personas?, enabled?, default? }')
  const cur = storedAt(app, level, id)
  let list = cur.list ?? []
  if (change.personas !== undefined) {
    if (!Array.isArray(change.personas)) throw invalid('personas', 'must be a list of personas')
    if (change.personas.length > MAX_OWN) throw invalid('personas', `at most ${MAX_OWN} at one level`)
    list = change.personas.map((p) => checkPersona(p, o.toolsets))
    const dup = list.find((p, i) => list.findIndex((x) => x.id === p.id) !== i)
    if (dup) throw invalid('personas', `the id "${dup.id}" is used twice`)
  }
  // What this level would see after the change (the personas of the levels above, and its own new list).
  const at: PersonaAt = level === 'project' ? { projectId: id! } : level === 'organization' ? { organizationId: id! } : {}
  const above = personasAt(app, at).personas.filter((p) => p.source !== level)
  const taken = list.find((p) => above.some((x) => x.id === p.id))
  if (taken) throw invalid('personas', `the id "${taken.id}" is already a persona here (${above.find((x) => x.id === taken.id)!.source})`, 'Pick another id')
  const known = new Set([...above.map((p) => p.id), ...list.map((p) => p.id)])
  let enabled = cur.enabled ?? null
  if (change.enabled !== undefined && change.enabled !== null) {
    if (!isObj(change.enabled)) throw invalid('enabled', 'must be { "<persona>": true | false | null }')
    const changes = change.enabled as Record<string, unknown>
    const bad = Object.entries(changes).find(([, v]) => typeof v !== 'boolean' && v !== null)
    if (bad) throw invalid(`enabled.${bad[0]}`, 'true, false or null')
    const missing = Object.keys(changes).find((k) => !known.has(k))
    if (missing) throw personaNotFound(missing, [...known])
    if (changes[DEFAULT_PERSONA] === false) throw new SepareError(400, 'invalid_persona', 'Separe cannot be switched off: there is always a working default', { details: { field: `enabled.${DEFAULT_PERSONA}` }, hint: 'Pick another default instead; Separe stays available' })
    // An organization turns personas off for its projects; it cannot turn on what the server keeps off (src/lib/switches.ts).
    enabled = level === 'organization' ? organizationSwitchMap(enabled, changes as Record<string, boolean | null>) : mergeSwitchMap(enabled, changes as Record<string, boolean | null>)
  }
  // Ids no longer defined anywhere here leave the map.
  if (enabled) enabled = Object.fromEntries(Object.entries(enabled).filter(([k]) => known.has(k)))
  let def = cur.default ?? null
  if (change.default !== undefined) {
    if (change.default !== null && typeof change.default !== 'string') throw invalid('default', 'a persona id or null')
    def = (change.default as string | null) || null
    if (def && !known.has(def)) throw personaNotFound(def, [...known])
  }
  if (def && !known.has(def)) def = null
  const next: Stored = { ...(list.length ? { list } : {}), ...(enabled && Object.keys(enabled).length ? { enabled } : {}), ...(def ? { default: def } : {}) }
  if (def && next.enabled?.[def] === false) throw new SepareError(409, 'persona_disabled', `The default "${def}" is switched off here`, { details: { persona: def }, hint: 'Switch it on, or pick another default' })
  const changed = JSON.stringify(next) !== JSON.stringify(cur)
  if (!o.dryRun && changed) write(app, level, id, Object.keys(next).length ? next : null)
  return { stored: storedOf(next), changed }
}
const storedOf = (s: Stored) => ({ list: s.list ?? [], enabled: s.enabled ?? {}, default: s.default ?? null })

function write(app: App, level: PersonaLevel, id: string | null, v: Stored | null) {
  if (level === 'instance') { app.admin.settings.set(INSTANCE_KEY, v); return }
  if (level === 'organization') {
    const orgs = app.identity.orgs
    const org = orgs.get(id!)
    if (!org) return
    const { personas: _old, ...rest } = org.settings
    orgs.update(id!, { settings: v ? { ...rest, personas: v } : rest })
    return
  }
  app.admin.updateProject(id!, { settings: { personas: v } as never })
}

export const personaNotFound = (id: string, known: string[]) =>
  new SepareError(404, 'persona_not_found', `No persona "${id}" here`, { details: { persona: id, available: known }, hint: `Personas here: ${known.join(', ')}` })

/**
 * The persona of one assistant turn: the one asked for (it must exist and be on here), else the conversation's (while
 * it is still on), else the person's last choice in this scope (when it is on here), else this place's default.
 */
export function pickPersona(view: PersonaView, o: { requested?: string | null; conversation?: string | null; last?: string | null }): Persona {
  const byId = (id: string | null | undefined) => (id ? view.personas.find((p) => p.id === id) : undefined)
  if (o.requested) {
    const p = byId(o.requested)
    if (!p) throw personaNotFound(o.requested, view.personas.filter((x) => x.enabled).map((x) => x.id))
    if (!p.enabled) throw new SepareError(409, 'persona_disabled', `The persona "${p.name}" is switched off here`, { details: { persona: p.id }, hint: `Pick another: ${view.personas.filter((x) => x.enabled).map((x) => x.id).join(', ')}` })
    return p
  }
  for (const id of [o.conversation, o.last, view.default]) { const p = byId(id); if (p?.enabled) return p }
  return byId(DEFAULT_PERSONA)!
}

/** The persona's segment of the system prompt (empty for Separe: the platform rules are its voice). */
export function personaText(p: Persona): string {
  const what = p.guidance || p.description
  if (p.id === DEFAULT_PERSONA || !what) return ''
  return `Answer as "${p.name}" (the persona the person picked; it changes how you answer, never what you may do): ${what}`
}

/** The public shape (status routes, get_project_context): what a person picks from. */
export const personaRow = (p: Persona) => ({ id: p.id, name: p.name, description: p.description, icon: p.icon ?? null, effort: p.effort ?? null, toolsets: p.toolsets ?? [], starters: p.starters ?? [], source: p.source, ...(p.plugin ? { plugin: p.plugin } : {}), enabled: p.enabled, switchSource: p.switchSource })
