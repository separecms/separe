// TES-892: the one gallery of templates: pages and databases, dashboards, agents and automations (the organization's own
// ones too) start from the same dialog. A wide dialog that fits the window (1280 × 720 too): its header and footer stay
// and the cards scroll between them. A card says what the template is for and has its actions; `detail` replaces the
// cards with one template (its form or preview) and a way back. The callers keep their template formats: they map them to
// cards and fill the detail with TemplateDetail and TemplateParams.
import { useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, LayoutTemplate } from 'lucide-react'
import { useDebounced } from '@/lib/hooks'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { SearchField } from '@/components/app/SearchField'
import { cn } from '@/lib/utils'

/** The part of the dialog between its header and footer that scrolls. */
const SCROLL = '-mx-6 min-h-0 flex-1 overflow-y-auto px-6'
/** From this many cards the gallery has a search field. */
const SEARCH_FROM = 10

export interface TemplateCard {
  id: string; title: string; description?: string | null
  /** A lucide icon, or a page's emoji. */
  icon?: ReactNode
  /** The one to start with. */
  suggested?: boolean
  /** Small badges and facts, under the text. */
  facts?: ReactNode
  /** What it does, in order. */
  steps?: string[]
  /** A picture of it (the dashboard's miniature). */
  preview?: ReactNode
  actions: ReactNode
  testId?: string
}
export interface TemplateGroup { title?: string; cards: TemplateCard[] }

export function TemplateGallery({ open, onOpenChange, title, description, testId, query, groups, columns = 3, empty, footer, detail }: {
  open: boolean; onOpenChange: (open: boolean) => void
  title: string; description: ReactNode; testId: string
  /** The list's request: its error is shown with Retry, and skeletons until `groups` is there. */
  query: { error: unknown; refetch: () => unknown }
  groups: TemplateGroup[] | undefined
  columns?: 2 | 3
  /** Shown when there is no template at all. */
  empty?: ReactNode
  /** Under the cards. */
  footer?: ReactNode
  /** One template instead of the cards: its title and text in the header, and a TemplateDetail. */
  detail?: { title: ReactNode; description?: ReactNode; content: ReactNode } | null
}) {
  const [search, setSearch] = useState('')
  const q = useDebounced(search, 150).trim().toLowerCase()
  const all = (groups ?? []).reduce((n, g) => n + g.cards.length, 0)
  const shown = (groups ?? []).map((g) => ({ ...g, cards: q ? g.cards.filter((c) => `${c.title} ${c.description ?? ''}`.toLowerCase().includes(q)) : g.cards })).filter((g) => g.cards.length)
  const grid = cn('grid gap-3 sm:grid-cols-2', columns === 3 && 'lg:grid-cols-3')
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setSearch(''); onOpenChange(o) }}>
      <DialogContent className="flex max-h-[min(88dvh,56rem)] flex-col gap-4 sm:max-w-5xl" data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{detail?.title ?? title}</DialogTitle>
          <DialogDescription>{detail ? detail.description : description}</DialogDescription>
        </DialogHeader>
        {!open ? null : detail ? detail.content : (
          <>
            {all >= SEARCH_FROM && <SearchField value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a template…" aria-label="Find a template" inputClassName="h-8" />}
            <div className={cn(SCROLL, 'space-y-5 pb-1')} data-testid="template-cards">
              {query.error ? <ErrorState size="compact" error={query.error} onRetry={() => { void query.refetch() }} />
                : !groups ? <div className={grid} aria-busy="true" aria-label="Loading the templates">{Array.from({ length: columns * 2 }, (_, i) => <Skeleton key={i} className="h-44" />)}</div>
                : !all ? empty ?? <EmptyState size="compact" icon={LayoutTemplate} title="No templates" />
                : !shown.length ? <p className="py-3 text-sm text-muted-foreground">Nothing matches “{search.trim()}”.</p>
                : shown.map((g, i) => (
                  <section key={g.title ?? i} className="space-y-2" aria-label={g.title ?? 'Templates'}>
                    {g.title && <h3 className="text-xs font-medium text-muted-foreground">{g.title}</h3>}
                    <ul className={grid}>{g.cards.map((c) => <Card key={c.id} c={c} />)}</ul>
                  </section>
                ))}
            </div>
            {footer && <DialogFooter className="items-center sm:justify-start">{footer}</DialogFooter>}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Card({ c }: { c: TemplateCard }) {
  return (
    <li className={cn('flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3', c.suggested && 'border-primary/50')} data-testid={c.testId ?? 'template'} data-template={c.id}>
      <div className="flex items-start gap-2.5">
        {c.icon && <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground [&>svg]:size-4" aria-hidden>{c.icon}</span>}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{c.title}</h4>
            {c.suggested && <Badge data-testid="template-suggested">Suggested</Badge>}
          </div>
          {c.description && <p className="mt-0.5 text-xs text-muted-foreground">{c.description}</p>}
        </div>
      </div>
      {c.preview}
      {c.steps && <ol className="list-decimal space-y-0.5 pl-5 text-xs text-muted-foreground">{c.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
      {c.facts && <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{c.facts}</div>}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">{c.actions}</div>
    </li>
  )
}

/** A small badge of a card (a role, "Saved", "Default"). */
export const TemplateFact = ({ children, ...props }: ComponentProps<typeof Badge>) => <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal" {...props}>{children}</Badge>

/** One template of the gallery: its content scrolls, the footer has the way back and the actions. A form when `onSubmit` is given. */
export function TemplateDetail({ id, onBack, onSubmit, actions, testId, children }: { id: string; onBack: () => void; onSubmit?: () => void; actions: ReactNode; testId?: string; children: ReactNode }) {
  const body = <>
    <div className={cn(SCROLL, 'space-y-4 pb-1')}>{children}</div>
    <DialogFooter>
      <Button type="button" variant="outline" className="sm:mr-auto" onClick={onBack} data-testid="template-back"><ArrowLeft />All templates</Button>
      {actions}
    </DialogFooter>
  </>
  const props = { className: 'flex min-h-0 flex-1 flex-col gap-4', 'data-testid': testId, 'data-template': id }
  return onSubmit ? <form {...props} onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit() }}>{body}</form> : <div {...props}>{body}</div>
}

/** A setting of a template, as the server describes it. */
export interface TemplateParamDef { name: string; title: string; description?: string; kind: string; value: unknown; options?: { value: string; label: string }[] }
const LISTS = new Set(['emails', 'locales'])
const MONO = new Set(['secret', 'duration', 'locales'])

/** The settings of a template: a select where the server gives options, else text (lists as comma-separated text). */
export function TemplateParams({ uid, params, values, issues, onChange }: {
  uid: string; params: TemplateParamDef[]; values: Record<string, unknown>; issues: { param: string; message: string }[]; onChange: (name: string, value: unknown) => void
}) {
  return params.map((p) => {
    const id = `${uid}-${p.name}`
    const issue = issues.find((i) => i.param === p.name)?.message
    const help = issue ?? p.description
    const v = p.name in values ? values[p.name] : p.value
    const list = LISTS.has(p.kind)
    const aria = { 'aria-invalid': !!issue || undefined, 'aria-describedby': help ? `${id}-help` : undefined }
    return (
      <div key={p.name} className="space-y-1.5" data-param={p.name}>
        <Label htmlFor={id}>{p.title}</Label>
        {p.options && !list ? (
          p.options.length ? (
            <Select value={typeof v === 'string' ? v : ''} onValueChange={(x) => onChange(p.name, x)}>
              <SelectTrigger id={id} className="w-full" {...aria}><SelectValue placeholder="Pick one" /></SelectTrigger>
              <SelectContent>{p.options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
            </Select>
          ) : <p id={id} className="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">Nothing to pick in this project yet.</p>
        ) : list ? <ListInput id={id} value={Array.isArray(v) ? v.map(String) : []} onChange={(x) => onChange(p.name, x)} placeholder={p.options?.map((o) => o.value).join(', ')} mono={MONO.has(p.kind)} aria={aria} />
          : <Input id={id} value={v === null || v === undefined ? '' : String(v)} onChange={(e) => onChange(p.name, e.target.value)} autoComplete="off" spellCheck={false} className={cn(MONO.has(p.kind) && 'font-mono')} {...aria} />}
        {help && <p id={`${id}-help`} className={cn('text-xs', issue ? 'text-destructive' : 'text-muted-foreground')}>{help}</p>}
      </div>
    )
  })
}

/** Comma-separated text for a list; the text stays as typed, so a comma or a space can be written. */
function ListInput({ id, value, onChange, placeholder, mono, aria }: { id: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; mono: boolean; aria: Record<string, unknown> }) {
  const [text, setText] = useState(value.join(', '))
  return <Input id={id} value={text} onChange={(e) => { setText(e.target.value); onChange(e.target.value.split(/[,\s]+/).filter(Boolean)) }} autoComplete="off" spellCheck={false} className={cn(mono && 'font-mono')} placeholder={placeholder} {...aria} />
}

/** Params to send: empty values left out, so the server picks the project's default. */
export const cleanParams = (values: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)))
