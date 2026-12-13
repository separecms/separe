// A deleted document, read-only and readable (the Trash item page): laid out like the editor's form (its groups as
// sections, fieldsets inside them), each value shown the way the Studio shows it elsewhere: references as chips with the
// referenced document's title (a link while it exists, "Missing document" when not), select values as pills, images as
// thumbnails, dates in the reader's format, Portable Text with its headings and lists, booleans as Yes and No, localized
// fields per language. Values the type does not define go to a small "Other data" section. Reuses the field registry's
// summaries, the property renderers (PropertyValue, RefChip) and writing mode's Portable Text view.
import type { ReactNode } from 'react'
import { bylineRoles, type BylineCredit } from '@/lib/byline'
import { File as FileIcon, Image as ImageIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { documentTypes, fieldTitle, sentenceCase, isObj, isPortableText, kindOf, memberTitle, memberTypeName, namedType, resolveFields } from '@/lib/schema'
import { display } from '@/lib/preview'
import { sized, useRefUrl } from '@/lib/forms'
import { RefImage } from '@/components/media/RefImage'
import type { Doc, FieldDef, MemberDef, SchemaDef, TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { FormCtx, useForm, type FormContextValue } from '@/fields/context'
import { summarize } from '@/fields/registry'
import { displayDate } from '@/fields/primitives'
import { PropertyValue, RefChip, formatDate, refTargets, useRefDocs } from '@/fields/properties/PropertyValue'
import { propertyKind } from '@/fields/properties/model'
import { PortableTextView } from '@/fields/pt/WritingModePreview'
import { SectionCard, EmptyState } from '@/components/app/common'
import { Badge } from '@/components/ui/badge'
import { isEmptyValue, localeEntries, otherKeys, readLayout, type ReadBlock } from './model'

type AnyField = FieldDef | MemberDef
/** Deeper than this, a value is shown as JSON (recursive object types). */
const MAX_DEPTH = 6

/** The read-only form context the field renderers read (schema, project, locale); nothing in it edits. */
export function ReadOnlyForm({ doc, typeDef, children }: { doc: Doc; typeDef: TypeDef; children: ReactNode }) {
  const p = useProject()
  const value: FormContextValue = {
    pid: p.pid, ds: p.ds, papi: p.papi, schema: p.schema, typeDef, locale: typeof doc._lang === 'string' ? doc._lang : p.defaultLocale,
    locales: p.locales, defaultLocale: p.defaultLocale, issueMap: new Map(), focus: null, readOnly: true, doc, to: p.to,
    oneLanguage: typeDef.i18n === 'document',
  }
  return <FormCtx.Provider value={value}>{children}</FormCtx.Provider>
}

/** The document's fields, section by section, then the other data. */
export function DocumentView({ doc, typeDef }: { doc: Doc; typeDef: TypeDef }) {
  const layout = readLayout(typeDef, doc)
  const others = otherKeys(doc, (typeDef.fields ?? []).map((f) => f.name))
  const grouped = (typeDef.groups ?? []).length > 0
  const nothing = !layout.sections.length && !layout.hidden.length && !others.length
  return (
    <ReadOnlyForm doc={doc} typeDef={typeDef}>
      <div className="space-y-6" data-testid="trash-preview">
        {nothing && <EmptyState variant="card" size="compact" title="This version has no field values." />}
        {layout.sections.map((s) => (
          <div key={s.name || '_'} data-section={s.name || undefined}>
            <SectionCard title={s.title ?? (grouped ? 'Other fields' : 'Fields')} bodyClassName="py-1 sm:py-1">
              <Blocks blocks={s.blocks} value={doc} depth={0} />
            </SectionCard>
          </div>
        ))}
        {(layout.hidden.length > 0 || others.length > 0) && (
          <div data-testid="trash-other-data">
            <SectionCard title="Other data" description="Values the document holds outside its visible fields." bodyClassName="py-1 sm:py-1">
              <dl className="divide-y">
                {layout.hidden.map((f) => <Row key={f.name} label={fieldTitle(f)}><FieldValue field={f} value={doc[f.name]} depth={1} /></Row>)}
                {others.map((k) => <Row key={k} label={<span className="font-mono text-xs">{k}</span>}><Loose value={doc[k]} /></Row>)}
              </dl>
            </SectionCard>
          </div>
        )}
        {layout.empty.length > 0 && !nothing && (
          <p className="text-xs text-muted-foreground">{layout.empty.length} empty field{layout.empty.length === 1 ? ' is' : 's are'} not shown: {layout.empty.map((f) => fieldTitle(f)).join(', ')}.</p>
        )}
      </div>
    </ReadOnlyForm>
  )
}

// ---------------------------------------------------------------- layout

function Blocks<F extends FieldDef>({ blocks, value, depth }: { blocks: ReadBlock<F>[]; value: Record<string, any>; depth: number }) {
  return (
    <dl className="divide-y">
      {blocks.map((b) => b.kind === 'field'
        ? <FieldRow key={b.field.name} field={b.field} value={value[b.field.name]} depth={depth} />
        : (
          <div key={`set:${b.set.name}`} className="py-3" data-fieldset={b.set.name}>
            <section role="group" aria-label={b.set.title || b.set.name} className="rounded-lg border bg-muted/20">
              <div className="border-b px-3 py-2">
                <p className="text-sm font-semibold">{b.set.title || sentenceCase(b.set.name)}</p>
                {b.set.description && <p className="text-xs text-muted-foreground">{b.set.description}</p>}
              </div>
              <dl className="divide-y px-3">
                {b.fields.map((f) => <FieldRow key={f.name} field={f} value={value[f.name]} depth={depth} />)}
              </dl>
            </section>
          </div>
        ))}
    </dl>
  )
}

/** Values that need the whole width (text bodies, objects, lists of items) put the label above them. */
function isWide(field: AnyField, schema: SchemaDef): boolean {
  if (isPortableText(field)) return true
  const kind = kindOf(field, schema)
  if (kind === 'object' || kind === 'text' || kind === 'code' || kind === 'table' || kind === 'gallery') return true
  if (kind === 'array') return propertyKind(field, kind) === 'other' && !(field.of ?? []).every((m) => m.type === 'reference')
  return false
}

function FieldRow({ field, value, depth }: { field: FieldDef; value: unknown; depth: number }) {
  const f = useForm()
  return (
    <Row label={fieldTitle(field)} wide={isWide(field, f.schema)} name={field.name}>
      <FieldValue field={field} value={value} depth={depth + 1} />
    </Row>
  )
}

function Row({ label, wide, name, children }: { label: ReactNode; wide?: boolean; name?: string; children: ReactNode }) {
  return (
    <div className="@container" data-field={name}>
      <div className={cn('grid min-w-0 gap-1.5 py-3', !wide && '@md:grid-cols-[minmax(0,11rem)_minmax(0,1fr)] @md:gap-4')}>
        <dt className="min-w-0 pt-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">{label}</dt>
        <dd className="min-w-0 text-sm">{children}</dd>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- values

/** A field's value; a localized field shows each language that has one. */
function FieldValue({ field, value, depth }: { field: AnyField; value: unknown; depth: number }) {
  const f = useForm()
  if (field.localized && !f.oneLanguage) {
    const entries = localeEntries(value, f.locales.map((l) => l.id), f.defaultLocale)
    return (
      <div className="space-y-2" data-localized>
        {entries.map(([l, v]) => (
          <div key={l} className="flex min-w-0 items-start gap-2">
            <Badge variant="outline" className="mt-0.5 shrink-0 font-mono text-[10px] uppercase" title={f.locales.find((x) => x.id === l)?.title ?? l}>{l}</Badge>
            <div className="min-w-0 flex-1"><Value field={field} value={v} depth={depth} /></div>
          </div>
        ))}
      </div>
    )
  }
  return <Value field={field} value={value} depth={depth} />
}

const isRef = (v: unknown): v is { _ref: string } => isObj(v) && typeof v._ref === 'string'
const isRefList = (v: unknown): v is { _ref: string }[] => Array.isArray(v) && v.length > 0 && v.every(isRef)

function Value({ field, value, depth }: { field: AnyField; value: any; depth: number }) {
  const f = useForm()
  if (isEmptyValue(value)) return <Muted>Empty</Muted>
  if (depth > MAX_DEPTH) return <Json value={value} />
  if (isPortableText(field)) return <PortableTextView field={field} blocks={value} compact />
  if (isRef(value) || isRefList(value)) return <Refs field={field} value={value} />
  if (field.type === 'byline' && Array.isArray(value)) return <BylineValue field={field} value={value} />
  const kind = kindOf(field, f.schema)
  const asField = field as FieldDef
  switch (kind) {
    case 'boolean': return <Text>{summarize(asField, value, f.locale)}</Text>
    case 'date': return <Text title={String(value)}>{displayDate(field, value, 'date') ?? formatDate(String(value))}</Text>
    case 'datetime': return <Text title={String(value)}>{summarize(asField, value, f.locale)}</Text>
    case 'text': return <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{String(value)}</p>
    case 'image': return <ImageValue field={field} value={value} depth={depth} />
    case 'file': return <FileValue value={value} />
    case 'object': return <ObjectValue field={field} value={value} depth={depth} />
    case 'array': return <ArrayValue field={field} value={value} depth={depth} />
    case 'gallery': return <ImageGrid items={Array.isArray(value?.images) ? value.images : []} />
    case 'code': return <pre className="max-h-80 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed">{String(value?.code ?? '')}</pre>
    case 'json': case 'unknown': return <Json value={value} />
  }
  const pk = propertyKind(field, kind)
  if (pk === 'select' || pk === 'url' || pk === 'slug' || pk === 'user') return <PropertyValue field={{ ...asField, localized: false }} value={value} />
  if (field.fields?.length && isObj(value)) return <ObjectValue field={field} value={value} depth={depth} />
  const s = summarize(asField, value, f.locale) || display(value, f.locale)
  return s ? <Text>{s}</Text> : <Json value={value} />
}

/** References: the referenced documents' titles as chips that open them, "Missing document" when they are gone. */
function Refs({ field, value }: { field?: AnyField; value: { _ref: string } | { _ref: string }[] }) {
  const f = useForm()
  const ids = (Array.isArray(value) ? value : [value]).map((r) => r._ref)
  const targets = field ? refTargets(field, f.schema) : []
  const { docs, loading } = useRefDocs(ids, targets.length ? targets : documentTypes(f.schema), f.locale)
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1" data-testid="trash-refs">
      {ids.map((id, i) => <span key={`${id}-${i}`} title={id} className="inline-flex max-w-full min-w-0"><RefChip id={id} doc={docs.get(id)} loading={loading} /></span>)}
    </span>
  )
}

/** A byline (TES-569): each person as a chip that opens them, with the role when it is not "author". */
function BylineValue({ field, value }: { field: AnyField; value: BylineCredit[] }) {
  const roles = new Map(bylineRoles(field as { options?: Record<string, unknown> }).map((r) => [r.value, r.title]))
  const credits = value.filter((c) => isRef(c?.person))
  if (!credits.length) return <Muted>Empty</Muted>
  return (
    <span className="flex min-w-0 flex-col gap-1" data-testid="trash-byline">
      {credits.map((c, i) => (
        <span key={c._key ?? i} className="flex min-w-0 flex-wrap items-center gap-2">
          <Refs field={field} value={c.person!} />
          {c.role && c.role !== 'author' && <span className="text-xs text-muted-foreground">{roles.get(c.role) ?? c.role}</span>}
        </span>
      ))}
    </span>
  )
}

function ObjectValue({ field, value, depth }: { field: AnyField; value: Record<string, any>; depth: number }) {
  const f = useForm()
  const named = namedType(f.schema, field.type)
  const fields = resolveFields(field, f.schema)
  if (!fields.length) return <Json value={value} />
  const layout = readLayout({ fields, fieldsets: field.fieldsets ?? named?.fieldsets }, value)
  const blocks = layout.sections.flatMap((s) => s.blocks)
  const rest = otherKeys(value, fields.map((x) => x.name)).filter((k) => !k.startsWith('_'))
  if (!blocks.length && !rest.length) return <Muted>Empty</Muted>
  return (
    <div className="rounded-lg border px-3">
      <Blocks blocks={blocks} value={value} depth={depth} />
      {rest.length > 0 && <dl className="divide-y border-t">{rest.map((k) => <Row key={k} label={<span className="font-mono text-xs">{k}</span>}><Loose value={value[k]} /></Row>)}</dl>}
    </div>
  )
}

function memberFor(field: AnyField, item: any): MemberDef | undefined {
  const of = field.of ?? []
  return of.find((m) => memberTypeName(m) === item?._type) ?? (of.length === 1 ? of[0] : undefined)
}

function ArrayValue({ field, value, depth }: { field: AnyField; value: any[]; depth: number }) {
  const f = useForm()
  const list = Array.isArray(value) ? value : []
  const pk = propertyKind(field, 'array')
  if (pk === 'tags' || pk === 'multiSelect') return <PropertyValue field={{ ...(field as FieldDef), localized: false }} value={list} />
  if (list.every((x) => x === null || typeof x !== 'object')) return <Text>{list.map((x) => String(x)).join(', ')}</Text>
  if (list.every((x) => isObj(x) && x.asset?._ref?.startsWith?.('image-') && (!x._type || x._type === 'image' || kindOf(memberFor(field, x) ?? { type: 'image' }, f.schema) === 'image'))) return <ImageGrid items={list} />
  return (
    <ol className="space-y-2" data-testid="trash-array">
      {list.map((item, i) => {
        const member = memberFor(field, item)
        return (
          <li key={item?._key ?? i} className="min-w-0">
            <p className="mb-1 text-xs font-medium text-muted-foreground">{member ? memberTitle(member, f.schema) : sentenceCase(String(item?._type ?? `Item ${i + 1}`))}</p>
            {member ? <Value field={member} value={item} depth={depth + 1} /> : <Json value={item} />}
          </li>
        )
      })}
    </ol>
  )
}

function ImageValue({ field, value, depth }: { field: AnyField; value: any; depth: number }) {
  const f = useForm()
  const url = useRefUrl(f.pid, f.ds, value?.asset?._ref) // TES-452: a private document's files are signed URLs
  const sub = resolveFields(field, f.schema).filter((x) => !isEmptyValue(value?.[x.name]))
  return (
    <div className="space-y-2">
      {url
        ? <a href={url} target="_blank" rel="noreferrer" className="inline-block max-w-full rounded-lg focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            <img src={sized(url, 'w=640&auto=format')} alt={typeof value?.alt === 'string' ? value.alt : ''} className="max-h-48 w-auto max-w-full rounded-lg border bg-muted object-contain" loading="lazy" data-testid="trash-image" />
          </a>
        : <span className="flex size-20 items-center justify-center rounded-lg border bg-muted text-muted-foreground"><ImageIcon className="size-5" aria-label="Image" /></span>}
      {sub.length > 0 && (
        <dl className="space-y-1">
          {sub.map((x) => <div key={x.name} className="flex min-w-0 gap-2 text-xs"><dt className="shrink-0 text-muted-foreground">{fieldTitle(x)}</dt><dd className="min-w-0 [overflow-wrap:anywhere]"><FieldValue field={x} value={value[x.name]} depth={depth + 1} /></dd></div>)}
        </dl>
      )}
    </div>
  )
}

function ImageGrid({ items }: { items: any[] }) {
  const f = useForm()
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2" data-testid="trash-images">
      {items.map((img, i) => {
        return (
          <li key={img?._key ?? i} className="min-w-0">
            <RefImage pid={f.pid} ds={f.ds} assetRef={img?.asset?._ref} params="w=320&h=240&fit=crop&auto=format" alt={typeof img?.alt === 'string' ? img.alt : ''} loading="lazy" className="aspect-[4/3] w-full rounded-md border bg-muted object-cover"
              fallback={<span className="flex aspect-[4/3] items-center justify-center rounded-md border bg-muted text-muted-foreground"><ImageIcon className="size-4" aria-label="Image" /></span>} />
            {typeof img?.caption === 'string' && img.caption && <p className="mt-1 truncate text-xs text-muted-foreground">{img.caption}</p>}
          </li>
        )
      })}
    </ul>
  )
}

function FileValue({ value }: { value: any }) {
  const f = useForm()
  const ref: string | undefined = value?.asset?._ref
  const url = useRefUrl(f.pid, f.ds, ref)
  const ext = /^(?:private-)?file-[a-f0-9]+-([a-z0-9]+)$/.exec(ref ?? '')?.[1]
  const label = ext ? `${ext.toUpperCase()} file` : 'File'
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {url ? <a href={url} target="_blank" rel="noreferrer" className="underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-foreground">{label}</a> : <span>{label}</span>}
    </span>
  )
}

/** A value without a field definition: references as chips, text as text, anything else as JSON. */
function Loose({ value }: { value: unknown }) {
  if (isRef(value) || isRefList(value)) return <Refs value={value} />
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return <Text>{typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)}</Text>
  return <Json value={value} />
}

function Text({ children, title }: { children: ReactNode; title?: string }) {
  return <span className="[overflow-wrap:anywhere]" title={title}>{children}</span>
}
function Muted({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>
}
function Json({ value }: { value: unknown }) {
  return <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">{JSON.stringify(value, null, 2)}</pre>
}
