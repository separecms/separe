// 0.54 (TES-443): the top of a Notion-style page: the cover (an image with a hotspot: add, change, reposition, remove;
// drop an image on it) and the emoji icon (picker, remove). Without them, "Add icon" and "Add cover" show above the
// title on hover (always on touch screens).
import { useRef, useState } from 'react'
import { ImagePlus, Library, Loader2, Move, SmilePlus, Trash2, Upload } from 'lucide-react'
import { isPrivateDocument, sized, useRefUrl } from '@/lib/forms'
import type { FieldDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { HotspotDialog } from '@/components/media/HotspotDialog'
import { cn } from '@/lib/utils'
import { useForm } from '@/fields/context'
import { DropTarget, useUpload } from '@/fields/assets'
import { EmojiPicker, Picker } from '@/fields/properties'

/** Shows on hover of the page head, on keyboard focus and always on touch screens. */
export const HOVER_REVEAL = 'opacity-0 transition-opacity group-hover/head:opacity-100 focus-visible:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100'

export interface CoverValue { _type?: string; asset?: { _ref: string }; hotspot?: { x: number; y: number; width: number; height: number }; crop?: unknown }

/** Upload, library and drop for the cover; shared by the cover itself and the "Add cover" button. */
export function useCoverActions(field: FieldDef, value: CoverValue | undefined, onChange: (v: CoverValue | undefined) => void) {
  const f = useForm()
  const fileInput = useRef<HTMLInputElement>(null)
  const [picker, setPicker] = useState(false)
  const set = (doc: { _id: string }) => onChange({ _type: value?._type ?? 'image', asset: { _type: 'reference', _ref: doc._id } as any })
  const [busy, upload] = useUpload('images', set, { accept: field.options?.accept ?? 'image/*', maxSize: field.options?.maxSize })
  const inputs = (
    <>
      <input ref={fileInput} type="file" accept={field.options?.accept ?? 'image/*'} hidden data-testid="cover-file" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
      <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker} onOpenChange={setPicker} kind="image" accept={field.options?.accept ?? 'image/*'} onSelect={(a) => { set(a); setPicker(false) }} />
    </>
  )
  return { busy, upload, openFile: () => fileInput.current?.click(), openLibrary: () => setPicker(true), inputs }
}

export function PageCover({ field, value, onChange, readOnly }: { field: FieldDef; value: CoverValue; onChange: (v: CoverValue | undefined) => void; readOnly: boolean }) {
  const f = useForm()
  const ref = value.asset?._ref
  const url = useRefUrl(f.pid, f.ds, ref) // a private page's cover is a signed URL
  const [reposition, setReposition] = useState(false)
  const a = useCoverActions(field, value, onChange)
  const hs = value.hotspot
  return (
    <DropTarget onFile={a.upload} disabled={readOnly} className="group/cover">
      <div className="relative h-[28vh] max-h-72 min-h-32 w-full overflow-hidden bg-muted" data-testid="page-cover">
        {url && <img src={sized(url, 'w=2000&auto=format')} alt="" className="size-full object-cover" style={hs ? { objectPosition: `${hs.x * 100}% ${hs.y * 100}%` } : undefined} data-testid="page-cover-image" />}
        {a.busy && <div className="absolute inset-0 flex items-center justify-center bg-background/40"><Loader2 className="size-6 animate-spin" /></div>}
        {!readOnly && (
          <div className="absolute right-3 bottom-3 flex gap-1 rounded-lg bg-background/85 p-0.5 shadow-sm backdrop-blur opacity-0 transition-opacity group-hover/cover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100" data-testid="cover-actions">
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="xs" disabled={a.busy}><ImagePlus />Change cover</Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={a.openFile}><Upload />Upload image</DropdownMenuItem>
                <DropdownMenuItem onSelect={a.openLibrary}><Library />Choose from library</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {url && <Button type="button" variant="ghost" size="xs" onClick={() => setReposition(true)}><Move />Reposition</Button>}
            <Button type="button" variant="ghost" size="xs" aria-label="Remove cover" onClick={() => onChange(undefined)}><Trash2 /><span className="max-sm:sr-only">Remove</span></Button>
          </div>
        )}
      </div>
      {a.inputs}
      {reposition && url && <HotspotDialog url={url} value={{ hotspot: hs }} title="Reposition the cover" description="Click or drag to the part of the image that should stay in view."
        onClose={() => setReposition(false)} onSave={(v) => { onChange({ ...value, hotspot: v.hotspot }); setReposition(false) }}
        onClear={hs ? () => { const { hotspot: _h, ...rest } = value; onChange(rest); setReposition(false) } : undefined} clearLabel="Centre the image" />}
    </DropTarget>
  )
}

/** The page's emoji icon; a button that opens the picker. */
export function PageIcon({ value, onChange, readOnly, overCover }: { value: string; onChange: (v: string | undefined) => void; readOnly: boolean; overCover: boolean }) {
  const [open, setOpen] = useState(false)
  const icon = <span className="block text-[4.25rem] leading-none select-none">{value}</span>
  const cls = cn('relative z-[1] inline-flex rounded-lg p-1 transition-colors', overCover ? '-mt-12' : 'mt-2')
  if (readOnly) return <div className={cls} data-testid="page-icon" role="img" aria-label={`Icon ${value}`}>{icon}</div>
  return (
    <Picker open={open} onOpenChange={setOpen} title="Page icon" className="w-80" trigger={
      <button type="button" className={cn(cls, 'hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none')} aria-label={`Change icon ${value}`} data-testid="page-icon">{icon}</button>
    }>
      <EmojiPicker value={value} onPick={(e) => { onChange(e); setOpen(false) }} onRemove={() => { onChange(undefined); setOpen(false) }} />
    </Picker>
  )
}

/** "Add icon" for a page without one. */
export function AddIconButton({ onChange }: { onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Picker open={open} onOpenChange={setOpen} title="Page icon" className="w-80" trigger={
      <Button type="button" variant="ghost" size="xs" className="text-muted-foreground"><SmilePlus />Add icon</Button>
    }>
      <EmojiPicker onPick={(e) => { onChange(e); setOpen(false) }} />
    </Picker>
  )
}

/** "Add cover" for a page without one: upload or pick from the library. */
export function AddCoverButton({ field, onChange }: { field: FieldDef; onChange: (v: CoverValue | undefined) => void }) {
  const a = useCoverActions(field, undefined, onChange)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" disabled={a.busy}>{a.busy ? <Loader2 className="animate-spin" /> : <ImagePlus />}Add cover</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={a.openFile}><Upload />Upload image</DropdownMenuItem>
          <DropdownMenuItem onSelect={a.openLibrary}><Library />Choose from library</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {a.inputs}
    </>
  )
}
