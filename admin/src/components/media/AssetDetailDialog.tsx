// WS-P: the asset detail as a large dialog (library grid, pickers). Same view as the /media/:assetId page.
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { AssetDetailView, type AssetDetailProps } from './AssetDetail'

export function AssetDetailDialog({ id, open, onOpenChange, ...rest }: Omit<AssetDetailProps, 'variant' | 'id' | 'onClose'> & { id: string | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open && !!id} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[calc(100svh-1rem)] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 sm:h-[calc(100svh-4rem)] sm:max-w-[min(1280px,calc(100%-4rem))]"
        >
        <DialogTitle className="sr-only">Asset details</DialogTitle>
        <DialogDescription className="sr-only">Preview, metadata, usage and URLs of the selected file. Use the arrow keys to move between files.</DialogDescription>
        {id && <AssetDetailView id={id} variant="dialog" onClose={() => onOpenChange(false)} {...rest} />}
      </DialogContent>
    </Dialog>
  )
}
