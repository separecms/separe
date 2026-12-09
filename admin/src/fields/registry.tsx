// L2 (TES-180): the Studio field registry. One entry per field type (core or plugin): the input, a one-line
// summary for collapsed rows and lists, an icon and the builder's presets and defaults. Type metadata (title,
// category, options schema) lives in lib/fieldtypes.ts and is shared with the schema builder.
import { lazy, Suspense, type ComponentType } from 'react'
import type { LucideIcon } from 'lucide-react'
import { fieldTypeMeta, normalizeChoices, opt, type FieldPreset } from '@/lib/fieldtypes'
import { display } from '@/lib/preview'
import { isPortableText, kindOf, namedType } from '@/lib/schema'
import type { FieldDef, SchemaDef, TypeDef } from '@/lib/types'
import { Skeleton } from '@/components/ui/skeleton'
import { useForm, type WidgetProps } from './context'
import { StringInput, UrlInput, EmailInput, TextInput, NumberInput, BooleanInput, DateInput, DateTimeInput, ColorInput, JsonInput, TimeInput, displayDate } from './primitives'
import { SlugInput } from './SlugInput'
import { ReferenceInput } from './ReferenceInput'
import { ImageInput } from './ImageInput'
import { FileInput } from './FileInput'
import { ObjectInput } from './ObjectInput'
import { ArrayInput } from './ArrayInput'
import { RangeInput } from './RangeInput'
import { LinkInput, linkSummary } from './LinkInput'
import { GalleryInput, GalleryFieldInput } from './GalleryInput'
import { UserInput } from './UserInput'
import { BylineInput } from './BylineInput' // TES-569
import { InverseInput } from './InverseInput'
import { ComputedInput } from './ComputedInput' // TES-482 (N2)
import { MessageInput } from './MessageInput'
import { CountryInput, CountryArrayInput } from './CountryInput' // TES-445
import { audioSummary, isCountryArray, languageTitle, videoSummary } from './summaries' // TES-472
import { countryName } from '@separecms/countries'
import { summarizeGeometry } from '@/lib/geometry' // TES-385
import { iconFor, setFieldIcon } from './fieldIcons'
import { CorrectionsInput, correctionsFieldOf } from '@/components/corrections/Corrections' // TES-567

export interface FieldTypeEntry {
  type: string
  Input: ComponentType<WidgetProps>
  /** One line for collapsed rows, relationship lists and item titles. */
  Summary?: (value: any, field: FieldDef, locale: string) => string
  icon?: LucideIcon
  /** The input draws its own label and chrome (message callouts). */
  bare?: boolean
  builder?: { presets?: FieldPreset[]; defaults?: Partial<FieldDef> & Record<string, unknown> }
}

const REGISTRY = new Map<string, FieldTypeEntry>()

/** Register (or replace) a Studio input for a field type. Plugins use the same entry point. */
export function registerFieldType(entry: FieldTypeEntry): void {
  const meta = fieldTypeMeta(entry.type)
  REGISTRY.set(entry.type, { icon: meta?.icon, ...entry, builder: { defaults: meta?.defaults, ...entry.builder } })
  setFieldIcon(entry.type, entry.icon)
}
export const fieldEntry = (kind: string, _field?: FieldDef): FieldTypeEntry | undefined => REGISTRY.get(kind)
export { iconFor } // TES-527: fieldIcons.ts, so lists show field icons without the inputs

/** Summary text of a value, using the type's Summary when it has one. */
export function summarize(field: FieldDef, value: any, locale: string): string {
  if (value === undefined || value === null || value === '') return ''
  const s = REGISTRY.get(field.type)?.Summary
  if (s) return s(value, field, locale)
  return display(value, locale) ?? ''
}

// ---------------------------------------------------------------- lazy inputs

export function InputSkeleton({ h = 'h-32' }: { h?: string }) {
  return <div role="status" aria-label="Loading editor" className={`${h} w-full`}><Skeleton className="size-full rounded-lg" /></div>
}

/*
 * TES-472: the inputs of the less common value types load on demand, so the form's chunk stays small (306 kB before,
 * most of it these inputs). A document form preloads the inputs its type uses (preloadInputs, awaited by the editor
 * with its own loading state), so fields never flash a skeleton there; elsewhere the first use shows InputSkeleton once.
 */
type InputLoader = () => Promise<ComponentType<WidgetProps>>
/** The input kind of a Portable Text array (kindOf says "array"; inputKinds adds this one). */
const PORTABLE_TEXT = 'portableText'
const LAZY_INPUTS: Record<string, { load: InputLoader; h: string }> = {
  video: { load: () => import('./VideoInput').then((m) => m.VideoInput), h: 'h-48' },
  audio: { load: () => import('./AudioInput').then((m) => m.AudioInput), h: 'h-28' },
  geopoint: { load: () => import('./GeopointInput').then((m) => m.GeopointInput), h: 'h-64' },
  embed: { load: () => import('./EmbedInput').then((m) => m.EmbedInput), h: 'h-24' },
  code: { load: () => import('./CodeInput').then((m) => m.CodeInput), h: 'h-32' },
  table: { load: () => import('./TableInput').then((m) => m.TableInput), h: 'h-32' },
  databaseView: { load: () => import('./DatabaseViewInput').then((m) => m.DatabaseViewInput), h: 'h-32' }, // TES-522 (0.77)
  syncedBlock: { load: () => import('./SyncedBlockInput').then((m) => m.SyncedBlockInput), h: 'h-32' }, // TES-482 (N4)
  // TES-722: Notion's basic blocks, edited in a block's side panel
  callout: { load: () => import('./NotionBlockInputs').then((m) => m.CalloutInput), h: 'h-32' },
  divider: { load: () => import('./NotionBlockInputs').then((m) => m.DividerInput), h: 'h-16' },
  toggle: { load: () => import('./NotionBlockInputs').then((m) => m.ToggleInput), h: 'h-48' },
  tableOfContents: { load: () => import('./NotionBlockInputs').then((m) => m.TableOfContentsInput), h: 'h-16' },
  // TES-723: columns, equations, buttons and breadcrumbs
  columns: { load: () => import('./NotionLayoutInputs').then((m) => m.ColumnsInput), h: 'h-64' },
  equation: { load: () => import('./NotionLayoutInputs').then((m) => m.EquationInput), h: 'h-40' },
  button: { load: () => import('./NotionLayoutInputs').then((m) => m.ButtonInput), h: 'h-48' },
  breadcrumb: { load: () => import('./NotionLayoutInputs').then((m) => m.BreadcrumbInput), h: 'h-16' },
  // Rich text (an array of blocks, ArrayDispatch). Preloaded like the others: its toolbar makes it taller than the
  // skeleton, so a late load moved every field below it.
  [PORTABLE_TEXT]: { load: () => import('./PortableTextInput').then((m) => function PortableTextFormInput(p: WidgetProps) { return <m.PortableTextInput {...p} variant="form" /> }), h: 'h-32' },
}
const loadedInputs = new Map<string, ComponentType<WidgetProps>>()
const loadingInputs = new Map<string, Promise<void>>()
function loadInput(kind: string): Promise<void> {
  const spec = LAZY_INPUTS[kind]
  if (!spec || loadedInputs.has(kind)) return Promise.resolve()
  let p = loadingInputs.get(kind)
  if (!p) {
    p = spec.load().then((C) => { loadedInputs.set(kind, C) }).finally(() => loadingInputs.delete(kind))
    loadingInputs.set(kind, p)
  }
  return p
}
function lazyInput(kind: string): ComponentType<WidgetProps> {
  const Deferred = lazy(() => loadInput(kind).then(() => ({ default: loadedInputs.get(kind)! })))
  return function LazyInput(props: WidgetProps) {
    const Loaded = loadedInputs.get(kind)
    if (Loaded) return <Loaded {...props} />
    return <Suspense fallback={<InputSkeleton h={LAZY_INPUTS[kind].h} />}><Deferred {...props} /></Suspense>
  }
}
/** The field kinds a document type uses, at any depth (objects, array members, named object types). */
export function inputKinds(type: Pick<TypeDef, 'fields'> | undefined, schema: SchemaDef | undefined): Set<string> {
  const kinds = new Set<string>()
  const seen = new Set<string>()
  const visit = (f: { type: string; fields?: FieldDef[]; of?: { type: string; fields?: FieldDef[] }[] }) => {
    kinds.add(kindOf(f, schema))
    if (isPortableText(f as FieldDef)) kinds.add(PORTABLE_TEXT)
    for (const c of f.fields ?? []) visit(c)
    for (const m of f.of ?? []) visit(m as FieldDef)
    const named = namedType(schema, f.type)
    if (named && !seen.has(named.name)) { seen.add(named.name); for (const c of named.fields ?? []) visit(c) }
  }
  for (const f of type?.fields ?? []) visit(f)
  return kinds
}
/** The on-demand inputs a document type needs that are not loaded yet. */
export const missingInputs = (type: Pick<TypeDef, 'fields'> | undefined, schema: SchemaDef | undefined) => [...inputKinds(type, schema)].filter((k) => LAZY_INPUTS[k] && !loadedInputs.has(k))
/** Load the on-demand inputs a document type needs (failures are left to the field's own loading state). */
export const preloadInputs = (type: Pick<TypeDef, 'fields'> | undefined, schema: SchemaDef | undefined) =>
  Promise.all(missingInputs(type, schema).map((k) => loadInput(k).catch(() => undefined))).then(() => undefined)
/** True for Sanity's image grid: an array of images with options.layout "grid" (multi-upload, drag to sort). */
export const isImageGrid = (f: FieldDef) => f.type === 'array' && opt(f, 'layout') === 'grid' && (f.of ?? []).length > 0 && (f.of ?? []).every((m) => m.type === 'image')
const PortableTextFormInput = lazyInput(PORTABLE_TEXT)
function ArrayDispatch(p: WidgetProps) {
  const form = useForm() // null outside a document form
  const schema = form?.schema
  if (form && p.path === p.field.name && correctionsFieldOf(form.typeDef) === p.field.name) return <CorrectionsInput {...p} /> // TES-567: the corrections log
  if (isPortableText(p.field)) return <PortableTextFormInput {...p} />
  if (isImageGrid(p.field)) return <GalleryInput {...p} />
  if (isCountryArray(p.field, schema)) return <CountryArrayInput {...p} /> // TES-445: a multi-select with chips
  return <ArrayInput {...p} />
}

// ---------------------------------------------------------------- summaries

const choiceTitle = (field: FieldDef, v: unknown) => normalizeChoices(field as any).find((c) => c.value === v)?.title ?? String(v)
const selectSummary = (v: any, field: FieldDef) => (Array.isArray(v) ? v.map((x) => choiceTitle(field, x)).join(', ') : choiceTitle(field, v))
/** TES-742: a list of plain values (strings, numbers) reads as the values, "a, b, c"; other lists as a count. */
const simpleList = (v: unknown): string | null => (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' || typeof x === 'number') ? v.join(', ') : null)
const count = (noun: string) => (v: any) => (Array.isArray(v) && v.length ? `${v.length} ${noun}${v.length === 1 ? '' : 's'}` : '')

// ---------------------------------------------------------------- core types

const core: FieldTypeEntry[] = [
  { type: 'string', Input: StringInput, Summary: (v, f, l) => (normalizeChoices(f as any).length ? selectSummary(v, f) : display(v, l) ?? '') },
  { type: 'text', Input: TextInput },
  { type: 'url', Input: UrlInput },
  { type: 'email', Input: EmailInput },
  { type: 'number', Input: NumberInput, Summary: (v, f) => (normalizeChoices(f as any).length ? selectSummary(v, f) : `${opt(f, 'prepend') ?? ''}${v}${opt(f, 'append') ? ` ${opt(f, 'append')}` : ''}`) },
  { type: 'range', Input: RangeInput, Summary: (v, f) => `${opt(f, 'prepend') ?? ''}${v}${opt(f, 'append') ? ` ${opt(f, 'append')}` : ''}` },
  { type: 'boolean', Input: BooleanInput, Summary: (v, f) => (v ? opt(f, 'onLabel') ?? 'Yes' : opt(f, 'offLabel') ?? 'No') },
  { type: 'date', Input: DateInput, Summary: (v, f) => displayDate(f, v, 'date') ?? String(v) }, // TES-232
  { type: 'datetime', Input: DateTimeInput, Summary: (v, f) => { const shown = displayDate(f, v, 'datetime'); if (shown) return shown; const d = new Date(v); return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString() } },
  { type: 'time', Input: TimeInput },
  { type: 'color', Input: ColorInput },
  { type: 'slug', Input: SlugInput, Summary: (v) => v?.current ?? '' },
  { type: 'reference', Input: ReferenceInput, Summary: (v) => v?._ref ?? '' },
  { type: 'image', Input: ImageInput, Summary: (v) => v?.alt ?? (v?.asset ? 'Image' : '') },
  { type: 'file', Input: FileInput, Summary: (v) => (v?.asset ? 'File' : '') },
  { type: 'object', Input: ObjectInput },
  { type: 'array', Input: ArrayDispatch, Summary: (v, f) => (isImageGrid(f) ? count('image')(v) : isPortableText(f) ? count('block')(v) : isCountryArray(f) && Array.isArray(v) ? v.join(', ') : simpleList(v) ?? count('item')(v)) },
  { type: 'geopoint', Input: lazyInput('geopoint'), Summary: (v) => v?.address ?? (typeof v?.lat === 'number' ? `${v.lat.toFixed(4)}, ${v.lng?.toFixed(4)}` : summarizeGeometry(v)) }, // TES-385: GeoJSON shapes
  { type: 'country', Input: CountryInput, Summary: (v) => (typeof v === 'string' ? countryName(v, typeof navigator !== 'undefined' ? navigator.language : 'en') || v : '') }, // TES-445
  { type: 'json', Input: JsonInput, Summary: (v) => JSON.stringify(v).slice(0, 80) },
  // Value types Sanity has no primitive for
  { type: 'embed', Input: lazyInput('embed'), Summary: (v) => v?.title ?? v?.url ?? '' },
  { type: 'video', Input: lazyInput('video'), Summary: videoSummary }, // TES-386
  { type: 'audio', Input: lazyInput('audio'), Summary: audioSummary }, // audio-field
  // TES-351: article blocks
  { type: 'gallery', Input: GalleryFieldInput, Summary: (v) => count('image')(v?.images) },
  { type: 'code', Input: lazyInput('code'), Summary: (v) => [languageTitle(v?.language), v?.filename ?? String(v?.code ?? '').split('\n').find((l: string) => l.trim())?.trim()].filter(Boolean).join(' · ') },
  { type: 'table', Input: lazyInput('table'), Summary: (v) => (Array.isArray(v?.rows) && v.rows.length ? `${v.rows.length} × ${Math.max(0, ...v.rows.map((r: any) => (Array.isArray(r?.cells) ? r.cells.length : 0)))} table` : '') },
  { type: 'databaseView', Input: lazyInput('databaseView'), Summary: (v) => (typeof v?.view === 'string' ? v.view : '') }, // TES-522 (0.77): a linked view
  { type: 'syncedBlock', Input: lazyInput('syncedBlock'), Summary: (v) => (typeof v?._ref === 'string' ? 'Synced block' : '') }, // TES-482 (N4)
  // TES-722: Notion's basic blocks
  { type: 'callout', Input: lazyInput('callout'), Summary: (v) => (typeof v?.text === 'string' ? v.text.split('\n')[0] : '') },
  { type: 'divider', Input: lazyInput('divider'), Summary: () => 'Divider' },
  { type: 'toggle', Input: lazyInput('toggle'), Summary: (v) => (typeof v?.title === 'string' ? v.title : '') },
  { type: 'tableOfContents', Input: lazyInput('tableOfContents'), Summary: () => 'Table of contents' },
  // TES-723
  { type: 'columns', Input: lazyInput('columns'), Summary: (v) => (Array.isArray(v?.columns) ? `${v.columns.length} columns` : '') },
  { type: 'equation', Input: lazyInput('equation'), Summary: (v) => (typeof v?.latex === 'string' ? v.latex : '') },
  { type: 'button', Input: lazyInput('button'), Summary: (v) => (typeof v?.label === 'string' ? v.label : '') },
  { type: 'breadcrumb', Input: lazyInput('breadcrumb'), Summary: () => 'Breadcrumb' },
  { type: 'link', Input: LinkInput, Summary: linkSummary },
  { type: 'byline', Input: BylineInput, Summary: (v) => { const n = Array.isArray(v) ? v.length : 0; return n ? `${n} ${n === 1 ? 'person' : 'people'}` : '' } }, // TES-569: lists show names (PropertyValue)
  { type: 'user', Input: UserInput, Summary: (v) => (Array.isArray(v) ? `${v.length} user${v.length === 1 ? '' : 's'}` : v?.id ? 'User' : '') },
  { type: 'message', Input: MessageInput, bare: true },
  { type: 'inverse', Input: InverseInput, Summary: () => '' }, // TES-482: computed, no value
  // TES-482 (N2): computed properties, read-only (their value is read from the server, never stored)
  { type: 'rollup', Input: ComputedInput, Summary: () => '' },
  { type: 'formula', Input: ComputedInput, Summary: () => '' },
]
for (const e of core) registerFieldType(e)
