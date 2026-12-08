import { useRef, useState } from 'react'
import { FileIcon, Library, Loader2, Trash2, Upload } from 'lucide-react'
import { resolveFields } from '@/lib/schema'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { useForm, type WidgetProps } from './context'
import { FieldList } from './Field'
import { DropTarget, maxSizeOf, tooLarge, useAssetDoc, useUpload, withoutAsset } from './assets'
import { formatBytes as formatLimit } from '@separecms/fields' // field limits in the server's own wording
import { isPrivateDocument, sized, useAssetHref } from '@/lib/forms'
import { formatBytes } from '@/lib/format'

export function FileInput({ field, value, onChange, path, readOnly, level }: WidgetProps) {
  const f = useForm()
  const ref: string | undefined = value?.asset?._ref
  const accept: string = field.options?.accept ?? ''
  const fileInput = useRef<HTMLInputElement>(null)
  const [picker, setPicker] = useState(false)
  const setAsset = (doc: { _id: string }) => onChange({ ...(value ?? {}), _type: value?._type ?? 'file', asset: { _type: 'reference', _ref: doc._id } })
  const maxSize = maxSizeOf(field) // TES-233
  const [busy, upload] = useUpload(accept.startsWith('image/') ? 'images' : 'files', setAsset, { accept: accept || undefined, maxSize })
  const asset = useAssetDoc(ref)
  const a = asset.data
  const oversize = tooLarge(a?.size, maxSize)
  const mime = a?.mimeType ?? ''
  const href = useAssetHref(f.papi, f.ds, a) ?? '' // WS-I: signed URL for private files
  const sub = resolveFields(field, f.schema)
  return (
    <div className="space-y-3">
      <DropTarget onFile={upload} disabled={readOnly}>
        {ref ? (
          <div className="space-y-3 rounded-lg border bg-card p-3">
            {asset.isLoading ? <Skeleton className="h-12" /> : a ? <>
              {mime.startsWith('video/') && <video src={href} controls preload="metadata" className="max-h-72 w-full rounded-md bg-black" />}
              {mime.startsWith('audio/') && <audio src={href} controls preload="metadata" className="w-full" />}
              {mime.startsWith('image/') && href && <img src={sized(href, 'w=600&auto=format')} alt="" className="max-h-60 rounded-md" />}
              <div className="flex items-center gap-3">
                <span className="flex size-9 items-center justify-center rounded-md border bg-muted/50"><FileIcon className="size-4 text-muted-foreground" /></span>
                <div className="min-w-0 flex-1"><a href={href || undefined} target="_blank" rel="noreferrer" className="block truncate text-sm font-medium hover:underline">{a.originalFilename ?? a._id}</a><p className="text-xs text-muted-foreground">{mime} · {formatBytes(a.size)}</p>{oversize && <p className="text-xs text-destructive" role="alert">{oversize}</p>}</div>
              </div>
            </> : <p className="text-sm text-destructive">Missing asset <code className="text-xs">{ref}</code></p>}
            {!readOnly && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Upload />}Replace</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setPicker(true)}><Library />Library</Button>
                <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => onChange(withoutAsset(value))}><Trash2 />Remove</Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed bg-muted/20 px-4 py-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground"><FileIcon className="size-5" /></div>
            <p className="text-sm text-muted-foreground">Drag a file here{accept || maxSize ? ` (${[accept, maxSize && `up to ${formatLimit(maxSize)}`].filter(Boolean).join(', ')})` : ''}, or</p>
            {!readOnly && <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" size="sm" onClick={() => fileInput.current?.click()} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Upload />}Upload</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setPicker(true)}><Library />Choose from library</Button>
            </div>}
          </div>
        )}
      </DropTarget>
      <input ref={fileInput} type="file" accept={accept || undefined} hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
      {sub.length > 0 && <div className="border-l-2 pl-4"><FieldList fields={sub} value={value} path={path} level={level} onChange={(v) => onChange({ _type: value?._type ?? 'file', ...v })} /></div>}
      <AssetPickerDialog private={isPrivateDocument(f.typeDef, f.doc)} open={picker} onOpenChange={setPicker} kind="file" accept={accept} maxSize={maxSize} onSelect={(x) => { setAsset(x); setPicker(false) }} />
    </div>
  )
}
