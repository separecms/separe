// Image field: thumbnail card, upload (drag & drop), media-library picker, hotspot/crop editor, inline extra fields (alt…).
import { useRef, useState } from 'react'
import { Crop, ImageIcon, ImagePlus, Info, Library, Loader2, MapPin, MoreHorizontal, Trash2, Upload } from 'lucide-react'
import { Link } from 'react-router'
import { assetUrl, imageDims, resolveFields, withQuery } from '@/lib/schema'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { AssetDetailDialog } from '@/components/media/AssetDetailDialog'
import { checker } from '@/components/media/shared'
import { cn } from '@/lib/utils'
import { useForm, type WidgetProps } from './context'
import { FieldList } from './Field'
import { inheritedOf } from './inherited'
import { focusSummary, imageFocus, ImageFocusDialog, type FocusSource } from './focal'
import { ImagePointsDialog, PointMarkers, imagePointsOptions, pointsSummary } from './ImagePoints'
import { DropTarget, libraryAlt, maxSizeOf, tooLarge, useAltLang, useAssetDoc, useUpload, withLibraryAlt, withoutAsset } from './assets'
import { formatBytes as formatLimit } from '@separecms/fields' // field limits in the server's own wording
import { isPrivateDocument, isPrivateRef, sized, useAssetHref } from '@/lib/forms'
import { formatBytes } from '@/lib/format'


export function ImageInput({ field, value, onChange, path, readOnly, level }: WidgetProps) {
  const f = useForm()
  const ref: string | undefined = value?.asset?._ref
  const asset = useAssetDoc(ref)
  // WS-I: private images have no CDN path; they are shown through short-lived signed URLs.
  const signed = useAssetHref(f.papi, f.ds, isPrivateRef(ref) ? asset.data : undefined)
  const url = isPrivateRef(ref) ? signed ?? '' : assetUrl(ref, f.pid, f.ds)
  const dims = imageDims(ref)
  const fileInput = useRef<HTMLInputElement>(null)
  const [picker, setPicker] = useState(false)
  const [editing, setEditing] = useState(false)
  const [details, setDetails] = useState(false) // OO: the media library's asset detail (Details, Usage, URLs, History)
  const accept: string = field.options?.accept ?? 'image/*'
  const setAsset = (doc: { _id: string }) => onChange({ ...(value ?? {}), _type: value?._type ?? 'image', asset: { _type: 'reference', _ref: doc._id } })
  const maxSize = maxSizeOf(field) // TES-233
  const [busy, upload] = useUpload('images', setAsset, { accept, maxSize })
  const oversize = tooLarge(asset.data?.size, maxSize)
  // OO: an empty alt inherits the media library's alt text (separe::imageAlt); the input shows it as its placeholder.
  const inheritedAlt = libraryAlt(asset.data, useAltLang(), f.defaultLocale)
  const sub = withLibraryAlt(resolveFields(field, f.schema), inheritedAlt, !!ref)
  // TES-230: a field that sets neither hotspot nor crop uses the asset's defaults from the media library.
  // TES-354: the image the page gets while this field is empty (the SEO plugin's site defaults), shown in the empty state.
  const fallback = inheritedOf(field)
  // TES-685: the same rule for gallery images (./focal).
  const focus = imageFocus(value, asset.data as FocusSource | null | undefined)
  const { inherited, hotspot: hs } = focus
  // 0.43 (TES-413): the type's featured image (the editor passes options.featured): a wide preview cropped like a
  // share card (1.91 : 1) around the focal point, with the actions below it.
  const featured = !!field.options?.featured
  // TES-573: points on the image (options.points), edited in their own dialog; read-only people can look at them.
  const pointsOpt = imagePointsOptions(field)
  const [pointing, setPointing] = useState(false)
  const pointsButton = pointsOpt && (
    <Button type="button" size="sm" variant="outline" onClick={() => setPointing(true)} data-testid="image-points"><MapPin />Points</Button>
  )
  const replaceMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="outline" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <ImagePlus />}Replace</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => fileInput.current?.click()}><Upload />Upload file</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setPicker(true)}><Library />Choose from library</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const moreMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label="More image actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => setDetails(true)}><Info />Image details</DropdownMenuItem>
        {ref && !isPrivateRef(ref) && <DropdownMenuItem asChild><Link to={f.to('media', ref)}><Library />Open in media library</Link></DropdownMenuItem>}
        <DropdownMenuItem asChild><a href={withQuery(url, 'original=1')} target="_blank" rel="noreferrer"><ImageIcon />Open original</a></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => onChange(withoutAsset(value))}><Trash2 />Remove image</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <div className="space-y-3">
      <DropTarget onFile={upload} disabled={readOnly}>
        {featured && ref ? (
          <div className="@container/featured overflow-hidden rounded-lg border bg-card" data-testid="featured-image">
            <button type="button" className={cn('relative block aspect-[1.91/1] w-full overflow-hidden bg-muted/40', checker)}
              onClick={() => setDetails(true)} aria-label="Image details" data-testid="image-details">
              <img src={sized(url, 'w=1200&auto=format')} alt={value?.alt || inheritedAlt} className="size-full object-cover"
                style={hs ? { objectPosition: `${hs.x * 100}% ${hs.y * 100}%` } : undefined} data-testid="image-thumb" />
            </button>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-3 py-2">
              <div className="min-w-0 flex-1 basis-40">
                <p className="truncate text-sm font-medium">{asset.data?.originalFilename ?? ref}</p>
                <p className="truncate text-xs text-muted-foreground">{dims ? `${dims.w} × ${dims.h} · ${dims.ext.toUpperCase()}` : ''}{asset.data?.size ? ` · ${formatBytes(asset.data.size)}` : ''}{hs ? ` · focal point ${Math.round(hs.x * 100)}% × ${Math.round(hs.y * 100)}%` : ''}{inherited ? ' · library default' : ''}{pointsOpt ? ` · ${pointsSummary(value, pointsOpt).toLowerCase()}` : ''}</p>
                {oversize && <p className="text-xs text-destructive" role="alert">{oversize}</p>}
              </div>
              {!readOnly && (
                <div className="flex items-center gap-2" data-testid="image-actions">
                  {field.options?.hotspot && <Button type="button" size="sm" variant="outline" aria-label="Focal point and crop" onClick={() => setEditing(true)}><Crop /><span className="hidden @min-[24rem]/featured:inline">Focal point and crop</span><span className="@min-[24rem]/featured:hidden">Focal point</span></Button>}
                  {pointsButton}
                  {replaceMenu}
                  {moreMenu}
                </div>
              )}
              {readOnly && pointsButton}
            </div>
          </div>
        ) : ref ? (
          <div className="@container"><div className="flex flex-col gap-4 rounded-lg border bg-card p-3 @min-[30rem]:flex-row">
            {/* TES-350: the checkerboard (transparency) sits behind the image only, not in the bands around another aspect ratio */}
            <button type="button" className="relative flex aspect-[4/3] w-full shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/40 @min-[30rem]:w-56"
              onClick={() => setDetails(true)} aria-label="Image details" data-testid="image-details">
              <span className={cn('relative block max-h-full max-w-full', !dims ? 'size-full' : dims.w / dims.h >= 4 / 3 ? 'w-full' : 'h-full', dims && checker)}
                style={dims ? { aspectRatio: `${dims.w} / ${dims.h}` } : undefined} data-testid="image-thumb">
                <img src={sized(url, 'w=480&auto=format')} alt={value?.alt || inheritedAlt} className="size-full object-contain" />
                {pointsOpt && <PointMarkers value={value} />}
                {hs && !pointsOpt && <span className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary shadow" style={{ left: `${hs.x * 100}%`, top: `${hs.y * 100}%` }} />}
              </span>
            </button>
            <div className="@container/info flex min-w-0 flex-1 flex-col gap-1">
              <p className="truncate text-sm font-medium">{asset.data?.originalFilename ?? ref}</p>
              <p className="text-xs text-muted-foreground">{dims ? `${dims.w} × ${dims.h} · ${dims.ext.toUpperCase()}` : ''}{asset.data?.size ? ` · ${formatBytes(asset.data.size)}` : ''}</p>
              {oversize && <p className="text-xs text-destructive" role="alert">{oversize}</p>}
              {field.options?.hotspot && <p className="text-xs text-muted-foreground">{focusSummary(focus)}</p>}
              {pointsOpt && <p className="text-xs text-muted-foreground" data-testid="image-points-summary">{pointsSummary(value, pointsOpt)}</p>}
              {!readOnly && (
                <div className="mt-auto flex items-center gap-2 pt-3" data-testid="image-actions">{/* TES-335: one row; the crop label shortens in a narrow card */}
                  {field.options?.hotspot && <Button type="button" size="sm" variant="outline" aria-label="Focal point and crop" onClick={() => setEditing(true)}><Crop /><span className="hidden @min-[19rem]/info:inline">Focal point and crop</span><span className="@min-[19rem]/info:hidden">Focal point</span></Button>}
                  {pointsButton}
                  {replaceMenu}
                  {moreMenu}
                </div>
              )}
              {readOnly && pointsOpt && <div className="mt-auto pt-3">{pointsButton}</div>}
            </div>
          </div></div>
        ) : (
          <div className="space-y-2">
          {fallback?.image && (
            <div className="flex items-center gap-3 rounded-lg border border-dashed bg-muted/30 p-2.5" data-testid="inherited-image">
              <img src={sized(fallback.image.url, 'w=160&auto=format')} alt={fallback.image.alt ?? ''} className="h-12 w-20 shrink-0 rounded object-cover" />
              <p className="min-w-0 text-xs text-muted-foreground"><span className="block">Empty: this image is used</span><span className="block break-words">Inherited from <span className="font-medium text-foreground">{fallback.from}</span></span></p>
            </div>
          )}
          <div className={cn('flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed bg-muted/20 px-4 py-8 text-center', featured && 'min-h-48')} data-testid={featured ? 'featured-image-empty' : undefined}>
            <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">{busy ? <Loader2 className="size-5 animate-spin" /> : <ImageIcon className="size-5" />}</div>
            {featured && <p className="text-sm font-medium">{busy ? 'Uploading…' : readOnly ? 'No featured image' : 'Add a featured image'}</p>}
            <p className="text-sm text-muted-foreground">{featured ? <>Lists, references and social shares show it. </> : null}{featured && readOnly ? null : <>Drag an image here{maxSize ? ` (up to ${formatLimit(maxSize)})` : ''}, or</>}</p>
            {!readOnly && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button type="button" size="sm" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Upload />}Upload</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setPicker(true)}><Library />Choose from library</Button>
              </div>
            )}
          </div>
          </div>
        )}
      </DropTarget>
      <input ref={fileInput} type="file" accept={accept} hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
      {sub.length > 0 && (
        <div className="border-l-2 pl-4">
          <FieldList fields={sub} value={value} path={path} level={level}
            onChange={(v) => onChange(v && (v.asset || Object.keys(v).some((k) => !k.startsWith('_'))) ? { _type: value?._type ?? 'image', ...v } : withoutAsset(v))} />
        </div>
      )}
      {/* OO: the same asset detail as in Media; saved metadata (alt text included) shows in this field at once. */}
      {ref && !isPrivateRef(ref) && <AssetDetailDialog id={details ? ref : null} open={details} onOpenChange={setDetails}
        fullPageHref={f.to('media', ref)} onGone={(newId) => { if (newId) setAsset({ _id: newId }); setDetails(false) }} />}
      <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker} onOpenChange={setPicker} kind="image" accept={accept} maxSize={maxSize} onSelect={(a) => { setAsset(a); setPicker(false) }} />
      {pointing && ref && pointsOpt && <ImagePointsDialog field={field} url={url} value={value} path={path} onChange={onChange} onClose={() => setPointing(false)} />}
      {editing && ref && <ImageFocusDialog url={url} value={value} focus={focus} onChange={onChange} onClose={() => setEditing(false)} />}
    </div>
  )
}
