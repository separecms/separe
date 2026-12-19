// The writing parts a Notion-style page (DocumentPage.tsx) and the article canvas (ArticleCanvas.tsx) share: the title as
// a large heading input, the lead (an article's standfirst), the body's value in the editing language with its outline
// and counts, the bar above the body (outline, words, Paste Markdown, writing mode) and the element's width.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ListTree, Maximize2 } from 'lucide-react'
import { fieldTitle, localeMap } from '@/lib/schema'
import type { FieldDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { modKey } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { useForm } from '@/fields/context'
import { PasteMarkdownButton } from '@/fields/PortableTextInput'
import type { Heading } from '@/fields/pt/WritingMode'
import { useWritingMode, setAtPath } from '@/fields/pt/WritingModeContext'
import { blockText, textStats } from '@/fields/pt/format'
import { FieldPresence } from '@/components/realtime/Presence'

/** A string or text field's value in the editing language, its setter and whether it is read-only here. */
export function useTextField(field: FieldDef | null, doc: Record<string, any>, onField: (name: string, v: unknown) => void) {
  const f = useForm()
  const localized = !!field?.localized && !f.oneLanguage
  const value = field ? String((localized ? localeMap(doc[field.name], f.defaultLocale)[f.locale] : doc[field.name]) ?? '') : ''
  const set = (v: string) => {
    if (!field) return
    if (!localized) return onField(field.name, v || undefined)
    const r = setAtPath(doc, `${field.name}.${f.locale}`, v || undefined, f.defaultLocale)
    onField(r.name, r.value)
  }
  const synced = !!field && !!f.sync?.fields.includes(field.name) && !f.sync.unlinked.includes(field.name)
  return { value, set, readOnly: f.readOnly || !!field?.readOnly || synced }
}

/** The body's value in the editing language, its path (writing mode, presence), setter, headings and counts. */
export function useBodyText(body: FieldDef | null, doc: Record<string, any>, onField: (name: string, v: unknown) => void) {
  const f = useForm()
  const localized = !!body?.localized && !f.oneLanguage
  const path = body ? (localized ? `${body.name}.${f.locale}` : body.name) : ''
  const value = body ? (localized ? localeMap(doc[body.name], f.defaultLocale)[f.locale] : doc[body.name]) : undefined
  const set = (v: unknown) => {
    if (!body) return
    if (!localized) return onField(body.name, v)
    const r = setAtPath(doc, path, v, f.defaultLocale)
    onField(r.name, r.value)
  }
  const synced = !!body && !!f.sync?.fields.includes(body.name) && !f.sync.unlinked.includes(body.name)
  const headings = useMemo<Heading[]>(() => (Array.isArray(value) ? value : []).flatMap((b: any) => (b?._type === 'block' && /^h[1-6]$/.test(b.style ?? '') ? [{ key: String(b._key), level: Number(b.style.slice(1)), text: blockText(b) }] : [])), [value])
  const stats = useMemo(() => textStats(value), [value])
  return { path, value, set, readOnly: f.readOnly || !!body?.readOnly || synced, headings, stats }
}

/** "1,204 words · 5 min read". */
export const wordsLabel = (s: { words: number; minutes: number }) => `${s.words.toLocaleString()} ${s.words === 1 ? 'word' : 'words'}${s.minutes ? ` · ${s.minutes} min read` : ''}`

/** The bar above the body: Outline, who is in the text, the counts, Paste Markdown and writing mode. */
export function BodyBar({ body, text, outlineOpen, onOutline, className }: {
  body: FieldDef; text: ReturnType<typeof useBodyText>; outlineOpen: boolean; onOutline: () => void; className?: string
}) {
  const wm = useWritingMode()
  return (
    <div className={cn('@container/pagebar flex h-8 items-center gap-1 text-xs text-muted-foreground', className)} data-testid="page-body-bar">
      <Button type="button" variant="ghost" size="xs" className={cn('text-muted-foreground', outlineOpen && 'bg-accent text-foreground')} aria-pressed={outlineOpen} onClick={onOutline} data-testid="page-outline-toggle"><ListTree />Outline</Button>
      <span className="flex min-w-0 items-center empty:hidden" data-testid="page-body-presence"><FieldPresence field={body.name} /></span>
      <span className="ml-auto min-w-0 truncate tabular-nums" data-testid="page-words">{wordsLabel(text.stats)}</span>
      {!text.readOnly && <PasteMarkdownButton field={body} value={text.value} onChange={text.set} />}{/* TES-724 */}
      {wm?.canOpen(text.path) && <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => wm.open(text.path)} title={`Writing mode (${modKey}↵)`} data-testid="page-writing-mode"><Maximize2 /><span className="@max-[34rem]/pagebar:sr-only">Writing mode</span></Button>}
    </div>
  )
}

/** The element's width, kept up to date. */
export function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return w
}

/** A textarea that grows with its text. */
function useAutoHeight(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const fit = () => { const el = ref.current; if (el) { el.style.height = '0px'; el.style.height = `${el.scrollHeight}px` } }
  useLayoutEffect(fit, [value])
  // Its width changes with the column (a side panel docks or folds), not only with the window.
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let w = el.clientWidth
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; fit() } })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return ref
}

/** The title as a large heading input; Enter moves on (to the lead or the body). */
export function PageTitle({ id, value, onChange, readOnly, label, onEnter, invalid, placeholder = 'Untitled' }: { id?: string; value: string; onChange: (v: string) => void; readOnly: boolean; label: string; onEnter: () => void; invalid: boolean; placeholder?: string }) {
  const ref = useAutoHeight(value)
  return (
    <textarea ref={ref} id={id} rows={1} value={value} readOnly={readOnly} aria-label={label} placeholder={placeholder} spellCheck data-testid="page-title" aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, ' '))}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter() } }}
      className="pt-title block w-full min-w-0 flex-1 resize-none overflow-hidden bg-transparent py-1 outline-none placeholder:text-muted-foreground/40" />
  )
}

/** An article's lead (standfirst) under the title: one paragraph in a larger, quieter face. Enter moves to the body. */
export function PageLead({ field, value, onChange, readOnly, onEnter, invalid }: { field: FieldDef; value: string; onChange: (v: string) => void; readOnly: boolean; onEnter: () => void; invalid: boolean }) {
  const ref = useAutoHeight(value)
  return (
    <textarea ref={ref} id={`f-${field.name}`} rows={1} value={value} readOnly={readOnly} aria-label={fieldTitle(field)} placeholder={`${fieldTitle(field)}: a sentence or two that opens the article`} spellCheck data-testid="article-lead" aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, ' '))}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter() } }}
      className="pt-lead block w-full min-w-0 resize-none overflow-hidden bg-transparent outline-none placeholder:text-muted-foreground/45" />
  )
}
