// 0.54 (TES-443): read-only property values, as the page editor's compact inputs show them: select pills, reference
// chips, tag chips, a checkbox, an image thumbnail, a formatted date. Works inside a document editor and outside one
// (database cells, workstream P): it reads the project, not the form.
import { Check, ImageIcon, UserRound } from 'lucide-react'
import { useProject } from '@/lib/project'
import { kindOf, localeMap } from '@/lib/schema'
import { display } from '@/lib/preview'
import { RefImage } from '@/components/media/RefImage'
import type { ExtraProperty, FieldDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/urls'
import { summarize } from '../registry'
import { choicesOf, isEmptyValue, propertyKind } from './model'
import { Chip, OptionPill } from './compact'
import { ComputedValue } from './computed'
export { Chip, OptionPill }
import { RefChip, refTargets, useRefDocs } from './refs'
import { authorRefs, bylineLine } from '@/lib/byline'
import { useProjectMembers } from '@/lib/queries'
import { DATE_LOCALE } from '@/lib/time'
export { RefChip, refTargets, useRefDocs }

const Empty = ({ label = 'Empty' }: { label?: string }) => <span className="text-muted-foreground/70">{label}</span>

/**
 * A property's value, read-only (database cells and the compact inputs' resting state). Localized fields show the
 * `locale` value. `empty` is what shows for no value.
 */
export function PropertyValue({ field, value, locale, empty = 'Empty', className }: { field: FieldDef; value: unknown; locale?: string; empty?: string; className?: string }) {
  const p = useProject()
  const loc = locale ?? p.defaultLocale
  const v = field.localized && value && typeof value === 'object' && !Array.isArray(value) ? localeMap(value, p.defaultLocale)[loc] : value
  const kind = shownKind(field, propertyKind(field, kindOf(field, p.schema)))
  if (kind === 'computed') return <ComputedValue field={field} value={v} empty={empty} className={className} /> // TES-482 (N2)
  if (kind === 'boolean') return <BooleanValue value={v === true} className={className} />
  if (isEmptyValue(v)) return <span className={className}><Empty label={empty} /></span>
  return <span className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}><Filled field={field} kind={kind} value={v} locale={loc} /></span>
}

/**
 * TES-742: how a value shows. Terms of a taxonomy are edited with the tree picker (kind `other`), but they show like
 * any reference: the documents' titles, not "2 items" or the reference itself.
 */
function shownKind(field: FieldDef, kind: ReturnType<typeof propertyKind>): ReturnType<typeof propertyKind> {
  if (kind !== 'other') return kind
  if (field.type === 'reference') return 'reference'
  if (field.type === 'array' && field.of?.length && field.of.every((m) => m.type === 'reference')) return 'references'
  return kind
}

function BooleanValue({ value, className }: { value: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex size-4 items-center justify-center rounded-[4px] border', value ? 'border-primary bg-primary text-primary-foreground' : 'border-input', className)} role="img" aria-label={value ? 'Yes' : 'No'}>
      {value && <Check className="size-3" strokeWidth={3} />}
    </span>
  )
}

function Filled({ field, kind, value, locale }: { field: FieldDef; kind: ReturnType<typeof propertyKind>; value: any; locale: string }) {
  const p = useProject()
  switch (kind) {
    case 'select': {
      const c = choicesOf(field).find((x) => x.value === value)
      return <OptionPill value={value} title={c?.title} />
    }
    case 'multiSelect': {
      const cs = choicesOf(field)
      return <>{(value as unknown[]).map((x, i) => <OptionPill key={`${String(x)}-${i}`} value={x} title={cs.find((c) => c.value === x)?.title} />)}</>
    }
    case 'tags': return <>{(value as unknown[]).map((x, i) => <Chip key={`${String(x)}-${i}`}>{String(x)}</Chip>)}</>
    case 'reference': case 'references': return <RefChips field={field} value={value} locale={locale} />
    // TES-482: a computed inverse relation arrives as [{ _id, title }] (view rows); the documents are of the source type.
    case 'inverse': return <>{(Array.isArray(value) ? value : []).filter((r) => r && typeof r._id === 'string').map((r) => { const rid = r._id.replace(/^drafts\./, ''); return <RefChip key={rid} id={rid} doc={{ type: r._type ?? field.from?.type ?? '', title: display(r.title, locale) || 'Untitled' }} /> })}</>
    case 'user': return <>{(Array.isArray(value) ? value : [value]).filter((r) => r?.id).map((r, i) => <Person key={`${r.id}-${i}`} id={String(r.id)} />)}</> // the member's name, not "User"
    case 'url': return <a href={safeHref(String(value))} target="_blank" rel="noreferrer" className="truncate text-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-foreground" onClick={(e) => e.stopPropagation()}>{String(value).replace(/^https?:\/\//, '')}</a>
    case 'image': {
      // TES-452: a private document's image loads through a signed URL.
      const icon = <ImageIcon className="size-4 text-muted-foreground" aria-label="Image" />
      return <RefImage pid={p.pid} ds={p.ds} assetRef={value?.asset?._ref} params="w=64&h=64&fit=crop&auto=format" alt={value?.alt ?? ''} className="h-7 w-10 rounded object-cover" data-testid="property-thumb" fallback={icon} />
    }
    case 'slug': return <span className="truncate font-mono text-[13px]">/{value?.current}</span>
    default:
      if (field.type === 'byline') return <BylineNames field={field} value={value} locale={locale} /> // TES-569
      return <span className="min-w-0 truncate">{summarize(field, value, locale) || display(value, locale)}</span>
  }
}

/** TES-569: a byline in a list: "Ada Lovelace and 2 others" (its authors; the other credits are in the document). */
function BylineNames({ field, value, locale }: { field: FieldDef; value: unknown; locale: string }) {
  const p = useProject()
  const ids = authorRefs(value)
  const { docs, loading } = useRefDocs(ids, refTargets(field, p.schema), locale)
  if (!ids.length) return <Empty />
  return <span className="min-w-0 truncate" data-testid="byline-names">{loading ? '…' : bylineLine(ids.map((id) => docs.get(id)?.title ?? 'Missing person'))}</span>
}

function RefChips({ field, value, locale }: { field: FieldDef; value: any; locale: string }) {
  const p = useProject()
  const ids: string[] = Array.isArray(value) ? value.map((r) => r?._ref).filter(Boolean) : value?._ref ? [value._ref] : []
  const { docs, loading } = useRefDocs(ids, refTargets(field, p.schema), locale)
  return <>{ids.map((id, i) => <RefChip key={`${id}-${i}`} id={id} doc={docs.get(id)} loading={loading} />)}</>
}

/** TES-482: a relation page property's documents (weak references; `to` narrows the titles' types, empty: any). */
function RelationChips({ value, to }: { value: unknown; to?: string[] }) {
  const p = useProject()
  const ids: string[] = (Array.isArray(value) ? value : []).map((r) => (r && typeof r === 'object' ? (r as { _ref?: unknown })._ref : r)).filter((x): x is string => typeof x === 'string' && !!x)
  const types = p.schema.types.filter((t) => t.type === 'document' && (!to?.length || to.includes(t.name)))
  const { docs, loading } = useRefDocs(ids, types, p.defaultLocale)
  return <>{ids.map((id, i) => <RefChip key={`${id}-${i}`} id={id} doc={docs.get(id)} loading={loading} />)}</>
}

/** A per-document property's value, read-only. */
export function ExtraValue({ prop, empty = 'Empty', className }: { prop: ExtraProperty; empty?: string; className?: string }) {
  const v = prop.value
  if (prop.kind === 'checkbox') return <BooleanValue value={v === true} className={className} />
  if (isEmptyValue(v)) return <span className={className}><Empty label={empty} /></span>
  return (
    <span className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}>
      {prop.kind === 'select' ? <OptionPill value={v} />
        : prop.kind === 'multiSelect' && Array.isArray(v) ? v.map((x, i) => <OptionPill key={`${String(x)}-${i}`} value={x} />)
        : prop.kind === 'url' ? <a href={safeHref(String(v))} target="_blank" rel="noreferrer" className="truncate underline decoration-muted-foreground/40 underline-offset-2">{String(v).replace(/^https?:\/\//, '')}</a>
        : prop.kind === 'person' ? <Person id={String(v)} />
        : prop.kind === 'relation' ? <RelationChips value={v} to={prop.to} />
        : prop.kind === 'date' ? <span>{formatDate(String(v))}</span>
        : <span className="min-w-0 truncate">{String(v)}</span>}
    </span>
  )
}

/** A YYYY-MM-DD date in the reader's format (Nov 16, 2026). */
export function formatDate(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (!m) return v
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString(DATE_LOCALE, { year: 'numeric', month: 'short', day: 'numeric' })
}


/** A project member by id (the same query and cache as the user field's picker). */
function Person({ id }: { id: string }) {
  const p = useProject()
  const q = useProjectMembers(p.pid)
  const m = q.data?.find((x) => x.id === id)
  return <Chip><UserRound className="size-3 text-muted-foreground" />{m ? m.name || m.email : q.isLoading ? '…' : id}</Chip>
}
