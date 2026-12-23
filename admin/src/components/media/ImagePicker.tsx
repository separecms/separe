// An image of the project's media library as a setting: the chosen image as a thumbnail with Change and Remove, or
// Choose an image. The media library's picker (AssetPickerDialog) does the choosing, uploads included. Used by
// dashboard widgets (`x-widget: "image"`) and exported to plugins (`ImagePicker`).
import { useState, type ReactNode } from 'react'
import { ImageIcon, ImageOff } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { AssetVisual } from '@/components/media/shared'
import { useAssetDetail } from '@/components/media/api'
import { isPrivateRef } from '@/lib/forms'

export interface ImagePickerProps {
  id?: string
  value: string
  onChange: (v: string | undefined) => void
  described?: string
  disabled?: boolean
  /** Refuse private files: the image is for anonymous visitors. */
  publicOnly?: boolean
  /** What stands there while nothing is chosen (default "No image"). */
  empty?: ReactNode
  /** What the image is, for the names of the buttons ("logo": "Change the logo"). */
  label?: string
}

export function ImagePicker({ id, value, onChange, described, disabled, publicOnly, empty, label = 'image' }: ImagePickerProps) {
  const [open, setOpen] = useState(false)
  const q = useAssetDetail(value || null)
  const asset = q.data?.asset
  const choose = (a: { _id: string; visibility?: unknown; private?: unknown }) => {
    setOpen(false)
    if (publicOnly && (isPrivateRef(a._id) || a.visibility === 'private' || a.private === true)) { toast.error('This image is private', { description: 'Everybody sees this picture, so it needs a public file. Choose another one, or make this one public in Media.' }); return }
    onChange(a._id)
  }
  return (
    <div className="flex items-center gap-3" aria-describedby={described}>
      <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted" data-testid="widget-setting-image-preview">
        {!value ? <ImageIcon className="size-5 text-muted-foreground" aria-hidden />
          : q.isLoading ? <Skeleton className="size-full rounded-none" />
          : asset ? <AssetVisual asset={asset} size={128} className="size-full object-cover" />
          : <ImageOff className="size-5 text-muted-foreground" aria-label="This image is not in the media library" />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="truncate text-sm">{!value ? empty ?? 'No image' : asset ? (asset.title || asset.originalFilename || asset.altText || 'Image') : q.isLoading ? 'Loading…' : 'Not in the media library'}</span>
        <div className="flex gap-2">
          <Button id={id} type="button" variant="outline" size="sm" disabled={disabled} aria-label={value ? `Change the ${label}` : label === 'image' ? 'Choose an image' : `Choose the ${label}`} onClick={() => setOpen(true)}>{value ? 'Change' : 'Choose an image'}</Button>
          {value && <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label={`Remove the ${label}`} onClick={() => onChange(undefined)}>Remove</Button>}
        </div>
      </div>
      <AssetPickerDialog open={open} onOpenChange={setOpen} kind="image" accept="image/*" onSelect={choose} />
    </div>
  )
}
