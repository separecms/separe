// Merging the stored on/off switches of modules that become one module (TES-889: notifications, digests and chat). This is the rule in
// one place; scripts/merge-modules.mjs prints the same rule as the SQL of a migration for both engines, and
// test/switch-merge.test.ts compares the two over every combination.
//
// The merged module is on at a level where any of its parts was on. A part that was off there although the module is on now
// is HELD: the migration pauses what belongs to it, so an upgrade starts nothing that was silent.
//
//   instance      stores what differs from the default: a part is on when stored true, or on by default and not stored false.
//   organization  stores only "off" (false); a stored true means nothing.
//   project       stores only "off" too, for a module.
//
// Top down: `base` is the set of parts a level's own switches decide about. A level's own set is its base without the
// parts it turned off. With an own set the module is on there, the parts it turned off are held there, and the own set is the base
// below. Without one the module is off there, nothing is held (nothing runs), and the base goes on unchanged, so turning
// the module on later still finds what the levels below had turned off.
//
// With `keepSwitches` the parts live on as parts of the module (`<into>.<part>`, TES-891: workspace), so nothing is held or
// paused: each level's decision about a part moves to the part's new name as it is, and a level that had turned off every
// part has the module off as well. A part is then on exactly where it was, and any later switch acts as it did before.
import type { SwitchMap } from './switches.ts'

export interface SwitchMerge {
  /** The module that is left. It may have the name of one of the parts. */
  into: string
  /** Is it on by default (DEFAULT_ON of src/modules.ts)? */
  defaultOn: boolean
  /** The former modules, each with whether it was on by default. */
  parts: Record<string, boolean>
  /** The parts keep a switch each, named `<into>.<part>`. */
  keepSwitches?: boolean
}
export interface MergedLevel {
  /** What the level stores now (null: nothing). */
  stored: SwitchMap | null
  /** The parts held at this level. */
  held: string[]
  /** The base of the levels below. */
  base: string[]
}

/** One level's switches after the merge. `base`: null for the instance, else the `base` of the level above. */
export function mergeSwitches(m: SwitchMerge, stored: SwitchMap | null | undefined, base: readonly string[] | null): MergedLevel {
  const names = Object.keys(m.parts)
  const all = base ?? names
  const off = (part: string) => stored?.[part] === false || (base === null && stored?.[part] !== true && !m.parts[part])
  if (m.keepSwitches) {
    const kept: SwitchMap = Object.fromEntries(Object.entries(stored ?? {}).filter(([k]) => !names.includes(k) && k !== m.into))
    for (const p of names) if (typeof stored?.[p] === 'boolean') kept[`${m.into}.${p}`] = stored[p]
    const some = names.some((p) => !off(p))
    if (base === null ? some !== m.defaultOn : !some) kept[m.into] = some
    return { stored: Object.keys(kept).length ? kept : null, held: [], base: all.slice() }
  }
  const own = all.filter((p) => !off(p))
  const on = own.length > 0
  const next: SwitchMap = Object.fromEntries(Object.entries(stored ?? {}).filter(([k]) => !names.includes(k) && k !== m.into))
  if (base === null ? on !== m.defaultOn : !on) next[m.into] = on
  return { stored: Object.keys(next).length ? next : null, held: on ? names.filter(off) : [], base: on ? own : [...all] }
}
