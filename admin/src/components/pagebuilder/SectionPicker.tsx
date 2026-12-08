// WS-G: the visual "Add section" picker. A large dialog with a 16:10 thumbnail grid, category tabs, search,
// arrow-key navigation, inline variant chips and a second step for variants and presets.
// Focus stays in the search field (like a command palette); the grid follows with aria-activedescendant.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowLeft, Layers, Search, Sparkles, SquareDashed } from 'lucide-react'
import type { MemberDef, MemberPreset, MemberVariant, SchemaDef } from '@/lib/types'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { cn } from '@/lib/utils'
import { PreviewThumb } from './Schematic'
import { categoriesOf, pickerEntries, previewSrc, variantTitle, type PickChoice, type PickerEntry } from './model'

export interface SectionPickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  members: MemberDef[]
  schema: SchemaDef | undefined
  pid: string
  ds: string
  /** Dialog title, e.g. "Add section" or "Insert section above". */
  title?: string
  onPick: (choice: PickChoice) => void
  /** L2 (flexible content): why a member can't be added now (per-layout or list max); shown and not selectable. */
  blocked?: (member: MemberDef) => string | undefined
}

type Option =
  | { kind: 'entry'; entry: PickerEntry }
  | { kind: 'variant'; entry: PickerEntry; variant: MemberVariant }
  | { kind: 'preset'; entry: PickerEntry; preset: MemberPreset }
  | { kind: 'blank'; entry: PickerEntry }

const ALL = '__all'

export function SectionPicker(props: SectionPickerProps) {
  // Remount on every open so search, category and step always start fresh.
  return <Dialog open={props.open} onOpenChange={props.onOpenChange}>{props.open && <PickerBody {...props} />}</Dialog>
}

function PickerBody({ onOpenChange, members, schema, pid, ds, title = 'Add section', onPick, blocked }: SectionPickerProps) {
  const uid = useId()
  const entries = useMemo(() => pickerEntries(members, schema), [members, schema])
  const categories = useMemo(() => categoriesOf(entries), [entries])
  const [category, setCategory] = useState(ALL)
  const [query, setQuery] = useState('')
  const [detail, setDetail] = useState<PickerEntry | null>(null)
  const [active, setActive] = useState(0)
  const gridRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const q = query.trim().toLowerCase()
  const options: Option[] = useMemo(() => {
    if (detail) {
      const opts: Option[] = detail.variants.length
        ? detail.variants.map((variant) => ({ kind: 'variant' as const, entry: detail, variant }))
        : [{ kind: 'blank' as const, entry: detail }]
      opts.push(...detail.presets.map((preset) => ({ kind: 'preset' as const, entry: detail, preset })))
      return q ? opts.filter((o) => optionText(o).toLowerCase().includes(q)) : opts
    }
    return entries
      .filter((e) => (category === ALL || e.category === category) && (!q || q.split(/\s+/).every((w) => e.haystack.includes(w))))
      .map((entry) => ({ kind: 'entry' as const, entry }))
  }, [detail, entries, category, q])

  useEffect(() => { setActive(0) }, [q, category, detail])
  useLayoutEffect(() => { document.getElementById(`${uid}-o${active}`)?.scrollIntoView({ block: 'nearest' }) }, [active, uid])

  const choose = (c: PickChoice) => { onPick(c); onOpenChange(false) }
  const activate = (o: Option | undefined) => {
    if (!o || blocked?.(o.entry.member)) return
    if (o.kind === 'entry') {
      if (o.entry.variants.length || o.entry.presets.length) { setDetail(o.entry); setQuery(''); inputRef.current?.focus() }
      else choose({ member: o.entry.member })
    } else if (o.kind === 'variant') choose({ member: o.entry.member, variant: o.variant })
    else if (o.kind === 'preset') choose({ member: o.entry.member, preset: o.preset })
    else choose({ member: o.entry.member })
  }
  const back = () => { setDetail(null); setQuery(''); inputRef.current?.focus() }

  const columns = () => {
    const el = gridRef.current
    return el ? Math.max(1, getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length) : 1
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLButtonElement) return // category tabs, back button: native behaviour
    const n = options.length
    const move = (d: number) => { e.preventDefault(); if (n) setActive((a) => Math.min(n - 1, Math.max(0, a + d))) }
    const inText = e.target === inputRef.current && query.length > 0
    switch (e.key) {
      case 'ArrowDown': return move(columns())
      case 'ArrowUp': return move(-columns())
      case 'ArrowRight': if (!inText) move(1); return
      case 'ArrowLeft': if (!inText) move(-1); return
      case 'Home': if (!inText) { e.preventDefault(); setActive(0) } return
      case 'End': if (!inText) { e.preventDefault(); setActive(Math.max(0, n - 1)) } return
      case 'Enter': e.preventDefault(); return activate(options[active])
      case 'Backspace': if (detail && !query) { e.preventDefault(); back() } return
    }
  }

  const activeOption = options[active]
  const src = (image?: string) => previewSrc(image, pid, ds, 480)

  return (
    <DialogContent
      className="flex h-[min(780px,90svh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
      onKeyDown={onKeyDown}
      onEscapeKeyDown={(e) => { if (detail) { e.preventDefault(); back() } }}
      onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus() }}>
      {/* Header: title, search, categories */}
      <div className="space-y-3 border-b px-5 pt-5 pb-3">
        <div className="flex min-h-7 items-center gap-2 pr-8">
          {detail && (
            <Button type="button" variant="ghost" size="icon-sm" onClick={back} aria-label="Back to all sections" className="-ml-1.5"><ArrowLeft /></Button>
          )}
          <DialogTitle className="truncate text-base">
            {detail ? <><span className="text-muted-foreground">{title} / </span>{detail.title}</> : title}
          </DialogTitle>
        </div>
        <DialogDescription className="sr-only">
          {detail ? `Choose a variant or preset for ${detail.title}.` : 'Choose a section type. Use the arrow keys to move and Enter to choose.'}
        </DialogDescription>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} type="text" autoComplete="off" spellCheck={false}
            placeholder={detail ? `Filter ${detail.title.toLowerCase()} variants and presets…` : 'Search sections, variants and presets…'}
            role="combobox" aria-expanded="true" aria-controls={`${uid}-list`} aria-activedescendant={activeOption ? `${uid}-o${active}` : undefined}
            className="h-10 w-full rounded-lg border bg-transparent pr-3 pl-9 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30" />
        </div>
        {!detail && categories.length > 1 && (
          <div role="tablist" aria-label="Categories" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5">
            {[ALL, ...categories].map((c) => {
              const count = c === ALL ? entries.length : entries.filter((e) => e.category === c).length
              const selected = category === c
              return (
                <button key={c} type="button" role="tab" aria-selected={selected} onClick={() => { setCategory(c); inputRef.current?.focus() }}
                  className={cn('inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                    selected ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
                  {c === ALL ? 'All' : c}<span className={cn('text-[11px] tabular-nums', selected ? 'opacity-70' : 'opacity-60')}>{count}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {detail && (
          <div className="mb-4 flex items-start gap-4">
            <p className="max-w-2xl text-sm text-muted-foreground">{detail.description}</p>
          </div>
        )}
        {options.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-16 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-muted"><SquareDashed className="size-5 text-muted-foreground" /></span>
            <div><p className="text-sm font-medium">No matches for “{query}”</p><p className="text-xs text-muted-foreground">Try another word, or clear the search.</p></div>
            <Button type="button" variant="outline" size="sm" onClick={() => { setQuery(''); setCategory(ALL); inputRef.current?.focus() }}>Clear search</Button>
          </div>
        ) : (
          <div id={`${uid}-list`} role="listbox" aria-label={detail ? `${detail.title} options` : 'Section types'} ref={gridRef}
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {options.map((o, i) => {
              const presetStart = detail && o.kind === 'preset' && options[i - 1]?.kind !== 'preset'
              return (
                <OptionGroupStart key={optionKey(o, i)} show={!!presetStart} label="Presets" hint="Pre-filled starting points">
                  <OptionCard id={`${uid}-o${i}`} option={o} active={i === active} schema={schema} src={src} blocked={blocked?.(o.entry.member)}
                    onHover={() => setActive(i)} onActivate={() => activate(o)}
                    onVariant={(variant) => choose({ member: o.entry.member, variant })} />
                </OptionGroupStart>
              )
            })}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-3 border-t bg-muted/30 px-5 py-2.5 text-xs text-muted-foreground">
        <div className="hidden items-center gap-3 sm:flex">
          <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd><Kbd>←</Kbd><Kbd>→</Kbd> Move</span>
          <span className="flex items-center gap-1"><Kbd>↵</Kbd> {activeOption?.kind === 'entry' && (activeOption.entry.variants.length || activeOption.entry.presets.length) ? 'Choose variant' : 'Insert'}</span>
          <span className="flex items-center gap-1"><Kbd>esc</Kbd> {detail ? 'Back' : 'Close'}</span>
        </div>
        <span className="tabular-nums">{options.length} {detail ? (options.length === 1 ? 'option' : 'options') : (options.length === 1 ? 'section' : 'sections')}</span>
      </div>
    </DialogContent>
  )
}

/** Renders a full-width group heading before the first preset card. */
function OptionGroupStart({ show, label, hint, children }: { show: boolean; label: string; hint: string; children: ReactNode }) {
  if (!show) return <>{children}</>
  return (
    <>
      <div className="col-span-full mt-2 flex items-baseline gap-2 border-t pt-4 first:mt-0 first:border-t-0 first:pt-0">
        <Sparkles className="size-3.5 self-center text-muted-foreground" /><span className="text-sm font-medium">{label}</span><span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      {children}
    </>
  )
}

const optionKey = (o: Option, i: number) => `${o.kind}-${o.entry.id}-${o.kind === 'variant' ? o.variant.value : o.kind === 'preset' ? o.preset.title : ''}-${i}`
const optionText = (o: Option) =>
  o.kind === 'variant' ? `${o.variant.value} ${o.variant.title ?? ''} ${o.variant.description ?? ''}`
    : o.kind === 'preset' ? `${o.preset.title} ${o.preset.description ?? ''}`
      : `${o.entry.title} blank empty`

function OptionCard({ id, option: o, active, schema, src, onHover, onActivate, onVariant, blocked }: {
  id: string; option: Option; active: boolean; schema: SchemaDef | undefined; src: (image?: string) => string | undefined; blocked?: string
  onHover: () => void; onActivate: () => void; onVariant: (v: MemberVariant) => void
}) {
  const { entry } = o
  const presetVariant = o.kind === 'preset' ? entry.variants.find((v) => v.value === o.preset.value?.variant) : undefined
  const thumb = o.kind === 'variant' ? { image: o.variant.image, variant: o.variant }
    : o.kind === 'preset' ? { image: o.preset.image ?? presetVariant?.image ?? entry.image, variant: presetVariant }
      : { image: entry.image, variant: entry.variants[0] }
  const title = o.kind === 'variant' ? variantTitle(o.variant) : o.kind === 'preset' ? o.preset.title : o.kind === 'blank' ? `Blank ${entry.title.toLowerCase()}` : entry.title
  const description = o.kind === 'variant' ? o.variant.description : o.kind === 'preset' ? o.preset.description ?? (presetVariant ? `${variantTitle(presetVariant)} layout, pre-filled` : 'Pre-filled content') : o.kind === 'blank' ? 'Start from empty fields.' : entry.description
  return (
    <div id={id} role="option" aria-selected={active} aria-disabled={blocked ? true : undefined} onMouseMove={onHover} onClick={onActivate} title={blocked}
      className={cn('group flex min-w-0 cursor-pointer flex-col rounded-xl border bg-card p-1.5 shadow-xs transition-[border-color,box-shadow] select-none',
        active ? 'border-foreground/30 ring-3 ring-ring/40' : 'hover:border-foreground/20', blocked && 'cursor-not-allowed opacity-50')}>
      <span className="relative">
        <PreviewThumb src={src(thumb.image)} member={entry.member} schema={schema} variant={thumb.variant} className="rounded-lg border border-foreground/5" />
        {o.kind === 'preset' && <Badge variant="secondary" className="absolute top-1.5 left-1.5 h-5 gap-1 bg-background/90 px-1.5 text-[10px] backdrop-blur-sm"><Sparkles className="size-3" />Preset</Badge>}
      </span>
      <span className="mt-2 flex min-w-0 items-center gap-1.5 px-1">
        <span className="truncate text-[13px] font-medium">{title}</span>
        {o.kind === 'entry' && entry.variants.length > 0 && (
          <Badge variant="outline" className="h-[18px] shrink-0 gap-1 px-1.5 text-[10px] font-normal text-muted-foreground"><Layers className="size-2.5" />{entry.variants.length}</Badge>
        )}
      </span>
      {(blocked || description) && <span className={cn('mt-0.5 line-clamp-2 px-1 text-xs leading-snug text-muted-foreground', blocked && 'text-amber-700 dark:text-amber-400')}>{blocked ?? description}</span>}
      {o.kind === 'entry' && !blocked && (entry.variants.length > 0 || entry.presets.length > 0) && (
        <span className="mt-auto flex flex-wrap items-center gap-1 px-1 pt-2 pb-0.5">
          {entry.variants.map((v) => (
            <button key={v.value} type="button" tabIndex={-1} title={`Insert ${entry.title} · ${variantTitle(v)}`}
              onClick={(e) => { e.stopPropagation(); onVariant(v) }}
              className="rounded-full border px-2 py-px text-[11px] text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-accent hover:text-foreground">
              {variantTitle(v)}
            </button>
          ))}
          {entry.presets.length > 0 && (
            <span className="inline-flex items-center gap-1 px-1 text-[11px] text-muted-foreground"><Sparkles className="size-3" />{entry.presets.length} preset{entry.presets.length > 1 ? 's' : ''}</span>
          )}
        </span>
      )}
    </div>
  )
}
