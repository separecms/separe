// Fetch wrapper: same-origin cookie auth, X-CSRF-Token on every non-GET, Separe error envelope → ApiError.
import { addressAllowed, refuseAddress } from './address-gate' // TES-993
import { reportAnswer } from './connection'
import { quotaMessage } from './quota'
import { HISTORY_LIMIT } from './history'
import { STUDIO_CLIENT, requestTagFor } from './requestTags'
import { isIdle } from './user-input'
import type { SearchAnswer, SearchRequest } from './search' // TES-432
import type { AssetDoc, SimilarAsset, DocInfo, IssuesReport, ProjectInfo, Revision, RevisionGroup, SchemaDef, SchemaSaveResult, WriteResult, Doc, SchemaOwnerResult } from './types'

let csrfToken = ''
const unauthorizedListeners = new Set<(err: ApiError) => void>()
export const setCsrf = (t?: string) => { csrfToken = t ?? '' }
/** WS-P: for raw fetches that need the header (binary downloads). */
export const getCsrf = () => csrfToken
/** A 401 outside /v1/auth/: the session ended (TES-429: the error's code and details say why). */
export const onUnauthorized = (fn: (err: ApiError) => void) => { unauthorizedListeners.add(fn); return () => { unauthorizedListeners.delete(fn) } }
const maintenanceListeners = new Set<(err: ApiError) => void>()
/** TES-441: a 503 `maintenance` answer: the server is being restored (components/app/MaintenanceOverlay.tsx waits it out). */
export const onMaintenance = (fn: (err: ApiError) => void) => { maintenanceListeners.add(fn); return () => { maintenanceListeners.delete(fn) } }
/** TES-441: set while this tab runs the restore itself (its dialog shows the progress instead of the overlay). */
export const maintenanceUi = { ownRestore: false }

const seeAsEndedListeners = new Set<(err: ApiError) => void>()
/** TES-493: a 403 `see_as_expired` answer: "See as another user" ended on the server (time limit, lost right). */
export const onSeeAsEnded = (fn: (err: ApiError) => void) => { seeAsEndedListeners.add(fn); return () => { seeAsEndedListeners.delete(fn) } }

export class ApiError extends Error {
  status: number
  code: string
  hint?: string
  details?: any
  /** TES-808: the server's X-Request-Id for this answer (support details of the error screens). */
  requestId?: string
  constructor(status: number, env: { code?: string; message?: string; hint?: string; details?: any } = {}, requestId?: string) {
    super(env.message || `Request failed (${status})`)
    this.requestId = requestId || undefined
    this.status = status
    this.code = env.code || 'error'
    this.hint = env.hint
    this.details = env.details
  }
}

/** `tag` (TES-361): the request tag for Analytics, `studio.<area>.<what>` (lib/requestTags.ts); default: the current screen. */
export interface ApiOptions { method?: string; body?: unknown; raw?: boolean; headers?: Record<string, string>; query?: Record<string, unknown>; text?: boolean; tag?: string
  /** TES-429: a background request that never counts as activity (default: passive while nobody uses the tab). */
  passive?: boolean
  /** TES-993: ask even while this address is refused, and hear the refusal (default: wait until it is allowed). */
  probe?: boolean }

/** TES-361: the client name and request tag every Studio request carries (also for raw fetch() calls). */
export const studioHeaders = (path: string, tag?: string, passive = isIdle()): Record<string, string> =>
  ({ 'x-separe-client': STUDIO_CLIENT, 'x-separe-tag': requestTagFor(path, tag), ...(passive ? { 'x-separe-passive': '1' } : {}) })

/**
 * One request to the server. TES-993: refused because of this browser's address, it waits and is sent again once the
 * address is allowed (lib/address-gate.ts); the server did nothing with the first one.
 */
export async function api<T = any>(path: string, opts: ApiOptions = {}): Promise<T> {
  for (;;) {
    const wait = opts.probe ? undefined : addressAllowed()
    if (wait) await wait
    try { return await send<T>(path, opts) } catch (e) {
      if (!(e instanceof ApiError && e.status === 403 && e.code === 'address_not_allowed')) throw e
      refuseAddress(String((e.details as { address?: string } | undefined)?.address ?? 'unknown'))
      if (opts.probe) throw e
    }
  }
}

async function send<T>(path: string, opts: ApiOptions): Promise<T> {
  const method = (opts.method ?? (opts.body !== undefined ? 'POST' : 'GET')).toUpperCase()
  const headers: Record<string, string> = { ...studioHeaders(path, opts.tag, opts.passive ?? isIdle()), ...(opts.headers ?? {}) }
  let body: BodyInit | undefined
  if (opts.body !== undefined) {
    if (opts.raw || opts.body instanceof FormData || opts.body instanceof Blob) body = opts.body as BodyInit
    else { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body) }
  }
  if (method !== 'GET' && method !== 'HEAD' && csrfToken) headers['x-csrf-token'] = csrfToken
  let url = path
  if (opts.query) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(opts.query)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v))
    const s = qs.toString()
    if (s) url += (url.includes('?') ? '&' : '?') + s
  }
  let res: Response
  try {
    res = await fetch(url, { method, headers, body, credentials: 'same-origin' })
  } catch (e) {
    reportAnswer(false) // TES-809: the offline bar
    throw new ApiError(0, { code: 'network', message: 'Cannot reach the Separe server', hint: (e as Error).message })
  }
  reportAnswer(true)
  const text = await res.text()
  if (opts.text && res.ok) return text as T
  let data: any = null
  if (text) { try { data = JSON.parse(text) } catch { data = { raw: text } } }
  if (!res.ok) {
    const err = new ApiError(res.status, data?.error ?? { message: res.statusText }, res.headers.get('x-request-id') ?? undefined)
    if (res.status === 401 && (!path.startsWith('/v1/auth/') || path === '/v1/auth/session')) unauthorizedListeners.forEach((fn) => fn(err))
    if (res.status === 503 && err.code === 'maintenance') maintenanceListeners.forEach((fn) => fn(err))
    if (res.status === 403 && err.code === 'see_as_expired') seeAsEndedListeners.forEach((fn) => fn(err))
    throw err
  }
  return data as T
}

/** Human readable error text: message + first details + hint. */
export function describeError(err: unknown): { title: string; description?: string } {
  if (!(err instanceof ApiError)) return { title: (err as Error)?.message ?? String(err) }
  const quota = quotaMessage(err) // 0.18: 409 / 429 quota_exceeded in words, with the limit and the usage
  if (quota) return quota
  // TES-584: the server's hint names the action an agent sends; a person asks in the editor.
  if (err.code === 'review_required') return { title: err.message, description: (err.details as { action?: string } | undefined)?.action !== 'publish' ? 'Nothing was changed: it is still published. Open the document and choose Unpublish or Delete to request the review.' : 'Nothing was published. Open the document and choose Request review; it can be published once it is approved.' }
  const parts: string[] = []
  // Lists of issues come bare (details: [...]) or wrapped (details: { issues: [...] }, e.g. invalid automations).
  const list = Array.isArray(err.details) ? err.details : Array.isArray(err.details?.issues) ? err.details.issues : null
  if (list) parts.push(list.slice(0, 3).map((d: any) => [d.path, d.message].filter(Boolean).join(': ')).join(' · '))
  if (err.hint) parts.push(err.hint)
  return { title: err.message, description: parts.filter(Boolean).join(' — ') || undefined }
}

// TES-008: transaction ids this tab wrote. Live events for them only refresh lists; they never show "updated by".
const ownTx: string[] = []
export const rememberOwnTransaction = (id?: string) => { if (id) { ownTx.push(id); if (ownTx.length > 200) ownTx.shift() } }
export const isOwnTransaction = (id?: string) => !!id && ownTx.includes(id)
const own = <T extends { transactionId?: string }>(r: T) => { rememberOwnTransaction(r?.transactionId); return r }

export function projectApi(pid: string) {
  const base = `/p/${pid}/v1`
  const inst = `/v1/projects/${pid}`
  return {
    pid, base, inst,
    /** `tag` (TES-361): what the query is for, e.g. `studio.desk.list`; default: the current screen. */
    query: <T = any>(ds: string, query: string, params: Record<string, unknown> = {}, perspective: 'raw' | 'drafts' | 'published' = 'raw', tag?: string) =>
      api<{ result: T }>(`${base}/data/query/${ds}`, { body: { query, params, perspective }, tag }).then((r) => r.result),
    /** TES-432: the search engine (ranked, typo tolerant, with highlights), with the caller's access. */
    search: <D = unknown>(ds: string, req: SearchRequest, tag?: string) => api<SearchAnswer<D>>(`${base}/search/${ds}`, { body: req, tag }),
    actions: (ds: string, actions: unknown[], extra: Record<string, unknown> = {}) => api<WriteResult>(`${base}/data/actions/${ds}`, { body: { actions, ...extra } }).then(own),
    mutate: (ds: string, mutations: unknown[], extra: Record<string, unknown> = {}) => api<WriteResult>(`${base}/data/mutate/${ds}`, { body: { mutations, ...extra } }).then(own),
    info: (ds: string, id: string) => api<DocInfo>(`${base}/data/info/${ds}/${encodeURIComponent(id)}`, { tag: 'studio.editor.document' }),
    history: (ds: string, id: string) => api<{ revisions: Revision[] }>(`${base}/data/history/${ds}/documents/${encodeURIComponent(id)}`).then((r) => r.revisions),
    // WS-R (TES-014): grouped history; servers without grouping return only `revisions` (one group per revision).
    historyGroups: (ds: string, id: string) => api<{ revisions: Revision[]; groups?: RevisionGroup[] }>(`${base}/data/history/${ds}/documents/${encodeURIComponent(id)}`, { query: { group: '1', limit: String(HISTORY_LIMIT) } })
      .then((r) => r.groups ?? r.revisions.map((x) => ({ rev: x.rev, kind: x.kind, author: x.author, agent: x.agent ?? null, count: 1, from: x.createdAt, to: x.createdAt, revisions: [x] }))),
    /** TES-950: the names of the fields that changed between pairs of revisions ("<from>~<to>", at most 50). */
    historyChanges: (ds: string, id: string, pairs: string[]) => api<{ changes: { from: string | null; to: string; fields: string[] | null }[] }>(`${base}/data/history/${ds}/documents/${encodeURIComponent(id)}/changes`, { query: { pairs: pairs.join(',') } }).then((r) => r.changes),
    revision: (ds: string, id: string, rev: string) => api<{ document: Doc }>(`${base}/data/history/${ds}/documents/${encodeURIComponent(id)}`, { query: { revision: rev } }).then((r) => r.document),
    issues: (ds: string) => api<IssuesReport>(`${base}/data/issues/${ds}`),
    /** `accept` / `maxSize` (TES-233): a field's limits, enforced by the server too. */
    upload: (ds: string, file: File, kind?: 'images' | 'files', opts: { private?: boolean; accept?: string; maxSize?: number } = {}) => {
      const k = kind ?? (file.type.startsWith('image/') ? 'images' : 'files')
      return api<{ document: AssetDoc; deduplicated: boolean; /** TES-548: look-alikes in the library */ similar?: SimilarAsset[] }>(`${base}/assets/${k}/${ds}`, { method: 'POST', raw: true, body: file, headers: { 'content-type': file.type || 'application/octet-stream' },
        query: { filename: file.name, private: opts.private ? 1 : undefined, accept: opts.accept || undefined, maxSize: opts.maxSize || undefined } })
    },
    /** The server fetches the URL (through its guard against private addresses). TES-723: `kind`, `private`, `altText` for pasted images. */
    importUrl: (ds: string, url: string, opts: { kind?: 'image' | 'file'; private?: boolean; visibility?: 'public' | 'private'; altText?: string } = {}) => api<{ document: AssetDoc }>(`${base}/assets/import/${ds}`, { body: { url, ...opts } }),
    deleteAsset: (ds: string, id: string) => api(`${base}/assets/${ds}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    project: () => api<ProjectInfo>(inst),
    patchProject: (patch: unknown) => api(inst, { method: 'PATCH', body: patch }),
    schema: () => api<{ version: number; owner?: 'code' | 'live'; schema: SchemaDef; resolved?: SchemaDef; translateModes?: Record<string, Record<string, 'translate' | 'copy' | 'ignore'>>; legacy?: string[]; structureProblems?: { path: string; type: string }[] }>(`${inst}/schema`),
    /** 0.17: the schema as separe.config.ts code (defineType / defineForm); one type with `type`. */
    schemaCode: (type?: string) => api<string>(`${inst}/schema/code`, { query: { type }, text: true }),
    /** 0.17: change the schema owner (admins). */
    setSchemaOwner: (owner: 'code' | 'live', dryRun = false) => api<SchemaOwnerResult>(`${inst}/schema/owner`, { method: 'PUT', body: { owner, dryRun } }),
    putSchema: (schema: SchemaDef, opts: { dryRun?: boolean; force?: boolean } = {}) => api<SchemaSaveResult>(`${inst}/schema`, { method: 'PUT', body: { schema, ...opts } }),
    get: <T = any>(sub: string) => api<T>(`${inst}${sub}`),
    send: <T = any>(sub: string, opts: ApiOptions) => api<T>(`${inst}${sub}`, opts),
  }
}
export type ProjectApi = ReturnType<typeof projectApi>
