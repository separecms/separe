// separe/migrate: content migrations as code, modelled on Sanity's `sanity/migrate`.
//
//   import { defineMigration, at, set, unset, setIfMissing } from 'separe/migrate'
//   export default defineMigration({
//     title: 'Rename "name" to "fullName" on authors',
//     documentTypes: ['author'],
//     filter: 'defined(name)',
//     migrate: {
//       document(doc) { return [at('fullName', setIfMissing(doc.name)), at('name', unset())] },
//     },
//   })
//
// Run with `separe migration run ./migrations/rename.js [--dataset production] [--dry-run]`. The runner takes a
// snapshot first, applies the changes through the normal mutation pipeline (validation, history, webhooks) and prints
// a summary. Everything here is plain data: zero dependencies, usable from .js, .mjs and .ts files.

const MIGRATION = '__separeMigration'

/** Declare a migration. Returns the definition unchanged (plus a marker the runner checks). */
export function defineMigration(def) {
  if (!def || typeof def !== 'object') throw new TypeError('defineMigration expects an object')
  if (typeof def.title !== 'string' || !def.title.trim()) throw new TypeError('defineMigration: "title" is required')
  if (!def.migrate || (typeof def.migrate !== 'object' && typeof def.migrate !== 'function')) throw new TypeError('defineMigration: "migrate" must be an object of visitors (document, object, array, string, number, boolean, null, node)')
  if (def.documentTypes !== undefined && !(Array.isArray(def.documentTypes) && def.documentTypes.every((t) => typeof t === 'string'))) throw new TypeError('defineMigration: "documentTypes" must be an array of type names')
  if (def.filter !== undefined && typeof def.filter !== 'string') throw new TypeError('defineMigration: "filter" must be a GROQ boolean expression')
  return { ...def, migrate: typeof def.migrate === 'function' ? { document: def.migrate } : def.migrate, [MIGRATION]: 1 }
}

const arr = (x) => (Array.isArray(x) ? x : [x])

// ---- patch operations (use with at(path, op), or return them from node visitors)
export const set = (value) => ({ type: 'set', value })
export const unset = () => ({ type: 'unset' })
export const setIfMissing = (value) => ({ type: 'setIfMissing', value })
export const inc = (amount = 1) => ({ type: 'inc', amount })
export const dec = (amount = 1) => ({ type: 'dec', amount })
/** position: "before" | "after" | "replace"; referenceItem: index (negative counts from the end) or { _key }. */
export const insert = (items, position, referenceItem) => ({ type: 'insert', items: arr(items), position, referenceItem })
export const append = (items) => insert(items, 'after', -1)
export const prepend = (items) => insert(items, 'before', 0)
export const insertBefore = (items, referenceItem) => insert(items, 'before', referenceItem)
export const insertAfter = (items, referenceItem) => insert(items, 'after', referenceItem)
export const replace = (items, referenceItem) => insert(items, 'replace', referenceItem)

/** Apply an operation (or several) at a path: "a.b", "arr[0]", 'arr[_key=="k"]' or ["arr", { _key: "k" }, "title"]. */
export const at = (path, op) => ({ type: 'at', path, ops: arr(op) })

// ---- document mutations (return them from document visitors)
export const create = (document) => ({ type: 'create', document })
export const createIfNotExists = (document) => ({ type: 'createIfNotExists', document })
export const createOrReplace = (document) => ({ type: 'createOrReplace', document })
export const delete_ = (id) => ({ type: 'delete', id })
export { delete_ as del }
export const patch = (id, ops, options = {}) => ({ type: 'patch', id, patches: arr(ops), ...options })

/** A ready-made migration that moves a top-level field (value untouched) on one type. */
export function renameField(type, from, to, opts = {}) {
  return defineMigration({
    title: opts.title ?? `Rename ${type}.${from} → ${to}`,
    documentTypes: [type],
    filter: `defined(${from})`,
    migrate: {
      document(doc) {
        if (!(from in doc)) return undefined
        const ops = []
        if (!(to in doc)) ops.push(at(to, set(doc[from])))
        ops.push(at(from, unset()))
        return ops
      },
    },
  })
}
