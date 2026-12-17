// TES-859: a field's groups (the editor's tabs). As in Sanity, `group` is one group name or a list of them: the field
// shows on each of those tabs (and on "All fields"), and it is one value wherever it shows. TES-858: a field in a private
// group or fieldset is private. Pure and Studio-safe (src/schema/diff-type.ts uses it).

/** The group names of a field: [] without `group`, one name, or the list (strings only, in order, without repeats). */
export function fieldGroups(f: object | null | undefined): string[] {
  const g = (f as { group?: unknown } | null | undefined)?.group
  if (typeof g === 'string') return g ? [g] : []
  if (!Array.isArray(g)) return []
  return [...new Set(g.filter((x): x is string => typeof x === 'string' && x !== ''))]
}

/** Is the field in group `name`? */
export const inGroup = (f: object | null | undefined, name: string): boolean => fieldGroups(f).includes(name)

/** A group or fieldset of a type that is private. */
export const privateSet = (list: unknown): Set<string> => new Set((Array.isArray(list) ? list : []).filter((g) => !!g && typeof g === 'object' && (g as { visibility?: unknown }).visibility === 'private').map((g) => String((g as { name?: unknown }).name)))

/**
 * Is this top-level field of `t` private (its own `visibility`, or one of its groups' or its fieldset's)? TES-859: a
 * field in several groups is private when any of them is. Structural types, so the Studio's own type shapes fit.
 */
export function isPrivateField(t: { groups?: unknown; fieldsets?: unknown }, f: object & { visibility?: unknown; fieldset?: unknown }): boolean {
  if (f.visibility === 'private') return true
  const groups = fieldGroups(f)
  if (groups.length && groups.some((g) => privateSet(t.groups).has(g))) return true
  return typeof f.fieldset === 'string' && privateSet(t.fieldsets).has(f.fieldset)
}

