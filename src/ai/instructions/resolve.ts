// TES-551 (M1): which instructions apply to one request (design §4.3). Pure: it takes the rows a project can see and
// the request, and returns them in the order the compiler appends them.
//
//  - Append is the default: every active instruction of every level that applies is included, general first.
//  - Replace is explicit: `replaces: "<slug>"` hides an inherited instruction with that slug (enabled false: switches
//    it off for this scope). A locked instruction is never hidden.
//  - Locked instructions (instance, organization) come first, in their own segment.
import { DEFAULT_SURFACES, LEVEL_ORDER, MAX_CATALOG, isExpired, type Instruction, type Surface } from './model.ts'

export interface ResolveScope {
  projectId: string
  organizationId: string | null
  /** The dataset of the request (null: none, e.g. an instance-wide preview). */
  dataset: string | null
  /** The agent whose instructions apply (null: none). */
  agentId: string | null
}
/** The task: the document type, the field (or fields) it writes, the locale; TES-777: the assistant's persona. */
export interface ResolveTask { type?: string | null; field?: string | null; fields?: string[]; locale?: string | null; persona?: string | null }

/** TES-551 (M4): expired: past its expiresAt. TES-777: other_persona: limited to personas that are not picked. */
export type HiddenReason = 'replaced' | 'switched_off' | 'disabled' | 'other_surface' | 'other_persona' | 'no_match' | 'pending' | 'expired'
export interface Resolved {
  locked: Instruction[]
  /** always, not locked, not agent: instance → organization → project → dataset. */
  inherited: Instruction[]
  /** always, of the agent. */
  agent: Instruction[]
  /** auto instructions that match the task. */
  auto: Instruction[]
  /** on_request instructions: titles and descriptions in the prompt, bodies on demand. */
  catalog: Instruction[]
  /** What does not apply, and why (the preview and the instruction lists show it). */
  hidden: { instruction: Instruction; reason: HiddenReason; by?: string }[]
  warnings: { code: string; message: string }[]
}

/** The rows of the scopes this request reaches (instance, its organization, project, dataset, agent). */
export function inScope(rows: Instruction[], s: ResolveScope): Instruction[] {
  return rows.filter((i) => i.level === 'instance'
    || (i.level === 'organization' && !!s.organizationId && i.organizationId === s.organizationId)
    || (i.level === 'project' && i.projectId === s.projectId)
    || (i.level === 'dataset' && !!s.dataset && i.scopeId === `${s.projectId}/${s.dataset}`)
    || (i.level === 'agent' && !!s.agentId && i.agentId === s.agentId))
}

const ordered = (rows: Instruction[]) => [...rows].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))

/** Does an instruction reach this surface (its applies_to.surfaces, else the default list)? */
export const reachesSurface = (i: Instruction, surface: Surface) => (i.appliesTo.surfaces?.length ? i.appliesTo.surfaces : DEFAULT_SURFACES).includes(surface)

/** Does an auto instruction match the task? Every condition it names must hold; a task without that fact never matches. */
export function matchesTask(i: Instruction, t: ResolveTask): boolean {
  const a = i.appliesTo
  if (a.types?.length && !(t.type && a.types.includes(t.type))) return false
  const fields = t.fields ?? (t.field ? [t.field] : [])
  if (a.fields?.length && !fields.some((x) => a.fields!.some((f) => x === f || x.startsWith(`${f}.`)))) return false
  if (a.locales?.length && !(t.locale && a.locales.includes(t.locale))) return false
  return !!(a.types?.length || a.fields?.length || a.locales?.length)
}

/** Apply replace and switch-off: which rows stay, and which are hidden by whom. */
export function effectiveRows(rows: Instruction[]): { kept: Instruction[]; hidden: Resolved['hidden']; warnings: Resolved['warnings'] } {
  const all = ordered(rows)
  const hidden: Resolved['hidden'] = []
  const warnings: Resolved['warnings'] = []
  const gone = new Set<string>()
  const now = Date.now()
  for (const r of all) {
    if (r.status !== 'active' || !r.replaces || isExpired(r, now)) continue
    for (const t of all) {
      if (t.id === r.id || t.slug !== r.replaces || LEVEL_ORDER[t.level] >= LEVEL_ORDER[r.level] || gone.has(t.id)) continue
      if (t.locked) { warnings.push({ code: 'ai_instruction_locked', message: `"${r.title}" (${r.level}) cannot replace the locked ${t.level} instruction "${t.title}"; both apply` }); continue }
      gone.add(t.id)
      hidden.push({ instruction: t, reason: r.enabled ? 'replaced' : 'switched_off', by: r.id })
    }
  }
  const kept: Instruction[] = []
  for (const r of all) {
    if (gone.has(r.id)) continue
    if (r.status !== 'active') { hidden.push({ instruction: r, reason: 'pending' }); continue }
    if (isExpired(r, now)) { hidden.push({ instruction: r, reason: 'expired' }); continue }
    // A switch-off row (replaces + enabled false) is an override, not an instruction of its own.
    if (!r.enabled) { if (!r.replaces) hidden.push({ instruction: r, reason: 'disabled' }); continue }
    kept.push(r)
  }
  return { kept, hidden, warnings }
}

/** The instructions of one request, bucketed for the compiler. */
export function resolveInstructions(rows: Instruction[], scope: ResolveScope, surface: Surface, task: ResolveTask = {}): Resolved {
  const { kept, hidden, warnings } = effectiveRows(inScope(rows, scope))
  const out: Resolved = { locked: [], inherited: [], agent: [], auto: [], catalog: [], hidden, warnings }
  for (const i of kept) {
    if (!reachesSurface(i, surface)) { out.hidden.push({ instruction: i, reason: 'other_surface' }); continue }
    if (i.appliesTo.personas?.length && !(task.persona && i.appliesTo.personas.includes(task.persona))) { out.hidden.push({ instruction: i, reason: 'other_persona' }); continue }
    if (i.activation === 'on_request') out.catalog.push(i)
    else if (i.activation === 'auto') { if (matchesTask(i, task)) out.auto.push(i); else out.hidden.push({ instruction: i, reason: 'no_match' }) }
    else if (i.locked) out.locked.push(i)
    else if (i.level === 'agent') out.agent.push(i)
    else out.inherited.push(i)
  }
  // TES-551 review: one entry per slug (a locked one wins, else the most specific), the most specific first when the
  // catalog is too long. A slug read with read_instruction returns the entry the catalog shows.
  const bySlug = new Map<string, Instruction>()
  for (const i of out.catalog) { const cur = bySlug.get(i.slug); if (!cur || (!cur.locked && (i.locked || LEVEL_ORDER[i.level] >= LEVEL_ORDER[cur.level]))) bySlug.set(i.slug, i) }
  out.catalog = out.catalog.filter((i) => bySlug.get(i.slug) === i).reverse().slice(0, MAX_CATALOG)
  return out
}

/**
 * One instruction by slug for a reader (read_instruction, the skill resource, {{instruction:<slug>}}): a locked one
 * always wins (TES-551 review: a lower level can never shadow binding policy by reusing its slug), else the most specific.
 */
export function instructionBySlug(rows: Instruction[], scope: ResolveScope, slug: string, surface?: Surface): Instruction | null {
  const { kept } = effectiveRows(inScope(rows, scope))
  const hits = kept.filter((i) => i.slug === slug && (!surface || reachesSurface(i, surface)))
  return hits.find((i) => i.locked) ?? hits[hits.length - 1] ?? null
}
