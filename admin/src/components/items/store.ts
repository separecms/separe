// TT, TES-517 C13: Export and Import of documents and media (the export archive with a selection). The open state lives in the main chunk (every screen can open
// the dialogs: the editor menu, document lists, the media library, the asset detail, ⌘K); the dialogs load on demand.
import { create } from '@/components/app/store'

export type ItemsDialog =
  | { mode: 'export'; ids: string[]; /** For the title: "Export 3 documents". */ label: string; /** Documents in the selection (references only matter then). */ documents: boolean }
  | { mode: 'import' }

export const itemsStore = create<ItemsDialog | null>(null)

/** Open the export dialog for these document and/or asset ids. */
export function openItemsExport(ids: string[], opts: { label: string; documents: boolean }) {
  itemsStore.set({ mode: 'export', ids, ...opts })
}
/** Open the import dialog (drop or pick an export archive). */
export function openItemsImport() { itemsStore.set({ mode: 'import' }) }
