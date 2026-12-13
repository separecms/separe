// TES-551 (M1): Instructions, the layered guidance every AI surface compiles into its prompt (internal/ai-foundation-
// design.md §4). One entity replaces the assistant persona, the house rules (settings.agentInstructions) and the AI
// context entries. An instruction has a level (who wrote it and for whom), an activation (when it is part of a prompt)
// and a Markdown body.
//
//   level        instance | organization | project | dataset | agent | user (platform: Separe's rules, in code)
//                user (M4): a person's own preferences, for that person only (src/ai/memory.ts)
//   activation   always      part of the system prompt of every surface it applies to
//                auto        part of the task's context when applies_to matches the document type, the field or the locale
//                on_request  only its title and description are listed (a catalog); the body is read with read_instruction
//                            (the Agent Skills idea: an MCP client sees it as separe://<project>/skill/<slug>)
//   locked       instance and organization only: no lower level can replace it or switch it off
//   replaces     the slug of an inherited, unlocked instruction this one hides (enabled false: switches it off here)
//
// Instructions advise; permissions enforce. A locked instruction is guaranteed to be in the prompt, not to be obeyed.
import { SepareError } from '../../lib/errors.ts'

export const INSTRUCTION_LEVELS = ['instance', 'organization', 'project', 'dataset', 'agent', 'user'] as const
export type InstructionLevel = (typeof INSTRUCTION_LEVELS)[number]
/** From the most general to the most specific (the order instructions are appended in). */
export const LEVEL_ORDER: Record<InstructionLevel | 'platform', number> = { platform: 0, instance: 1, organization: 2, project: 3, dataset: 4, agent: 5, user: 6 }
/** The levels whose instructions can be locked. */
export const LOCKABLE_LEVELS: readonly InstructionLevel[] = ['instance', 'organization']

export const ACTIVATIONS = ['always', 'auto', 'on_request'] as const
export type Activation = (typeof ACTIVATIONS)[number]

/**
 * Where a model call happens. assistant: the Studio assistant; agent_run: custom agent runs (M2); action: the AI
 * actions, saved actions and the ai.action / ai.saved_action steps; automation: ai.classify and ai.extract; translation:
 * the translation workflow's AI provider; plugin: ctx.llm; mcp: what external agents read (initialize, the resource,
 * get_project_context).
 */
export const SURFACES = ['assistant', 'agent_run', 'action', 'automation', 'translation', 'plugin', 'mcp'] as const
export type Surface = (typeof SURFACES)[number]
/**
 * The surfaces an instruction without applies_to.surfaces reaches: every one but `automation`, because tone rules
 * distort labels and extracted data (an instruction lists "automation" to reach ai.classify and ai.extract).
 */
export const DEFAULT_SURFACES: readonly Surface[] = SURFACES.filter((s) => s !== 'automation')

export const ORIGINS = ['person', 'agent', 'code', 'platform'] as const
export type Origin = (typeof ORIGINS)[number]

/** TES-777: personas limits an instruction to the assistant while one of these personas is picked (src/ai/personas.ts). */
export interface AppliesTo { surfaces?: Surface[]; types?: string[]; fields?: string[]; locales?: string[]; personas?: string[] }
const PERSONA_ID = /^[a-z][a-z0-9-]{1,39}$/

export interface Instruction {
  id: string
  slug: string
  title: string
  description: string
  body: string
  level: InstructionLevel
  /** "instance", the organization id, the project id, "<project>/<dataset>", the agent id or (user) the person's id. */
  scopeId: string
  organizationId: string | null
  projectId: string | null
  dataset: string | null
  agentId: string | null
  /** TES-551 (M4): the person of a user-level instruction. */
  userId: string | null
  activation: Activation
  appliesTo: AppliesTo
  locked: boolean
  replaces: string | null
  enabled: boolean
  status: 'active' | 'pending'
  origin: Origin
  version: number
  createdBy: string | null
  updatedBy: string | null
  createdAt: string
  updatedAt: string
  /** TES-551 (M4): when it was last in a compiled prompt or read (null: never since 0.93). */
  lastUsedAt: string | null
  /** TES-551 (M4): after this it is in no prompt; a pending proposal is deleted then (30 days after it was proposed). */
  expiresAt: string | null
  /** TES-551 (M4): who proposed it and why (agent proposals; kept after the accept). */
  proposal: ProposalInfo | null
}

/** TES-551 (M4): where a proposed instruction came from. Never the text (that is the instruction). */
export interface ProposalInfo {
  /** The principal key of the proposer (user:<id>, token:<id>) and its label ("Ada via AI", "SEO reviewer"). */
  by: string | null; byLabel: string | null
  /** The person behind the proposing credential (a session, a personal agent token, an OAuth grant): erasure and export. */
  userId?: string | null
  /** assistant (the Studio assistant offered it), agent_run, mcp; review (TES-771): a person's reason for rejecting AI work in Tasks. */
  via: 'assistant' | 'agent_run' | 'mcp' | 'review'
  agent?: string | null; runId?: string | null; threadId?: string | null
  /** The project it was proposed in (user-level proposals have no project of their own). */
  projectId?: string | null
  reason?: string | null
  at: string
  /** What the checks noticed but allowed (a person proposing: text that looks like personal data). */
  warnings?: { code: string; message: string }[]
}

/** One saved version of an instruction (ai_instruction_versions). */
export interface InstructionVersion {
  instructionId: string; version: number; title: string; description: string; body: string; activation: Activation
  appliesTo: AppliesTo; locked: boolean; enabled: boolean; replaces: string | null; savedBy: string | null; savedAt: string
}

// ------------------------------------------------------------------------------------------------ budgets (§4.4)
/** Characters of one body (always and auto). */
export const MAX_BODY = 8_000
/** Characters of an on-request body (read only when asked). */
export const MAX_ON_REQUEST_BODY = 32_000
/** Always-on characters of one compiled prompt, across every level (about 6,000 tokens). */
export const MAX_ALWAYS_CHARS = 24_000
/** Entries of the on-request catalog shown in a prompt (the most specific ones first). */
export const MAX_CATALOG = 60
/** Characters of compiled instructions in MCP initialize.instructions (the rest: get_project_context and resources). */
export const MAX_MCP_CHARS = 12_000
/** Instructions per scope. */
export const MAX_PER_SCOPE = 100
/** Versions kept per instruction (the oldest beyond it are pruned). */
export const MAX_VERSIONS = 100
export const MAX_TITLE = 80
export const MAX_DESCRIPTION = 500
/** TES-551 (M4): characters of one user preference, and of all always-on preferences of one person together. */
export const MAX_USER_BODY = 2_000
export const MAX_USER_CHARS = 4_000
/** TES-551 (M4): preferences per person. */
export const MAX_PER_USER = 20
/** Characters ÷ 4: the token estimate the preview shows. */
export const tokensOf = (chars: number) => Math.ceil(chars / 4)

const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/
/** A slug from a title ("Brand voice" → "brand-voice"). */
export const slugOf = (title: string) => title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'instruction'

const invalid = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_ai_instruction', `${field}: ${message}`, {
  details: { field }, hint: hint ?? 'docs/guides/ai-instructions.md explains each field; GET …/ai/instructions lists the instructions of a scope',
})

/** What a create or update may set. */
export interface InstructionInput {
  slug?: string; title?: string; description?: string; body?: string; activation?: Activation; appliesTo?: AppliesTo | null
  locked?: boolean; replaces?: string | null; enabled?: boolean
  /** TES-551 (M4): an ISO date-time after which it is in no prompt (null: never). */
  expiresAt?: string | null
}
const INPUT_KEYS = ['slug', 'title', 'description', 'body', 'activation', 'appliesTo', 'locked', 'replaces', 'enabled', 'expiresAt']
/** Keys a client may send back unchanged (the instruction as GET returns it); they are ignored. */
const READ_ONLY_KEYS = ['id', 'level', 'scopeId', 'organizationId', 'projectId', 'dataset', 'agentId', 'agent', 'userId', 'status', 'origin', 'version', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt', 'state', 'dryRun', 'chars', 'tokensEst', 'lastUsedAt', 'proposal', 'expired']

const strList = (field: string, v: unknown, max = 50): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) throw invalid(field, 'must be a list of names')
  if (v.length > max) throw invalid(field, `at most ${max} entries`)
  return [...new Set(v.map((x) => (x as string).trim()))]
}

/** Check applies_to: known surfaces; types, fields and locales as lists of names; personas as persona ids. */
export function checkAppliesTo(v: unknown): AppliesTo {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw invalid('appliesTo', 'must be { surfaces?, types?, fields?, locales?, personas? }', 'For example { "types": ["product"] } or { "surfaces": ["assistant", "mcp"] }')
  const o = v as Record<string, unknown>
  const extra = Object.keys(o).filter((k) => !['surfaces', 'types', 'fields', 'locales', 'personas'].includes(k))
  if (extra.length) throw invalid(`appliesTo.${extra[0]}`, 'unknown field (surfaces, types, fields, locales, personas)')
  const out: AppliesTo = {}
  if (o.surfaces !== undefined) {
    const s = strList('appliesTo.surfaces', o.surfaces)
    const bad = s.find((x) => !(SURFACES as readonly string[]).includes(x))
    if (bad) throw invalid('appliesTo.surfaces', `${JSON.stringify(bad)} is not a surface`, `Surfaces: ${SURFACES.join(', ')}`)
    if (s.length) out.surfaces = s as Surface[]
  }
  for (const k of ['types', 'fields', 'locales'] as const) if (o[k] !== undefined) { const l = strList(`appliesTo.${k}`, o[k]); if (l.length) out[k] = l }
  if (o.personas !== undefined) {
    const l = strList('appliesTo.personas', o.personas)
    const bad = l.find((x) => !PERSONA_ID.test(x))
    if (bad) throw invalid('appliesTo.personas', `${JSON.stringify(bad)} is not a persona id`, 'Persona ids are lower-case, like "short" or "seo-writer"; get_project_context lists them')
    if (l.length) out.personas = l
  }
  return out
}

/**
 * Validate a create (prev null) or an update (the fields given replace prev's). Level rules: lock only at instance and
 * organization; auto needs a condition; on_request needs a description (the agent decides from it).
 */
export function checkInstruction(level: InstructionLevel, body: Record<string, unknown>, prev: Instruction | null): Required<Omit<InstructionInput, 'appliesTo' | 'replaces' | 'expiresAt'>> & { appliesTo: AppliesTo; replaces: string | null; expiresAt: string | null } {
  const unknown = Object.keys(body).filter((k) => !INPUT_KEYS.includes(k) && !READ_ONLY_KEYS.includes(k))
  if (unknown.length) throw invalid(unknown[0], `unknown field (fields: ${INPUT_KEYS.join(', ')})`)
  const get = <K extends keyof Instruction>(k: K): unknown => (k in body ? body[k] : prev?.[k])
  const title = typeof get('title') === 'string' ? (get('title') as string).trim() : ''
  if (!title || title.length > MAX_TITLE) throw invalid('title', `must be 1 to ${MAX_TITLE} characters`, 'For example "Brand voice" or "Product pages"')
  let slug = typeof get('slug') === 'string' && get('slug') ? String(get('slug')) : prev?.slug ?? slugOf(title)
  if (prev && 'slug' in body && body.slug !== prev.slug) throw invalid('slug', 'cannot change after the instruction is created', 'Create a new instruction with the new slug and delete this one')
  if (!SLUG.test(slug)) throw invalid('slug', 'must be 1 to 48 lowercase letters, digits and "-" (it is what {{instruction:<slug>}} and replaces name)', 'Leave it out to make one from the title')
  slug = slug.slice(0, 48)
  const activation = (get('activation') ?? 'always') as Activation
  if (!(ACTIVATIONS as readonly unknown[]).includes(activation)) throw invalid('activation', `must be one of ${ACTIVATIONS.join(', ')}`)
  const description = typeof get('description') === 'string' ? (get('description') as string).trim() : ''
  if (description.length > MAX_DESCRIPTION) throw invalid('description', `is ${description.length} characters; at most ${MAX_DESCRIPTION}`)
  if (activation === 'on_request' && !description) throw invalid('description', 'is required for on_request instructions: the model decides from it when to read the body', 'One sentence: when this instruction is useful')
  const raw = get('body')
  if (typeof raw !== 'string' || !raw.trim()) throw invalid('body', 'must be the instruction text (Markdown)')
  const max = activation === 'on_request' ? MAX_ON_REQUEST_BODY : MAX_BODY
  if (raw.length > max) throw invalid('body', `is ${raw.length} characters; at most ${max}${activation === 'on_request' ? '' : ` (on_request instructions may have ${MAX_ON_REQUEST_BODY})`}`, 'Shorten it, split it, or make the reference part on_request')
  const appliesTo = 'appliesTo' in body ? checkAppliesTo(body.appliesTo) : prev?.appliesTo ?? {}
  if (activation === 'auto' && !appliesTo.types?.length && !appliesTo.fields?.length && !appliesTo.locales?.length) {
    throw invalid('appliesTo', 'an auto instruction needs types, fields or locales: it applies when the task matches them', 'For example { "types": ["product"] }; use always for an instruction that applies everywhere')
  }
  const locked = (get('locked') ?? false) as unknown
  if (typeof locked !== 'boolean') throw invalid('locked', 'must be true or false')
  if (locked && !(LOCKABLE_LEVELS as readonly string[]).includes(level)) throw invalid('locked', `only instance and organization instructions can be locked (this one is ${level})`)
  const enabled = (get('enabled') ?? true) as unknown
  if (typeof enabled !== 'boolean') throw invalid('enabled', 'must be true or false')
  const rep = get('replaces')
  if (rep !== undefined && rep !== null && (typeof rep !== 'string' || !SLUG.test(rep))) throw invalid('replaces', 'must be the slug of an inherited instruction, or null')
  if (rep && (level === 'instance')) throw invalid('replaces', 'instance instructions inherit nothing to replace')
  // TES-551 (M4): a person's preferences add to what the admins set; they never hide it, and they are always on.
  if (level === 'user') {
    if (rep) throw invalid('replaces', 'your preferences add to the instructions of the admins; they cannot replace or switch one off', 'Leave replaces out')
    if (activation !== 'always') throw invalid('activation', 'your preferences are always on (activation always)', 'Leave activation out; limit one to some surfaces with appliesTo.surfaces')
    if (appliesTo.types?.length || appliesTo.fields?.length || appliesTo.locales?.length || appliesTo.personas?.length) throw invalid('appliesTo', 'your preferences take only surfaces', 'For example { "surfaces": ["assistant"] }')
    if (raw.length > MAX_USER_BODY) throw invalid('body', `is ${raw.length} characters; a preference has at most ${MAX_USER_BODY}`, 'Keep a preference to a sentence or two: "Answer in Slovak", "Short answers, bullet points"')
  }
  return { slug, title, description, body: raw, activation, appliesTo, locked, enabled, replaces: (rep as string | null | undefined) ?? null, expiresAt: checkExpiry('expiresAt' in body ? body.expiresAt : prev?.expiresAt ?? null) }
}

/** TES-551 (M4): an expiry: null, or an ISO date-time (a date means the end of that day, UTC). */
export function checkExpiry(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string') throw invalid('expiresAt', 'must be an ISO date or date-time, or null')
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59.999Z` : v)
  if (!Number.isFinite(t)) throw invalid('expiresAt', `${JSON.stringify(v)} is not a date`, 'For example "2026-12-31" or "2026-12-31T18:00:00Z"; null for never')
  return new Date(t).toISOString()
}
/** TES-551 (M4): has the instruction expired (at `now`)? */
export const isExpired = (i: Pick<Instruction, 'expiresAt'>, now = Date.now()) => !!i.expiresAt && Date.parse(i.expiresAt) <= now

/** How one instruction reads in a prompt (the budget counts exactly this). */
export const renderInstruction = (i: Pick<Instruction, 'title' | 'body'>) => `## ${i.title}\n${i.body.trim()}`
/** The always-on characters of a list of instructions as the compiler joins them. */
export const renderedChars = (list: Pick<Instruction, 'title' | 'body'>[]) => list.reduce((n, i) => n + renderInstruction(i).length + 2, 0)
