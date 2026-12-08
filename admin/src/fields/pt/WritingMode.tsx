// 0.28 W1: writing mode, a full-viewport layer for long texts on top of the document editor. Same document, same form
// state and the same autosave: it renders the field's own PortableTextInput (variant "writing") and the document's
// other fields with the form components, and every change goes through the editor's onField.
//  - top bar: document title, save status, Outline, Preview, Fields, Close;
//  - centre: the title as a large H1 (when the type has a string title field), then the text in a reading column;
//  - left: outline of the headings; right: the other fields (Sheets on narrow screens); preview as a split view;
//  - bottom: words, characters and reading time.
// The URL keeps it open (`?write=<fieldPath>`): reload keeps it, browser Back or Escape closes it. Escape closes an open
// menu, popover or the slash menu first.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Eye, ListTree, SlidersHorizontal, X } from 'lucide-react'
import { fieldTitle, localeMap } from '@/lib/schema'
import { useMediaQuery, useStoredState } from '@/lib/hooks'
import type { FieldDef, MemberDef, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Kbd } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { useForm } from '../context'
import { FieldGrid } from '../Field'
import { PortableTextInput } from '../PortableTextInput'
import { blockText, textStats } from './format'
import { setAtPath } from './WritingModeContext'
import { WritingPreview } from './WritingModePreview'

const TITLE_FIELDS = ['title', 'name', 'label', 'heading', 'headline']

/** The type's title field when it is a string field (the preview title, else a field called title, name, …). */
export function writingTitleField(t: TypeDef): FieldDef | null {
  const sel = t.preview?.select?.title?.trim()
  const name = (sel && /^[a-zA-Z_]\w*$/.test(sel) ? sel : sel?.match(/^separe::locale\(\s*([a-zA-Z_]\w*)/)?.[1]) ?? TITLE_FIELDS.find((n) => t.fields.some((f) => f.name === n))
  const field = name ? t.fields.find((f) => f.name === name) : undefined
  return field && field.type === 'string' && field.hidden !== true ? field : null
}

export interface Heading { key: string; level: number; text: string }

export interface WritingModeProps {
  path: string
  field: FieldDef | MemberDef
  value: unknown
  onChange: (v: unknown) => void
  readOnly: boolean
  typeDef: TypeDef
  id: string
  doc: Record<string, any>
  onField: (name: string, v: unknown) => void
  /** The editor's save indicator. */
  status: ReactNode
  onClose: () => void
}

export function WritingMode({ path, field, value, onChange, readOnly, typeDef, id, doc, onField, status, onClose }: WritingModeProps) {
  const f = useForm()
  const rootRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const lastInside = useRef<HTMLElement | null>(null)
  const wide = useMediaQuery('(min-width: 1024px)')
  const xl = useMediaQuery('(min-width: 1280px)')
  const [outlineOpen, setOutlineOpen] = useStoredState('writing.outline', true)
  const [fieldsOpen, setFieldsOpen] = useStoredState('writing.fields', false)
  const [preview, setPreview] = useStoredState('writing.preview', false)
  const [outlineSheet, setOutlineSheet] = useState(false)
  const [fieldsSheet, setFieldsSheet] = useState(false)

  // ---------------------------------------------------------------- title
  const titleField = writingTitleField(typeDef)
  const topName = String(path.split(/[.[]/)[0])
  const titleLocked = !titleField || readOnly || f.readOnly || titleField.readOnly === true
    || (!!f.sync?.fields.includes(titleField.name) && !f.sync.unlinked.includes(titleField.name))
  const titleValue = titleField ? String((titleField.localized ? localeMap(doc[titleField.name], f.defaultLocale)[f.locale] : doc[titleField.name]) ?? '') : ''
  const setTitle = (v: string) => {
    if (!titleField) return
    if (!titleField.localized) return onField(titleField.name, v || undefined)
    const r = setAtPath(doc, `${titleField.name}.${f.locale}`, v || undefined, f.defaultLocale)
    onField(r.name, r.value)
  }
  const docTitle = titleValue || typeDef.title || typeDef.name

  // ---------------------------------------------------------------- outline and counts
  const blocks = Array.isArray(value) ? value : []
  const headings = useMemo<Heading[]>(() => blocks.flatMap((b: any) => (b?._type === 'block' && /^h[1-6]$/.test(b.style ?? '') ? [{ key: String(b._key), level: Number(b.style.slice(1)), text: blockText(b) }] : [])), [value]) // eslint-disable-line react-hooks/exhaustive-deps
  const stats = useMemo(() => textStats(value), [value])
  const [activeHeading, setActiveHeading] = useState<string | null>(null)
  const headingsRef = useRef(headings)
  headingsRef.current = headings
  useEffect(() => {
    const main = mainRef.current
    if (!main) return
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const line = main.getBoundingClientRect().top + 96
        let cur: string | null = null
        for (const h of headingsRef.current) {
          const el = main.querySelector(`[data-block-key="${CSS.escape(h.key)}"]`)
          if (!el) continue
          if (el.getBoundingClientRect().top <= line) cur = h.key
          else break
        }
        // TES-350: above the first heading (on first open, too) the reader is in its section: highlight it.
        setActiveHeading(cur ?? headingsRef.current[0]?.key ?? null)
      })
    }
    onScroll()
    main.addEventListener('scroll', onScroll, { passive: true })
    return () => { main.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf) }
  }, [headings.length, preview, wide])
  const goToHeading = (key: string) => {
    setOutlineSheet(false)
    const el = mainRef.current?.querySelector<HTMLElement>(`[data-block-key="${CSS.escape(key)}"]`)
    el?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  // ---------------------------------------------------------------- focus: keep it inside the layer, Escape closes
  useEffect(() => {
    const root = rootRef.current
    const app = document.getElementById('root')
    if (readOnly) root?.focus()
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as Node | null
      if (!t || !root) return
      if (root.contains(t)) lastInside.current = t as HTMLElement
      else if (app?.contains(t)) (lastInside.current?.isConnected ? lastInside.current : root).focus({ preventScroll: true })
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [readOnly])
  const menuOpenAtKeydown = useRef(false)
  const onKeyDownCapture = (e: ReactKeyboardEvent) => {
    // The slash menu closes on this Escape (inside the editor); remember that it was open so the layer stays.
    if (e.key === 'Escape') menuOpenAtKeydown.current = !!document.querySelector('[data-pt-slash-menu]')
  }
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      if (e.defaultPrevented || menuOpenAtKeydown.current || e.nativeEvent.isComposing) return
      e.preventDefault()
      onClose()
      return
    }
    if (e.key !== 'Tab' || e.defaultPrevented) return
    const root = rootRef.current
    if (!root || !root.contains(document.activeElement)) return
    const items = [...root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable=true]')]
      .filter((x) => x.getClientRects().length > 0 && !x.closest('[inert], [hidden]'))
    if (!items.length) return
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && (document.activeElement === first || document.activeElement === root)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  // ---------------------------------------------------------------- panels
  const others = typeDef.fields.filter((fd) => fd.hidden !== true && fd.name !== topName && fd.name !== titleField?.name)
  const fieldsPanel = others.length === 0
    ? <p className="text-sm text-muted-foreground">This document has no other fields.</p>
    : <FieldGrid fields={others} value={doc} path="" top fieldsets={typeDef.fieldsets} onFieldChange={onField} />
  const outline = <Outline headings={headings} active={activeHeading} onPick={goToHeading} />
  const toggleOutline = () => (xl ? setOutlineOpen(!outlineOpen) : setOutlineSheet(true))
  const toggleFields = () => (wide ? setFieldsOpen(!fieldsOpen) : setFieldsSheet(true))
  const showOutline = xl && outlineOpen
  const showFields = wide && fieldsOpen
  const focusText = () => rootRef.current?.querySelector<HTMLElement>('[data-testid=pt-writing-editor] [contenteditable=true]')?.focus()

  return createPortal(
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label={`Writing mode: ${fieldTitle(field as FieldDef)}`} tabIndex={-1} data-testid="writing-mode"
      onKeyDownCapture={onKeyDownCapture} onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex flex-col bg-background text-foreground outline-none animate-in fade-in-0 duration-150 motion-reduce:animate-none">
      {/* top bar */}
      <header className="flex h-12 shrink-0 items-center gap-1 border-b px-2 sm:gap-2 sm:px-3">
        <TopButton label="Outline" pressed={xl ? outlineOpen : undefined} onClick={toggleOutline}><ListTree /></TopButton>
        <div className="flex min-w-0 flex-1 items-center gap-3 px-1">
          <p className="min-w-0 truncate text-sm font-medium" title={docTitle}>{docTitle}<span className="hidden font-normal text-muted-foreground sm:inline"> · {fieldTitle(field as FieldDef)}</span></p>
          <div className="hidden shrink-0 sm:block">{status}</div>
        </div>
        <TopButton label="Preview" pressed={preview} onClick={() => setPreview(!preview)} text><Eye /></TopButton>
        <TopButton label="Fields" pressed={wide ? fieldsOpen : undefined} onClick={toggleFields} text><SlidersHorizontal /></TopButton>
        <Tooltip><TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Close writing mode" onClick={onClose} data-testid="writing-close"><X /></Button>
        </TooltipTrigger><TooltipContent>Close <Kbd className="ml-1">Esc</Kbd></TooltipContent></Tooltip>
      </header>

      <div className="flex min-h-0 flex-1">
        {showOutline && <nav aria-label="Outline" className="w-60 shrink-0 overflow-y-auto border-r px-2 py-4">{outline}</nav>}
        <main ref={mainRef} aria-label={fieldTitle(field as FieldDef)} className={cn('min-w-0 flex-1 overflow-y-auto', preview && !wide && 'hidden')}>
          <div className="mx-auto w-full max-w-[46rem] px-5 pt-8 sm:px-14 sm:pt-14">
            {titleField && <TitleInput value={titleValue} onChange={setTitle} readOnly={titleLocked} label={fieldTitle(titleField)} onEnter={focusText} />}
            <PortableTextInput field={field} value={value} onChange={onChange} path={path} id={'writing-' + path} readOnly={readOnly} variant="writing" />
          </div>
        </main>
        {preview && (
          <section aria-label="Preview" className={cn('min-w-0 flex-1', wide && 'border-l')}>
            <WritingPreview typeDef={typeDef} id={id} doc={doc} locale={f.locale} field={field} value={value} title={titleValue} />
          </section>
        )}
        {showFields && (
          <aside aria-label="Fields" className="flex w-[26rem] shrink-0 flex-col border-l">
            <div className="flex h-10 shrink-0 items-center justify-between border-b px-4"><h2 className="text-sm font-medium">Fields</h2>
              <Button variant="ghost" size="icon-xs" aria-label="Hide fields" onClick={() => setFieldsOpen(false)}><X /></Button></div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4" data-writing-fields>{fieldsPanel}</div>
          </aside>
        )}
      </div>

      {/* status */}
      <footer className="flex h-9 shrink-0 items-center gap-3 border-t px-3 text-xs text-muted-foreground sm:px-4">
        <div className="sm:hidden">{status}</div>
        <p data-testid="writing-stats" className="ml-auto tabular-nums">
          <span data-testid="writing-words">{stats.words.toLocaleString()} {stats.words === 1 ? 'word' : 'words'}</span>
          <span className="hidden sm:inline"> · {stats.characters.toLocaleString()} characters</span>
          <span> · {stats.minutes} min read</span>
        </p>
      </footer>

      {!xl && (
        <Sheet open={outlineSheet} onOpenChange={setOutlineSheet}>
          <SheetContent side="left" className="w-72 max-w-[85vw] gap-0 p-0">
            <SheetHeader className="border-b"><SheetTitle>Outline</SheetTitle><SheetDescription className="sr-only">Headings of the text; pick one to scroll to it.</SheetDescription></SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">{outline}</div>
          </SheetContent>
        </Sheet>
      )}
      {!wide && (
        <Sheet open={fieldsSheet} onOpenChange={setFieldsSheet}>
          <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-md">
            <SheetHeader className="border-b"><SheetTitle>Fields</SheetTitle><SheetDescription className="sr-only">The document's other fields.</SheetDescription></SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto p-4" data-writing-fields>{fieldsPanel}</div>
          </SheetContent>
        </Sheet>
      )}
    </div>,
    document.body,
  )
}

function TopButton({ label, pressed, onClick, text, children }: { label: string; pressed?: boolean; onClick: () => void; text?: boolean; children: ReactNode }) {
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button variant="ghost" size="sm" aria-label={label} aria-pressed={pressed} onClick={onClick}
        className={cn('gap-1.5 px-2', pressed && 'bg-accent text-accent-foreground')}>
        {children}{text && <span className="hidden md:inline">{label}</span>}
      </Button>
    </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>
  )
}

/** The headings of a text as a list to jump to (writing mode; 0.54: the page editor). */
export function Outline({ headings, active, onPick }: { headings: Heading[]; active: string | null; onPick: (key: string) => void }) {
  if (!headings.length) return <p className="px-2 text-sm text-muted-foreground">Headings show up here as you add them: type <Kbd>##</Kbd> and a space, or <Kbd>/</Kbd>.</p>
  const min = Math.min(...headings.map((h) => h.level))
  return (
    <ul className="space-y-0.5" data-testid="writing-outline">
      {headings.map((h) => (
        <li key={h.key}>
          <button type="button" onClick={() => onPick(h.key)} aria-current={active === h.key ? 'location' : undefined}
            className={cn('block w-full truncate rounded-md py-1 pr-2 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
              active === h.key && 'bg-accent font-medium text-foreground')}
            style={{ paddingLeft: `${0.5 + (h.level - min) * 0.75}rem` }}>
            {h.text || <span className="italic">Empty heading</span>}
          </button>
        </li>
      ))}
    </ul>
  )
}

function TitleInput({ value, onChange, readOnly, label, onEnter }: { value: string; onChange: (v: string) => void; readOnly: boolean; label: string; onEnter: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const fit = () => { const el = ref.current; if (el) { el.style.height = '0px'; el.style.height = `${el.scrollHeight}px` } }
  useLayoutEffect(fit, [value])
  useEffect(() => { window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit) }, [])
  return (
    <textarea ref={ref} rows={1} value={value} readOnly={readOnly} aria-label={label} placeholder={label} spellCheck data-testid="writing-title"
      onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, ' '))}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter() } }}
      className="pt-title mb-4 block w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-muted-foreground/40" />
  )
}

