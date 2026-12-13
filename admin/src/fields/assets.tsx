// Shared bits for image/file fields: upload hook, dropzone, asset doc lookup.
import { uploadNote } from '@/components/media/AssetOptimization' // QQ
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { qk } from '@/lib/queries'
import type { AssetDoc } from '@/lib/types'
import type { CropT, Hotspot } from '@/components/media/HotspotDialog'
import { cn } from '@/lib/utils'
import { useForm } from './context'
import { isPrivateDocument } from '@/lib/forms'
import { precheck, similarWarning } from '@/components/media/shared'
import { toastError } from '@/lib/toast'
export { precheck, tooLarge } from '@/components/media/shared'

/** TES-233: a field's `options.maxSize` (bytes; galleries also carry it on their image member). */
export function maxSizeOf(field: { options?: Record<string, any>; of?: { options?: Record<string, any> }[] }): number | undefined {
  const v = field.options?.maxSize ?? field.of?.[0]?.options?.maxSize
  return typeof v === 'number' && v > 0 ? v : undefined
}

export function useUpload(kind: 'images' | 'files', onDone: (doc: AssetDoc) => void, limits: { accept?: string; maxSize?: number } = {}) {
  const f = useForm()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const upload = async (file?: File | null) => {
    if (!file || !precheck(file, limits.maxSize)) return
    setBusy(true)
    try {
      // WS-I: files uploaded into a private document are stored privately (signed URLs only, never on the CDN).
      const r = await f.papi.upload(f.ds, file, kind, { private: isPrivateDocument(f.typeDef, f.doc), accept: limits.accept, maxSize: limits.maxSize })
      if (!similarWarning(file.name, r.similar)) toast.success(r.deduplicated ? 'Already in the library — reused' : `Uploaded ${file.name}`, { description: uploadNote(r.document) }) // QQ; TES-548: look-alikes warn
      qc.invalidateQueries({ queryKey: qk.assets(f.pid, f.ds) })
      onDone(r.document)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return [busy, upload] as const
}

/** The asset document of a field. OO: keyed under qk.assets, so uploads, metadata edits and live events refresh it. */
export function useAssetDoc(ref?: string) {
  const f = useForm()
  return useQuery({ queryKey: [...qk.assets(f.pid, f.ds), 'doc', ref], enabled: !!ref, queryFn: () => f.papi.query<AssetDoc | null>(f.ds, '*[_id == $id][0]', { id: ref }, 'raw', 'studio.editor.asset'), staleTime: 60_000 })
}

// ---------------------------------------------------------------- OO: alt text inherited from the media library

type AltSource = Pick<AssetDoc, 'altText' | 'altTextI18n'> | null | undefined

/** The language an image field's alt is written in: the document's language, else the locale being edited. */
export function useAltLang(): string {
  const f = useForm()
  return (typeof f.doc?._lang === 'string' && f.doc._lang) || f.locale || f.defaultLocale
}

/** The media library's alt text for `lang` (altTextI18n), else its default (altText). The same rule as separe::imageAlt. */
export function libraryAlt(asset: AltSource, lang: string, defaultLocale: string): string {
  if (!asset) return ''
  const own = lang !== defaultLocale ? asset.altTextI18n?.[lang]?.trim() : ''
  return own || asset.altText?.trim() || ''
}

/** What a gallery needs from the media library for each image: the alt text and (TES-230) the default focal point and crop. */
export interface LibraryImage { _id: string; altText?: string; altTextI18n?: Record<string, string>; hotspot?: Hotspot | null; crop?: CropT | null }

/**
 * The library's alt texts, focal points and crops of several image assets in one query (galleries: one request for 50
 * images, not 50). OO, TES-685.
 */
export function useLibraryImages(refs: string[]) {
  const f = useForm()
  const ids = [...new Set(refs.filter(Boolean))].sort()
  const q = useQuery({
    queryKey: [...qk.assets(f.pid, f.ds), 'library-images', ids], enabled: ids.length > 0, staleTime: 60_000,
    queryFn: () => f.papi.query<LibraryImage[]>(f.ds, '*[_id in $ids]{_id, altText, altTextI18n, hotspot, crop}', { ids }, 'raw', 'studio.editor.asset'),
  })
  return { byId: new Map((q.data ?? []).map((d) => [d._id, d])), loading: ids.length > 0 && q.isPending, error: q.isError }
}

/**
 * An image's `alt` sub-field that knows the alt text it inherits from the media library (`_inherited`, shown by the
 * string input as "From the media library" with an Override action). The field stays empty while it inherits; typing
 * overrides it for this document only, clearing it inherits again (separe::imageAlt, server validation).
 */
export function withLibraryAlt<T extends { name: string; description?: string }>(fields: T[], inherited: string, hasAsset: boolean): T[] {
  if (!hasAsset) return fields
  return fields.map((fd) => fd.name !== 'alt' ? fd : inherited
    ? { ...fd, _inherited: inherited }
    : { ...fd, description: [fd.description, 'The media library has no alt text for this image. Write one here, or in its details to reuse it everywhere.'].filter(Boolean).join(' ') })
}

export function DropTarget({ onFile, disabled, children, className }: { onFile: (f: File) => void; disabled?: boolean; children: ReactNode; className?: string }) {
  const [over, setOver] = useState(false)
  return (
    <div className={cn('relative', className)}
      onDragOver={(e) => { if (disabled || !e.dataTransfer.types.includes('Files')) return; e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (disabled) return; e.preventDefault(); setOver(false); const file = e.dataTransfer.files?.[0]; if (file) onFile(file) }}>
      {children}
      {over && <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-primary/10 text-sm font-medium">Drop to upload</div>}
    </div>
  )
}

/** Remove the asset but keep extra fields (and _key inside arrays). */
export function withoutAsset(value: any) {
  const { asset: _a, hotspot: _h, crop: _c, points: _p, ...rest } = value ?? {} // TES-573: points belong to the picture
  const meaningful = Object.keys(rest).filter((k) => k !== '_type' && k !== '_key')
  return meaningful.length || rest._key ? rest : undefined
}
