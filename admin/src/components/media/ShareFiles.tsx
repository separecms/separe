// TES-979: share files of the library by link: a file's page, the menu of a tile or a row, and the selection bar open the
// one Share dialog (components/sharing/ShareDialog.tsx) on these files. Agents: create_preview_link { files }.
import { useState } from 'react'
import { Download, FolderInput, MoreHorizontal, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ShareDialog } from '@/components/sharing/ShareDialog'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import type { AssetDoc } from '@/lib/types'
import { assetDownloadUrl } from '@/lib/asset-urls'
import { usePreviewSharing, type PreviewTarget } from '@/lib/preview-links'
import type { LibraryAsset } from './api'
import { assetKind, assetName } from './shared'

type Shareable = LibraryAsset | AssetDoc
/** Kinds a browser shows; the page of a link has only the name of the others. */
const SHOWN = new Set(['image', 'vector', 'pdf', 'video', 'audio'])

export function useShareFiles() {
  const p = useProject()
  const sharing = usePreviewSharing()
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState<PreviewTarget | null>(null)
  const isPrivate = (a: Shareable) => p.dataset?.visibility === 'private' || (a as LibraryAsset).visibility === 'private'
  return {
    /** Whether this person may share files by link (preview:share and the project's Who can share). */
    can: p.can('preview:share') && sharing.data?.canShare !== false,
    max: sharing.data?.limits.files ?? 100,
    share: (assets: Shareable[]) => {
      if (!assets.length) return
      setTarget({ kind: 'files', id: assets.map((a) => a._id).join(' '), title: assets.length === 1 ? assetName(assets[0]) : undefined,
        files: { ids: assets.map((a) => a._id), private: assets.filter(isPrivate).length, noPreview: assets.filter((a) => !SHOWN.has(assetKind(a))).length } })
      setOpen(true)
    },
    dialog: target && <ShareDialog open={open} onOpenChange={setOpen} tab="preview" onTabChange={() => {}} preview={{ target }} />,
  }
}
export type ShareFiles = ReturnType<typeof useShareFiles>

/** The ⋯ menu of one file in the grid and the list. `open`: also from the keyboard (the context-menu key or Shift+F10 on the file). */
export function FileMenu({ asset, sharing, onMove, open, onOpenChange, className }: {
  asset: LibraryAsset; sharing: ShareFiles; onMove?: () => void; open: boolean; onOpenChange: (open: boolean) => void; className?: string
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon-xs" variant="ghost" tabIndex={-1} aria-label={`Actions for ${assetName(asset)}`} className={cn('bg-card', className)} onClick={(e) => e.stopPropagation()} data-testid="asset-menu"><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44" onClick={(e) => e.stopPropagation()}>
        {sharing.can && <DropdownMenuItem onSelect={() => sharing.share([asset])} data-testid="asset-menu-share"><Share2 />Share…</DropdownMenuItem>}
        <DropdownMenuItem asChild><a href={assetDownloadUrl(asset)} download={asset.originalFilename ?? true}><Download />Download</a></DropdownMenuItem>
        {onMove && <DropdownMenuItem onSelect={onMove}><FolderInput />Move to…</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
