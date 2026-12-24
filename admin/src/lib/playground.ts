// WS-A (TES-254): query playground URL state. Everything that defines a run lives in the URL, so a playground link
// can be shared and reloaded: /p/<pid>/<dataset>/query?query=…&params=…&perspective=…
export type Perspective = 'published' | 'drafts' | 'raw' | `release:${string}` // TES-010: a release over published
export const PERSPECTIVES: { id: Perspective; label: string; desc: string }[] = [
  { id: 'published', label: 'Published', desc: 'What websites see: published documents only' },
  { id: 'drafts', label: 'Drafts', desc: 'Drafts in place of their published versions' },
  { id: 'raw', label: 'Raw', desc: 'Every document as stored, drafts.* ids included' },
]

export interface PlaygroundState { query: string; params: string; perspective: Perspective; /** VV: the visual builder's state (JSON), while the builder is open */ builder?: string
  /** TES-756: a GraphQL operation and its variables (JSON), in place of the GROQ query. */ graphql?: string; variables?: string }

/** Parameter names ($slug, $limit) used by a query, in order of appearance. */
export function paramNames(query: string): string[] {
  const out: string[] = []
  for (const m of query.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""').matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)) if (!out.includes(m[1])) out.push(m[1])
  return out
}

/** Params JSON for a query: the known values, `null` for every other $name it uses. */
export function paramsFor(query: string, known?: unknown): string {
  const k = known && typeof known === 'object' && !Array.isArray(known) ? (known as Record<string, unknown>) : {}
  const names = paramNames(query)
  if (!names.length && !Object.keys(k).length) return ''
  return JSON.stringify(Object.fromEntries([...names.map((n) => [n, n in k ? k[n] : null]), ...Object.entries(k).filter(([n]) => !names.includes(n))]), null, 2)
}

export function playgroundSearch(s: Partial<PlaygroundState>): string {
  const qs = new URLSearchParams()
  if (s.graphql !== undefined) {
    if (s.graphql) qs.set('graphql', s.graphql)
    if (s.variables?.trim() && s.variables.trim() !== '{}') qs.set('variables', s.variables)
    if (s.perspective && s.perspective !== 'published') qs.set('perspective', s.perspective)
    return qs.size ? `?${qs}` : ''
  }
  if (s.query) qs.set('query', s.query)
  if (s.params && s.params.trim() && s.params.trim() !== '{}') qs.set('params', s.params)
  if (s.perspective && s.perspective !== 'published') qs.set('perspective', s.perspective)
  if (s.builder) qs.set('builder', s.builder)
  const v = qs.toString()
  return v ? `?${v}` : ''
}

export function playgroundPath(pid: string, dataset: string, o: { query: string; params?: unknown }): string {
  return `/p/${pid}/${encodeURIComponent(dataset)}/query${playgroundSearch({ query: o.query, params: paramsFor(o.query, o.params) })}`
}
