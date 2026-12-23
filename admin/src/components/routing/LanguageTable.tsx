// WS-K: the languages table (drag to reorder, default radio, enabled switch, native name, tag, prefix, flag),
// the "Add language" picker (Intl.DisplayNames, no data file) and the type-the-id confirmation for removing a language
// that still has content.
import { useState } from 'react'
import { Check, Plus, Trash2 } from 'lucide-react'
import { LANGUAGE_ID_RE, completeLanguage, defaultPrefix, dirOfTag, flagEmoji, flagOf, isValidTag, languageCatalog, type Language } from '@/lib/routing'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DragHandle, SortableList } from '@/screens/schema/sortable'
import { cn } from '@/lib/utils'

// TES-730: a table from 42rem of its own width; narrower, each language is two rows (the name with
// On and Remove, then the tag and the prefix), so nothing scrolls sideways on a phone.
const WIDE = '@2xl:grid-cols-[24px_28px_minmax(9rem,1.4fr)_minmax(6rem,1fr)_minmax(5rem,0.8fr)_44px_32px]'
const COLS = `grid grid-cols-[24px_28px_minmax(0,1fr)_minmax(0,1fr)_auto_32px] items-center gap-2 ${WIDE}`
/** A cell's place in the narrow layout; the table places its cells in order. */
const at = (col: number, row: number) => `${['', '', '', 'col-start-3', 'col-start-4', 'col-start-5', 'col-start-6'][col]} ${row === 2 ? 'row-start-2' : 'row-start-1'} @2xl:col-start-auto @2xl:row-start-auto`
const DIR_LABEL = { ltr: 'left to right', rtl: 'right to left' } as const
const cellLabel = 'text-[11px] text-muted-foreground @2xl:hidden'

export function LanguageTable({ languages, defaultLanguage, readOnly, usage, issueAt, onChange, onDefault }: {
  languages: Language[]
  defaultLanguage: string
  readOnly: boolean
  /** Documents with content per language (coverage report), for the remove confirmation. */
  usage: Record<string, number>
  issueAt: (path: string) => string[]
  onChange: (next: Language[]) => void
  onDefault: (id: string) => void
}) {
  const [removing, setRemoving] = useState<Language | null>(null)
  const set = (i: number, patch: Partial<Language>) => onChange(languages.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const remove = (l: Language) => { if ((usage[l.id] ?? 0) > 0) setRemoving(l); else onChange(languages.filter((x) => x.id !== l.id)) }
  return (
    <div className="@container space-y-3">
      <div className="relative overflow-hidden rounded-lg border">{/* relative: clips the switches' hidden inputs (WS-D 0.12) */}
        <div>
          <div className={cn('hidden items-center gap-2 @2xl:grid', WIDE, 'border-b bg-muted/40 px-2 py-1.5 text-[11px] font-medium text-muted-foreground')} role="row">
            <span /><span title="Default language">Def.</span><span>Language</span><span>Tag (hreflang)</span><span>URL prefix</span><span>On</span><span />
          </div>
          <RadioGroup value={defaultLanguage} onValueChange={onDefault} disabled={readOnly} aria-label="Default language" className="gap-0">
            <SortableList items={languages} onReorder={onChange} disabled={readOnly} idPrefix="lang" className="divide-y">
              {(l, i, handle) => {
                const base = `i18n.languages[${i}]`
                const errors = [...issueAt(`${base}.id`), ...issueAt(`${base}.tag`), ...issueAt(`${base}.prefix`), ...issueAt(`${base}.nativeName`), ...issueAt(`${base}.flag`)]
                const isDefault = l.id === defaultLanguage
                // TES-964: the direction comes from the tag; a stored one that differs keeps working and says so.
                const dir = l.dir ?? dirOfTag(l.tag)
                const byHand = dir !== dirOfTag(l.tag)
                return (
                  <div className={cn('bg-background px-2 py-1.5', !l.enabled && 'bg-muted/20')}>
                    <div className={COLS}>
                      <DragHandle handle={handle} disabled={readOnly} label={`Reorder ${l.title}`} />
                      <RadioGroupItem value={l.id} aria-label={`Make ${l.title} the default language`} disabled={!l.enabled} />
                      <div className="col-span-2 flex min-w-0 items-center gap-2 @2xl:col-span-1">
                        <Tooltip><TooltipTrigger asChild>
                          <button type="button" disabled={readOnly} className="w-6 shrink-0 text-center text-base leading-none" aria-label={`Flag of ${l.title}: ${l.flag ?? 'none'}`}
                            onClick={() => set(i, { flag: l.flag ? undefined : flagOf(l.tag) })}>{flagEmoji(l.flag) || <span className="text-xs text-muted-foreground">—</span>}</button>
                        </TooltipTrigger><TooltipContent>{l.flag ? `Flag ${l.flag.toUpperCase()} · click to remove` : 'Add a flag from the tag'}</TooltipContent></Tooltip>
                        <div className="min-w-0 flex-1">
                          <Input value={l.nativeName} readOnly={readOnly} aria-label={`Native name of ${l.title}`} className="h-7 px-2 text-sm" onChange={(e) => set(i, { nativeName: e.target.value })} />
                          <span className="mt-0.5 flex items-center gap-1.5 px-0.5 text-[11px] text-muted-foreground">
                            {l.title}<code className="font-mono">{l.id}</code>{isDefault && <Badge variant="secondary" className="h-4 px-1 text-[9px]">default</Badge>}
                            {!byHand && dir === 'rtl' && <span>· right to left</span>}
                          </span>
                        </div>
                      </div>
                      <Input value={l.tag} readOnly={readOnly} aria-label={`BCP-47 tag of ${l.title}`} aria-invalid={!isValidTag(l.tag) || undefined} className={cn('h-7 px-2 font-mono text-xs', at(3, 2))}
                        onChange={(e) => set(i, { tag: e.target.value.trim() })} />
                      <div className={cn('relative', at(4, 2))}>
                        <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 font-mono text-xs text-muted-foreground">/</span>
                        <Input value={l.prefix ?? ''} placeholder={defaultPrefix(l.id)} readOnly={readOnly} aria-label={`URL prefix of ${l.title}`} className="h-7 pr-1 pl-4 font-mono text-xs"
                          onChange={(e) => set(i, { prefix: e.target.value.trim().toLowerCase() || undefined })} />
                      </div>
                      <Tooltip><TooltipTrigger asChild><span className={cn('flex items-center justify-end gap-1.5 @2xl:justify-start', at(5, 1))}>
                        <span className={cellLabel} aria-hidden>On</span>
                        <Switch checked={l.enabled} disabled={readOnly || isDefault} aria-label={`${l.title} is enabled`} onCheckedChange={(v) => set(i, { enabled: v })} />
                      </span></TooltipTrigger><TooltipContent className="max-w-60">{isDefault ? 'The default language is always on' : l.enabled ? 'Routed, in sitemaps and switchers' : 'Off: still editable and previewable, never routed'}</TooltipContent></Tooltip>
                      <Button type="button" variant="ghost" size="icon-sm" className={at(6, 1)} aria-label={`Remove ${l.title}`} disabled={readOnly || isDefault || languages.length === 1} onClick={() => remove(l)}><Trash2 /></Button>
                    </div>
                    {byHand && (
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 pl-14 text-xs text-muted-foreground" data-testid={`lang-dir-${l.id}`}>
                        Text direction set by hand: {DIR_LABEL[dir]}. The tag says {DIR_LABEL[dirOfTag(l.tag)]}.
                        {!readOnly && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => set(i, { dir: undefined })}>Use the tag's</Button>}
                      </p>
                    )}
                    {errors.length > 0 && <p className="mt-1 pl-14 text-xs text-destructive">{errors.join(' · ')}</p>}
                  </div>
                )
              }}
            </SortableList>
          </RadioGroup>
        </div>
      </div>
      {!readOnly && <AddLanguage existing={languages} onAdd={(l) => onChange([...languages, l])} />}
      <RemoveDialog language={removing} documents={removing ? usage[removing.id] ?? 0 : 0} onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) onChange(languages.filter((x) => x.id !== removing.id)); setRemoving(null) }} />
    </div>
  )
}

function AddLanguage({ existing, onAdd }: { existing: Language[]; onAdd: (l: Language) => void }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const taken = new Set(existing.map((l) => l.id))
  const options = languageCatalog().filter((c) => !taken.has(c.id))
  const custom = search.trim().replace(/-/g, '_')
  const add = (id: string) => {
    const l = completeLanguage({ id })
    onAdd({ ...l, flag: flagOf(l.tag) })
    setOpen(false); setSearch('')
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button type="button" variant="outline" size="sm"><Plus />Add language</Button></PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <Command>
          <CommandInput placeholder="Search languages or type an id (pt_BR)…" value={search} onValueChange={setSearch} />
          <CommandList className="max-h-72">
            <CommandEmpty>{LANGUAGE_ID_RE.test(custom) && !taken.has(custom) ? <button type="button" className="w-full px-3 text-left text-sm" onClick={() => add(custom)}>Add <code className="font-mono">{custom}</code></button> : 'No language found.'}</CommandEmpty>
            <CommandGroup>
              {options.map((c) => (
                <CommandItem key={c.id} value={`${c.title} ${c.nativeName} ${c.id} ${c.tag}`} onSelect={() => add(c.id)}>
                  <span className="w-5 text-center">{flagEmoji(flagOf(c.tag))}</span>
                  <span className="min-w-0 flex-1 truncate">{c.nativeName}<span className="ml-1.5 text-muted-foreground">{c.title}</span></span>
                  <code className="font-mono text-[11px] text-muted-foreground">{c.id}</code>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function RemoveDialog({ language, documents, onCancel, onConfirm }: { language: Language | null; documents: number; onCancel: () => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState('')
  const ok = !!language && typed.trim() === language.id
  return (
    <Dialog open={!!language} onOpenChange={(o) => { if (!o) { setTyped(''); onCancel() } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {language?.title}?</DialogTitle>
          <DialogDescription>
            <strong className="text-foreground">{documents} document{documents === 1 ? '' : 's'}</strong> have content in {language?.title}. Their values are kept but reported as
            unknown, and every {language?.title} URL stops resolving. To hide the language without losing anything, turn it off instead.
          </DialogDescription>
        </DialogHeader>
        <form id="remove-language" onSubmit={(e) => { e.preventDefault(); if (ok) { setTyped(''); onConfirm() } }} className="space-y-2">
          <label htmlFor="remove-language-id" className="text-sm">Type <code className="rounded bg-muted px-1 font-mono">{language?.id}</code> to confirm</label>
          <Input id="remove-language-id" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} className="font-mono" />
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => { setTyped(''); onCancel() }}>Cancel</Button>
          <Button type="submit" form="remove-language" variant="destructive" disabled={!ok}><Check />Remove language</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
