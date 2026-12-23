// L2 (TES-182): gallery = several images with alt text and captions. Multi upload (button or drop), pick from the
// library, drag to sort (grid or list; arrow keys with the handle), edit details in a dialog (grid) or inline (list).
// Two values share the editor (ImageGridEditor):
//  - Sanity's image grid, an array of images with options.layout "grid": [{ _type: 'image', _key, asset, alt?, caption? }];
//  - TES-351: the `gallery` type, { _type: 'gallery', images: [...], display?: 'grid' | 'carousel' }, also a Portable
//    Text block (pt/BlockObject.tsx opens this input in its side sheet and drops images onto it).
// TES-685: with options.hotspot (the gallery's, or the image member's in Sanity's grid) each image gets "Focal point and crop",
// the image field's editor and rule (./focal): its own focal point and crop, else the media library's default.
import { useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { toast } from 'sonner'
import { Crop, Focus, GalleryHorizontal, GripVertical, ImagePlus, Images, LayoutGrid, Library, List, Loader2, Pencil, Trash2, TriangleAlert, Upload } from 'lucide-react'
import { memberTypeName, resolveFields, fieldTitle, validationRules } from '@/lib/schema'
import { opt } from '@/lib/fieldtypes'
import { describeError } from '@/lib/api'
import { qk } from '@/lib/queries'
import { isPrivateDocument, sized, useRefUrl } from '@/lib/forms'
import { newKey } from '@/lib/pt'
import type { FieldDef, MemberDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { cn } from '@/lib/utils'
import { useForm, type WidgetProps } from './context'
import { FieldList } from './Field'
import { libraryAlt, maxSizeOf, precheck, useAltLang, useLibraryImages, withLibraryAlt } from './assets'
import { focusSummary, focusThumb, imageFocus, ImageFocusDialog, withoutFocus, type CropT, type Hotspot, type ImageFocus } from './focal'
import { ToneBadge } from '@/components/app/ToneBadge'

export interface GalleryItem { _type: string; _key: string; asset?: { _type: 'reference'; _ref: string }; alt?: string; caption?: string; hotspot?: Hotspot; crop?: CropT; [k: string]: unknown }
export interface GalleryValue { _type?: string; _key?: string; images?: GalleryItem[]; display?: 'grid' | 'carousel'; [k: string]: unknown }

const DEFAULT_FIELDS: FieldDef[] = [
  { name: 'alt', type: 'string', title: 'Alternative text', description: 'Describes the image for screen readers and search engines.' },
  { name: 'caption', type: 'string', title: 'Caption' },
]
const ruleNumber = (field: FieldDef | MemberDef, key: 'min' | 'max') => {
  const r = validationRules(field).find((x) => typeof x[key] === 'number' && (x.level ?? 'error') === 'error')
  return r ? Number(r[key]) : undefined
}

/**
 * Uploads image files one by one into the media library (private documents upload privately) and reports each new
 * asset id as soon as it is there. Files that are not images or are too large are skipped with a toast.
 */
export function useImageUploads(opts: { maxSize?: number; accept?: string } = {}) {
  const f = useForm()
  const qc = useQueryClient()
  const [pending, setPending] = useState(0)
  const upload = async (files: File[], room: number, onAsset: (id: string) => void) => {
    const imgs = files.filter((x) => x.type.startsWith('image/')).filter((x) => precheck(x, opts.maxSize)) // TES-233
    if (imgs.length < files.length) toast.warning(`${files.length - imgs.length} file(s) skipped`, { description: 'Only images can be added to a gallery.' })
    const take = imgs.slice(0, Math.max(0, room))
    if (take.length < imgs.length) toast.warning(`Only ${take.length} more image(s) fit`, { description: `This gallery holds at most ${room === Infinity ? 'more' : room} more.` })
    if (!take.length) return 0
    setPending((n) => n + take.length)
    let done = 0
    for (const file of take) {
      try {
        const r = await f.papi.upload(f.ds, file, 'images', { private: isPrivateDocument(f.typeDef, f.doc), maxSize: opts.maxSize, accept: opts.accept })
        onAsset(r.document._id)
        done++
      } catch (e) { const d = describeError(e); toast.error(`${file.name}: ${d.title}`, { description: d.description }) }
      finally { setPending((n) => n - 1) }
    }
    qc.invalidateQueries({ queryKey: qk.assets(f.pid, f.ds) })
    return done
  }
  return { pending, upload }
}

/** Sanity's image grid: an array of images with options.layout "grid". */
export function GalleryInput({ field, value, onChange, path, id, readOnly }: WidgetProps) {
  const f = useForm()
  const member: MemberDef | undefined = field._expanded?.of?.[0] ?? (Array.isArray(field.of) ? field.of[0] : undefined)
  // Alt and caption first, then the member's own extra fields (the server adds the same two).
  const own: FieldDef[] = member ? resolveFields(member, f.schema) : Array.isArray(field.fields) ? field.fields : []
  return (
    <ImageGridEditor items={Array.isArray(value) ? value : []} onItems={(next) => onChange(next.length ? next : undefined)}
      itemType={member ? memberTypeName(member) : 'image'} fields={[...DEFAULT_FIELDS.filter((d) => !own.some((x) => x.name === d.name)), ...own]}
      max={Number(opt(field, 'max') ?? ruleNumber(field, 'max') ?? 0) || Infinity} min={Number(opt(field, 'min') ?? ruleNumber(field, 'min') ?? 0) || 0}
      accept={opt<string>(field, 'accept') ?? member?.options?.accept ?? 'image/*'} maxSize={maxSizeOf(field)}
      initialView={opt(field, 'layout') === 'list' ? 'list' : 'grid'} label={fieldTitle(field)} itemPath={(i) => `${path}[${i}]`} id={id} readOnly={readOnly}
      focal={member?.options?.hotspot === true || opt(field, 'hotspot') === true} />
  )
}

/** TES-351: the `gallery` field type (and Portable Text block): images plus the display choice. */
export function GalleryFieldInput({ field, value, onChange, path, id, readOnly }: WidgetProps<GalleryValue>) {
  const v: GalleryValue = value && typeof value === 'object' ? value : {}
  const own: FieldDef[] = Array.isArray(field.fields) ? field.fields : []
  const set = (patch: Partial<GalleryValue>) => {
    const next: GalleryValue = { ...v, _type: v._type ?? 'gallery', ...patch }
    if (!next.images?.length) delete next.images
    if (next.display === 'grid' || !next.display) delete next.display
    const empty = !next.images && !next.display && Object.keys(next).every((k) => k.startsWith('_'))
    onChange(empty ? undefined : next)
  }
  const display = v.display === 'carousel' ? 'carousel' : 'grid'
  return (
    <ImageGridEditor items={Array.isArray(v.images) ? v.images : []} onItems={(images) => set({ images })}
      itemType="image" fields={[...DEFAULT_FIELDS.filter((d) => !own.some((x) => x.name === d.name)), ...own]}
      max={ruleNumber(field, 'max') ?? Infinity} min={ruleNumber(field, 'min') ?? 0}
      accept={opt<string>(field, 'accept') ?? 'image/*'} maxSize={maxSizeOf(field)} initialView="grid" label={fieldTitle(field)}
      itemPath={(i) => `${path}.images[${i}]`} id={id} readOnly={readOnly} focal={opt(field, 'hotspot') === true}
      extra={
        <ToggleGroup type="single" size="sm" variant="outline" spacing={0} value={display} disabled={readOnly} onValueChange={(d) => d && set({ display: d as GalleryValue['display'] })} aria-label="Display on the website" data-testid="gallery-display">
          <ToggleGroupItem value="grid" aria-label="Show as a grid" title="Show as a grid" className="gap-1 px-2 text-xs"><LayoutGrid />Grid</ToggleGroupItem>
          <ToggleGroupItem value="carousel" aria-label="Show as a carousel" title="Show as a carousel" className="gap-1 px-2 text-xs"><GalleryHorizontal />Carousel</ToggleGroupItem>
        </ToggleGroup>
      } />
  )
}

interface GridProps {
  items: GalleryItem[]
  onItems: (next: GalleryItem[]) => void
  itemType: string
  fields: FieldDef[]
  max: number
  min: number
  accept: string
  maxSize?: number
  initialView: 'grid' | 'list'
  label: string
  itemPath: (index: number) => string
  id?: string
  readOnly?: boolean
  /** Extra controls next to the view toggle (the gallery's display choice). */
  extra?: ReactNode
  /** TES-685: options.hotspot: a focal point and crop per image. */
  focal?: boolean
}

function ImageGridEditor({ items, onItems, itemType, fields, max, min, accept, maxSize, initialView, label, itemPath, id, readOnly, extra, focal = false }: GridProps) {
  const f = useForm()
  const latest = useRef(items)
  latest.current = items
  const [view, setView] = useState<'grid' | 'list'>(initialView)
  const [picker, setPicker] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [focusing, setFocusing] = useState<string | null>(null) // TES-685: the image whose "Focal point and crop" is open
  const [over, setOver] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const { pending, upload } = useImageUploads({ maxSize, accept })
  const set = (next: GalleryItem[]) => { latest.current = next; onItems(next) }
  const room = max - items.length
  const add = (refs: string[]) => {
    const cur = latest.current
    const fresh = refs.slice(0, Math.max(0, max - cur.length)).map((r): GalleryItem => ({ _type: itemType, _key: newKey(), asset: { _type: 'reference', _ref: r } }))
    if (fresh.length) set([...cur, ...fresh])
  }
  const uploadMany = (files: File[]) => upload(files, max - latest.current.length, (assetId) => add([assetId]))
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    const keys = items.map((x) => x._key)
    set(arrayMove(items, keys.indexOf(String(e.active.id)), keys.indexOf(String(e.over.id))))
  }
  const update = (key: string, v: GalleryItem) => set(items.map((x) => (x._key === key ? v : x)))
  const remove = (key: string) => set(items.filter((x) => x._key !== key))
  const edited = items.find((x) => x._key === editing)
  const editedIndex = items.findIndex((x) => x._key === editing)
  // OO: an image without its own alt inherits the media library's; only images with neither count as missing.
  // TES-685: the same one query brings the library's focal points and crops (an image without its own uses them).
  const lang = useAltLang()
  const library = useLibraryImages(items.map((x) => x.asset?._ref ?? ''))
  const libOf = (it?: GalleryItem) => (it?.asset?._ref ? library.byId.get(it.asset._ref) : undefined)
  const inherited = (it?: GalleryItem) => libraryAlt(libOf(it), lang, f.defaultLocale)
  const focusOf = (it: GalleryItem) => imageFocus(it, libOf(it))
  const focused = items.find((x) => x._key === focusing)
  const focusedIndex = items.findIndex((x) => x._key === focusing)
  const hasAltField = fields.some((fd) => fd.name === 'alt')
  const missingAlt = hasAltField ? items.filter((x) => !x.alt && !inherited(x)).length : 0

  return (
    <div id={id} className="space-y-2" data-testid="gallery-input"
      onDragOver={(e) => { if (readOnly || !e.dataTransfer.types.includes('Files')) return; e.preventDefault(); e.stopPropagation(); setOver(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={(e) => { if (readOnly || !e.dataTransfer.files.length) return; e.preventDefault(); e.stopPropagation(); setOver(false); uploadMany([...e.dataTransfer.files]) }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground" aria-live="polite" data-testid="gallery-count">{items.length}{max !== Infinity ? ` / ${max}` : ''} image{items.length === 1 ? '' : 's'}{min > items.length ? ` · at least ${min}` : ''}</span>
        {missingAlt > 0 && <ToneBadge tone="warn" className="h-5 gap-1 px-1.5 text-[10px]"><TriangleAlert className="size-3" />{missingAlt} without alt text</ToneBadge>}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          {extra}
          {items.length > 0 && (
            <ToggleGroup type="single" size="sm" variant="outline" spacing={0} value={view} onValueChange={(v) => v && setView(v as 'grid' | 'list')} aria-label="Gallery view">
              <ToggleGroupItem value="grid" aria-label="Grid view" title="Edit as tiles"><LayoutGrid /></ToggleGroupItem>
              <ToggleGroupItem value="list" aria-label="List view" title="Edit as a list (alt text and captions inline)"><List /></ToggleGroupItem>
            </ToggleGroup>
          )}
          {!readOnly && <>
            <Button type="button" size="sm" variant="outline" disabled={room <= 0} onClick={() => setPicker(true)}><Library />Library</Button>
            <Button type="button" size="sm" variant="outline" disabled={room <= 0 || pending > 0} onClick={() => fileInput.current?.click()}>{pending ? <Loader2 className="animate-spin" /> : <Upload />}Upload</Button>
          </>}
          <input ref={fileInput} type="file" multiple accept={accept} hidden data-testid="gallery-file-input" onChange={(e) => { uploadMany([...(e.target.files ?? [])]); e.target.value = '' }} />
        </div>
      </div>

      <div className="relative">
        {items.length === 0 && pending === 0 ? (
          <button type="button" disabled={readOnly} onClick={() => fileInput.current?.click()}
            className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground transition-colors hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none">
            <Images className="size-6" />
            <span>{readOnly ? 'No images' : <>Drop images here or <span className="font-medium text-foreground underline underline-offset-2">upload</span></>}</span>
          </button>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={items.map((x) => x._key)} strategy={view === 'grid' ? rectSortingStrategy : verticalListSortingStrategy}>
              <div className="@container">
                <ul aria-label={`${label} images`} className={view === 'grid' ? 'grid grid-cols-2 gap-2 @min-[26rem]:grid-cols-3 @min-[40rem]:grid-cols-4' : 'space-y-1.5'}>
                  {items.map((it, i) => (
                    <Tile key={it._key} item={it} index={i} view={view} readOnly={readOnly} hasAlt={hasAltField} inheritedAlt={inherited(it)} path={itemPath(i)}
                      focus={focal ? focusOf(it) : null} onFocus={() => setFocusing(it._key)}
                      onEdit={() => setEditing(it._key)} onRemove={() => remove(it._key)} onChange={(v) => update(it._key, v)} />
                  ))}
                  {Array.from({ length: pending }, (_, i) => (
                    <li key={`p${i}`} aria-label="Uploading" className={cn('flex items-center justify-center rounded-md border border-dashed bg-muted/40', view === 'grid' ? 'aspect-square' : 'h-14')}><Loader2 className="size-5 animate-spin text-muted-foreground" /></li>
                  ))}
                  {view === 'grid' && !readOnly && room > 0 && pending === 0 && (
                    <li><button type="button" onClick={() => fileInput.current?.click()} aria-label="Add images" className="flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed text-xs text-muted-foreground hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"><ImagePlus className="size-5" />Add</button></li>
                  )}
                </ul>
              </div>
            </SortableContext>
          </DndContext>
        )}
        {over && <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-primary/10 text-sm font-medium">Drop to add {room === Infinity ? '' : `(up to ${room})`}</div>}
      </div>

      {!readOnly && <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker} onOpenChange={setPicker} kind="image" accept={accept} maxSize={maxSize} multiple
        onSelect={(a) => add([a._id])} onSelectMany={(list) => add(list.map((a) => a._id))} />}
      <Dialog open={!!edited} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader><DialogTitle>Image {editedIndex + 1} of {items.length}</DialogTitle><DialogDescription>Alt text describes the image for screen readers; the caption is shown with it.</DialogDescription></DialogHeader>
          {edited && <>
            <GalleryImage pid={f.pid} ds={f.ds} assetRef={edited.asset?._ref} params="w=800&auto=format" alt={edited.alt || inherited(edited)} className="max-h-64 w-full rounded-md border bg-muted object-contain" />
            {focal && <FocusRow index={editedIndex} focus={focusOf(edited)} readOnly={readOnly} loading={library.loading} error={library.error}
              onEdit={() => setFocusing(edited._key)} onReset={() => update(edited._key, withoutFocus(edited))} />}
            <FieldList fields={withLibraryAlt(fields, inherited(edited), true)} value={edited} path={itemPath(editedIndex)} level={1} onChange={(v) => update(edited._key, { ...v, _type: edited._type, _key: edited._key, asset: edited.asset })} />
          </>}
          <DialogFooter><Button onClick={() => setEditing(null)}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      {focal && !readOnly && focused?.asset?._ref && (
        <GalleryFocusDialog item={focused} index={focusedIndex} focus={focusOf(focused)} onChange={(v) => update(focused._key, v)} onClose={() => setFocusing(null)} />
      )}
    </div>
  )
}

/**
 * TES-685: the focal point of one gallery image in its details dialog: the state (its own, the media library's, or
 * none), "Focal point and crop" and the way back to the library default. Read-only shows the state only.
 */
function FocusRow({ index, focus, readOnly, loading, error, onEdit, onReset }: {
  index: number; focus: ImageFocus; readOnly?: boolean; loading: boolean; error: boolean; onEdit: () => void; onReset: () => void
}) {
  const state = loading && !focus.own ? 'Loading the media library\'s focal point…' : focusSummary(focus)
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-2" data-testid="gallery-focus">
      <p className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground" aria-live="polite" data-testid="gallery-focus-state">
        {state}
        {error && <span className="block text-destructive" role="alert">The media library's focal point could not be loaded.</span>}
      </p>
      {!readOnly && <>
        {focus.own && <Button type="button" size="sm" variant="ghost" onClick={onReset}>{focus.libraryHas ? 'Use library default' : 'Remove focal point'}</Button>}
        <Button type="button" size="sm" variant="outline" aria-label={`Focal point and crop for image ${index + 1}`} onClick={onEdit}><Crop />Focal point and crop</Button>
      </>}
    </div>
  )
}

/** The image field's "Focal point and crop" editor for one gallery image (a private document's image loads signed). */
function GalleryFocusDialog({ item, index, focus, onChange, onClose }: { item: GalleryItem; index: number; focus: ImageFocus; onChange: (v: GalleryItem) => void; onClose: () => void }) {
  const f = useForm()
  const url = useRefUrl(f.pid, f.ds, item.asset?._ref)
  if (!url) return null
  return <ImageFocusDialog url={url} value={item} focus={focus} onChange={onChange} onClose={onClose} title={`Focal point and crop for image ${index + 1}`} />
}

function Tile({ item, index, view, readOnly, hasAlt, inheritedAlt, path, focus, onFocus, onEdit, onRemove, onChange }: {
  item: GalleryItem; index: number; view: 'grid' | 'list'; readOnly?: boolean; hasAlt: boolean; inheritedAlt: string; path: string
  /** TES-685: the image's focal point and crop when the gallery has options.hotspot (null: off). */
  focus: ImageFocus | null; onFocus: () => void
  onEdit: () => void; onRemove: () => void; onChange: (v: GalleryItem) => void
}) {
  const f = useForm()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item._key, disabled: readOnly })
  const url = useRefUrl(f.pid, f.ds, item.asset?._ref) // TES-452: private documents' images are signed URLs
  // TES-685: with focal points on, the thumbnail is cut like the website cuts it (the crop, then around the focal point).
  const thumb = focus ? focusThumb(url, item.asset?._ref, focus, view === 'grid' ? 360 : 112) : { src: url ? sized(url, view === 'grid' ? 'w=360&h=360&fit=crop&auto=format' : 'w=112&h=112&fit=crop&auto=format') : '', style: undefined }
  const focusLabel = `Focal point and crop for image ${index + 1}`
  const ownMark = focus?.own && (
    <span role="img" aria-label="Own focal point" title={focusSummary(focus)} data-testid="gallery-own-focus"
      className="pointer-events-none flex size-5 items-center justify-center rounded bg-background/85 text-foreground shadow-sm backdrop-blur"><Focus className="size-3.5" /></span>
  )
  const alt = item.alt || inheritedAlt
  const label = alt || `Image ${index + 1}`
  const handle = !readOnly && (
    <button type="button" {...attributes} {...listeners} aria-label={`Reorder ${label} (position ${index + 1})`}
      className={cn('flex shrink-0 cursor-grab touch-none items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing',
        view === 'grid' ? 'size-7 bg-background/85 text-foreground shadow-sm backdrop-blur' : 'size-7 text-muted-foreground hover:text-foreground')}><GripVertical className="size-4" /></button>
  )
  const style = { transform: CSS.Translate.toString(transform), transition }
  if (view === 'list') return (
    <li ref={setNodeRef} style={style} data-path={path} className={cn('flex items-center gap-2 rounded-lg border bg-card p-1.5', isDragging && 'relative z-10 shadow-lg ring-2 ring-ring/40')}>
      {handle}
      <span className="relative shrink-0">
        <img src={thumb.src || undefined} style={thumb.style} alt="" className="block size-14 rounded-md border bg-muted object-cover" data-testid="gallery-thumb" />
        {ownMark && <span className="absolute right-0.5 bottom-0.5">{ownMark}</span>}
      </span>
      <div className="grid min-w-0 flex-1 gap-1.5 @min-[32rem]:grid-cols-2">
        {hasAlt && <Input aria-label={`Alt text for image ${index + 1}`} placeholder={inheritedAlt || 'Alt text'} title={inheritedAlt && !item.alt ? 'From the media library; type to override' : undefined} className={cn('h-8', !alt && 'border-amber-500/50')} value={item.alt ?? ''} readOnly={readOnly} onChange={(e) => onChange({ ...item, alt: e.target.value || undefined })} />}
        <Input aria-label={`Caption for image ${index + 1}`} placeholder="Caption" className="h-8" value={(item.caption as string) ?? ''} readOnly={readOnly} onChange={(e) => onChange({ ...item, caption: e.target.value || undefined })} />
      </div>
      {focus && !readOnly && <Button type="button" variant="ghost" size="icon-sm" aria-label={focusLabel} title={focusSummary(focus)} onClick={onFocus}><Crop /></Button>}
      <Button type="button" variant="ghost" size="icon-sm" aria-label={`More details for image ${index + 1}`} onClick={onEdit}><Pencil /></Button>
      {!readOnly && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove image ${index + 1}`} onClick={onRemove}><Trash2 /></Button>}
    </li>
  )
  return (
    <li ref={setNodeRef} style={style} data-path={path} className={cn('group/tile relative aspect-square overflow-hidden rounded-md border bg-muted', isDragging && 'z-10 shadow-lg ring-2 ring-ring/40')}>
      <button type="button" onClick={onEdit} aria-label={`Edit ${label}`} className="block size-full focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset">
        <img src={thumb.src || undefined} style={thumb.style} alt={alt} className="size-full object-cover" loading="lazy" data-testid="gallery-thumb" />
      </button>
      {hasAlt && !alt && <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-amber-500/90 px-1.5 py-0.5 text-[10px] font-medium text-white">No alt</span>}
      {item.caption && <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 pt-4 pb-1.5 text-[11px] text-white">{String(item.caption)}</span>}
      <div className="absolute top-1.5 left-1.5 opacity-100 transition-opacity @min-[40rem]:opacity-0 @min-[40rem]:group-hover/tile:opacity-100 @min-[40rem]:group-focus-within/tile:opacity-100">{handle}</div>
      {ownMark && <span className={cn('absolute right-1.5', item.caption ? 'bottom-7' : 'bottom-1.5')}>{ownMark}</span>}
      {!readOnly && (
        <div className="absolute top-1.5 right-1.5 flex gap-1 opacity-100 transition-opacity @min-[40rem]:opacity-0 @min-[40rem]:group-hover/tile:opacity-100 @min-[40rem]:group-focus-within/tile:opacity-100">
          {focus && <Button type="button" variant="secondary" size="icon-xs" aria-label={focusLabel} title={focusSummary(focus)} onClick={onFocus} className="bg-background/85 shadow-sm backdrop-blur"><Crop /></Button>}
          <Button type="button" variant="secondary" size="icon-xs" aria-label={`Remove ${label}`} onClick={onRemove} className="bg-background/85 shadow-sm backdrop-blur"><Trash2 /></Button>
        </div>
      )}
    </li>
  )
}

/** One gallery image at a size (a private document's images load through signed URLs). */
function GalleryImage({ pid, ds, assetRef, params, alt, className }: { pid: string; ds: string; assetRef?: string; params: string; alt: string; className?: string }) {
  const url = useRefUrl(pid, ds, assetRef, params)
  return url ? <img src={url} alt={alt} className={className} /> : <div aria-hidden className={cn(className, 'h-40')} />
}
