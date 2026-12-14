// TES-281: pure helpers over an automation definition, shared by the canvas, the steps view, the side panel and the mock.
// The definition is a list of steps with explicit branches (then/else, cases/default, body) and optional `next` jumps
// (internal/automations.md). Steps not listed in any branch form the main flow, in list order. Nothing here touches
// React or the network, so test/automations-studio-graph.test.ts runs it under plain Node.
import type { AutomationDefinition, Step, StepTypeMeta, TriggerTypeMeta, ValidationIssue } from '../../../../src/automations/definition/types.ts' // relative: test/ imports this file under Node
import { slugify as slugText } from '../../lib/slug.ts' // relative: test/ imports this file under Node

export type Def = AutomationDefinition
export const STEP_ID = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
export const AUTOMATION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
export const TRIGGER = '$trigger'

// ---------------------------------------------------------------- branches and sequences

export interface Branch { key: string; label: string; ids: string[] }
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Branch lists of a step: if → then/else, switch → each case and default, forEach → body, parallel → each entry of
 *  `branches` (0.10: a list of step-id lists, keyed "branches.<i>"), or what the type's meta names. */
export function branchesOf(step: Step, meta?: Pick<StepTypeMeta, 'branches'>): Branch[] {
  const s = step as unknown as Record<string, unknown>
  const fields = meta?.branches ?? DEFAULT_BRANCHES[step.type] ?? []
  const out: Branch[] = []
  for (const f of fields) {
    if (f === 'branches') {
      const lists = Array.isArray(s.branches) ? s.branches : []
      lists.forEach((ids, i) => out.push({ key: `branches.${i}`, label: `branch ${i + 1}`, ids: arr(ids) }))
    } else if (f === 'cases') {
      const cases = (s.cases && typeof s.cases === 'object' ? s.cases : {}) as Record<string, unknown>
      for (const [k, ids] of Object.entries(cases)) out.push({ key: `cases.${k}`, label: k, ids: arr(ids) })
    } else out.push({ key: f, label: f === 'body' ? 'each item' : f, ids: arr(s[f]) })
  }
  return out
}
const DEFAULT_BRANCHES: Record<string, string[]> = { if: ['then', 'else'], switch: ['cases', 'default'], forEach: ['body'], parallel: ['branches'] }
export const isContainer = (step: Step, meta?: Pick<StepTypeMeta, 'branches'>) => !!(meta?.branches?.length) || step.type in DEFAULT_BRANCHES
/** Step types whose branches are a growable list of lists (`parallel`): branches are added and removed, not named. */
export const hasBranchList = (step: Step, meta?: Pick<StepTypeMeta, 'branches'>) => (meta?.branches ?? DEFAULT_BRANCHES[step.type] ?? []).includes('branches')

/** A copy of the step with one branch list replaced. */
export function setBranch(step: Step, key: string, ids: string[]): Step {
  const s = { ...step } as Record<string, any>
  if (key.startsWith('cases.')) s.cases = { ...(s.cases ?? {}), [key.slice(6)]: ids }
  else if (key.startsWith('branches.')) {
    const lists: string[][] = Array.isArray(s.branches) ? s.branches.map((l: unknown) => arr(l)) : []
    const i = Number(key.slice(9))
    while (lists.length <= i) lists.push([])
    lists[i] = ids
    s.branches = lists
  } else s[key] = ids
  return s as Step
}

/** The empty branch fields a new step of this type starts with (a parallel step starts with two branches). */
export function emptyBranches(type: string, meta?: Pick<StepTypeMeta, 'branches'>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of meta?.branches ?? DEFAULT_BRANCHES[type] ?? []) out[f] = f === 'cases' ? {} : f === 'branches' ? [[], []] : []
  return out
}

export interface Place { parent: string | null; key: string | null }
/** Where each step sits: the main flow (parent null) or a container's branch. The first listing wins. */
export function placesOf(def: Def, metas?: Map<string, StepTypeMeta>): Map<string, Place> {
  const out = new Map<string, Place>()
  const ids = new Set(def.steps.map((s) => s.id))
  for (const s of def.steps) for (const b of branchesOf(s, metas?.get(s.type))) for (const id of b.ids) if (ids.has(id) && !out.has(id) && id !== s.id) out.set(id, { parent: s.id, key: b.key })
  for (const s of def.steps) if (!out.has(s.id)) out.set(s.id, { parent: null, key: null })
  return out
}

/** The ordered ids of one sequence: the main flow, or a branch of a container. */
export function sequence(def: Def, place: Place, metas?: Map<string, StepTypeMeta>): string[] {
  const places = placesOf(def, metas)
  if (place.parent === null) return def.steps.filter((s) => places.get(s.id)?.parent === null).map((s) => s.id)
  const parent = def.steps.find((s) => s.id === place.parent)
  if (!parent) return []
  const b = branchesOf(parent, metas?.get(parent.type)).find((x) => x.key === place.key)
  return (b?.ids ?? []).filter((id) => places.get(id)?.parent === place.parent && places.get(id)?.key === place.key)
}

export interface Tree { id: string; branches: { key: string; label: string; items: Tree[] }[] }
/** The definition as an outline: main flow, each container with its branches, recursively (cycles are cut). */
export function outline(def: Def, metas?: Map<string, StepTypeMeta>): Tree[] {
  const byId = new Map(def.steps.map((s) => [s.id, s]))
  const places = placesOf(def, metas)
  const seen = new Set<string>()
  const build = (id: string): Tree | null => {
    const s = byId.get(id)
    if (!s || seen.has(id)) return null
    seen.add(id)
    return {
      id, branches: branchesOf(s, metas?.get(s.type)).map((b) => ({
        key: b.key, label: b.label,
        items: b.ids.filter((x) => places.get(x)?.parent === id && places.get(x)?.key === b.key).map(build).filter((x): x is Tree => !!x),
      })),
    }
  }
  return def.steps.filter((s) => places.get(s.id)?.parent === null).map((s) => build(s.id)).filter((x): x is Tree => !!x)
}

/** Every step id in outline (pre-)order: the order a reader of the flow meets them. */
export function preorder(def: Def, metas?: Map<string, StepTypeMeta>): string[] {
  const out: string[] = []
  const walk = (t: Tree) => { out.push(t.id); t.branches.forEach((b) => b.items.forEach(walk)) }
  outline(def, metas).forEach(walk)
  return out
}

/** Where the flow goes after a step: its explicit `next`, else the following step of its sequence; at the end of an
 *  if/switch branch the flow joins the container's successor (implicit). */
export function successor(def: Def, id: string, metas?: Map<string, StepTypeMeta>, depth = 0): { id: string | null; explicit: boolean; join: boolean } {
  const step = def.steps.find((s) => s.id === id)
  if (!step) return { id: null, explicit: false, join: false }
  if ('next' in step && step.next !== undefined) return { id: step.next ?? null, explicit: true, join: false }
  const place = placesOf(def, metas).get(id) ?? { parent: null, key: null }
  const seq = sequence(def, place, metas)
  const i = seq.indexOf(id)
  if (i >= 0 && i < seq.length - 1) return { id: seq[i + 1], explicit: false, join: false }
  if (place.parent && depth < 32) {
    const parent = def.steps.find((s) => s.id === place.parent)
    if (parent && parent.type !== 'forEach' && !(place.key === 'body')) {
      const after = successor(def, parent.id, metas, depth + 1)
      return { id: after.id, explicit: false, join: true }
    }
  }
  return { id: null, explicit: false, join: false }
}

/** Steps whose output can be read from a step: earlier steps of its own sequence and of every enclosing sequence,
 *  and the containers it sits in. Steps in other branches may not have run, so they are left out. */
export function earlierSteps(def: Def, id: string, metas?: Map<string, StepTypeMeta>): string[] {
  const places = placesOf(def, metas)
  const out: string[] = []
  let cur: string | null = id
  let guard = 0
  while (cur && guard++ < 64) {
    const place: Place = places.get(cur) ?? { parent: null, key: null }
    const seq = sequence(def, place, metas)
    const i = seq.indexOf(cur)
    const before = i < 0 ? [] : seq.slice(0, i)
    // Earlier siblings, and everything nested in earlier sibling containers is not guaranteed: only the siblings.
    out.unshift(...before)
    if (place.parent) out.unshift(place.parent)
    cur = place.parent
  }
  return [...new Set(out)].filter((x) => x !== id)
}

/** forEach containers around a step (inside them, $item is the current item). */
export function enclosingLoops(def: Def, id: string, metas?: Map<string, StepTypeMeta>): string[] {
  const places = placesOf(def, metas)
  const out: string[] = []
  let cur = places.get(id)?.parent ?? null
  let guard = 0
  while (cur && guard++ < 64) {
    const s = def.steps.find((x) => x.id === cur)
    if (s?.type === 'forEach') out.push(cur)
    cur = places.get(cur)?.parent ?? null
  }
  return out
}

// ---------------------------------------------------------------- ids

/** A readable step id from a type: "http.request" → "httpRequest", "plugin:shop/syncStock" → "syncStock". */
export function idFromType(type: string): string {
  const last = type.includes('/') ? type.split('/').pop()! : type
  const words = last.replace(/^plugin:/, '').split(/[^A-Za-z0-9]+/).filter(Boolean)
  const id = words.map((w, i) => (i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : w.charAt(0).toUpperCase() + w.slice(1))).join('')
  return /^[a-zA-Z]/.test(id) ? id.slice(0, 60) : 'step' + id.slice(0, 56)
}
export function uniqueId(def: Def, base: string): string {
  const ids = new Set(def.steps.map((s) => s.id))
  if (!ids.has(base)) return base
  for (let i = 2; ; i++) if (!ids.has(`${base}${i}`)) return `${base}${i}`
}
/** A URL-safe automation id from a title. */
export function slugify(title: string): string {
  const s = slugText(title, 64)
  return /^[a-z0-9]/.test(s) ? s : s ? `a-${s}`.slice(0, 64) : 'automation'
}

// ---------------------------------------------------------------- edits (each returns a new definition)

const withSteps = (def: Def, steps: Step[]): Def => ({ ...def, steps })
const replaceStep = (def: Def, id: string, fn: (s: Step) => Step): Def => withSteps(def, def.steps.map((s) => (s.id === id ? fn(s) : s)))

/** Where a new step goes. `before` (with `after`): inserted on the connection between the two steps (TES-774), so a
 *  `next` jump from `after` to `before` moves to the new step. `start`: the head of the main flow. */
export type Where = { after: string; before?: string } | { branch: { parent: string; key: string }; index?: number } | { start: true } | { end: true }
/** Inserts a step: after another one (same sequence), into a branch, at the start or at the end of the main flow. */
export function addStep(def: Def, step: Step, where: Where = { end: true }, metas?: Map<string, StepTypeMeta>): Def {
  if ('start' in where) return withSteps(def, [step, ...def.steps])
  if ('after' in where && where.before !== undefined) {
    const added = addStep(def, step, { after: where.after }, metas)
    const src = def.steps.find((s) => s.id === where.after)
    // An explicit jump on the connection: the source now flows into the new step, which jumps on.
    return src?.next === where.before ? updateStep(updateStep(added, where.after, { next: undefined }), step.id, { next: where.before }) : added
  }
  if ('branch' in where) {
    const { parent, key } = where.branch
    const steps = def.steps.map((s) => {
      if (s.id !== parent) return s
      const ids = branchesOf(s, metas?.get(s.type)).find((b) => b.key === key)?.ids ?? []
      const at = where.index ?? ids.length
      return setBranch(s, key, [...ids.slice(0, at), step.id, ...ids.slice(at)])
    })
    const pi = steps.findIndex((s) => s.id === parent)
    steps.splice(pi + 1 + (where.index ?? 0), 0, step)
    return withSteps(def, steps)
  }
  if ('after' in where) {
    const place = placesOf(def, metas).get(where.after)
    if (place?.parent) {
      const seq = sequence(def, place, metas)
      return addStep(def, step, { branch: { parent: place.parent, key: place.key! }, index: seq.indexOf(where.after) + 1 }, metas)
    }
    const i = def.steps.findIndex((s) => s.id === where.after)
    const steps = [...def.steps]
    steps.splice(i < 0 ? steps.length : i + 1, 0, step)
    return withSteps(def, steps)
  }
  return withSteps(def, [...def.steps, step])
}

/** Removes a step and every reference to it: branch lists, `next` (which then follows the removed step's own next) and positions. */
export function removeStep(def: Def, id: string, metas?: Map<string, StepTypeMeta>): Def {
  const gone = def.steps.find((s) => s.id === id)
  if (!gone) return def
  const steps = def.steps.filter((s) => s.id !== id).map((s) => {
    let out = s
    for (const b of branchesOf(s, metas?.get(s.type))) if (b.ids.includes(id)) out = setBranch(out, b.key, b.ids.filter((x) => x !== id))
    if (out.next === id) {
      out = { ...out }
      if (gone.next !== undefined) out.next = gone.next
      else delete out.next
    }
    if (out.onError === `goto:${id}`) { out = { ...out }; delete out.onError }
    return out
  })
  const positions = { ...(def.ui?.positions ?? {}) }
  delete positions[id]
  return { ...def, steps, ui: def.ui ? { ...def.ui, positions } : def.ui }
}

/** Copies a step right after itself (a container is copied without its branch contents). */
export function duplicateStep(def: Def, id: string, metas?: Map<string, StepTypeMeta>): { def: Def; id: string } {
  const src = def.steps.find((s) => s.id === id)
  if (!src) return { def, id }
  const nid = uniqueId(def, `${id.replace(/\d+$/, '')}Copy`.slice(0, 60))
  let copy: Step = JSON.parse(JSON.stringify(src))
  copy.id = nid
  delete copy.next
  for (const b of branchesOf(copy, metas?.get(copy.type))) copy = setBranch(copy, b.key, [])
  if (copy.title) copy.title = `${copy.title} (copy)`
  let next = addStep(def, copy, { after: id }, metas)
  const pos = def.ui?.positions?.[id]
  if (pos) next = setPosition(next, nid, [pos[0] + 40, pos[1] + 40])
  return { def: next, id: nid }
}

export const toggleDisabled = (def: Def, id: string): Def => replaceStep(def, id, (s) => { const o = { ...s }; if (o.disabled) delete o.disabled; else o.disabled = true; return o })
export const updateStep = (def: Def, id: string, patch: Partial<Step>): Def => replaceStep(def, id, (s) => {
  const o = { ...s, ...patch } as Record<string, unknown>
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete o[k]
  return o as unknown as Step
})
export function setPosition(def: Def, id: string, at: [number, number]): Def {
  return { ...def, ui: { ...(def.ui ?? {}), positions: { ...(def.ui?.positions ?? {}), [id]: [Math.round(at[0]), Math.round(at[1])] } } }
}

/** Moves a step one place up or down within its sequence (the main flow or its branch). TES-825: on the canvas the two
 *  steps also swap their saved positions, so the moved step is drawn where it now runs. */
export function moveStep(def: Def, id: string, dir: -1 | 1, metas?: Map<string, StepTypeMeta>): Def {
  const moved = moveInSequence(def, id, dir, metas)
  if (moved === def) return def
  const seq = sequence(def, placesOf(def, metas).get(id)!, metas)
  const other = seq[seq.indexOf(id) + dir]
  const pos = def.ui?.positions
  if (!pos?.[id] || !pos?.[other]) return moved
  return { ...moved, ui: { ...(moved.ui ?? {}), positions: { ...pos, [id]: pos[other], [other]: pos[id] } } }
}

function moveInSequence(def: Def, id: string, dir: -1 | 1, metas?: Map<string, StepTypeMeta>): Def {
  const place = placesOf(def, metas).get(id)
  if (!place) return def
  const seq = sequence(def, place, metas)
  const i = seq.indexOf(id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= seq.length) return def
  if (place.parent) {
    const parent = def.steps.find((s) => s.id === place.parent)!
    const ids = branchesOf(parent, metas?.get(parent.type)).find((b) => b.key === place.key)!.ids.filter((x) => seq.includes(x))
    const a = ids.indexOf(id), b = ids.indexOf(seq[j]);
    [ids[a], ids[b]] = [ids[b], ids[a]]
    return replaceStep(def, parent.id, (s) => setBranch(s, place.key!, ids))
  }
  const steps = [...def.steps]
  const a = steps.findIndex((s) => s.id === id), b = steps.findIndex((s) => s.id === seq[j]);
  [steps[a], steps[b]] = [steps[b], steps[a]]
  return withSteps(def, steps)
}

/** Takes a step out of its branch (or the main flow) and appends it to another sequence. */
export function moveToSequence(def: Def, id: string, target: Place, metas?: Map<string, StepTypeMeta>): Def {
  if (target.parent === id) return def
  let next = withSteps(def, def.steps.map((s) => {
    let out = s
    for (const b of branchesOf(s, metas?.get(s.type))) if (b.ids.includes(id)) out = setBranch(out, b.key, b.ids.filter((x) => x !== id))
    return out
  }))
  if (target.parent && target.key) {
    next = replaceStep(next, target.parent, (s) => {
      const ids = branchesOf(s, metas?.get(s.type)).find((b) => b.key === target.key)?.ids ?? []
      return setBranch(s, target.key!, [...ids, id])
    })
  } else {
    const step = next.steps.find((s) => s.id === id)!
    next = withSteps(next, [...next.steps.filter((s) => s.id !== id), step])
  }
  return next
}

/** parallel: appends an empty branch. */
export function addBranch(def: Def, id: string): Def {
  return replaceStep(def, id, (s) => {
    const lists = Array.isArray((s as { branches?: unknown }).branches) ? (s as { branches: unknown[] }).branches.map(arr) : []
    return { ...s, branches: [...lists, []] } as Step
  })
}
/** parallel: removes a branch; its steps stay in the definition and join the main flow (nothing is deleted). */
export function removeBranch(def: Def, id: string, index: number): Def {
  const next = replaceStep(def, id, (s) => {
    const lists = Array.isArray((s as { branches?: unknown }).branches) ? (s as { branches: unknown[] }).branches.map(arr) : []
    return { ...s, branches: lists.filter((_, i) => i !== index) } as Step
  })
  const positions = { ...(next.ui?.positions ?? {}) }
  for (const k of Object.keys(positions)) if (k.startsWith(`+${id}:branches.`)) delete positions[k]
  return next.ui ? { ...next, ui: { ...next.ui, positions } } : next
}

/** Canvas connect: from a step's "next" handle sets `next` (cleared when the target is the default successor anyway); from
 *  a branch handle puts the target at the head of that branch (taking it out of any other branch). */
export function connect(def: Def, source: string, handle: string | null | undefined, target: string, metas?: Map<string, StepTypeMeta>): Def {
  if (source === target || !def.steps.some((s) => s.id === target)) return def
  if (source === TRIGGER) {
    // The trigger always flows into the first main-flow step: move the target to the front of the main flow.
    const next = moveToSequence(def, target, { parent: null, key: null }, metas)
    const step = next.steps.find((s) => s.id === target)!
    return withSteps(next, [step, ...next.steps.filter((s) => s.id !== target)])
  }
  if (!handle || handle === 'next') {
    const cleared = updateStep(def, source, { next: undefined })
    const dflt = successor(cleared, source, metas)
    return dflt.id === target ? cleared : updateStep(def, source, { next: target })
  }
  let next = withSteps(def, def.steps.map((s) => {
    let out = s
    for (const b of branchesOf(s, metas?.get(s.type))) if (b.ids.includes(target)) out = setBranch(out, b.key, b.ids.filter((x) => x !== target))
    return out
  }))
  next = replaceStep(next, source, (s) => {
    const ids = branchesOf(s, metas?.get(s.type)).find((b) => b.key === handle)?.ids ?? []
    return setBranch(s, handle, [target, ...ids.filter((x) => x !== target)])
  })
  return next
}

/** Canvas edge removal (TES-774), what the line means in the definition:
 *  - a jump (`next: "<target>"`): the jump goes, and the flow continues with the step that follows the source;
 *  - a step that simply follows the source: the flow (or branch) ends after the source (`next: null`). The steps after it
 *    stay, unconnected, and validation reports them (`unreachable_step`) until they are connected again.
 *  The trigger's line, branch lines (a branch starts with its first step) and joins out of a branch are not removable:
 *  they are not a field of the definition, so they are left unchanged. */
export function disconnect(def: Def, source: string, handle: string | null | undefined, target: string): Def {
  const src = def.steps.find((s) => s.id === source)
  if (!src || (handle && handle !== 'next')) return def
  if (src.next === target) return updateStep(def, source, { next: undefined })
  return updateStep(def, source, { next: null })
}

/** Renames a step and rewrites what points at it: branches, next, goto handlers, positions and `$steps.<id>` in expressions. */
export function renameStep(def: Def, from: string, to: string, metas?: Map<string, StepTypeMeta>): Def {
  if (from === to || def.steps.some((s) => s.id === to)) return def
  const re = new RegExp(`\\$steps\\.${from}\\b`, 'g')
  const rewrite = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rewrite)
    if (v && typeof v === 'object') {
      if ('expr' in v && typeof (v as { expr: unknown }).expr === 'string') return { ...v, expr: (v as { expr: string }).expr.replace(re, `$steps.${to}`) }
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rewrite(x)]))
    }
    return v
  }
  const steps = def.steps.map((s) => {
    let out: Step = { ...s, ...(s.id === from ? { id: to } : {}) }
    for (const b of branchesOf(out, metas?.get(out.type))) if (b.ids.includes(from)) out = setBranch(out, b.key, b.ids.map((x) => (x === from ? to : x)))
    if (out.next === from) out.next = to
    if (out.onError === `goto:${from}`) out.onError = `goto:${to}`
    if (out.with) out.with = rewrite(out.with) as Step['with']
    return out
  })
  const positions = { ...(def.ui?.positions ?? {}) }
  if (positions[from]) { positions[to] = positions[from]; delete positions[from] }
  const trigger = def.trigger.filter ? { ...def.trigger, filter: def.trigger.filter.replace(re, `$steps.${to}`) } : def.trigger
  return { ...def, trigger, steps, ui: def.ui ? { ...def.ui, positions } : def.ui }
}

// ---------------------------------------------------------------- layout

export const NODE_W = 248
export const NODE_H = 76
const GAP_X = 48
const GAP_Y = 64
export const placeholderId = (parent: string, key: string) => `+${parent}:${key}`

/** A top-down tree layout: the main flow in one column, a container's branches side by side under it, empty branches as
 *  small "add step" placeholders. Used for definitions without positions (written by agents or in JSON). */
export function autoLayout(def: Def, metas?: Map<string, StepTypeMeta>): Record<string, [number, number]> {
  const pos: Record<string, [number, number]> = {}
  const tree = outline(def, metas)
  const width = (t: Tree): number => t.branches.length
    ? Math.max(NODE_W, t.branches.reduce((w, b) => w + seqWidth(b.items), 0) + GAP_X * (t.branches.length - 1))
    : NODE_W
  const seqWidth = (items: Tree[]): number => (items.length ? Math.max(...items.map(width)) : NODE_W * 0.75)
  const placeSeq = (items: Tree[], x: number, y: number, w: number): number => {
    let cy = y
    for (const t of items) {
      const tw = width(t)
      pos[t.id] = [x + (w - NODE_W) / 2, cy]
      cy += NODE_H + GAP_Y
      if (t.branches.length) {
        let bx = x + (w - tw) / 2
        let maxY = cy
        for (const b of t.branches) {
          const bw = seqWidth(b.items)
          if (!b.items.length) { pos[placeholderId(t.id, b.key)] = [bx + (bw - NODE_W * 0.75) / 2, cy]; maxY = Math.max(maxY, cy + 44 + GAP_Y) }
          else maxY = Math.max(maxY, placeSeq(b.items, bx, cy, bw))
          bx += bw + GAP_X
        }
        cy = maxY
      }
    }
    return cy
  }
  const w = seqWidth(tree)
  pos[TRIGGER] = [(w - NODE_W) / 2, 0]
  placeSeq(tree, 0, NODE_H + GAP_Y, w)
  return pos
}

/** Saved positions where they exist; auto-layout for the rest (and for placeholders, which are never saved). */
export function positionsFor(def: Def, metas?: Map<string, StepTypeMeta>): Record<string, [number, number]> {
  const saved = def.ui?.positions ?? {}
  const auto = autoLayout(def, metas)
  const hasSaved = def.steps.some((s) => saved[s.id])
  if (!hasSaved) return auto
  const out: Record<string, [number, number]> = { ...auto, ...saved }
  // The trigger sits above the first step of the main flow (its position is not saved).
  const first = outline(def, metas)[0]?.id
  if (first && out[first]) out[TRIGGER] = [out[first][0], out[first][1] - NODE_H - GAP_Y]
  // Placeholders hang under their container, wherever the container was dragged to.
  for (const s of def.steps) for (const b of branchesOf(s, metas?.get(s.type))) {
    const ph = placeholderId(s.id, b.key)
    if (!(ph in auto) || !saved[s.id]) continue
    const i = branchesOf(s, metas?.get(s.type)).findIndex((x) => x.key === b.key)
    out[ph] = [saved[s.id][0] + (i - 0.5) * (NODE_W * 0.8), saved[s.id][1] + NODE_H + GAP_Y]
  }
  return out
}

/** A free spot for a new step next to an anchor, for definitions whose positions are saved. */
export function placeNear(def: Def, where: Where, metas?: Map<string, StepTypeMeta>): [number, number] | null {
  const saved = def.ui?.positions ?? {}
  if (!def.steps.some((s) => saved[s.id])) return null
  const pos = positionsFor(def, metas)
  let at: [number, number]
  if ('after' in where && pos[where.after]) at = [pos[where.after][0], pos[where.after][1] + NODE_H + GAP_Y]
  else if ('start' in where && pos[TRIGGER]) at = [pos[TRIGGER][0], pos[TRIGGER][1] + NODE_H + GAP_Y]
  else if ('branch' in where && pos[where.branch.parent]) {
    const ph = pos[placeholderId(where.branch.parent, where.branch.key)]
    at = ph ?? [pos[where.branch.parent][0], pos[where.branch.parent][1] + NODE_H + GAP_Y]
  } else {
    const ys = Object.values(pos)
    at = ys.length ? [ys.reduce((a, p) => a + p[0], 0) / ys.length, Math.max(...ys.map((p) => p[1])) + NODE_H + GAP_Y] : [0, NODE_H + GAP_Y]
  }
  return at
}

/**
 * TES-774: makes room for a step placed at `at` (placeNear) on a canvas with saved positions, as n8n does: when a node
 * is in the way (a step inserted on a line, or after a step that has a successor), every saved node at or below the
 * spot moves down one row, so the new step sits right under the one before it and nothing overlaps.
 */
export function makeRoom(def: Def, at: [number, number], metas?: Map<string, StepTypeMeta>): Def {
  const saved = def.ui?.positions
  if (!saved || !def.steps.some((s) => saved[s.id])) return def
  const pos = positionsFor(def, metas)
  const blocked = Object.entries(pos).some(([id, p]) => id !== TRIGGER && Math.abs(p[0] - at[0]) < NODE_W && Math.abs(p[1] - at[1]) < NODE_H)
  if (!blocked) return def
  const dy = NODE_H + GAP_Y
  const top = at[1] - NODE_H / 2
  const positions: Record<string, [number, number]> = {}
  for (const [id, p] of Object.entries(saved)) positions[id] = p[1] >= top ? [p[0], p[1] + dy] : p
  return { ...def, ui: { ...def.ui, positions } }
}

// ---------------------------------------------------------------- validation issues

export interface IssueTarget { node: string | null; field: string }
/** "steps[2].with.url" → step id + "with.url"; "trigger.filter" → the trigger + "filter". Also accepts steps.<id>. */
export function issueTarget(def: Def, path: string): IssueTarget {
  let m = /^trigger(?:\.(.+))?$/.exec(path)
  if (m) return { node: TRIGGER, field: m[1] ?? '' }
  m = /^steps\[(\d+)\](?:\.(.+))?$/.exec(path)
  if (m) return { node: def.steps[Number(m[1])]?.id ?? null, field: m[2] ?? '' }
  m = /^steps(?:\[["']?|\.)([A-Za-z][A-Za-z0-9_]*)["']?\]?(?:\.(.+))?$/.exec(path)
  if (m && def.steps.some((s) => s.id === m![1])) return { node: m[1], field: m[2] ?? '' }
  return { node: null, field: path }
}
export function issuesByNode(def: Def, issues: ValidationIssue[]): Map<string, ValidationIssue[]> {
  const out = new Map<string, ValidationIssue[]>()
  for (const i of issues) {
    const t = issueTarget(def, i.path)
    const k = t.node ?? '*'
    out.set(k, [...(out.get(k) ?? []), i])
  }
  return out
}

// ---------------------------------------------------------------- expression completion

export interface Completion { label: string; insert: string; detail?: string; kind: 'scope' | 'step' | 'var' | 'item' }
type Schema = { type?: string | string[]; properties?: Record<string, Schema>; items?: Schema; description?: string; title?: string }

export function schemaPaths(schema: Schema | undefined, prefix: string, kind: Completion['kind'], depth = 3, out: Completion[] = []): Completion[] {
  if (!schema || depth < 0) return out
  for (const [k, sub] of Object.entries(schema.properties ?? {})) {
    const path = /^[A-Za-z_]\w*$/.test(k) ? `${prefix}.${k}` : `${prefix}[${JSON.stringify(k)}]`
    const t = Array.isArray(sub.type) ? sub.type.join(' | ') : sub.type
    out.push({ label: path, insert: path, detail: [t, sub.description ?? sub.title].filter(Boolean).join(' · '), kind })
    if (sub.properties) schemaPaths(sub, path, kind, depth - 1, out)
  }
  return out
}

/** What an expression on a step (or on the trigger filter) may read: $trigger, earlier steps' outputs, $vars, $item. */
export function scopeCompletions(def: Def, at: string, stepTypes: StepTypeMeta[], triggerTypes: TriggerTypeMeta[]): Completion[] {
  const metas = new Map(stepTypes.map((m) => [m.type, m]))
  const tmeta = triggerTypes.find((t) => t.type === def.trigger.type)
  const out: Completion[] = [{ label: '$trigger', insert: '$trigger', detail: tmeta ? `${tmeta.title} event` : 'The trigger event', kind: 'scope' }]
  schemaPaths(tmeta?.scopeSchema as Schema, '$trigger', 'scope', 3, out)
  if (at !== TRIGGER) {
    for (const id of earlierSteps(def, at, metas)) {
      const s = def.steps.find((x) => x.id === id)!
      const m = metas.get(s.type)
      out.push({ label: `$steps.${id}`, insert: `$steps.${id}`, detail: `Output of ${s.title || m?.title || s.type}`, kind: 'step' })
      schemaPaths(m?.outputSchema as Schema, `$steps.${id}`, 'step', 2, out)
    }
    const vars = new Set<string>()
    // set: every key of `with` becomes $vars.<key>.
    for (const s of def.steps) if (s.type === 'set' && s.id !== at) Object.keys(s.with ?? {}).forEach((k) => vars.add(k))
    if (vars.size) out.push({ label: '$vars', insert: '$vars', detail: 'Variables from set steps', kind: 'var' })
    for (const v of vars) out.push({ label: `$vars.${v}`, insert: `$vars.${v}`, detail: 'Variable', kind: 'var' })
    if (enclosingLoops(def, at, metas).length) out.push({ label: '$item', insert: '$item', detail: 'The current forEach item', kind: 'item' })
  }
  out.push({ label: '$automation', insert: '$automation', detail: 'id, title, version', kind: 'scope' },
    { label: '$run', insert: '$run', detail: 'id, attempt, dryRun', kind: 'scope' },
    { label: '$identity', insert: '$identity', detail: 'The run-as credential', kind: 'scope' })
  return out
}

/** An example value for a JSON Schema (the test panel's sample payload). */
export function sampleFor(schema: unknown, depth = 0): unknown {
  const s = (schema ?? {}) as Schema & { example?: unknown; examples?: unknown[]; enum?: unknown[]; default?: unknown; format?: string }
  if (s.example !== undefined) return s.example
  if (s.examples?.length) return s.examples[0]
  if (s.default !== undefined) return s.default
  if (s.enum?.length) return s.enum[0]
  const t = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type
  if (t === 'object' || s.properties) {
    if (depth > 4) return {}
    return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, sampleFor(v, depth + 1)]))
  }
  if (t === 'array') return depth > 4 ? [] : [sampleFor(s.items, depth + 1)]
  if (t === 'number' || t === 'integer') return 1
  if (t === 'boolean') return true
  if (t === 'string') return s.format === 'date-time' ? new Date(0).toISOString() : s.format === 'email' ? 'someone@example.com' : 'text'
  return null
}
