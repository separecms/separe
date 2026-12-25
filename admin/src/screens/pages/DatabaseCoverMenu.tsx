// TES-522: "Add cover" / "Change cover" of the database header: upload an image or pick one from the media library, as a
// page cover does (screens/editor/PageHeader.tsx). Loaded when the database header first shows its cover actions, so the
// full-width database paints without the media library. A private type's uploads are stored privately.
import { useRef, useState } from 'react'
import { ImagePlus, Library, Loader2, Trash2, Upload } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { FormCtx, useForm, type FormContextValue } from '@/fields/context'
import { useUpload } from '@/fields/assets'
import { isPrivateDocument } from '@/lib/forms'

export interface CoverMenuProps {
  typeDef: TypeDef
  /** The cover's asset id, when the database has one. */
  cover?: string
  onPick: (assetId: string | null) => Promise<void>
  className?: string
}

/** The menu, inside a form context for the upload (its privacy follows the type). */
export default function DatabaseCoverMenu(props: CoverMenuProps) {
  const p = useProject()
  const ctx: FormContextValue = {
    pid: p.pid, ds: p.ds, papi: p.papi, schema: p.schema, typeDef: props.typeDef, locale: p.defaultLocale, locales: p.locales, defaultLocale: p.defaultLocale,
    issueMap: new Map(), focus: null, readOnly: false, doc: { _type: props.typeDef.name, _id: 'view-header' }, to: p.to,
  }
  return <FormCtx.Provider value={ctx}><Menu {...props} /></FormCtx.Provider>
}

function Menu({ cover, onPick, className }: CoverMenuProps) {
  const f = useForm()
  const file = useRef<HTMLInputElement>(null)
  const [picker, setPicker] = useState(false)
  const [saving, setSaving] = useState(false)
  const pick = async (id: string | null) => { setSaving(true); try { await onPick(id) } catch { /* saveHeader shows the error */ } finally { setSaving(false) } }
  const [uploading, upload] = useUpload('images', (doc) => void pick(doc._id), { accept: 'image/*' })
  const busy = uploading || saving
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant={cover ? 'secondary' : 'ghost'} size="xs" className={className} disabled={busy} data-testid="database-cover-menu">
            {busy ? <Loader2 className="animate-spin" /> : <ImagePlus />}{cover ? 'Change cover' : 'Add cover'}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => file.current?.click()}><Upload />Upload image</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setPicker(true)} data-testid="database-cover-library"><Library />Choose from library</DropdownMenuItem>
          {cover && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => void pick(null)} data-testid="database-cover-remove"><Trash2 />Remove cover</DropdownMenuItem></>}
        </DropdownMenuContent>
      </DropdownMenu>
      <input ref={file} type="file" accept="image/*" hidden data-testid="database-cover-file" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
      <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc) && 'type'} open={picker} onOpenChange={setPicker} kind="image" accept="image/*" onSelect={(a) => { setPicker(false); void pick(a._id) }} />
    </>
  )
}
