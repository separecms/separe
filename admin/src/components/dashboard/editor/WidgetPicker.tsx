// Add a widget: the catalogue of the widgets the admin could place here (GET …/catalog), searchable, by category, with
// what each one shows and who sees it (the built-in roles the server names). A widget placed already that is not
// repeatable is marked and cannot be picked twice. Opened from the toolbar, it asks which section the widget goes to.
import { useMemo, useState } from 'react'
import { Check, Search, Users } from 'lucide-react'
import type { CatalogWidget } from '@/lib/dashboards'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { WidgetIcon } from '../WidgetCard'
import { widgetIcon } from '../registry'
import { CATEGORY, CATEGORY_ORDER, SAVED_VIEW_ABOUT, audienceText, widgetTitle } from './model'

type Filter = 'all' | (typeof CATEGORY_ORDER)[number] | 'plugins'

export function WidgetPicker({ open, onOpenChange, catalog, placed, org, sections, section, onSection, onPick }: {
  open: boolean; onOpenChange: (v: boolean) => void; catalog: CatalogWidget[]; placed: Set<string>; org: boolean
  /** The sections of the open tab; `section` is where the widget goes. */
  sections: { key: string; name: string }[]; section: string | null; onSection: (key: string) => void
  onPick: (w: CatalogWidget) => void
}) {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const needle = q.trim().toLowerCase()
  // TES-825: View and Query are one "Saved view" entry (the Query widget's id).
  const merged = catalog.some((w) => w.id === 'query')
  const entries = useMemo(() => catalog.filter((w) => !(merged && w.id === 'view')), [catalog, merged])
  const matches = entries.filter((w) => !needle || `${widgetTitle(w)} ${w.title} ${w.description} ${w.plugin ?? ''}`.toLowerCase().includes(needle))
  const count = (f: Filter) => matches.filter((w) => inFilter(w, f)).length
  const shown = matches.filter((w) => inFilter(w, filter))
  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All widgets' }, ...CATEGORY_ORDER.map((c) => ({ id: c, label: CATEGORY[c] })),
    ...(entries.some((w) => w.plugin) ? [{ id: 'plugins' as const, label: 'From plugins' }] : []),
  ]
  const close = (v: boolean) => { if (!v) { setQ(''); setFilter('all') } onOpenChange(v) }
  const target = sections.find((s) => s.key === section)
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="flex h-[min(44rem,88dvh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl" data-testid="dashboard-catalog">
        <DialogHeader className="space-y-1 border-b px-6 pt-5 pb-4">
          <DialogTitle>Add a widget</DialogTitle>
          <DialogDescription>The widgets of this {org ? 'organization' : 'project and its plugins'}. Each person sees only the widgets their role allows.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Widget categories" className="hidden w-52 shrink-0 flex-col gap-0.5 border-r bg-muted/30 p-3 sm:flex">
            {filters.map((f) => (
              <button key={f.id} type="button" onClick={() => setFilter(f.id)} aria-pressed={filter === f.id} data-testid={`dashboard-catalog-filter-${f.id}`}
                className={cn('flex h-8 items-center justify-between rounded-md px-2.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
                  filter === f.id ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>
                {f.label}<span className="text-xs tabular-nums opacity-70">{count(f.id)}</span>
              </button>
            ))}
          </nav>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
              <div className="relative min-w-48 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search widgets" aria-label="Search widgets" className="pl-8" autoFocus />
              </div>
              {sections.length > 1 && (
                <div className="flex items-center gap-2">
                  <Label htmlFor="catalog-section" className="shrink-0 text-xs font-normal text-muted-foreground">Add to</Label>
                  <Select value={section ?? undefined} onValueChange={onSection}>
                    <SelectTrigger id="catalog-section" size="sm" className="w-44" data-testid="dashboard-catalog-section"><SelectValue placeholder="A section">{target?.name}</SelectValue></SelectTrigger>
                    <SelectContent>{sections.map((s) => <SelectItem key={s.key} value={s.key}>{s.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
            </div>
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4">
              {!shown.length && <p className="py-10 text-center text-sm text-muted-foreground" role="status">{needle ? `No widget matches “${q}”.` : 'No widgets here.'}</p>}
              {CATEGORY_ORDER.map((c) => {
                const list = shown.filter((w) => w.category === c)
                if (!list.length) return null
                return (
                  <section key={c} aria-labelledby={`catalog-${c}`} className="space-y-2.5">
                    <h3 id={`catalog-${c}`} className="text-xs font-medium text-muted-foreground">{CATEGORY[c]}</h3>
                    <ul className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                      {list.map((w) => <li key={w.id}><Option w={w} taken={!w.repeatable && placed.has(w.id)} merged={merged} org={org} onPick={() => { setQ(''); setFilter('all'); onPick(w) }} /></li>)}
                    </ul>
                  </section>
                )
              })}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const inFilter = (w: CatalogWidget, f: Filter) => f === 'all' || (f === 'plugins' ? !!w.plugin : w.category === f)

function Option({ w, taken, merged, org, onPick }: { w: CatalogWidget; taken: boolean; merged: boolean; org: boolean; onPick: () => void }) {
  const who = audienceText(w.roles, org)
  return (
    <button type="button" disabled={taken} onClick={onPick} data-testid={`dashboard-catalog-${w.id}`}
      className="group flex h-full w-full items-start gap-3 rounded-xl border bg-card p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border disabled:hover:bg-card">
      <WidgetIcon icon={widgetIcon(w.id)} className="size-9 group-hover:bg-primary/10 group-hover:text-primary group-disabled:bg-muted group-disabled:text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{widgetTitle(w)}</span>
          {w.plugin && <Badge variant="secondary" className="shrink-0 font-normal">Plugin</Badge>}
          {taken && <Badge variant="outline" className="shrink-0 gap-1 font-normal"><Check className="size-3" aria-hidden />On the dashboard</Badge>}
        </span>
        <span className="line-clamp-2 text-xs text-muted-foreground" title={w.description}>{merged && w.id === 'query' ? SAVED_VIEW_ABOUT : w.description}</span>
        {who && <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><Users className="size-3.5 shrink-0" aria-hidden /><span className="truncate">Seen by {who}</span></span>}
      </span>
    </button>
  )
}
