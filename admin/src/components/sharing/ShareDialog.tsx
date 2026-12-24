// TES-888: one Share dialog for a document, a release and files of the media library. Two parts, each shown to those who may use it:
//   People        who can open and change the document in the Studio and through the API (TES-556, TES-852;
//                 components/sharing/Share.tsx SharePeople). Documents only.
//   Preview link  a read-only page of the draft, the release or the files for someone without an account (TES-561;
//                 components/preview-links/PreviewLinks.tsx SharePreviewPanel). The project's Who can share decides
//                 who makes one.
// With both, the dialog has a tab for each; with one, it is that part alone. The editor's Share button and its document
// menu item open it (People first when the document is restricted or locked), the release page's Share and
// the media library's (components/media/ShareFiles.tsx) open the Preview link part. Agents: share_document, unshare_document, create_preview_link, list_preview_links.
import { Link2, Users } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { SharePreviewPanel, previewDescription } from '@/components/preview-links/PreviewLinks'
import type { PreviewTarget } from '@/lib/preview-links'
import { SharePeople } from './Share'

export type ShareTab = 'people' | 'preview'

export function ShareDialog({ open, onOpenChange, tab, onTabChange, people, preview }: {
  open: boolean; onOpenChange: (open: boolean) => void
  /** The part shown first (or the one that exists). */
  tab: ShareTab; onTabChange: (tab: ShareTab) => void
  /** The document whose access is shared; null: no People part (a release, or a type nobody restricts or locks). */
  people?: { id: string; typeTitle: string } | null
  /** What a preview link shows; null: no Preview link part (no preview:share, or not shareable). */
  preview?: { target: PreviewTarget; before?: () => Promise<unknown> } | null
}) {
  const parts: ShareTab[] = [...(people ? ['people' as const] : []), ...(preview ? ['preview' as const] : [])]
  if (!parts.length) return null
  const current = parts.includes(tab) ? tab : parts[0]
  const close = () => onOpenChange(false)
  const peoplePart = people ? <SharePeople id={people.id} typeTitle={people.typeTitle} active={open && current === 'people'} /> : null
  const previewPart = preview ? <SharePreviewPanel target={preview.target} before={preview.before} active={open && current === 'preview'} onDone={close} /> : null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl" data-testid="share-dialog" data-part={current}>
        <DialogHeader>
          <DialogTitle>Share</DialogTitle>
          <DialogDescription>
            {current === 'people' ? 'Who can open and change this document in the Studio and through the API.' : preview ? previewDescription(preview.target) : null}
          </DialogDescription>
        </DialogHeader>
        {parts.length > 1 ? (
          <Tabs value={current} onValueChange={(v) => onTabChange(v as ShareTab)}>
            <TabsList>
              <TabsTrigger value="people" data-testid="share-tab-people"><Users />People</TabsTrigger>
              <TabsTrigger value="preview" data-testid="share-tab-preview"><Link2 />Preview link</TabsTrigger>
            </TabsList>
            <TabsContent value="people" className="pt-3">{peoplePart}</TabsContent>
            <TabsContent value="preview" className="pt-3">{previewPart}</TabsContent>
          </Tabs>
        ) : current === 'people' ? peoplePart : previewPart}
      </DialogContent>
    </Dialog>
  )
}
