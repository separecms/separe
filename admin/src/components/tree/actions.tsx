// 0.37 (K1, TES-375): deleting a page of a tree type. A page with child pages cannot simply be deleted (the server answers
// 409 page_has_children); the Studio offers to move them up one level in the same transaction instead.
import type { ProjectApi } from '@/lib/api'
import { confirmDialog } from '@/components/app/confirm'
import { takeDown } from '@/components/reviews/Takedown'
import { deletedVersions } from '@/lib/content-screens'
import { treeApi, type PageNode } from './api'

/** Asks, then deletes the page (every version it has). Returns false when the person cancelled, or a review was requested instead (TES-973). */
export async function deletePage(p: { pid: string; papi: ProjectApi; ds: string; can: (perm: string) => boolean }, type: string, page: Pick<PageNode, 'id' | 'title' | 'children' | 'status'>, beforeDelete?: () => Promise<void>): Promise<boolean> {
  const kids = page.children
  const ok = await confirmDialog(kids > 0
    ? { title: `Delete “${page.title}”?`, destructive: true, confirmLabel: `Delete and move ${kids} page${kids === 1 ? '' : 's'} up`,
      description: <>It has <strong>{kids} child page{kids === 1 ? '' : 's'}</strong>. They move up one level and take its place; their own child pages stay with them. {deletedVersions(page.status)}</> }
    : { title: `Delete “${page.title}”?`, destructive: true, confirmLabel: 'Delete page', description: `${deletedVersions(page.status)} You can restore it from the Trash.` })
  if (!ok) return false
  return takeDown(p, { title: page.title, run: async (reviewException) => {
    await beforeDelete?.()
    if (kids > 0) await treeApi(p.papi, p.ds, type).remove({ id: page.id, children: 'reparent', reviewException })
    else await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.delete', publishedId: page.id }], reviewException ? { reviewException } : {})
  } })
}
