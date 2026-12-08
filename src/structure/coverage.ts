// Coverage of a Structure: which document types of the schema it reaches, and which ones editors cannot open from
// Content (Settings › Structure shows them; agents read them from get_structure). A static walk over the JSON tree:
// roles, sites and the principal's read scope do not matter here, only what the tree points at.
import type { SchemaIndex } from '../schema/builtins.ts'
import type { TypeDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'
import type { Structure } from './types.ts'
import { MAX_DEPTH } from './validate.ts'

export interface StructureCoverage {
  /** Number of document types in the schema. */
  documentTypes: number
  /** Types the Structure reaches, with the paths of the items that reach them (validator paths such as `items[2].children[0]`). */
  reached: { type: string; paths: string[] }[]
  /** Types no item reaches. `singleton`: an editor-only document; `form`: form submissions, read in Submissions. */
  unreached: { type: string; title?: string; singleton: boolean; form: boolean }[]
}

const formOf = (t: TypeDef) => (t as any).form ?? (t as any).options?.form

/**
 * Walk the tree: `type` and `document` items reach their type, `list` items their explicit `types` (a list without
 * `types` is a filter across every type and reaches none on its own), `dynamic` items through their child template,
 * `group` items through their children and `documentTypes` every type it does not exclude.
 */
export function structureCoverage(structure: Structure | null | undefined, schema: SchemaIndex): StructureCoverage {
  const docTypes = schema.documentTypes()
  const known = new Set(docTypes.map((t) => t.name))
  const reached = new Map<string, string[]>()
  const reach = (type: unknown, path: string) => {
    if (typeof type !== 'string' || !known.has(type)) return
    const paths = reached.get(type) ?? []
    if (!paths.includes(path)) paths.push(path)
    reached.set(type, paths)
  }
  const walk = (item: unknown, path: string, depth: number) => {
    if (!isObj(item) || depth > MAX_DEPTH) return
    const it = item as Record<string, any>
    switch (it.kind) {
      case 'type': case 'document': reach(it.type, path); break
      case 'list': if (Array.isArray(it.types)) for (const t of it.types) reach(t, path); break
      case 'group': if (Array.isArray(it.children)) it.children.forEach((c: unknown, i: number) => walk(c, `${path}.children[${i}]`, depth + 1)); break
      case 'dynamic': walk(it.child, `${path}.child`, depth + 1); break
      case 'documentTypes': {
        const exclude = new Set(Array.isArray(it.exclude) ? it.exclude : [])
        for (const t of docTypes) if (!exclude.has(t.name)) reach(t.name, path)
        break
      }
    }
  }
  const items = Array.isArray(structure?.items) ? structure.items : []
  items.forEach((it, i) => walk(it, `items[${i}]`, 0))
  return {
    documentTypes: docTypes.length,
    reached: docTypes.filter((t) => reached.has(t.name)).map((t) => ({ type: t.name, paths: reached.get(t.name)! })),
    unreached: docTypes.filter((t) => !reached.has(t.name)).map((t) => ({
      type: t.name, ...(t.title ? { title: t.title } : {}), singleton: !!t.singleton, form: !!formOf(t)?.enabled,
    })),
  }
}
