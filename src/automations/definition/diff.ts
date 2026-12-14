// TES-774: a readable diff of two automation definitions (versions): what a person or an agent reads before a rollback
// or when a run of an older version behaved differently. Not a line diff: the trigger, each step (added, removed,
// changed, with the fields that changed and their values before and after), the order of the steps and the settings.
// Canvas positions (`ui`) are layout, not behaviour, and are left out. Pure: no server state.
import type { AutomationDefinition } from './types.ts'
import { stableStringify } from '../../lib/json.ts'

/** One field that changed: its path inside the part (`with.url`, `cron`, `concurrency`), and the values. */
export interface FieldChange { path: string; before?: unknown; after?: unknown }

export type DefinitionChange =
  | { kind: 'title' | 'description'; before?: unknown; after?: unknown; summary: string }
  | { kind: 'trigger' | 'settings' | 'runAs'; fields: FieldChange[]; summary: string }
  | { kind: 'step.added' | 'step.removed'; stepId: string; type: string; title?: string; summary: string }
  | { kind: 'step.changed'; stepId: string; type: string; title?: string; fields: FieldChange[]; summary: string }
  | { kind: 'steps.reordered'; before: string[]; after: string[]; summary: string }

export interface DefinitionDiff {
  changes: DefinitionChange[]
  /** One line: "2 steps changed, 1 added; the trigger changed", or "No changes". */
  summary: string
}

/** At most this many field changes per part (a rewritten step reads as "changed", not as 200 lines). */
const MAX_FIELDS = 30
const MAX_DEPTH = 6

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const same = (a: unknown, b: unknown) => stableStringify(a ?? null) === stableStringify(b ?? null)
/** An expression or a secret reference is one value, not an object to walk into. */
const leaf = (v: unknown) => !isObj(v) || (Object.keys(v).length === 1 && ('expr' in v || 'secret' in v))

/** The paths where two values differ, depth-first, objects walked by key (arrays and expressions are values). */
export function fieldChanges(before: unknown, after: unknown, path = '', out: FieldChange[] = [], depth = 0): FieldChange[] {
  if (out.length >= MAX_FIELDS || same(before, after)) return out
  if (depth >= MAX_DEPTH || leaf(before) || leaf(after)) {
    out.push({ path: path || '(value)', ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) })
    return out
  }
  const a = before as Obj, b = after as Obj
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    fieldChanges(a[k], b[k], path ? `${path}.${k}` : k, out, depth + 1)
    if (out.length >= MAX_FIELDS) break
  }
  return out
}

const stepName = (s: { id: string; title?: string; type: string }) => `${s.title ? `“${s.title}”` : s.id} (${s.type})`
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What changed from `before` to `after` (either may be missing: a first version, a deleted automation). */
export function diffDefinitions(before: AutomationDefinition | null | undefined, after: AutomationDefinition | null | undefined): DefinitionDiff {
  const a = (before ?? {}) as Partial<AutomationDefinition>, b = (after ?? {}) as Partial<AutomationDefinition>
  const changes: DefinitionChange[] = []
  for (const k of ['title', 'description'] as const) {
    if (!same(a[k], b[k])) changes.push({ kind: k, ...(a[k] !== undefined ? { before: a[k] } : {}), ...(b[k] !== undefined ? { after: b[k] } : {}), summary: `The ${k} changed` })
  }
  const trig = fieldChanges(a.trigger, b.trigger)
  if (trig.length) {
    const ta = (a.trigger as { type?: string } | undefined)?.type, tb = (b.trigger as { type?: string } | undefined)?.type
    changes.push({ kind: 'trigger', fields: trig, summary: ta !== tb ? `The trigger changed from ${ta ?? 'none'} to ${tb ?? 'none'}` : `The trigger changed: ${trig.map((f) => f.path).join(', ')}` })
  }
  const runAs = fieldChanges(a.runAs, b.runAs)
  if (runAs.length) changes.push({ kind: 'runAs', fields: runAs, summary: 'The run-as credential changed' })
  const settings = fieldChanges(a.settings, b.settings)
  if (settings.length) changes.push({ kind: 'settings', fields: settings, summary: `Settings changed: ${settings.map((f) => f.path).join(', ')}` })

  const stepsA = Array.isArray(a.steps) ? a.steps : [], stepsB = Array.isArray(b.steps) ? b.steps : []
  const byA = new Map(stepsA.map((s) => [s.id, s])), byB = new Map(stepsB.map((s) => [s.id, s]))
  for (const s of stepsB) {
    const old = byA.get(s.id)
    if (!old) { changes.push({ kind: 'step.added', stepId: s.id, type: s.type, ...(s.title ? { title: s.title } : {}), summary: `Added the step ${stepName(s)}` }); continue }
    const fields = fieldChanges(old, s)
    if (fields.length) changes.push({ kind: 'step.changed', stepId: s.id, type: s.type, ...(s.title ? { title: s.title } : {}), fields, summary: `Changed the step ${stepName(s)}: ${fields.map((f) => f.path).join(', ')}` })
  }
  for (const s of stepsA) if (!byB.has(s.id)) changes.push({ kind: 'step.removed', stepId: s.id, type: s.type, ...(s.title ? { title: s.title } : {}), summary: `Removed the step ${stepName(s)}` })
  // The order of the steps both versions have (branches are lists of ids: those changes show on their owner step).
  const orderA = stepsA.map((s) => s.id).filter((id) => byB.has(id)), orderB = stepsB.map((s) => s.id).filter((id) => byA.has(id))
  if (!same(orderA, orderB)) changes.push({ kind: 'steps.reordered', before: orderA, after: orderB, summary: 'The steps are in a different order' })

  const count = (k: DefinitionChange['kind']) => changes.filter((c) => c.kind === k).length
  const parts = [
    count('step.changed') && `${plural(count('step.changed'), 'step')} changed`,
    count('step.added') && `${count('step.added')} added`,
    count('step.removed') && `${count('step.removed')} removed`,
    count('steps.reordered') && 'reordered',
  ].filter(Boolean) as string[]
  const steps = parts.length ? (count('step.changed') ? parts.join(', ') : `steps: ${parts.join(', ')}`) : ''
  const other = [
    count('trigger') && 'the trigger changed', count('settings') && 'settings changed', count('runAs') && 'the run-as credential changed',
    (count('title') || count('description')) && `the ${[count('title') && 'title', count('description') && 'description'].filter(Boolean).join(' and ')} changed`,
  ].filter(Boolean) as string[]
  const line = [steps, ...other].filter(Boolean).join('; ')
  return { changes, summary: line ? line[0].toUpperCase() + line.slice(1) : 'No changes' }
}
