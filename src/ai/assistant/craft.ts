// TES-1000: Craft is the second surface of the Studio assistant: a full screen for building with AI. The engine is the
// same (src/ai/assistant/service.ts: the gate, budgets, runs, taint, proposals, held calls, modes); what differs is
// here: the surface of a conversation, the module and agent behind it, and the plan the model keeps while it works.
import type { App } from '../../server/context.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { ANN, registerToolProvider, type Tool } from '../../mcp/registry.ts'
import { moduleDisabled, moduleEnabled } from '../../modules.ts'
import { ToolOutput } from '../runtime/output.ts'
import { renderSkillFile } from '../../skills/index.ts'
import { CRAFT_GUIDE } from '../platform.ts'

/** Where a conversation lives: the assistant's panel, or the Craft screen. */
export const SURFACES = ['assistant', 'craft'] as const
export type AssistantSurface = (typeof SURFACES)[number]

/** A surface of a request (`undefined`: not given), or 400 bad_request. */
export function surfaceOf(v: unknown): AssistantSurface | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (!(SURFACES as readonly unknown[]).includes(v)) throw new SepareError(400, 'bad_request', 'surface must be "assistant" or "craft"', { details: { field: 'surface' }, hint: 'Leave it out for the assistant\'s panel; "craft" is the Craft screen' })
  return v as AssistantSurface
}

/** 404 module_disabled for the craft surface while its module is off (in the project, or at the instance outside projects). */
export function assertSurface(app: App, surface: AssistantSurface, projectId?: string) {
  if (surface === 'craft' && !moduleEnabled(app, 'craft', projectId)) throw moduleDisabled('craft', projectId)
}

/** A conversation belongs to the other surface than the request says: 409, never answered on the wrong one. */
export function surfaceConflict(id: string, stored: AssistantSurface): SepareError {
  return new SepareError(409, 'conversation_surface', stored === 'craft' ? 'This conversation belongs to Craft' : 'This conversation belongs to the assistant', { details: { conversationId: id, surface: stored },
    hint: stored === 'craft' ? 'Send surface "craft", or leave surface out; a Craft conversation does not move back to the panel' : 'Leave surface out to answer here, or move the conversation first: PATCH …/conversations/<id> { "surface": "craft" }' })
}

// ------------------------------------------------------------------------------------------------ the skill

/** The server skill Craft works by (skills/separe-craft/): the same one agents read over MCP. */
export const CRAFT_SKILL = 'separe-craft'

/**
 * The skill's body as a segment of Craft's prompt: without its front matter, the audience note and the footer, with
 * links read_docs opens (separe://skill/separe-craft/references/… and separe://docs/…). Null on the panel.
 */
export function craftSkill(surface: AssistantSurface): { name: string; title: string; text: string } | null {
  if (surface !== 'craft') return null
  const text = renderSkillFile(CRAFT_SKILL, 'SKILL.md', undefined, { served: true })
    .replace(/^---\n[\s\S]*?\n---\n/, '').replace(/^# .*\n/m, '').replace(/^> \*\*Audience:\*\*.*\n/m, '').replace(/\n---\n\n_[^\n]*_\n$/, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { name: CRAFT_SKILL, title: CRAFT_GUIDE, text: `# ${CRAFT_GUIDE}\n\n${text}` }
}

// ------------------------------------------------------------------------------------------------ the plan

export const PLAN_STATUSES = ['todo', 'doing', 'done', 'blocked'] as const
export interface CraftStep { id: string; title: string; status: (typeof PLAN_STATUSES)[number]; note?: string }
export interface CraftPlan { title: string; steps: CraftStep[] }
export const PLAN_LIMITS = { steps: 20, title: 120, stepId: 40, stepTitle: 160, note: 300 } as const

/** One line of the model's text: no control characters, single spaces, cut at `max`. */
const line = (v: unknown, max: number): string => {
  // eslint-disable-next-line no-control-regex
  const s = (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}

/**
 * The plan of a tool call, checked and cut to its limits: it is model output that is stored and shown. Wrong shapes
 * are refused with a hint the model can act on (400 invalid_plan); long texts are shortened.
 */
export function checkPlan(v: unknown): CraftPlan {
  const bad = (message: string, field: string) => new SepareError(400, 'invalid_plan', message, { details: { field }, hint: `Send the whole plan: { "title": "…", "steps": [{ "id": "model", "title": "…", "status": "todo" }] }, at most ${PLAN_LIMITS.steps} steps; group small ones` })
  if (!isObj(v)) throw bad('The plan must be an object with title and steps', 'plan')
  const title = line(v.title, PLAN_LIMITS.title)
  if (!title) throw bad('The plan needs a title', 'title')
  if (!Array.isArray(v.steps) || !v.steps.length) throw bad('The plan needs at least one step', 'steps')
  if (v.steps.length > PLAN_LIMITS.steps) throw bad(`The plan has ${v.steps.length} steps; at most ${PLAN_LIMITS.steps}`, 'steps')
  const ids = new Set<string>()
  const steps = v.steps.map((raw, n): CraftStep => {
    const at = `steps[${n}]`
    if (!isObj(raw)) throw bad(`${at} must be an object`, at)
    const id = line(raw.id, PLAN_LIMITS.stepId) || String(n + 1)
    if (ids.has(id)) throw bad(`${at}: the id "${id}" is used twice`, `${at}.id`)
    ids.add(id)
    const text = line(raw.title, PLAN_LIMITS.stepTitle)
    if (!text) throw bad(`${at} needs a title`, `${at}.title`)
    const status = raw.status ?? 'todo'
    if (!(PLAN_STATUSES as readonly unknown[]).includes(status)) throw bad(`${at}.status must be one of ${PLAN_STATUSES.join(', ')}`, `${at}.status`)
    const note = line(raw.note, PLAN_LIMITS.note)
    return { id, title: text, status: status as CraftStep['status'], ...(note ? { note } : {}) }
  })
  return { title, steps }
}

/** A stored plan (JSON), or null when there is none or it does not read. */
export function storedPlan(v: unknown): CraftPlan | null {
  if (typeof v !== 'string' || !v) return null
  try { return checkPlan(JSON.parse(v)) } catch { return null }
}

const text = (description: string, maxLength: number) => ({ type: 'string', description, maxLength })

/**
 * The plan tool, offered on the craft surface only (never to MCP clients, custom agents or the panel). It changes
 * nothing but the plan of its own conversation, so it reads for the loop's holds and never asks for a click. It needs
 * no project: the instance scope offers it too.
 */
export const SET_CRAFT_PLAN: Tool = {
  surfaces: ['assistant'], module: 'craft', perm: 'content:read', name: 'set_craft_plan', toolset: 'content', title: 'Plan', group: 'context', annotations: ANN.read, maxResultChars: 1_000,
  description: 'Show the person your plan and keep it current: they see the steps and their state next to the conversation. Call it before the first change when the work needs more than two changes, and again whenever a step starts, is done or is blocked. ' +
    `Each call replaces the whole plan, so always send every step (at most ${PLAN_LIMITS.steps}) and keep the ids. A step is a result in the person's words ("Set up articles and authors"), not a tool call. ` +
    'status: todo, doing (one at a time), done (you checked the result), blocked (it waits for the person: say for what in note). It changes nothing else in Separe.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['title', 'steps'], properties: {
    title: text('What will be there at the end, in a few words', PLAN_LIMITS.title),
    steps: { type: 'array', minItems: 1, maxItems: PLAN_LIMITS.steps, items: { type: 'object', additionalProperties: false, required: ['id', 'title', 'status'], properties: {
      id: text('A short name that stays the same between calls', PLAN_LIMITS.stepId), title: text('The result of the step', PLAN_LIMITS.stepTitle),
      status: { type: 'string', enum: [...PLAN_STATUSES] }, note: text('What it waits for, or what came out', PLAN_LIMITS.note) } } } } },
  run: (a, _ctx, e) => {
    if (!e?.setPlan) throw new SepareError(400, 'bad_request', 'A plan belongs to a Craft conversation', { hint: 'Answer without a plan here' })
    const plan = checkPlan(a)
    e.setPlan(plan)
    const count = (s: CraftStep['status']) => plan.steps.filter((x) => x.status === s).length
    const words = `${count('done')} of ${plan.steps.length} steps done${count('blocked') ? `, ${count('blocked')} blocked` : ''}`
    return new ToolOutput({ saved: true, steps: plan.steps.length, done: count('done'), blocked: count('blocked') }, `${plan.title}: ${words}`)
  },
}

/** The plan tool in the registry (src/modules/craft.ts); the assistant service offers it on the craft surface only. */
export function registerCraftTools(): void { registerToolProvider(() => [SET_CRAFT_PLAN]) }
