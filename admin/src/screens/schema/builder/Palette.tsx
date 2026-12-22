// Type builder: the field palette. A searchable list of every kind of field with a sketch of its input; taxonomies and
// reusable groups of the schema are kinds of their own. Enter adds the first match; the arrow keys move through the list.
// One pick per opening (TES-758: a double click added a field twice).
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { PALETTE_CATEGORIES, offeredKinds, searchPalette, type PaletteItem } from '@separecms/type-editor'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KindPreview, paletteIcon } from './kinds'
import { EmptyState } from '@/components/app/common'
import { SearchField } from '@/components/app/SearchField'

export function Palette({ open, onOpenChange, items, onPick, into }: {
  open: boolean; onOpenChange: (o: boolean) => void; items: PaletteItem[]; onPick: (item: PaletteItem) => void
  /** Where the field goes, e.g. "Hero" (empty: the type itself). */
  into?: string
}) {
  const [q, setQ] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const found = useMemo(() => searchPalette(offeredKinds(items), q), [items, q])
  const groups = PALETTE_CATEGORIES.map((c) => ({ ...c, items: found.filter((i) => i.category === c.id) })).filter((g) => g.items.length)
  // TES-758: one field per opening. The dialog stays on screen while it closes, so a double click (or fast repeated
  // clicks) on a kind used to add it again with each click; the next opening takes a pick again.
  const picked = useRef(false)
  useEffect(() => { if (open) picked.current = false }, [open])
  const pick = (item: PaletteItem) => {
    if (picked.current) return
    picked.current = true
    onPick(item); onOpenChange(false); setQ('')
  }
  const buttons = () => [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-kind]') ?? [])]
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const all = buttons()
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? all[at + 1] ?? all[0] : at <= 0 ? null : all[at - 1]
    e.preventDefault()
    if (next) next.focus(); else listRef.current?.closest('[role=dialog]')?.querySelector<HTMLInputElement>('input')?.focus()
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setQ('') }}>
      <DialogContent className="flex max-h-[85svh] flex-col gap-0 p-0 sm:max-w-2xl" data-testid="field-palette" onKeyDown={onKey}>
        <DialogHeader className="border-b p-4 pb-3">
          <DialogTitle>Add a field{into ? ` to ${into}` : ''}</DialogTitle>
          <DialogDescription>Pick what editors fill in. You can change its settings afterwards.</DialogDescription>
          <SearchField className="mt-2" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search: text, image, repeater, dropdown…" aria-label="Search field kinds"
              onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) { e.preventDefault(); pick(found[0]) } }} />
        </DialogHeader>
        <div ref={listRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {groups.map((g) => (
            <section key={g.id} aria-labelledby={`palette-${g.id}`}>
              <h3 id={`palette-${g.id}`} className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.title}</h3>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {g.items.map((item) => {
                  const Icon = paletteIcon(item)
                  return (
                    <button key={item.id} type="button" data-kind={item.id} onClick={() => pick(item)}
                      className="flex items-center gap-3 rounded-lg border bg-card p-2 text-left outline-none transition-colors hover:border-primary/50 hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50">
                      <KindPreview shape={item.shape} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start gap-1.5 text-sm font-medium"><Icon className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 break-words">{item.title}</span></span>
                        <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{item.description}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          ))}
          {!groups.length && <EmptyState size="compact" role="status" className="py-10" title={`No kind of field matches “${q}”`}>Try another word, such as “text” or “list”.</EmptyState>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
