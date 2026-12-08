// TES-489: CSV export of a view or a type, and the CSV import dialog (lazy chunk, mounted by CsvHost in the project
// layout so any screen can open it: the database toolbar, document lists, ⌘K).
import { api } from '@/lib/api'
import { saveBlob } from '@/lib/download'
import { slugify } from '@/lib/slug'
import { create } from '@/components/app/store'

export const csvImportStore = create<{ type: string } | null>(null)
/** Open the import dialog for a document type. */
export function openCsvImport(type: string) { csvImportStore.set({ type }) }

/**
 * Download what a view shows as CSV (POST …/views/:id/export). `view` is the unsaved definition on screen; a type
 * without a view uses id "default.<type>.table" with `allFields`.
 */
export async function downloadCsv(p: { papi: { inst: string }; ds: string }, o: { type: string; viewId: string; name?: string; view?: unknown; allFields?: boolean; lang?: string }) {
  const text = await api<string>(`${p.papi.inst}/datasets/${encodeURIComponent(p.ds)}/views/${encodeURIComponent(o.viewId)}/export`, {
    body: { ...(o.view ? { view: o.view } : {}), ...(o.allFields ? { allFields: true } : {}), ...(o.lang ? { lang: o.lang } : {}) }, text: true, tag: 'studio.views.export',
  })
  const slug = slugify(o.name ?? 'all', Infinity) || 'view'
  saveBlob(text, `${o.type}-${slug}-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8')
}
