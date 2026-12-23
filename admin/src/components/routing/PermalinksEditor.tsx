// WS-K: one row per document type. Turning a row on routes the type; the pattern never contains the language prefix
// (the URL strategy adds it). Per-language overrides translate the base (/blog → /clanky).
import { useState } from 'react'
import { Link } from 'react-router'
import { ChevronRight, Lock, Network } from 'lucide-react'
import type { Language, Permalink, RoutableType } from '@/lib/routing'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { andList } from '@/lib/format'
import { cn } from '@/lib/utils'

const INHERIT = '__inherit'
const NONE = '__none'

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^-/, '')
const plural = (s: string) => (/s$/.test(s) ? s : /[^aeiou]y$/.test(s) ? `${s.slice(0, -1)}ies` : `${s}s`)

/** A sensible first pattern: hierarchical types get {path}, posts /blog/{slug}, others /<plural>/{slug}, singletons a fixed URL. */
export function suggestPattern(t: RoutableType): Permalink {
  if (t.singleton) return { pattern: `/${kebab(t.name)}` }
  if (t.parentFields.length && !t.taxonomy) return { pattern: '/{path}', parentField: t.parentFields[0] }
  return { pattern: `/${t.name === 'post' ? 'blog' : plural(kebab(t.name))}/{slug}`, ...(t.taxonomy || t.name === 'post' ? { archive: true } : {}) }
}

/** TES-964: a type the sitemap leaves out for a reason outside this page. */
export interface SitemapNote {
  /** The schema (options.seo.sitemap: false), a stored rule of the SEO settings, or only the sitemaps of some sites. */
  by: 'schema' | 'seo' | 'sites'
  /** The sites with a rule of their own (by: "sites"). */
  sites?: string[]
  /** The rule can become this page's own switch. */
  canMove?: boolean
  /** The SEO settings page with the rule. */
  href?: string
}

export function PermalinksEditor({ types, permalinks, languages, readOnly, issueAt, onChange, sitemapNote, onMoveSitemap }: {
  types: RoutableType[]
  permalinks: Record<string, Permalink>
  languages: Language[]
  readOnly: boolean
  issueAt: (path: string) => string[]
  onChange: (next: Record<string, Permalink>) => void
  sitemapNote?: (type: string) => SitemapNote | null
  onMoveSitemap?: (type: string) => void
}) {
  const set = (name: string, p: Permalink | null) => {
    const next = { ...permalinks }
    if (p) next[name] = p
    else delete next[name]
    onChange(next)
  }
  const sorted = [...types].sort((a, b) => Number(!!permalinks[b.name]) - Number(!!permalinks[a.name]) || Number(a.private) - Number(b.private))
  return (
    <ul className="divide-y overflow-hidden rounded-lg border">
      {sorted.map((t) => <Row key={t.name} type={t} value={permalinks[t.name]} languages={languages} readOnly={readOnly} issueAt={issueAt} onChange={(p) => set(t.name, p)}
        note={sitemapNote?.(t.name) ?? null} onMove={() => onMoveSitemap?.(t.name)} />)}
      {!types.length && <li className="p-4 text-sm text-muted-foreground">No document types yet.</li>}
    </ul>
  )
}

function Row({ type: t, value, languages, readOnly, issueAt, onChange, note, onMove }: {
  type: RoutableType; value?: Permalink; languages: Language[]; readOnly: boolean; issueAt: (p: string) => string[]; onChange: (p: Permalink | null) => void
  note: SitemapNote | null; onMove: () => void
}) {
  const [open, setOpen] = useState(() => !!value && Object.keys(value.localized ?? {}).length > 0)
  const on = !!value
  const base = `i18n.permalinks.${t.name}`
  const errors = issueAt(base)
  const others = languages.filter((l) => l.enabled)
  const overrides = Object.keys(value?.localized ?? {}).length
  const included = value?.sitemap?.include !== false
  const elsewhere = note?.by === 'schema' || note?.by === 'seo' // left out whatever the switch here says
  const setSitemap = (v: boolean) => { const { include: _i, ...rest } = value!.sitemap ?? {}; const next = v ? rest : { ...rest, include: false }; patch({ sitemap: Object.keys(next).length ? next : undefined }) }
  const patch = (x: Partial<Permalink>) => value && onChange(clean({ ...value, ...x }))
  return (
    <li className={cn('px-3 py-3', !on && 'bg-muted/20')}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {t.private
          ? <Tooltip><TooltipTrigger asChild><span className="flex w-8 justify-center"><Lock className="size-4 text-muted-foreground" aria-label="Private type" /></span></TooltipTrigger><TooltipContent>Private types never get URLs</TooltipContent></Tooltip>
          : <Switch checked={on} disabled={readOnly} aria-label={`Give ${t.title} URLs`} onCheckedChange={(v) => onChange(v ? suggestPattern(t) : null)} />}
        <div className="w-36 min-w-0">
          <p className="truncate text-sm font-medium">{t.title}</p>
          <p className="flex items-center gap-1 truncate font-mono text-[11px] text-muted-foreground">{t.name}
            {t.i18n === 'document' && <Badge variant="outline" className="h-4 px-1 font-sans text-[9px]">per document</Badge>}
            {t.taxonomy && <Badge variant="outline" className="h-4 px-1 font-sans text-[9px]">taxonomy</Badge>}
          </p>
        </div>
        {on ? (
          <div className="flex min-w-72 flex-1 items-center gap-2">{/* min-w-72: the pattern gets its own row before it gets cramped */}
            <Input value={value!.pattern} readOnly={readOnly} aria-label={`URL pattern of ${t.title}`} aria-invalid={issueAt(`${base}.pattern`).length > 0 || undefined}
              className="h-8 font-mono text-xs" placeholder="/blog/{slug}" onChange={(e) => patch({ pattern: e.target.value })} />
            <Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)} className="shrink-0 gap-1 text-xs">
              <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />{overrides ? `${overrides} override${overrides === 1 ? '' : 's'}` : 'Options'}
            </Button>
          </div>
        ) : <p className="flex-1 text-xs text-muted-foreground">{t.private ? 'Private: never routed, never in sitemaps.' : 'No URLs. Turn on to route this type.'}</p>}
      </div>
      {on && (!included || note) && (
        <p className="mt-2 ml-11 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid={`permalink-sitemap-note-${t.name}`}>
          <span>{note?.by === 'schema' ? 'Not in the sitemap: left out in the schema (options.seo.sitemap).'
            : note?.by === 'seo' ? 'Not in the sitemap: left out by the SEO settings.'
              : !included ? 'Not in the sitemap.' : `Not in the sitemap of ${andList(note!.sites ?? [])}.`}</span>
          {note?.canMove && !readOnly && <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={onMove} aria-label={`Move the sitemap rule of ${t.title} here`} data-testid={`permalink-sitemap-move-${t.name}`}>Move here</Button>}
          {note?.href && !note.canMove && <Link to={note.href} className="font-medium text-foreground underline underline-offset-2">Open the SEO settings</Link>}
        </p>
      )}
      {on && open && (
        <div className="mt-3 ml-11 space-y-3 rounded-md border bg-muted/20 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {others.map((l) => (
              <label key={l.id} className="flex items-center gap-2 text-xs">
                <span className="w-10 shrink-0 font-mono font-semibold uppercase">{l.id}</span>
                <Input value={value!.localized?.[l.id] ?? ''} readOnly={readOnly} placeholder={value!.pattern} aria-label={`${t.title} pattern in ${l.title}`}
                  aria-invalid={issueAt(`${base}.localized.${l.id}`).length > 0 || undefined} className="h-7 font-mono text-xs"
                  onChange={(e) => patch({ localized: { ...value!.localized, [l.id]: e.target.value } })} />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            {t.slugFields.length > 1 && (
              <label className="flex items-center gap-2">Slug field
                <Select value={value!.slugField ?? 'slug'} onValueChange={(v) => patch({ slugField: v === 'slug' ? undefined : v })} disabled={readOnly}>
                  <SelectTrigger size="sm" className="h-7 w-32 font-mono text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{t.slugFields.map((f) => <SelectItem key={f.name} value={f.name} className="font-mono text-xs">{f.name}{f.localized ? ' (per language)' : ''}</SelectItem>)}</SelectContent>
                </Select>
              </label>
            )}
            {t.parentFields.length > 0 && (
              <label className="flex items-center gap-2"><Network className="size-3.5 text-muted-foreground" />Parent
                <Select value={value!.parentField ?? NONE} onValueChange={(v) => patch({ parentField: v === NONE ? undefined : v, ...(v !== NONE && !value!.pattern.includes('{path}') ? { pattern: value!.pattern.replace('{slug}', '{path}') } : {}) })} disabled={readOnly}>
                  <SelectTrigger size="sm" className="h-7 w-32 font-mono text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value={NONE}>None (flat)</SelectItem>{t.parentFields.map((f) => <SelectItem key={f} value={f} className="font-mono text-xs">{f}</SelectItem>)}</SelectContent>
                </Select>
              </label>
            )}
            {/\{(yyyy|mm|dd)\}/.test([value!.pattern, ...Object.values(value!.localized ?? {})].join()) && ( // TES-248
              <label className="flex items-center gap-2">Date from
                <Select value={value!.dateField ?? INHERIT} onValueChange={(v) => patch({ dateField: v === INHERIT ? undefined : v })} disabled={readOnly}>
                  <SelectTrigger size="sm" className="h-7 w-36 font-mono text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={INHERIT} className="text-xs">{t.dateFields?.includes('publishedAt') ? 'publishedAt' : 'Created date'}</SelectItem>
                    {(t.dateFields ?? []).filter((f) => f !== 'publishedAt').map((f) => <SelectItem key={f} value={f} className="font-mono text-xs">{f}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
            )}
            {/\{category\}/.test([value!.pattern, ...Object.values(value!.localized ?? {})].join()) && (t.categoryFields?.length ?? 0) > 1 && ( // 0.44 (TES-424)
              <label className="flex items-center gap-2">Category from
                <Select value={value!.categoryField ?? t.categoryFields![0]} onValueChange={(v) => patch({ categoryField: v === t.categoryFields![0] ? undefined : v })} disabled={readOnly}>
                  <SelectTrigger size="sm" className="h-7 w-36 font-mono text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{t.categoryFields!.map((f) => <SelectItem key={f} value={f} className="font-mono text-xs">{f}</SelectItem>)}</SelectContent>
                </Select>
              </label>
            )}
            <label className="flex items-center gap-2">Untranslated
              <Select value={value!.untranslated ?? INHERIT} onValueChange={(v) => patch({ untranslated: v === INHERIT ? undefined : v as Permalink['untranslated'] })} disabled={readOnly}>
                <SelectTrigger size="sm" className="h-7 w-36 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={INHERIT}>Like the site</SelectItem><SelectItem value="hide">Hide (404)</SelectItem><SelectItem value="fallback">Fall back</SelectItem></SelectContent>
              </Select>
            </label>
            {!t.singleton && (
              <label className="flex items-center gap-2"><Switch checked={!!value!.archive} disabled={readOnly} onCheckedChange={(v) => patch({ archive: v || undefined })} aria-label="Archive page" />
                Archive at <code className="font-mono">{value!.pattern.split('/{')[0] || '/'}</code></label>
            )}
            <label className="flex items-center gap-2"><Switch checked={included && !elsewhere} disabled={readOnly || elsewhere} onCheckedChange={setSitemap} aria-label={`List ${t.title} in the sitemap`} data-testid={`permalink-sitemap-${t.name}`} />In the sitemap</label>
          </div>
          {/\{(yyyy|mm|dd)\}/.test(value!.pattern) && <p className="text-[11px] text-muted-foreground"><code className="font-mono">{'{yyyy}'}</code>, <code className="font-mono">{'{mm}'}</code> and <code className="font-mono">{'{dd}'}</code> come from the date field (UTC); changing the date moves the URL, and the old one redirects.</p>}
          {value!.pattern.includes('{category}') && <p className="text-[11px] text-muted-foreground"><code className="font-mono">{'{category}'}</code> is the slug of the primary item of <code className="font-mono">{value!.categoryField ?? t.categoryFields?.[0] ?? 'an array with options.primary'}</code> (with its parents for nested categories). Changing the primary moves the URL, and the old one redirects.</p>}
          {value!.pattern.includes('{path}') && <p className="text-[11px] text-muted-foreground"><code className="font-mono">{'{path}'}</code> is the parent chain of slugs (max 8 levels), so a page nested under “About” gets <code className="font-mono">/about/team</code>.</p>}
        </div>
      )}
      {errors.length > 0 && <p className="mt-2 ml-11 text-xs text-destructive" role="alert">{errors.join(' · ')}</p>}
    </li>
  )
}

/** Drop empty overrides so the stored settings stay minimal. */
function clean(p: Permalink): Permalink {
  const localized = Object.fromEntries(Object.entries(p.localized ?? {}).filter(([, v]) => v && v.trim()))
  const out: Permalink = { ...p, localized }
  if (!Object.keys(localized).length) delete out.localized
  for (const k of ['slugField', 'parentField', 'untranslated', 'archive', 'sitemap', 'dateField'] as const) if (out[k] === undefined) delete out[k]
  return out
}
