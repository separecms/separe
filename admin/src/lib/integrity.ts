// TES-514: data integrity in the Studio. What stored documents hold that the schema does not describe (values without
// a field, wrong types, items of types a list no longer allows, options that are gone, missing references): the types
// of the /data/integrity routes, the labels of the kinds, and the path helpers the editor uses to remove or move a
// stray value as an ordinary edit of the draft. The server side is src/schema/integrity.ts and src/content/integrity.ts.
import { api } from './api'

export const INTEGRITY_KINDS = ['unknown_field', 'wrong_type', 'unknown_member', 'missing_key', 'invalid_option', 'unknown_type', 'missing_reference'] as const
export type IntegrityKind = (typeof INTEGRITY_KINDS)[number]
export type IntegrityCounts = Partial<Record<IntegrityKind, number>>

export interface IntegrityIssue {
  kind: IntegrityKind
  severity: 'error' | 'warning' | 'info'
  /** Index path: `sections[2].oldField`. */
  path: string
  /** Keyed path: `sections[_key=="a1"].oldField`. */
  keyedPath: string
  code: string
  message: string
  hint: string
  fix: 'unset' | 'remove_item' | 'assign_key' | null
  value?: unknown
  valueType?: string
  valueTruncated?: boolean
}

export interface IntegrityDocument {
  id: string; documentId: string; version: 'draft' | 'published'; type: string; title: string; updatedAt: string | null; rev: string | null
  total: number; counts: IntegrityCounts; truncated?: boolean; issues?: IntegrityIssue[]
}

export interface IntegrityReport {
  dataset: string; schemaVersion: number; type: string | null; scanned: number; affected: number; issues: number; kinds: IntegrityCounts
  severities: { error: number; warning: number; info: number }
  types: { type: string; title: string; known: boolean; scanned: number; affected: number; issues: number; kinds: IntegrityCounts }[]
  referencesChecked: boolean; documents: IntegrityDocument[]; next: string | null
}

export interface CheckedBody { id: string; type: string; issues: IntegrityIssue[]; counts: IntegrityCounts; truncated?: boolean; moveTargets?: Record<string, string[]> }

export interface CleanedVersion {
  id: string; documentId: string; version: 'draft' | 'published'; type: string; status: 'cleaned' | 'would_clean' | 'skipped'
  fixed: { kind: IntegrityKind; path: string; keyedPath: string; fix: string }[]
  reason?: { code: string; message: string; hint?: string }
}

export interface CleanUpReport {
  dryRun: boolean; dataset: string; type: string | null; kinds: IntegrityKind[]; versions: string; cleaned: number; skipped: number; fixes: number
  fixesByKind: IntegrityCounts; remaining: number; next: string | null; documents: CleanedVersion[]; documentsTruncated?: boolean
}

/** What a schema save reports about stored data (SchemaSaveResult.dataIntegrity). */
export interface IntegrityImpact {
  documents: number; issues: number; kinds: IntegrityCounts
  types: Record<string, { documents: number; issues: number; kinds: IntegrityCounts }>
  added: { documents: number; issues: number }; addedKinds: IntegrityCounts; hint?: string
}

/** The whole project, counts only (GET /v1/projects/:pid/schema/integrity; needs schema:write). */
export interface IntegritySummary {
  schemaVersion: number
  datasets: { dataset: string; scanned: number; affected: number; issues: number; kinds: IntegrityCounts; types: { type: string; affected: number; issues: number; kinds: IntegrityCounts }[] }[]
}

export const integrityApi = (pid: string) => {
  const base = (ds: string) => `/p/${pid}/v1/data/integrity/${encodeURIComponent(ds)}`
  return {
    report: (ds: string, query: { type?: string; kinds?: string; limit?: number; cursor?: string; details?: boolean; values?: boolean } = {}) => api<IntegrityReport>(base(ds), { query }),
    check: (ds: string, documents: unknown[], moveTargets = true) => api<{ schemaVersion: number; referencesChecked: boolean; results: CheckedBody[] }>(`${base(ds)}/check`, { body: { documents, moveTargets, values: true } }),
    clean: (ds: string, body: { type?: string; ids?: string[]; kinds: IntegrityKind[]; versions?: 'all' | 'drafts' | 'published'; dryRun?: boolean; limit?: number; cursor?: string }) =>
      api<CleanUpReport>(`${base(ds)}/clean`, { body }),
    summary: () => api<IntegritySummary>(`/v1/projects/${pid}/schema/integrity`),
  }
}

export const integrityKeys = {
  all: (pid: string) => ['integrity', pid] as const,
  summary: (pid: string, version: number) => ['integrity', pid, 'summary', version] as const,
  report: (pid: string, ds: string, type: string, version: number) => ['integrity', pid, 'report', ds, type, version] as const,
  document: (pid: string, ds: string, id: string, version: number, rev: string) => ['integrity', pid, 'document', ds, id, version, rev] as const,
}

/** Labels of the kinds: a short name, what one issue is, and what the clean-up does with it. */
export const KIND_INFO: Record<IntegrityKind, { label: string; one: string; many: string; action: string | null; what: string }> = {
  unknown_field: { label: 'Unknown fields', one: 'unknown field', many: 'unknown fields', action: 'Remove the values', what: 'Values the schema has no field for. The clean-up removes them.' },
  wrong_type: { label: 'Wrong type', one: 'value of the wrong type', many: 'values of the wrong type', action: 'Reset the values', what: 'Values that do not fit the type of their field. The clean-up resets (removes) them.' },
  unknown_member: { label: 'Invalid list items', one: 'invalid list item', many: 'invalid list items', action: 'Remove the items', what: 'List items of a type their list no longer allows. The clean-up removes the items.' },
  missing_key: { label: 'Missing keys', one: 'list item without a key', many: 'list items without a key', action: 'Assign keys', what: 'List items without a _key, or sharing one. The clean-up assigns new keys; nothing is removed.' },
  invalid_option: { label: 'Invalid options', one: 'value outside the options', many: 'values outside the options', action: 'Reset the values', what: 'Values that are not among the options of their field. The clean-up resets (removes) them.' },
  unknown_type: { label: 'Removed type', one: 'document of a removed type', many: 'documents of a removed type', action: null, what: 'Documents of a type the schema no longer has. Add the type back, or delete the documents.' },
  missing_reference: { label: 'Missing references', one: 'reference to a missing document', many: 'references to missing documents', action: 'Remove the references', what: 'References to documents that do not exist. The clean-up removes the references.' },
}

export const countText = (kind: IntegrityKind, n: number) => `${n} ${n === 1 ? KIND_INFO[kind].one : KIND_INFO[kind].many}`
/** "3 unknown fields, 1 value of the wrong type", in the order of the kinds. */
export const kindsText = (kinds: IntegrityCounts) => INTEGRITY_KINDS.filter((k) => kinds[k]).map((k) => countText(k, kinds[k]!)).join(', ')

/** A stored value as text for a preview: strings as they are, everything else as JSON. */
export function valuePreview(v: unknown, pretty = false): string {
  if (v === undefined) return ''
  if (typeof v === 'string') return v
  try { return JSON.stringify(v, null, pretty ? 2 : undefined) ?? String(v) } catch { return String(v) }
}

// ------------------------------------------------------------------ paths

type Seg = { field: string } | { index: number } | { key: string }

export function parsePath(path: string): Seg[] {
  const segs: Seg[] = []
  const re = /([A-Za-z_][A-Za-z0-9_]*)|\[(-?\d+)\]|\[_key\s*==\s*["']([^"']+)["']\]|\./y
  let i = 0
  while (i < path.length) {
    re.lastIndex = i
    const m = re.exec(path)
    if (!m) throw new Error(`Invalid path ${path}`)
    if (m[1] !== undefined) segs.push({ field: m[1] })
    else if (m[2] !== undefined) segs.push({ index: Number(m[2]) })
    else if (m[3] !== undefined) segs.push({ key: m[3] })
    i = re.lastIndex
  }
  return segs
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function step(cur: unknown, s: Seg): { parent: Record<string, unknown>; key: string } | { parent: unknown[]; index: number } | null {
  if ('field' in s) return isObj(cur) && Object.hasOwn(cur, s.field) ? { parent: cur, key: s.field } : null
  if (!Array.isArray(cur)) return null
  const index = 'index' in s ? (s.index < 0 ? cur.length + s.index : s.index) : cur.findIndex((x) => isObj(x) && x._key === s.key)
  return index >= 0 && index < cur.length ? { parent: cur, index } : null
}

function locate(root: Record<string, unknown>, path: string) {
  let segs: Seg[]
  try { segs = parsePath(path) } catch { return null }
  let cur: unknown = root
  for (let i = 0; i < segs.length; i++) {
    const at = step(cur, segs[i])
    if (!at) return null
    if (i === segs.length - 1) return at
    cur = 'index' in at ? at.parent[at.index] : at.parent[at.key]
  }
  return null
}

/** The value at a path (keyed or index), or undefined when the path leads nowhere. */
export function valueAt(doc: Record<string, unknown>, path: string): unknown {
  const at = locate(doc, path)
  return !at ? undefined : 'index' in at ? at.parent[at.index] : at.parent[at.key]
}

/** The top-level field a path belongs to. */
export const topOf = (path: string): string => /^[A-Za-z_][A-Za-z0-9_]*/.exec(path)?.[0] ?? path

/**
 * The document without the values at `paths` (object members are unset, list items removed). The input is not
 * modified. Every target is located before anything changes, so removing several items of one list never shifts the
 * ones still to go.
 */
export function withoutPaths(doc: Record<string, unknown>, paths: string[]): Record<string, unknown> {
  const out = structuredClone(doc)
  const unsets: [Record<string, unknown>, string][] = []
  const removals = new Map<unknown[], Set<number>>()
  for (const p of paths) {
    const at = locate(out, p)
    if (!at) continue
    if ('index' in at) { let s = removals.get(at.parent); if (!s) removals.set(at.parent, (s = new Set())); s.add(at.index) }
    else unsets.push([at.parent, at.key])
  }
  for (const [parent, key] of unsets) delete parent[key]
  for (const [list, idx] of removals) for (const i of [...idx].sort((a, b) => b - a)) list.splice(i, 1)
  return out
}

/** The top-level fields that differ between two versions of a document, with their new values (undefined: unset). */
export function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): [string, unknown][] {
  const out: [string, unknown][] = []
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k.startsWith('_')) continue
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out.push([k, after[k]])
  }
  return out
}
