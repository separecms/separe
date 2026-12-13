// TES-770: files attached to a message in the chat: by the paperclip, by paste and by drop. Each one uploads at once
// (the server checks its kind from the bytes, its size and whether the model reads it) and shows as a chip with what it
// costs in tokens; the message sends their ids. Images only when the model sees them; text files always; TES-815: PDFs
// always, as the file for a model that reads PDF files and as their text for any other (the chip says "as text").
import { useCallback, useEffect, useRef, useState } from 'react'
import { FileText, ImageIcon, Loader2, Paperclip, X, AlertCircle, FileType2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { describeError } from '@/lib/api'
import type { Attachment, AssistantStatus, assistantApi } from '@/lib/assistant'
import { cn } from '@/lib/utils'
import { ActionError } from '@/components/app/StateScreen'

type Api = ReturnType<typeof assistantApi>
export interface Pending { key: string; name: string; size: number; status: 'uploading' | 'ready' | 'error'; att?: Attachment; error?: string; /** the server's answer when the upload failed (Details in ActionError) */ failure?: unknown; preview?: string }

const TEXT_EXT = /\.(txt|md|markdown|csv|json)$/i
const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
export const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** What the person may attach here (the status), as the file input's accept list and a sentence. */
export function attachRules(info: AssistantStatus['attachments']) {
  const kinds = [info?.images ? 'image/png,image/jpeg,image/webp,image/gif' : null, info?.pdf ? 'application/pdf' : null, '.txt,.md,.markdown,.csv,.json,text/plain,text/markdown,text/csv,application/json'].filter(Boolean).join(',')
  const words = [info?.images ? 'images' : null, info?.pdf ? 'PDFs' : null, 'text files'].filter(Boolean)
  return { accept: kinds, words: words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : 'text files' }
}

export function useAttachments(api: Api, info: AssistantStatus['attachments']) {
  const [items, setItems] = useState<Pending[]>([])
  const max = info?.limits.perMessage ?? 4
  const live = useRef(items)
  live.current = items
  useEffect(() => () => { for (const p of live.current) if (p.preview) URL.revokeObjectURL(p.preview) }, [])
  const patch = (key: string, p: Partial<Pending>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)))
  const add = useCallback((files: File[]) => {
    const room = max - live.current.filter((x) => x.status !== 'error').length
    const take = files.slice(0, Math.max(0, room))
    const refused = files.length - take.length
    const added: Pending[] = []
    for (const f of take) {
      const image = f.type.startsWith('image/')
      const pdf = f.type === 'application/pdf'
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      // The model's capabilities first, so the person learns it before the upload (the server checks again).
      const no = image && !info?.images ? 'This model does not read images; pick a model that does in AI settings'
        : pdf && !info?.pdf ? 'Attaching PDFs needs a model; ask an instance admin to set one up in Server admin › AI'
        : !image && !pdf && !TEXT_EXT.test(f.name) && !f.type.startsWith('text/') && f.type !== 'application/json' ? 'Attach an image, a PDF or a text file (txt, md, csv, json)' : null
      added.push({ key, name: f.name || (image ? 'Pasted image' : 'File'), size: f.size, status: no ? 'error' : 'uploading', error: no ?? undefined, preview: image && !no ? URL.createObjectURL(f) : undefined })
      if (!no) api.upload(f).then((att) => patch(key, { status: 'ready', att })).catch((e) => patch(key, { status: 'error', error: describeError(e).title, failure: e }))
    }
    if (refused > 0) added.push({ key: `max-${Date.now()}`, name: `${refused} more file${refused === 1 ? '' : 's'}`, size: 0, status: 'error', error: `A message has at most ${max} attachments` })
    setItems((xs) => [...xs, ...added])
  }, [api, info, max])
  const remove = useCallback((key: string) => {
    const p = live.current.find((x) => x.key === key)
    if (p?.preview) URL.revokeObjectURL(p.preview)
    if (p?.att) void api.removeAttachment(p.att.id).catch(() => { /* removed by the day's sweep */ })
    setItems((xs) => xs.filter((x) => x.key !== key))
  }, [api])
  const clear = useCallback(() => { for (const p of live.current) if (p.preview) URL.revokeObjectURL(p.preview); setItems([]) }, [])
  const ready = items.filter((x) => x.status === 'ready' && x.att).map((x) => x.att!)
  return { items, add, remove, clear, ready, uploading: items.some((x) => x.status === 'uploading'), max }
}

export function AttachButton({ accept, words, disabled, onFiles }: { accept: string; words: string; disabled?: boolean; onFiles: (f: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input ref={input} type="file" multiple accept={accept} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { onFiles([...(e.target.files ?? [])]); e.target.value = '' }} data-testid="assistant-attach-input" />
      <Tooltip><TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Attach ${words}`} disabled={disabled} onClick={() => input.current?.click()} data-testid="assistant-attach"><Paperclip /></Button>
      </TooltipTrigger><TooltipContent>Attach {words}</TooltipContent></Tooltip>
    </>
  )
}

/** The files waiting to be sent with the message, with their cost in tokens. */
export function AttachmentChips({ items, onRemove }: { items: Pending[]; onRemove: (key: string) => void }) {
  if (!items.length) return null
  const tokens = items.reduce((n, p) => n + (p.att?.estTokens ?? 0), 0)
  return (
    <div className="mb-2 space-y-1" data-testid="assistant-attachments">
      <ul className="flex flex-wrap gap-1.5">
        {items.map((p) => (
          <li key={p.key} className={cn('flex max-w-full min-w-0 items-center gap-1.5 rounded-md border py-0.5 pr-0.5 pl-1 text-xs', p.status === 'error' ? 'border-destructive/40' : 'bg-muted/50')} data-testid="assistant-attachment" data-status={p.status} title={p.error}>
            {p.preview ? <img src={p.preview} alt="" className="size-6 shrink-0 rounded object-cover" />
              : p.status === 'error' ? <AlertCircle className="size-3.5 shrink-0 text-destructive" aria-hidden />
              : <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="min-w-0 truncate">{p.name}</span>
            {p.status === 'uploading' && <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" aria-label="Uploading" />}
            {p.status === 'ready' && p.att && <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{fmtSize(p.att.size)} · ~{fmtTokens(p.att.estTokens)} tokens</span>}
            {p.status === 'ready' && p.att?.readAs === 'text' && (
              <Tooltip><TooltipTrigger asChild><span className="shrink-0 rounded bg-background px-1 text-[10px] text-muted-foreground" tabIndex={0} data-testid="assistant-attachment-as-text">as text</span></TooltipTrigger>
                <TooltipContent className="max-w-64">This model does not read PDF files, so it gets the PDF's text. Layout, images and tables are not kept.</TooltipContent></Tooltip>
            )}
            <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={`Remove ${p.name}`} onClick={() => onRemove(p.key)}><X className="size-3" /></Button>
          </li>
        ))}
      </ul>
      {items.filter((p) => p.status === 'error').map((p) => <ActionError key={p.key} error={p.failure ?? p.error ?? 'The file could not be attached'} title={`Could not attach ${p.name}`} framed={false} className="text-xs" data-testid="assistant-attachment-error" />)}
      {tokens > 0 && <p className="text-[11px] text-muted-foreground">Attachments are read as input: about {fmtTokens(tokens)} tokens with this message.</p>}
    </div>
  )
}

/** The files a sent message carried (its owner opens them; images show small). */
export function MessageAttachments({ items, urlOf }: { items: Attachment[]; urlOf: (id: string) => string }) {
  return (
    <ul className="flex max-w-[85%] flex-wrap justify-end gap-1.5" data-testid="assistant-message-attachments">
      {items.map((a) => (
        <li key={a.id}>
          <a href={urlOf(a.id)} target="_blank" rel="noreferrer noopener" className="flex max-w-56 min-w-0 items-center gap-1.5 rounded-md border bg-background px-1.5 py-1 text-xs hover:bg-muted" title={`${a.name} · ${fmtSize(a.size)}`}>
            {a.kind === 'image' ? <img src={urlOf(a.id)} alt={a.name} className="size-8 shrink-0 rounded object-cover" loading="lazy" />
              : a.kind === 'pdf' ? <FileType2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="min-w-0 truncate">{a.name}</span>
            {a.kind === 'image' && <ImageIcon className="sr-only" aria-hidden />}
          </a>
        </li>
      ))}
    </ul>
  )
}
