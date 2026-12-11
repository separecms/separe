// TES-517 (B8): the Studio side of saved views (src/server/routes/saved-views.ts, /v1/views/:kind): one client for the
// database views of a document type (kind documents) and the saved filters of the activity log and analytics
// (activity, analytics). `scope` is project:<id> (documents, with the dataset), organization:<id> or instance.
import { api } from './api'

export type SavedViewKind = 'documents' | 'activity' | 'analytics' | 'pin' // TES-779: pin, lib/pins.ts

export function savedViewsApi<V>(kind: SavedViewKind, at: { scope: string; dataset?: string }) {
  const base = `/v1/views/${kind}`
  const query = { scope: at.scope, dataset: at.dataset }
  const one = (id: string) => `${base}/${encodeURIComponent(id)}`
  return {
    list: (filter: Record<string, string | undefined> = {}) => api<{ views: V[] }>(base, { query: { ...query, ...filter } }).then((r) => r.views),
    /** The whole answer: documents views of one type also carry the type's database header (TES-522). */
    listAll: (filter: Record<string, string | undefined> = {}) => api<{ views: V[]; header?: Record<string, unknown> }>(base, { query: { ...query, ...filter } }),
    /** One view by id (documents: also "default.<type>.<layout>"); 404 when the caller may not see it. */
    get: (id: string) => api<{ view: V }>(one(id), { query }).then((r) => r.view),
    /** Create or replace the view saved under `id`. */
    put: (id: string, body: unknown, dryRun = false) => api<{ view: V; created: boolean; dryRun?: true }>(one(id), { method: 'PUT', query: { ...query, dryRun: dryRun ? 'true' : undefined }, body }),
    /** Save by name (activity and analytics filters: the same name again replaces its query). */
    save: (body: unknown) => api<{ view: V; created: boolean }>(base, { method: 'POST', query, body }),
    remove: (id: string) => api<{ deleted: boolean | string }>(one(id), { method: 'DELETE', query }),
  }
}
