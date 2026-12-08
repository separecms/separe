// Internal (not a package entry point; `Patch` and `Transaction` are re-exported from separe): the @sanity/client
// write builders on top of Separe's mutation API. `client.patch(id).set({…}).commit()`,
// `client.transaction().create({…}).patch(id, (p) => p.inc({…})).commit()`.

const INSERT_POSITIONS = ['before', 'after', 'replace']

/** `id`, `[ids]`, `{ id }` or `{ query, params }` → the selection part of a patch or delete mutation. */
export function selectionOf(selection) {
  if (typeof selection === 'string') return { id: selection }
  if (Array.isArray(selection)) return { query: '*[_id in $ids]', params: { ids: selection } }
  if (selection && typeof selection === 'object') {
    if (typeof selection.query === 'string') return { query: selection.query, ...(selection.params ? { params: selection.params } : {}) }
    if (typeof selection.id === 'string') return { id: selection.id }
    if (Array.isArray(selection.id)) return selectionOf(selection.id)
  }
  throw new Error('Unknown selection: pass a document id, an array of ids, or { query, params }')
}

/** The published id of a draft (`drafts.<id>`) or release version (`versions.<release>.<id>`) id. */
export function publishedIdOf(id) {
  if (typeof id !== 'string' || !id) return undefined
  if (id.startsWith('drafts.')) return id.slice(7)
  if (id.startsWith('versions.')) return id.split('.').slice(2).join('.')
  return id
}

/** `drafts.<id>` without a release, `versions.<releaseId>.<id>` with one. */
export const versionIdOf = (publishedId, releaseId) => (releaseId ? `versions.${releaseId}.${publishedId}` : `drafts.${publishedId}`)

/** A release id like @sanity/client's: `r` and eight letters or digits. */
export function randomReleaseId() {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const rnd = crypto.getRandomValues(new Uint8Array(8))
  return 'r' + Array.from(rnd, (b) => chars[b % chars.length]).join('')
}

/**
 * @sanity/client's return shapes over Separe's mutation result: `returnDocuments` gives the written documents (the
 * first with `returnFirst`); otherwise the full result plus `documentId` (`returnFirst`) or `documentIds`.
 */
export function mutationResultShape(raw, { returnFirst = false, returnDocuments = false } = {}) {
  const results = Array.isArray(raw?.results) ? raw.results : []
  if (returnDocuments) {
    const byId = new Map((raw?.documents ?? []).map((d) => [d._id, d]))
    const docs = results.map((r) => byId.get(r.id)).filter(Boolean)
    return returnFirst ? docs[0] : docs
  }
  return returnFirst ? { ...raw, documentId: results[0]?.id } : { ...raw, documentIds: results.map((r) => r.id) }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** A patch builder (`client.patch(selection)`). Operations: set, setIfMissing, unset, inc, dec, insert, append, prepend, ifRevisionId. */
export class Patch {
  constructor(selection, operations = {}, commit = null) {
    this.selection = selection
    this.operations = { ...operations }
    this._commit = commit
  }

  _assign(op, attrs) {
    if (!isObject(attrs)) throw new Error(`${op}() takes an object of path → value`)
    this.operations[op] = { ...this.operations[op], ...attrs }
    return this
  }

  set(attrs) { return this._assign('set', attrs) }
  setIfMissing(attrs) { return this._assign('setIfMissing', attrs) }
  inc(attrs) { return this._assign('inc', attrs) }
  dec(attrs) { return this._assign('dec', attrs) }
  unset(paths) {
    if (!Array.isArray(paths)) throw new Error('unset() takes an array of paths')
    this.operations.unset = [...(this.operations.unset ?? []), ...paths]
    return this
  }
  /** `insert('after', 'tags[-1]', ['x'])`; one insert per patch (a later one replaces it), as in @sanity/client. */
  insert(at, selector, items) {
    if (!INSERT_POSITIONS.includes(at)) throw new Error(`insert(at, …): \`at\` must be one of ${INSERT_POSITIONS.join(', ')}`)
    if (typeof selector !== 'string' || !Array.isArray(items)) throw new Error('insert(at, selector, items) takes a path string and an array')
    this.operations.insert = { [at]: selector, items }
    return this
  }
  append(selector, items) { return this.insert('after', `${selector}[-1]`, items) }
  prepend(selector, items) { return this.insert('before', `${selector}[0]`, items) }
  /** Only apply when the document still has this revision (409 `revision_mismatch` otherwise). */
  ifRevisionId(rev) { this.operations.ifRevisionID = rev; return this }

  serialize() { return { ...selectionOf(this.selection), ...this.operations } }
  toJSON() { return this.serialize() }
  reset() { this.operations = {}; return this }
  clone() { return new Patch(this.selection, structuredClone(this.operations), this._commit) }

  /** The patched document by default (all patched documents for a query or several ids); options as for `mutate`. */
  commit(options) {
    if (!this._commit) throw new Error('No client bound to this patch: use client.patch(), or pass it to client.mutate()')
    return this._commit([{ patch: this.serialize() }], options, { returnFirst: typeof this.selection === 'string', returnDocuments: true })
  }
}

/** A transaction builder (`client.transaction()`): mutations that commit together or not at all. */
export class Transaction {
  constructor(operations = [], commit = null, transactionId) {
    this.operations = [...operations]
    this._commit = commit
    this.trxId = transactionId
  }

  _add(mutation) { this.operations.push(mutation); return this }

  create(doc) {
    if (!isObject(doc) || typeof doc._type !== 'string') throw new Error('create(): the document needs a `_type`')
    return this._add({ create: doc })
  }
  createOrReplace(doc) {
    if (!isObject(doc) || typeof doc._id !== 'string') throw new Error('createOrReplace(): the document needs an `_id`')
    return this._add({ createOrReplace: doc })
  }
  createIfNotExists(doc) {
    if (!isObject(doc) || typeof doc._id !== 'string') throw new Error('createIfNotExists(): the document needs an `_id`')
    return this._add({ createIfNotExists: doc })
  }
  delete(documentId) {
    if (typeof documentId !== 'string') throw new Error('delete() takes a document id')
    return this._add({ delete: { id: documentId } })
  }
  /** `patch(patch)`, `patch(id, (p) => p.set({…}))` or `patch(id, { set: {…} })`. */
  patch(target, operations) {
    if (target instanceof Patch) return this._add({ patch: target.serialize() })
    if (typeof operations === 'function') {
      const p = operations(new Patch(target, {}, this._commit))
      if (!(p instanceof Patch)) throw new Error('The function passed to patch() must return the patch')
      return this._add({ patch: p.serialize() })
    }
    return this._add({ patch: { ...selectionOf(target), ...operations } })
  }
  /** Get, or set (chainable) the transaction id. */
  transactionId(id) {
    if (id === undefined) return this.trxId
    this.trxId = id
    return this
  }

  serialize() { return [...this.operations] }
  toJSON() { return this.serialize() }
  reset() { this.operations = []; return this }

  /** `{ transactionId, results, documentIds, … }` by default; `{ returnDocuments: true }` gives the documents. */
  commit(options) {
    if (!this._commit) throw new Error('No client bound to this transaction: use client.transaction(), or pass it to client.mutate()')
    return this._commit(this.serialize(), { ...(this.trxId ? { transactionId: this.trxId } : {}), ...options }, { returnDocuments: false })
  }
}
