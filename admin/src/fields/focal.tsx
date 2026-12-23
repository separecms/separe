// TES-685: the focal point (hotspot) and crop of one image value, shared by the image field, gallery images and the
// Portable Text image preview. An image uses its own hotspot and crop, else the media library's defaults (TES-230),
// the same rule as the SDK's image builder and separe::imageUrl. One editor (HotspotDialog) for all of them.
import type { CSSProperties } from 'react'
import { HotspotDialog, type CropT, type Hotspot } from '@/components/media/HotspotDialog'
import { hotspotPosition, previewImageUrl } from './pt/block-preview'

export type { CropT, Hotspot }

/** Where a focal point and crop come from: an image value, or an asset document (the library's defaults). */
export interface FocusSource { hotspot?: Hotspot | null; crop?: CropT | null }

export interface ImageFocus {
  /** The value sets its own hotspot or crop. */
  own: boolean
  /** The value sets neither and the media library has a default, which applies. */
  inherited: boolean
  /** The media library has a default for this image (what "Use library default" goes back to). */
  libraryHas: boolean
  hotspot?: Hotspot
  crop?: CropT
}

/** The focal point and crop an image uses: its own, else the media library's (`library` is the asset document). */
export function imageFocus(value: FocusSource | null | undefined, library: FocusSource | null | undefined): ImageFocus {
  const own = !!(value?.hotspot || value?.crop)
  const libraryHas = !!(library?.hotspot || library?.crop)
  const from = own ? value : library
  return { own, inherited: !own && libraryHas, libraryHas, hotspot: from?.hotspot ?? undefined, crop: from?.crop ?? undefined }
}

const pct = (n: number) => Math.round(n * 100)

/** "Focal point 40% × 30% · cropped · library default", or "No focal point set". */
export function focusSummary(f: ImageFocus): string {
  return `${f.hotspot ? `Focal point ${pct(f.hotspot.x)}% × ${pct(f.hotspot.y)}%` : 'No focal point set'}${f.crop ? ' · cropped' : ''}${f.inherited ? ' · library default' : ''}`
}

/** The value with a new hotspot (and crop, or none). */
export function withFocus<T extends object>(value: T | null | undefined, v: { hotspot: Hotspot; crop?: CropT }): T {
  const { hotspot: _h, crop: _c, ...rest } = (value ?? {}) as T & FocusSource
  return { ...rest, hotspot: v.hotspot, ...(v.crop ? { crop: v.crop } : {}) } as T
}

/** The value without its own hotspot and crop: it uses the media library's default again. */
export function withoutFocus<T extends object>(value: T | null | undefined): T {
  const { hotspot: _h, crop: _c, ...rest } = (value ?? {}) as T & FocusSource
  return rest as T
}

/**
 * A thumbnail that shows what the website shows: the crop cut on the image server, the focal point kept in view by
 * `object-position` when the box (`object-cover`) cuts the picture further.
 */
export function focusThumb(url: string, ref: string | undefined, focus: ImageFocus, width: number): { src: string; style?: CSSProperties } {
  if (!url) return { src: '' }
  const position = hotspotPosition(focus.hotspot, focus.crop)
  return { src: previewImageUrl(url, ref, focus.crop, width), style: position ? { objectPosition: position } : undefined }
}

/** "Focal point and crop" for one image value: edits its own values; "Use library default" removes them. */
export function ImageFocusDialog<T extends object>({ url, value, focus, onChange, onClose, title }: {
  url: string; value: T | null | undefined; focus: ImageFocus; onChange: (next: T) => void; onClose: () => void; title?: string
}) {
  return (
    <HotspotDialog url={url} value={{ hotspot: focus.hotspot, crop: focus.crop }} onClose={onClose} title={title}
      description={focus.inherited ? 'This image uses the focal point and crop set in the media library. Changes here apply to this document only.' : undefined}
      onSave={(v) => { onChange(withFocus(value, v)); onClose() }}
      onClear={focus.own ? () => { onChange(withoutFocus(value)); onClose() } : undefined}
      clearLabel={focus.libraryHas ? 'Use library default' : 'Remove focal point'} />
  )
}
