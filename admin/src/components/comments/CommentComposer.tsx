// TES-521: the text box of a comment, a reply or an edit, with @mentions. Typing "@" (or the @ button) opens a list of
// the people who may read the document; picking one inserts "@Name", which becomes <@user id> when the comment is sent
// (lib/comments.ts toBody). ⌘/Ctrl+Enter sends, Escape cancels. The list is keyboard driven (arrows, Enter or Tab).
// feat/comment-attachments:
//   - Formatting (docs/guides/comments.md#formatting): bold, italic, code, a link and a list from the toolbar or with
//     ⌘B, ⌘I, ⌘E and ⌘K; "[[" links a document; Preview shows the comment as it will look.
//   - Attachments: the paperclip (the phone's file picker and camera), dropping files on the box, or pasting a
//     screenshot (pasting text stays text). Each file uploads at once with its progress and can be removed before
//     sending; at most 10 files of 25 MB each. Editing a comment keeps, adds and removes its files.
import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AtSign, Bold, Code, Eye, FileText, Italic, Link2, List, Loader2, Paperclip, PencilLine } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { ATTACHMENT_ACCEPT, ATTACHMENT_MAX, useCommentsApi, toBody, type Attachment, type Person } from '@/lib/comments'
import { describeError } from '@/lib/api'
import { searchLinkDocs } from '@/fields/pt/links'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Avatar } from '@/fields/UserInput'
import { modKey } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { CommentMarkdown } from './CommentMarkdown'
import { PendingAttachments, type PendingFile } from './Attachments'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

const PEOPLE_QUERY = /(^|\s)@([^\s@<>]{0,40})$/
const DOC_QUERY = /\[\[([^\]\n[]{0,60})$/

export function CommentComposer({ documentId, placeholder, submitLabel, initial = '', initialMentions = [], initialAttachments = [], autoFocus, busy, onSubmit, onCancel, testId = 'comment-composer', className }: {
  documentId: string; placeholder: string; submitLabel: string; initial?: string; initialMentions?: Person[]; initialAttachments?: Attachment[]; autoFocus?: boolean; busy?: boolean
  /** `attachments`: the ids of the files to send (an edit: the comment's own files to keep and the new uploads). */
  onSubmit: (body: string, attachments: string[]) => Promise<unknown> | void; onCancel?: () => void; testId?: string; className?: string
}) {
  const p = useProject()
  const api = useCommentsApi()
  const [text, setText] = useState(initial)
  const [picked, setPicked] = useState<Person[]>(initialMentions)
  const [query, setQuery] = useState<{ kind: 'people' | 'docs'; q: string } | null>(null)
  const [active, setActive] = useState(0)
  const [preview, setPreview] = useState(false)
  const [files, setFiles] = useState<(PendingFile & { existing?: boolean; abort?: AbortController })[]>(() => initialAttachments.map((a) => ({ key: a.id, name: a.name, size: a.size, mimeType: a.mimeType, progress: 1, attachment: a, existing: true })))
  const [dragging, setDragging] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const listId = useId()
  const sent = useRef(false)
  const live = useRef(files)
  live.current = files

  const people = useQuery({ queryKey: api.peopleKey(documentId), queryFn: () => api.people(documentId), staleTime: 60_000, enabled: query?.kind === 'people' || picked.length > 0 || preview, retry: false })
  const { me } = useAuth()
  const docs = useQuery({
    queryKey: ['comments', p.pid, p.ds, 'doc-search', query?.kind === 'docs' ? query.q : ''], enabled: query?.kind === 'docs', staleTime: 10_000, placeholderData: (prev) => prev,
    queryFn: () => searchLinkDocs(p, { to: [] }, query?.q ?? '', p.defaultLocale, me?.user.id).then((r) => [...r.recent, ...r.docs].slice(0, 8)),
  })
  const matches = useMemo(() => {
    if (query?.kind !== 'people') return []
    const q = query.q.toLowerCase()
    return (people.data ?? []).filter((x) => x.name.toLowerCase().includes(q) || x.email?.toLowerCase().includes(q)).slice(0, 8)
  }, [people.data, query])
  const docMatches = query?.kind === 'docs' ? docs.data ?? [] : []
  const options = query?.kind === 'docs' ? docMatches.length : matches.length
  useEffect(() => { if (autoFocus) ref.current?.focus({ preventScroll: false }) }, [autoFocus])
  useEffect(() => setActive(0), [query?.kind, query?.q])
  // Uploads never sent (the box closed) are removed, so they do not wait a day on the server.
  useEffect(() => () => {
    if (sent.current) return
    for (const f of live.current) { f.abort?.abort(); if (f.attachment && !f.existing) void api.removeUpload(f.attachment.id).catch(() => undefined) }
    for (const f of live.current) if (f.preview) URL.revokeObjectURL(f.preview)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // The @ list closes a moment after the field loses focus (a click on an option lands first); focusing the field again
  // cancels that, so a list opened by typing right after is not closed by an earlier blur (TES-585).
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (blurTimer.current) clearTimeout(blurTimer.current) }, [])
  const sync = (value: string, caret: number) => {
    const before = value.slice(0, caret)
    const d = DOC_QUERY.exec(before)
    if (d) return setQuery({ kind: 'docs', q: d[1] })
    const m = PEOPLE_QUERY.exec(before)
    setQuery(m ? { kind: 'people', q: m[2] } : null)
  }
  const replaceBefore = (pattern: RegExp, insert: string) => {
    const el = ref.current
    const caret = el?.selectionStart ?? text.length
    const before = text.slice(0, caret).replace(pattern, '')
    setText(before + insert + text.slice(caret))
    setQuery(null)
    requestAnimationFrame(() => { el?.focus(); const at = before.length + insert.length; el?.setSelectionRange(at, at) })
  }
  const pick = (person: Person) => {
    setPicked((cur) => (cur.some((x) => x.id === person.id) ? cur : [...cur, person]))
    replaceBefore(/@[^\s@<>]{0,40}$/, `@${person.name} `)
  }
  const pickDoc = (d: { id: string; type: string; title: string }) => replaceBefore(/\[\[[^\]\n[]{0,60}$/, `[${(d.title || d.id).replace(/[[\]]/g, '')}](doc:${d.type}/${d.id}) `)

  // ---------------------------------------------------------------- formatting
  /** Wrap the selection in `left`/`right` (or insert them around a placeholder). */
  const wrap = (left: string, right = left, placeholderText = 'text') => {
    const el = ref.current
    if (!el) return
    const s = el.selectionStart, e = el.selectionEnd
    const sel = text.slice(s, e) || placeholderText
    const next = text.slice(0, s) + left + sel + right + text.slice(e)
    setText(next)
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + left.length, s + left.length + sel.length) })
  }
  const link = () => {
    const el = ref.current
    if (!el) return
    const s = el.selectionStart, e = el.selectionEnd
    const sel = text.slice(s, e) || 'link text'
    const next = `${text.slice(0, s)}[${sel}](https://)${text.slice(e)}`
    setText(next)
    const at = s + sel.length + 3
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at, at + 8) })
  }
  const list = () => {
    const el = ref.current
    if (!el) return
    const s = text.lastIndexOf('\n', el.selectionStart - 1) + 1
    const e = el.selectionEnd
    const lines = text.slice(s, e).split('\n').map((l) => (/^\s*[-*]\s/.test(l) ? l : `- ${l}`))
    const next = text.slice(0, s) + lines.join('\n') + text.slice(e)
    setText(next)
    requestAnimationFrame(() => { el.focus(); const at = s + lines.join('\n').length; el.setSelectionRange(at, at) })
  }
  const openPeople = () => insertTrigger('@', { kind: 'people', q: '' })
  const openDocs = () => insertTrigger('[[', { kind: 'docs', q: '' })
  const insertTrigger = (trigger: string, q: { kind: 'people' | 'docs'; q: string }) => {
    const el = ref.current
    const caret = el?.selectionStart ?? text.length
    const needsSpace = caret > 0 && !/\s$/.test(text.slice(0, caret))
    setText(`${text.slice(0, caret)}${needsSpace ? ' ' : ''}${trigger}${text.slice(caret)}`)
    setPreview(false)
    setQuery(q)
    requestAnimationFrame(() => { el?.focus(); const at = caret + (needsSpace ? 1 : 0) + trigger.length; el?.setSelectionRange(at, at) })
  }

  // ---------------------------------------------------------------- attachments
  const addFiles = (list: File[]) => {
    if (!list.length) return
    const room = ATTACHMENT_MAX.files - live.current.length
    const take = list.slice(0, Math.max(0, room))
    const rejected = list.length - take.length
    const added = take.map((file, i): PendingFile & { abort?: AbortController } => {
      const key = `up-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`
      const preview = /^image\/(png|jpeg|gif|webp|avif)$/.test(file.type) ? URL.createObjectURL(file) : undefined
      const name = file.name || `pasted-image-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`
      const tooBig = file.size > ATTACHMENT_MAX.bytes
      return { key, file: new File([file], name, { type: file.type }), name, size: file.size, mimeType: file.type || 'application/octet-stream', progress: 0, preview,
        ...(tooBig ? { error: `Larger than ${ATTACHMENT_MAX.bytes / 1048576} MB` } : { abort: new AbortController() }) }
    })
    setFiles((cur) => [...cur, ...added, ...(rejected > 0 ? [{ key: `limit-${Date.now()}`, name: `${rejected} more file${rejected === 1 ? '' : 's'}`, size: 0, mimeType: '', progress: 0, error: `At most ${ATTACHMENT_MAX.files} files per comment` }] : [])])
    for (const f of added) {
      if (f.error) continue
      const set = (patch: Partial<PendingFile>) => setFiles((cur) => cur.map((x) => (x.key === f.key ? { ...x, ...patch } : x)))
      api.upload(documentId, f.file!, (progress) => set({ progress }), f.abort!.signal)
        .then((attachment) => set({ attachment, progress: 1 }))
        .catch((e) => { if ((e as { code?: string }).code !== 'aborted') set({ error: describeError(e).title }) })
    }
  }
  const remove = (key: string) => {
    const f = live.current.find((x) => x.key === key)
    f?.abort?.abort()
    if (f?.attachment && !f.existing) void api.removeUpload(f.attachment.id).catch(() => undefined)
    if (f?.preview) URL.revokeObjectURL(f.preview)
    setFiles((cur) => cur.filter((x) => x.key !== key))
  }
  const uploading = files.some((f) => !f.attachment && !f.error)
  const ready = files.filter((f) => f.attachment).map((f) => f.attachment!.id)
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const list = [...e.clipboardData.files]
    if (!list.length) return // text stays text
    e.preventDefault()
    addFiles(list)
  }
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return
    e.preventDefault()
    setDragging(false)
    addFiles([...e.dataTransfer.files])
  }

  const send = async () => {
    const body = toBody(text, picked)
    if ((!body && !ready.length) || busy || uploading) return
    try { await onSubmit(body, ready) } catch { return } // the caller showed the error; the text and files stay
    sent.current = true
    for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview)
    setText(''); setPicked([]); setQuery(null); setFiles([]); setPreview(false)
    sent.current = false
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (query && options) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % options); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + options) % options); return }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        if (query.kind === 'docs') pickDoc(docMatches[active]!)
        else pick(matches[active]!)
        return
      }
    }
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (query) { setQuery(null); return }
      onCancel?.()
      return
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); void send(); return }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      const k = e.key.toLowerCase()
      if (k === 'b') { e.preventDefault(); wrap('**') }
      else if (k === 'i') { e.preventDefault(); wrap('*') }
      else if (k === 'e') { e.preventDefault(); wrap('`', '`', 'code') }
      else if (k === 'k') { e.preventDefault(); link() }
    }
  }
  const showList = !!query && !preview
  const canSend = (!!text.trim() || ready.length > 0) && !busy && !uploading
  const mentions = useMemo(() => [...picked, ...(people.data ?? [])].map((x) => ({ id: x.id, name: x.name })), [picked, people.data])

  return (
    <div className={cn('@container/composer relative space-y-2', className)} data-testid={testId}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); setDragging(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false) }} onDrop={onDrop}>
      {preview
        ? <div className="min-h-16 rounded-md border bg-muted/30 px-3 py-2" data-testid="comment-preview">
            {text.trim() ? <CommentMarkdown body={toBody(text, picked)} mentions={mentions} /> : <p className="text-sm text-muted-foreground">Nothing to preview yet.</p>}
          </div>
        : <Textarea ref={ref} value={text} rows={2} placeholder={placeholder} aria-label={placeholder} maxLength={10000}
            aria-autocomplete="list" aria-expanded={showList} aria-controls={showList ? listId : undefined}
            aria-activedescendant={showList && options ? `${listId}-${active}` : undefined}
            className={cn('max-h-60 min-h-16 resize-none text-sm', dragging && 'border-primary ring-3 ring-primary/30')} data-testid="comment-input"
            onChange={(e) => { setText(e.target.value); sync(e.target.value, e.target.selectionStart) }}
            onKeyDown={onKeyDown} onPaste={onPaste} onClick={(e) => sync(text, e.currentTarget.selectionStart)} onFocus={() => { if (blurTimer.current) { clearTimeout(blurTimer.current); blurTimer.current = null } }}
            onBlur={() => { blurTimer.current = setTimeout(() => { blurTimer.current = null; setQuery(null) }, 150) }} />}
      {dragging && <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-primary bg-primary/5 text-sm font-medium text-primary" aria-hidden>Drop files to attach</div>}
      {showList && (
        <div id={listId} role="listbox" aria-label={query!.kind === 'docs' ? 'Documents to link' : 'People to mention'} data-testid={query!.kind === 'docs' ? 'doc-link-list' : 'mention-list'}
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          {query!.kind === 'docs'
            ? docs.isLoading ? <Hint><Loader2 className="size-3.5 animate-spin" />Searching…</Hint>
              : docs.error ? <Hint className="text-destructive">The documents could not be searched.</Hint>
              : !docMatches.length ? <Hint>No document matches.</Hint>
              : docMatches.map((d, i) => (
                <Option key={d.id} id={`${listId}-${i}`} selected={i === active} onPick={() => pickDoc(d)} onHover={() => setActive(i)}>
                  <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 truncate">{d.title || d.id}</span>
                </Option>
              ))
            : people.isLoading ? <Hint><Loader2 className="size-3.5 animate-spin" />Loading people…</Hint>
              : people.error ? <ErrorState size="compact" framed={false} className="p-2" title="The people list could not be loaded" error={people.error} onRetry={() => people.refetch()} />
              : !matches.length ? <Hint>Nobody who can read this document matches.</Hint>
              : matches.map((x, i) => (
                <Option key={x.id} id={`${listId}-${i}`} selected={i === active} onPick={() => pick(x)} onHover={() => setActive(i)}>
                  <Avatar id={x.id} name={x.name} className="size-5" /><span className="min-w-0 truncate">{x.name}</span>
                  {x.email && x.email !== x.name && <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{x.email}</span>}
                </Option>
              ))}
        </div>
      )}
      <PendingAttachments items={files} onRemove={remove} />
      <input ref={fileInput} type="file" multiple accept={ATTACHMENT_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden data-testid="comment-file-input"
        onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
      <div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="Comment tools">
        <Tool label="Attach files (or drop or paste them)" onClick={() => fileInput.current?.click()} testId="comment-attach"><Paperclip /></Tool>
        <Tool label="Mention someone who can read this document" onClick={openPeople} testId="mention-button"><AtSign /></Tool>
        {!preview && <>
          <Tool label={`Bold (${modKey}B)`} onClick={() => wrap('**')} testId="comment-bold" className="hidden @min-[22rem]/composer:inline-flex"><Bold /></Tool>
          <Tool label={`Italic (${modKey}I)`} onClick={() => wrap('*')} className="hidden @min-[22rem]/composer:inline-flex"><Italic /></Tool>
          <Tool label={`Code (${modKey}E)`} onClick={() => wrap('`', '`', 'code')} className="hidden @min-[22rem]/composer:inline-flex"><Code /></Tool>
          <Tool label={`Link (${modKey}K)`} onClick={link} className="hidden @min-[22rem]/composer:inline-flex"><Link2 /></Tool>
          <Tool label="Bulleted list" onClick={list} className="hidden @min-[22rem]/composer:inline-flex"><List /></Tool>
          <Tool label="Link a document ([[)" onClick={openDocs} testId="comment-doc-link-button"><FileText /></Tool>
        </>}
        <Tool label={preview ? 'Write' : 'Preview'} onClick={() => { setPreview((v) => !v); setQuery(null) }} pressed={preview} testId="comment-preview-toggle">{preview ? <PencilLine /> : <Eye />}</Tool>
        <div className="flex-1" />
        <span className="mr-1 hidden text-xs text-muted-foreground @min-[30rem]/composer:inline">{modKey}↵</span>
        {onCancel && <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>}
        <Button type="button" size="sm" disabled={!canSend} onClick={() => void send()} data-testid="comment-submit" title={uploading ? 'Waiting for the uploads' : undefined}>{(busy || uploading) && <Loader2 className="animate-spin" />}{submitLabel}</Button>
      </div>
    </div>
  )
}

function Tool({ label, onClick, children, testId, className, pressed }: { label: string; onClick: () => void; children: ReactNode; testId?: string; className?: string; pressed?: boolean }) {
  return (
    <Button type="button" variant={pressed ? 'secondary' : 'ghost'} size="icon-sm" aria-label={label} title={label} aria-pressed={pressed} onMouseDown={(e) => e.preventDefault()} onClick={onClick} data-testid={testId} className={className}>
      {children}
    </Button>
  )
}

function Option({ id, selected, onPick, onHover, children }: { id: string; selected: boolean; onPick: () => void; onHover: () => void; children: ReactNode }) {
  return (
    <button id={id} type="button" role="option" aria-selected={selected} tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={onPick} onMouseEnter={onHover}
      className={cn('flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm', selected && 'bg-accent text-accent-foreground')}>{children}</button>
  )
}

const Hint = ({ children, className }: { children: ReactNode; className?: string }) => <p className={cn('flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground', className)}>{children}</p>
