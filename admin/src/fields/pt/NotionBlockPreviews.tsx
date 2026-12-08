// TES-722: how Notion's basic blocks look while editing rich text: a divider is its line, a callout its tone with the
// text edited in place, a toggle its title (edited in place) that opens to show its body, a table of contents the live
// headings of the text (a click scrolls to one), a file its name, kind and size with a download link, audio a player.
// Empty media blocks offer the chooser (Upload, Choose from library) in place.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useEditor, useEditorSelector } from '@portabletext/editor'
import { ChevronRight, Download, FileIcon, ListTree, Music, Pencil } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useAssetHref } from '@/lib/forms'
import { formatBytes } from '@/lib/format'
import { useForm } from '../context'
import { useAssetDoc } from '../assets'
import { STYLE_LABEL, blockText } from './format'
import { CALLOUT_TONES, calloutTone, headingsOf } from './notion'

type Obj = Record<string, any>

/** Typing in an editor inside a block (a callout's text, a toggle's title) stays there: the rich-text editor ignores it. */
const own = {
  onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation(),
  onPaste: (e: React.ClipboardEvent) => e.stopPropagation(),
  onCopy: (e: React.ClipboardEvent) => e.stopPropagation(),
  onCut: (e: React.ClipboardEvent) => e.stopPropagation(),
  onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
  onDragStart: (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation() },
}

/** A textarea that grows with its text (no scrollbar), for text edited in place. */
function GrowingText({ value, onChange, placeholder, readOnly, className, label, testId }: { value: string; onChange: (v: string) => void; placeholder: string; readOnly?: boolean; className?: string; label: string; testId?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState(value)
  const focused = useRef(false)
  // Changes from elsewhere (the side panel, an undo, another person) show unless the text is being typed here.
  useEffect(() => { if (!focused.current) setText(value) }, [value])
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = '0px'; el.style.height = `${el.scrollHeight}px` } }, [text])
  return (
    <textarea ref={ref} rows={1} value={text} readOnly={readOnly} placeholder={placeholder} aria-label={label} data-testid={testId} spellCheck
      onFocus={() => { focused.current = true }} onBlur={() => { focused.current = false; if (text !== value) onChange(text) }}
      onChange={(e) => { setText(e.target.value); onChange(e.target.value) }}
      {...own}
      className={cn('block w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-muted-foreground/70', className)} />
  )
}

// ------------------------------------------------------------------------------------------------ divider

export function DividerPreview({ value }: { value: Obj }) {
  const style = value?.style === 'dots' || value?.style === 'space' ? value.style : 'line'
  return (
    <div role="separator" aria-label={style === 'line' ? 'Divider' : `Divider (${style})`} data-testid="pt-divider-preview" data-style={style} className="flex h-6 items-center justify-center px-1">
      {style === 'line' && <span className="h-px w-full bg-border" />}
      {style === 'dots' && <span className="tracking-[0.6em] text-muted-foreground" aria-hidden>***</span>}
      {style === 'space' && <span className="h-px w-full border-t border-dashed border-border/60" />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ callout

export function CalloutBlock({ value, onChange, readOnly, title }: { value: Obj; onChange: (patch: Obj) => void; readOnly?: boolean; title: string }) {
  const tone = calloutTone(value?.tone)
  const Icon = tone.icon
  const text = typeof value?.text === 'string' ? value.text : ''
  return (
    <div role="note" aria-label={title} data-tone={tone.value} data-testid="pt-callout-preview" className={cn('flex gap-2.5 rounded-lg border px-3 py-2.5 pr-24', tone.box)}>
      {readOnly ? <Icon className={cn('mt-1 size-4 shrink-0', tone.icon_)} aria-hidden /> : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" className="-ml-1 size-7 shrink-0 hover:bg-background/60" aria-label={`Tone: ${tone.title}`} data-testid="pt-callout-tone" {...own}>
              <Icon className={cn('size-4', tone.icon_)} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-40">
            <DropdownMenuRadioGroup value={tone.value} onValueChange={(v) => onChange({ tone: v === 'info' ? undefined : v })}>
              {CALLOUT_TONES.map((t) => <DropdownMenuRadioItem key={t.value} value={t.value}><t.icon className={cn('size-4', t.icon_)} />{t.title}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <GrowingText value={text} readOnly={readOnly} placeholder="Type a note" label={`${title} text`} testId="pt-callout-text"
        onChange={(t) => onChange({ text: t || undefined })} className="mt-0.5 min-h-6 text-[0.95em] leading-relaxed" />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ toggle

/** Which toggles are open, kept while the page is open (a toggle is closed when the text loads, as in Notion). */
const openToggles = new Set<string>()

export function ToggleBlock({ value, onChange, onEdit, readOnly, title }: { value: Obj; onChange: (patch: Obj) => void; onEdit: () => void; readOnly?: boolean; title: string }) {
  const key = String(value?._key ?? '')
  const [open, setOpen] = useState(() => openToggles.has(key))
  const flip = () => { setOpen((o) => { if (o) openToggles.delete(key); else openToggles.add(key); return !o }) }
  const body: Obj[] = Array.isArray(value?.body) ? value.body : []
  return (
    <div className="rounded-lg px-1 py-1 pr-24" data-testid="pt-toggle-preview" data-open={open || undefined}>
      <div className="flex items-start gap-1">
        <Button type="button" variant="ghost" size="icon-sm" className="size-7 shrink-0" aria-expanded={open} aria-label={open ? `Close ${value?.title || title}` : `Open ${value?.title || title}`} onClick={flip} data-testid="pt-toggle-open" {...own}>
          <ChevronRight className={cn('size-4 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
        </Button>
        <GrowingText value={typeof value?.title === 'string' ? value.title : ''} readOnly={readOnly} placeholder="Toggle" label={`${title} title`} testId="pt-toggle-title"
          onChange={(t) => onChange({ title: t || undefined })} className="mt-0.5 font-medium leading-relaxed" />
      </div>
      {open && (
        <div className="mt-1 ml-8 space-y-1.5 border-l pl-3" data-testid="pt-toggle-body">
          {body.length ? <ReadOnlyText blocks={body} /> : <p className="text-sm text-muted-foreground">{readOnly ? 'Empty toggle.' : 'Empty toggle. Add content to show when it opens.'}</p>}
          {!readOnly && <Button type="button" size="sm" variant="ghost" className="-ml-2 h-7 text-muted-foreground" onClick={onEdit} data-testid="pt-toggle-edit" {...own}><Pencil />Edit content</Button>}
        </div>
      )}
    </div>
  )
}

/** Rich text shown, not edited: text blocks with their style and list marks; other blocks as their name. */
export function ReadOnlyText({ blocks }: { blocks: Obj[] }) {
  return (
    <div className="space-y-1 text-[0.95em] leading-relaxed">
      {blocks.map((b, i) => {
        const key = String(b?._key ?? i)
        if (b?._type !== 'block') return <p key={key} className="text-sm text-muted-foreground italic">[{b?._type === 'image' ? 'Image' : STYLE_LABEL[b?._type] ?? b?._type}]</p>
        const text = blockText(b)
        const style = b.style ?? 'normal'
        const cls = cn(/^h[1-4]$/.test(style) && 'font-semibold', style === 'blockquote' && 'border-l-2 pl-3 text-muted-foreground', b.listItem && 'pl-5 relative')
        const mark = b.listItem === 'todo' ? (b.checked ? '☑' : '☐') : b.listItem === 'number' ? '1.' : b.listItem ? '•' : null
        return <p key={key} className={cls} style={b.listItem ? { marginLeft: `${((b.level ?? 1) - 1) * 1.25}rem` } : undefined}>
          {mark && <span className="absolute left-0 text-muted-foreground" aria-hidden>{mark}</span>}
          <span className={cn(b.listItem === 'todo' && b.checked && 'text-muted-foreground line-through')}>{text || ' '}</span>
        </p>
      })}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ table of contents

/** The headings of the text this block sits in, live; a click scrolls to the heading (and puts the caret there). */
export function TableOfContentsBlock({ readOnly }: { readOnly?: boolean }) {
  const editor = useEditor()
  const value = useEditorSelector(editor, (s) => s.context.value)
  const headings = headingsOf(value)
  const ref = useRef<HTMLElement>(null)
  const go = (key: string) => {
    const root = ref.current?.closest('[data-pt-editor], [data-slate-editor]')?.parentElement ?? document
    const el = root.querySelector<HTMLElement>(`[data-block-key="${CSS.escape(key)}"]`)
    if (!el) return
    el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
    if (!readOnly) { editor.send({ type: 'select.block', at: [{ _key: key }], select: 'start' } as never); editor.send({ type: 'focus' }) }
  }
  const min = headings.length ? Math.min(...headings.map((h) => h.level)) : 1
  return (
    <nav ref={ref} aria-label="Table of contents" className="rounded-lg px-1 py-1 pr-24" data-testid="pt-toc-preview">
      {headings.length === 0 ? (
        <p className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground"><ListTree className="size-4" aria-hidden />Table of contents: add headings to the text and they show here.</p>
      ) : (
        <ol className="space-y-0.5">
          {headings.map((h) => (
            <li key={h.key} style={{ paddingLeft: `${(h.level - min) * 1}rem` }}>
              <button type="button" onClick={() => go(h.key)} {...own} data-testid="pt-toc-entry"
                className="w-full truncate rounded px-2 py-0.5 text-left text-sm text-muted-foreground underline decoration-border underline-offset-4 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
                {h.text}
              </button>
            </li>
          ))}
        </ol>
      )}
    </nav>
  )
}

// ------------------------------------------------------------------------------------------------ file and audio

/** A file's kind for people ("PDF", "MP3"): the last part of its MIME subtype, as the SDK's fileMeta writes it. */
export const fileKind = (mime?: string | null) => (mime ? (mime.split('/')[1] ?? mime).split(/[.+;-]/).pop()!.toUpperCase() : '')

export function FileBlockPreview({ value, empty }: { value: Obj; empty: ReactNode }) {
  const f = useForm()
  const ref: string | undefined = value?.asset?._ref
  const asset = useAssetDoc(ref)
  const a = asset.data
  const href = useAssetHref(f.papi, f.ds, a ?? undefined)
  if (!ref) return <>{empty}</>
  const meta = [fileKind(a?.mimeType), a?.size ? formatBytes(a.size) : ''].filter(Boolean).join(' · ')
  return (
    <div className="flex min-h-14 items-center gap-3 rounded-lg border bg-card p-2.5 pr-24" data-testid="pt-file-preview">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted/50"><FileIcon className="size-4 text-muted-foreground" /></span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{asset.isLoading ? 'Loading…' : a ? a.originalFilename ?? a.title ?? 'File' : 'Missing file'}</p>
        {meta && <p className="text-xs text-muted-foreground" data-testid="pt-file-meta">{meta}</p>}
      </div>
      {href && <Button asChild size="icon-sm" variant="ghost" className="size-8 shrink-0"><a href={href} download={a?.originalFilename ?? undefined} target="_blank" rel="noreferrer" aria-label={`Download ${a?.originalFilename ?? 'the file'}`} {...own}><Download /></a></Button>}
    </div>
  )
}

export function AudioBlockPreview({ value, title, empty }: { value: Obj; title: string; empty: ReactNode }) {
  const f = useForm()
  const ref: string | undefined = value?.asset?._ref
  const asset = useAssetDoc(ref)
  const a = asset.data
  const href = useAssetHref(f.papi, f.ds, a ?? undefined)
  if (!ref) return <>{empty}</>
  const name = (typeof value?.title === 'string' && value.title) || a?.originalFilename || title
  return (
    <div className="space-y-2 rounded-lg border bg-card p-3 pr-24" data-testid="pt-audio-preview">
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/50"><Music className="size-4 text-muted-foreground" /></span>
        <div className="min-w-0"><p className="truncate text-sm font-medium">{name}</p>{typeof value?.description === 'string' && value.description && <p className="truncate text-xs text-muted-foreground">{value.description}</p>}</div>
      </div>
      {href && <audio src={href} controls preload="metadata" className="w-full" {...own} />}
    </div>
  )
}
