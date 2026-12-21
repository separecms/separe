// A widget setting that names an image of the project's media library (`x-widget: "image"`, the Intro widget's image):
// the chosen image as a thumbnail with Change and Remove, or Choose an image. The media library's picker
// (AssetPickerDialog) does the choosing, uploads included. Project dashboards only.
import { useState } from 'react'
import { ImageIcon, ImageOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { AssetVisual } from '@/components/media/shared'
import { useAssetDetail } from '@/components/media/api'

export default function ImageSetting({ id, value, onChange, described }: { id: string; value: string; onChange: (v: string | undefined) => void; described?: string }) {
  const [open, setOpen] = useState(false)
  const q = useAssetDetail(value || null)
  const asset = q.data?.asset
  return (
    <div className="flex items-center gap-3" aria-describedby={described}>
      <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted" data-testid="widget-setting-image-preview">
        {!value ? <ImageIcon className="size-5 text-muted-foreground" aria-hidden />
          : q.isLoading ? <Skeleton className="size-full rounded-none" />
          : asset ? <AssetVisual asset={asset} size={128} className="size-full object-cover" />
          : <ImageOff className="size-5 text-muted-foreground" aria-label="This image is not in the media library" />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="truncate text-sm">{!value ? 'No image' : asset ? (asset.title || asset.originalFilename || asset.altText || 'Image') : q.isLoading ? 'Loading…' : 'Not in the media library'}</span>
        <div className="flex gap-2">
          <Button id={id} type="button" variant="outline" size="sm" aria-label={value ? 'Change the image' : 'Choose an image'} onClick={() => setOpen(true)}>{value ? 'Change' : 'Choose an image'}</Button>
          {value && <Button type="button" variant="ghost" size="sm" aria-label="Remove the image" onClick={() => onChange(undefined)}>Remove</Button>}
        </div>
      </div>
      <AssetPickerDialog open={open} onOpenChange={setOpen} kind="image" accept="image/*" onSelect={(a) => { setOpen(false); onChange(a._id) }} />
    </div>
  )
}
