// 0.37 (K1, TES-375): deleting a page of a tree type. A page with child pages cannot simply be deleted (the server answers
// 409 page_has_children); the Studio offers to move them up one level in the same transaction instead.
import type { ProjectApi } from '@/lib/api'
import { confirmDialog } from '@/components/app/confirm'
import { treeApi } from './api'

/** Asks, then deletes the page (both versions). Returns false when the person cancelled. */
export async function deletePage(p: { papi: ProjectApi; ds: string }, type: string, page: { id: string; title: string; children: number }, beforeDelete?: () => Promise<void>): Promise<boolean> {
  const kids = page.children
  const ok = await confirmDialog(kids > 0
    ? { title: `Delete “${page.title}”?`, destructive: true, confirmLabel: `Delete and move ${kids} page${kids === 1 ? '' : 's'} up`,
      description: <>It has <strong>{kids} child page{kids === 1 ? '' : 's'}</strong>. They move up one level and take its place; their own child pages stay with them. Both the draft and the published version of “{page.title}” are deleted.</> }
    : { title: `Delete “${page.title}”?`, destructive: true, confirmLabel: 'Delete page', description: 'Both the draft and the published version are deleted. You can restore it from the Trash.' })
  if (!ok) return false
  await beforeDelete?.()
  if (kids > 0) await treeApi(p.papi, p.ds, type).remove({ id: page.id, children: 'reparent' })
  else await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.delete', publishedId: page.id }])
  return true
}
