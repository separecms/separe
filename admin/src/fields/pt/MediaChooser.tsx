// TES-722: "/Image", "/Gallery", "/Video", "/Audio" and "/File" (and the same items of "+ Insert" and the block handle's
// "+") lead in one step to a chooser: Upload (or drop a file on it), Choose from library (the media picker with search
// and folders), and for video a link where the member allows one. The block is added only once something is chosen, so
// a cancelled chooser leaves no empty block. Uploads into a private document are private files, as everywhere else.
import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { FileIcon, ImageIcon, Images, Library, Link2, Loader2, Music, Upload, Video } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { precheck } from '@/components/media/shared'
import { describeError } from '@/lib/api'
import { isPrivateDocument } from '@/lib/forms'
import { qk } from '@/lib/queries'
import { newKey } from '@/lib/pt'
import type { AssetDoc, MemberDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useForm } from '../context'
import { maxSizeOf } from '../assets'
import { LinkEntry, allowedSources } from '../VideoInput'

type Obj = Record<string, any>
export type MediaKind = 'image' | 'gallery' | 'file' | 'video' | 'audio'
export const MEDIA_KINDS = new Set<string>(['image', 'gallery', 'file', 'video', 'audio'])

/** What the chooser is for: the member to add (its type name and kind), and where. */
export interface MediaRequest {
  kind: MediaKind
  /** The member's type name (the block's `_type`). */
  type: string
  member?: MemberDef
  /** Fill this existing (empty) block instead of adding one. */
  key?: string
}

const COPY: Record<MediaKind, { title: string; icon: typeof ImageIcon; accept?: string; what: string }> = {
  image: { title: 'Add an image', icon: ImageIcon, accept: 'image/*', what: 'an image' },
  gallery: { title: 'Add a gallery', icon: Images, accept: 'image/*', what: 'images' },
  video: { title: 'Add a video', icon: Video, accept: 'video/*', what: 'a video' },
  audio: { title: 'Add audio', icon: Music, accept: 'audio/*', what: 'a recording' },
  file: { title: 'Add a file', icon: FileIcon, what: 'a file' },
}

/** The block's value for chosen assets (an image, a gallery's images, a file, a video or a recording). */
export function mediaValue(kind: MediaKind, assets: Pick<AssetDoc, '_id' | 'mimeType'>[]): Obj | null {
  if (!assets.length) return null
  const ref = (a: { _id: string }) => ({ _type: 'reference', _ref: a._id })
  if (kind === 'gallery') return { images: assets.map((a) => ({ _type: 'image', _key: newKey(), asset: ref(a) })) }
  const a = assets[0]
  if (kind === 'video' || kind === 'audio') return { asset: ref(a), ...(a.mimeType ? { mimeType: a.mimeType } : {}) }
  return { asset: ref(a) }
}

export function MediaChooser({ request, onClose, onChoose }: { request: MediaRequest | null; onClose: () => void; onChoose: (req: MediaRequest, value: Obj) => void }) {
  const f = useForm()
  const qc = useQueryClient()
  const [picker, setPicker] = useState(false)
  const [busy, setBusy] = useState(0)
  const [linking, setLinking] = useState(false)
  const linkId = useId()
  const [over, setOver] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const kind = request?.kind ?? 'image'
  const copy = COPY[kind]
  const member = request?.member
  const accept: string | undefined = (member?.options?.accept as string | undefined) || copy.accept
  const maxSize = member ? maxSizeOf(member as never) : undefined
  // A link (YouTube, Vimeo, a video file …) where the member's options.external allows one, as in the video input.
  const external = kind === 'video' && member ? allowedSources(member) : []
  const multiple = kind === 'gallery'
  const done = (value: Obj | null) => { if (request && value) onChoose(request, value); setLinking(false); onClose() }

  const accepts = (file: File) => !accept || accept.split(',').map((x) => x.trim()).some((a) => (a.endsWith('/*') ? file.type.startsWith(a.slice(0, -1)) : a.startsWith('.') ? file.name.toLowerCase().endsWith(a.toLowerCase()) : file.type === a))
  const upload = async (files: File[]) => {
    const list = files.filter((x) => {
      if (!accepts(x)) { toast.error(`${x.name} is not ${copy.what}`, { description: accept ? `This block takes ${accept}.` : undefined }); return false }
      return precheck(x, maxSize)
    }).slice(0, multiple ? Infinity : 1)
    if (!list.length) return
    setBusy(list.length)
    const docs: AssetDoc[] = []
    try {
      for (const file of list) {
        try {
          // WS-I: a private document's uploads are private files (signed URLs only, never on the CDN).
          const r = await f.papi.upload(f.ds, file, file.type.startsWith('image/') ? 'images' : 'files', { private: isPrivateDocument(f.typeDef, f.doc), accept: member?.options?.accept, maxSize })
          docs.push(r.document as AssetDoc)
        } catch (e) { const d = describeError(e); toast.error(`${file.name}: ${d.title}`, { description: d.description }) }
        finally { setBusy((n) => n - 1) }
      }
      qc.invalidateQueries({ queryKey: qk.assets(f.pid, f.ds) })
    } finally { setBusy(0) }
    if (docs.length) done(mediaValue(kind, docs))
  }
  const Icon = copy.icon

  return (
    <>
      <Dialog open={!!request && !picker} onOpenChange={(o) => { if (!o && !picker) { setLinking(false); onClose() } }}>
        <DialogContent className="sm:max-w-md" data-testid="pt-media-chooser" data-kind={kind} onCloseAutoFocus={(e) => e.preventDefault()}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void upload([...e.dataTransfer.files]) }}>
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription>Upload {copy.what}, drop {multiple ? 'them' : 'it'} here or choose from the media library.{isPrivateDocument(f.typeDef, f.doc) ? ' Uploads stay private, like this document.' : ''}</DialogDescription>
          </DialogHeader>
          <div className={cn('flex flex-col items-center gap-3 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors', over ? 'border-primary bg-primary/5' : 'border-border')}>
            <span className="flex size-10 items-center justify-center rounded-full bg-muted"><Icon className="size-5 text-muted-foreground" /></span>
            <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
              <Button type="button" onClick={() => fileInput.current?.click()} disabled={busy > 0} data-testid="pt-media-upload">
                {busy > 0 ? <Loader2 className="animate-spin" /> : <Upload />}{busy > 0 ? `Uploading${multiple && busy > 1 ? ` ${busy}` : ''}…` : multiple ? 'Upload images' : 'Upload'}
              </Button>
              <Button type="button" variant="outline" onClick={() => setPicker(true)} disabled={busy > 0} data-testid="pt-media-library"><Library />Choose from library</Button>
            </div>
            <input ref={fileInput} type="file" hidden multiple={multiple} accept={accept} data-testid="pt-media-file-input"
              onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = '' }} />
          </div>
          {external.length > 0 && (linking
            ? <LinkEntry id={linkId} allowed={external} onCancel={() => setLinking(false)} onDone={({ _type: _t, ...v }) => done(v)} />
            : <Button type="button" variant="ghost" className="self-center" onClick={() => setLinking(true)} data-testid="pt-media-link"><Link2 />Paste a link</Button>)}
        </DialogContent>
      </Dialog>
      <AssetPickerDialog open={!!request && picker} onOpenChange={(o) => { if (!o) setPicker(false) }}
        kind={kind === 'image' || kind === 'gallery' ? 'image' : 'file'} accept={accept} maxSize={maxSize} multiple={multiple} private={isPrivateDocument(f.typeDef, f.doc)}
        onSelect={(a) => { setPicker(false); done(mediaValue(kind, [a])) }}
        onSelectMany={(as) => { setPicker(false); done(mediaValue(kind, as)) }} />
    </>
  )
}
