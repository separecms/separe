// TES-960: one website of the project (`settings.sites`) in the list of Settings › Websites. Closed it says which website
// it is, in one line; open it has the fields. The API calls it a site, the Studio a website.
import { useId, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, Trash2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { Site } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

const ALL = '__all'
/** The form edits a website's languages flat; they are stored in `site.i18n` (`languages`, `defaultLanguage`). */
export type SiteDraft = Site & { _new?: boolean; locales?: string[]; defaultLocale?: string }

function Field({ label, htmlFor, hint, children, className }: { label: string; htmlFor?: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0 space-y-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function WebsiteCard({ site: s, error, first, last, readOnly, defaultOpen, onChange, onMove, onRemove }: {
  site: SiteDraft; error?: string; first: boolean; last: boolean; readOnly: boolean; defaultOpen: boolean
  onChange: (patch: Partial<SiteDraft>) => void; onMove: (by: 1 | -1) => void; onRemove: () => void
}) {
  const p = useProject()
  const id = useId()
  const [wanted, setWanted] = useState(defaultOpen)
  const open = wanted || !!error // a problem is never hidden in a closed card
  const name = s.name.trim() || (s._new ? 'New website' : s.id)
  const served = p.locales.filter((l) => !s.locales?.length || s.locales.includes(l.id))
  const toggle = (locale: string) => {
    const current = served.map((l) => l.id)
    const next = p.locales.map((l) => l.id).filter((x) => (x === locale ? !current.includes(x) : current.includes(x)))
    if (!next.length) return
    onChange({ locales: next.length === p.locales.length ? undefined : next, defaultLocale: s.defaultLocale && !next.includes(s.defaultLocale) ? undefined : s.defaultLocale })
  }
  return (
    <li>
      <Collapsible open={open} onOpenChange={setWanted} className={cn('rounded-xl border', error && 'border-destructive/50')} data-testid={`website-${s.id}`}>
        <div className="flex items-center gap-1 pr-2">
          <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-4 py-3 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50">
            <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{name}</span>
              <span className="block truncate text-xs text-muted-foreground">{s.url.replace(/^https?:\/\/$/, '') || 'No address yet'}</span>
            </span>
            {p.locales.length > 1 && <span className="shrink-0 text-xs text-muted-foreground max-sm:hidden">{served.map((l) => l.title).join(', ')}</span>}
          </CollapsibleTrigger>
          {!readOnly && <>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${name} up`} title="Move up" disabled={first} onClick={() => onMove(-1)}><ArrowUp /></Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${name} down`} title="Move down" disabled={last} onClick={() => onMove(1)}><ArrowDown /></Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${name}`} title="Remove" onClick={onRemove}><Trash2 /></Button>
          </>}
        </div>
        <CollapsibleContent>
          <fieldset disabled={readOnly} className="grid gap-5 border-t p-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
            {error && <p role="alert" className="text-sm text-destructive sm:col-span-2">{error}</p>}
            <Field label="Name" htmlFor={`${id}-name`}>
              <Input id={`${id}-name`} value={s.name} onChange={(e) => onChange({ name: e.target.value })} placeholder="Main website" />
            </Field>
            <Field label="Website ID" htmlFor={`${id}-id`}>
              <Input id={`${id}-id`} value={s.id} onChange={(e) => onChange({ id: e.target.value.toLowerCase() })} readOnly={!s._new} className={cn('font-mono text-xs', !s._new && 'bg-muted/40')} title={s._new ? undefined : 'Documents store it (_sites), so it cannot change'} />
            </Field>
            <Field label="Address" htmlFor={`${id}-url`} className="sm:col-span-2">
              <Input id={`${id}-url`} value={s.url} onChange={(e) => onChange({ url: e.target.value })} placeholder="https://www.example.com" className="font-mono text-xs" />
            </Field>
            <Field label="Preview URL" htmlFor={`${id}-preview`} className="sm:col-span-2"
              hint={<>The website's draft-mode route. Separe fills in <code>{'{path}'}</code>, <code>{'{slug}'}</code>, <code>{'{lang}'}</code>, <code>{'{site}'}</code>, <code>{'{id}'}</code> and <code>{'{type}'}</code>.</>}>
              <Input id={`${id}-preview`} value={s.previewUrl ?? ''} onChange={(e) => onChange({ previewUrl: e.target.value })} placeholder="https://www.example.com/api/draft-mode/enable?redirect={path}" className="font-mono text-xs" />
            </Field>
            {p.locales.length > 1 && <>
              <div className="min-w-0 space-y-1.5">
                <p id={`${id}-languages`} className="text-sm leading-none font-medium">Languages</p>
                <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby={`${id}-languages`}>
                  {p.locales.map((l) => {
                    const on = served.includes(l)
                    return (
                      <button key={l.id} type="button" onClick={() => toggle(l.id)} aria-pressed={on} disabled={readOnly}
                        className={cn('inline-flex h-9 items-center rounded-md border px-3 text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                          on ? 'border-primary/40 bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-accent')}>
                        {l.title}
                      </button>
                    )
                  })}
                </div>
              </div>
              <Field label="Default language" htmlFor={`${id}-default`}>
                <Select value={s.defaultLocale ?? ALL} onValueChange={(v) => onChange({ defaultLocale: v === ALL ? undefined : v })} disabled={readOnly}>
                  <SelectTrigger id={`${id}-default`} className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>Project default ({p.defaultLocale})</SelectItem>
                    {served.map((l) => <SelectItem key={l.id} value={l.id}>{l.title} ({l.id})</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            </>}
          </fieldset>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}
