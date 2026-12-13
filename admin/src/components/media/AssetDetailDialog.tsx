// TES-837: the quick look of a media file, for image fields and pickers (leaving the editor there would be wrong):
// the same sections and form as the file's page (/media/:assetId), in a large dialog with "Open the full page".
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { AssetDetailView, type AssetDetailProps } from './AssetDetail'

export function AssetDetailDialog({ id, open, onOpenChange, ...rest }: Omit<AssetDetailProps, 'variant' | 'id' | 'onClose' | 'back'> & { id: string | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open && !!id} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[calc(100svh-1rem)] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 sm:h-[calc(100svh-4rem)] sm:max-w-[min(1280px,calc(100%-4rem))]">
        <DialogTitle className="sr-only">File details</DialogTitle>
        <DialogDescription className="sr-only">Preview, details, usage and URLs of the file. Open the full page for everything in more room.</DialogDescription>
        {id && <AssetDetailView id={id} variant="dialog" onClose={() => onOpenChange(false)} {...rest} />}
      </DialogContent>
    </Dialog>
  )
}
