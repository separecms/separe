// TES-770: one diff of a field value everywhere a change waits for a person (the assistant's proposals, agent runs in
// Tasks, AI actions): text as words removed and added in place (the word diff of @separecms/pt-diff, the one of a
// document's history), rich text as its plain text, and any other value as before and after. WordDiff is the words
// part, shared with the history's rich-text view (screens/editor/PtDiffView.tsx). TES-815: FieldChangeList is the list of
// a proposal's fields (a FieldDiff each, a checkbox each when the person may keep some), shared by the assistant's
// proposal cards and the editor's AI assist dialog. TES-771: references and images as chips with the titles and
// thumbnails the server resolved for the viewer (`refs`), and edit before approve: a text field of the list becomes a
// text area the person changes before approving (`editing`). Used by the review inbox (Tasks › AI proposals) too.
// TES-843: references and images are edited too: the chips get a remove button, and the person picks another document
// (the document picker, of the field's types) or another image (the media library) before approving.
// TES-950: an object or a list shows only the parts that changed, each named by its field titles (lib/value-diff.ts);
// stored JSON shows on request, for a value without a readable form. The document history draws its fields with this
// list too (`layout="cards"`, an action and a view of its own per field).
import { valueText } from '@/lib/value-text'
import { changedParts, isProse, isRichText, readerOf, shownText, type ChangedPart, type DiffField, type DiffSchema } from '@/lib/value-diff'
import { useDiffRefs } from '@/lib/diff-refs'
import { useOptionalProject } from '@/lib/project'
import { useMemo, useState, type ReactNode } from 'react'
import { diffWords, type WordOp } from '@separecms/pt-diff'
import { ChevronRight, FileText, ImageIcon, Plus, Replace, RotateCcw, X } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { DocumentPicker } from '@/components/app/DocumentPicker'
import { AssetPickerDialog } from '@/components/media/AssetPickerDialog'
import { RefImage } from '@/components/media/RefImage'
import { thumb } from '@/lib/asset-urls'
import { newKey } from '@/lib/pt'
import { cn } from '@/lib/utils'

/** TES-771: the documents and images a diff names, as the viewer may see them (the server's `refs` of a proposal task). */
export type DiffRefs = Record<string, { title: string; type: string; url?: string }>

/** An inline object as the diff names it (⟦@doc:<id>⟧, ⟦@user:<id>⟧, ⟦[type]⟧) shown as a chip. */
function Text({ text }: { text: string }) {
  const parts = text.split(/(⟦[^⟧]*⟧)/g)
  return <>{parts.map((p, i) => {
    const m = /^⟦(.*)⟧$/.exec(p)
    if (!m) return <span key={i}>{p}</span>
    const label = m[1].startsWith('@doc:') ? `@ ${m[1].slice(5)}` : m[1].startsWith('@user:') ? '@ person' : m[1]
    return <span key={i} className="mx-0.5 inline-flex items-center rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground" title={m[1]}>{label}</span>
  })}</>
}

/** Words of a text: removed ones struck through in red, added ones in green, the rest as they are. */
export function WordDiff({ words, className }: { words: WordOp[]; className?: string }) {
  return (
    <p className={cn('text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]', className)} data-testid="pt-diff-words">
      {words.map((w, i) => w.op === '=' ? <Text key={i} text={w.text} />
        : w.op === '-' ? <del key={i} className="rounded-sm bg-destructive/15 text-destructive decoration-destructive/60" data-op="removed"><Text text={w.text} /></del>
        : <ins key={i} className="rounded-sm bg-emerald-500/15 text-emerald-800 no-underline dark:text-emerald-300" data-op="added"><Text text={w.text} /></ins>)}
    </p>
  )
}

const isBlock = (b: unknown): b is { _type: 'block'; children: unknown[] } => !!b && typeof b === 'object' && (b as { _type?: unknown })._type === 'block' && Array.isArray((b as { children?: unknown }).children)
/** A value as plain text when it reads as text (a string, a number, Portable Text); null when it does not. */
export function asText(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v) && v.length && v.every(isBlock)) {
    return v.map((b) => b.children.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('')).join('\n\n')
  }
  return null
}

type Ref = { kind: 'ref' | 'image'; id: string }
const refOf = (v: unknown): Ref | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as { _ref?: unknown; asset?: { _ref?: unknown } }
  if (o.asset && typeof o.asset === 'object' && typeof o.asset._ref === 'string') return { kind: 'image', id: o.asset._ref }
  return typeof o._ref === 'string' ? { kind: 'ref', id: o._ref.replace(/^drafts\./, '') } : null
}
/** TES-771: a value made of references or images (one, or a list of them); null for anything else. Empty: []. */
function asRefs(v: unknown): Ref[] | null {
  if (v === null || v === undefined || v === '') return []
  if (Array.isArray(v)) { const r = v.map(refOf); return r.length && r.every(Boolean) ? r as Ref[] : null }
  const one = refOf(v)
  return one ? [one] : null
}

/** A reference or an image: its title (and thumbnail) when the viewer may see it, else its id. */
function RefChip({ r, refs, tone }: { r: Ref; refs?: DiffRefs; tone: 'removed' | 'added' | 'same' }) {
  const x = refs?.[r.id]
  const p = useOptionalProject()
  const Icon = r.kind === 'image' ? ImageIcon : FileText
  const icon = <span className="flex size-6 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground"><Icon className="size-3.5" aria-hidden /></span>
  const picture = 'size-12 shrink-0 rounded border bg-muted object-cover'
  return (
    <span className={cn('inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-background py-0.5 pr-2 pl-0.5 text-xs', tone === 'removed' && 'line-through decoration-destructive/60 opacity-70')}
      data-testid="field-diff-ref" data-ref={r.id} title={x ? `${x.title} (${x.type})` : r.id}>
      {r.kind === 'image' && x?.url ? <img src={thumb(x.url, 128)} alt="" className={picture} loading="lazy" />
        : r.kind === 'image' && p && r.id.includes('image-') ? <RefImage pid={p.pid} ds={p.ds} assetRef={r.id} params="w=128&h=128&fit=crop&auto=format" alt="" loading="lazy" className={picture} fallback={icon} />
        : icon}
      <span className="truncate">{x?.title ?? <span className="font-mono">{r.id}</span>}</span>
    </span>
  )
}

/** What the two sides are called for a screen reader: a proposal's by default. */
export interface DiffSides { before: string; after: string }
const PROPOSAL: DiffSides = { before: 'Current', after: 'Proposed' }

/** The project's schema and languages, for the titles of a value's parts. */
function useDiffSchema(): DiffSchema {
  const p = useOptionalProject()
  return useMemo(() => ({ types: p?.schema.types as DiffSchema['types'], locales: p?.locales, defaultLocale: p?.defaultLocale }), [p?.schema, p?.locales, p?.defaultLocale])
}

export interface FieldDiffProps {
  before: unknown; after: unknown
  /** TES-771: titles and image URLs of what the values refer to */ refs?: DiffRefs
  /** TES-950: the field, for the titles, languages and options of its parts; without it the keys are read as labels. */
  field?: DiffField
  /** TES-950: the field's title in front of the name of each part ("SEO › Tagline"); not in a card that has it as its title. */
  label?: string
  sides?: DiffSides
  /** TES-950: without a frame and a height of its own, inside a card. */ bare?: boolean
  /** TES-950: another view for rich text (the history's, block by block). */ richText?: (part: ChangedPart) => ReactNode
  className?: string
}

/**
 * The change of one field: before and after in place for text, side by side otherwise; an object or a list as the
 * parts of it that changed (TES-950).
 */
export function FieldDiff(props: FieldDiffProps) {
  const { before, after, field, label, className, richText } = props
  const schema = useDiffSchema()
  const parts = useMemo(() => changedParts(before, after, field, schema), [before, after, field, schema])
  if (!parts.length) return <StoredValues before={before} after={after} className={className} note={(before ?? '') === '' && (after ?? '') === '' ? 'Empty' : 'Nothing you can see in the editor changed.'} />
  const one = (p: ChangedPart) => (richText && (isRichText(p.before) || isRichText(p.after)) ? richText(p) : <PartDiff {...props} before={p.before} after={p.after} field={p.field} schema={schema} />)
  if (parts.length === 1 && !parts[0].titles.length) return <div className={className}>{one(parts[0])}</div>
  return (
    <ul className={cn('space-y-3', className)} data-testid="field-diff" data-kind="parts">
      {parts.map((p) => {
        const crumbs = [...(label ? [label] : []), ...p.titles]
        return (
          <li key={p.path.join('/')} className="min-w-0 space-y-1" data-testid="field-diff-part" data-path={p.path.join('.')}>
            {crumbs.length > 0 && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {crumbs.map((t, i) => <span key={i}>{i > 0 && <span aria-hidden> › </span>}{i > 0 && <span className="sr-only">, </span>}<span className={cn(i === crumbs.length - 1 && 'font-medium text-foreground')}>{t}</span></span>)}
            </p>}
            {one(p)}
          </li>
        )
      })}
    </ul>
  )
}

/** The stored JSON of both sides, on request: for a value without a readable form. */
function StoredValues({ before, after, note, sides = PROPOSAL, className }: { before: unknown; after: unknown; note: string; sides?: DiffSides; className?: string }) {
  const [open, setOpen] = useState(false)
  const json = (v: unknown) => (v === undefined || v === null ? '' : JSON.stringify(v, null, 2))
  return (
    <div className={cn('space-y-2', className)} data-testid="field-diff" data-kind="stored">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {note}
        {!!(json(before) || json(after)) && <Button type="button" variant="ghost" size="xs" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="field-diff-stored">
          <ChevronRight className={cn('transition-transform', open && 'rotate-90')} />{open ? 'Hide the stored JSON' : 'Show the stored JSON'}
        </Button>}
      </p>
      {open && ([[sides.before, before], [sides.after, after]] as const).map(([name, v]) => (
        <div key={name} className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">{name}</p>
          <pre tabIndex={0} className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{json(v) || 'Empty'}</pre>
        </div>
      ))}
    </div>
  )
}

/** One changed part: a text, a date, references, a new or removed item. */
function PartDiff({ before, after, refs, field, schema, sides = PROPOSAL, bare }: FieldDiffProps & { schema: DiffSchema }) {
  if (field?.type === 'json') return <StoredValues before={before} after={after} sides={sides} note={(before ?? null) === null ? 'Data was added.' : (after ?? null) === null ? 'The data was removed.' : 'The data changed.'} />
  const rb = asRefs(before), ra = asRefs(after)
  if (rb && ra && (rb.length || ra.length)) {
    // A list says what was taken out and what was added; what stays is a count.
    const gone = rb.filter((r) => !ra.some((x) => x.id === r.id)), fresh = ra.filter((r) => !rb.some((x) => x.id === r.id))
    const kept = ra.length - fresh.length
    const moved = !gone.length && !fresh.length
    return (
      <div className="grid gap-1.5" data-testid="field-diff" data-kind="refs">
        {gone.length > 0 && <div className="flex flex-wrap gap-1.5 rounded-md border border-red-500/20 bg-red-500/5 p-1.5"><span className="sr-only">{sides.before}: </span>{gone.map((r, i) => <RefChip key={i} r={r} refs={refs} tone="removed" />)}</div>}
        {(fresh.length > 0 || !ra.length) && <div className={cn('flex flex-wrap gap-1.5 rounded-md border p-1.5', ra.length ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-dashed')}>
          <span className="sr-only">{sides.after}: </span>{ra.length ? fresh.map((r, i) => <RefChip key={i} r={r} refs={refs} tone="added" />) : <span className="px-1 text-xs text-muted-foreground italic">Cleared</span>}
        </div>}
        {moved && <div className="flex flex-wrap gap-1.5 rounded-md border p-1.5"><span className="w-full px-1 text-xs text-muted-foreground">New order</span>{ra.map((r, i) => <RefChip key={i} r={r} refs={refs} tone="same" />)}</div>}
        {!moved && kept > 0 && <p className="text-xs text-muted-foreground">{kept} more {kept === 1 ? 'stays' : 'stay'} as {kept === 1 ? 'it is' : 'they are'}</p>}
      </div>
    )
  }
  const size = bare ? 'text-sm' : 'text-xs'
  const b = shownText(before, field) ?? asText(before), a = shownText(after, field) ?? asText(after)
  if (b !== null && a !== null) {
    if (!a) {
      return (
        <div className={cn(size, !bare && 'max-h-40 overflow-y-auto rounded-md border border-dashed p-2')} data-testid="field-diff" data-kind="cleared">
          {b && <div><span className="sr-only">Removed: </span><WordDiff words={[{ op: '-', text: b }]} className={size} /></div>}
          <span className="text-muted-foreground italic">Cleared</span>
        </div>
      )
    }
    // The same words on both sides: only how the value is stored differs.
    if (a === b) return <StoredValues before={before} after={after} sides={sides} note="Only the formatting or data the editor does not show changed." />
    const marked: WordOp[] | null = !b ? [{ op: '+', text: a }] : isProse(before, field) && isProse(after, field) ? diffWords(b, a) : null
    // Nothing in common: the old text, a gap and the new one.
    const words: WordOp[] = marked && (!b || marked.some((w) => w.op === '=' && w.text.trim())) ? marked : [{ op: '-', text: b }, { op: '=', text: '  ' }, { op: '+', text: a }]
    return (
      <div className={cn(!bare && 'max-h-48 overflow-y-auto rounded-md border bg-muted/20 p-2')} data-testid="field-diff" data-kind={b ? 'text' : 'added'}>
        <WordDiff words={words} className={size} />
      </div>
    )
  }
  const reader = readerOf(field, schema, (id) => refs?.[id]?.title)
  const jb = valueText(before, '', reader), ja = valueText(after, '', reader)
  // Only a system field or the formatting differs: the words would look the same, so the stored values are on request.
  if (jb === ja) return <StoredValues before={before} after={after} sides={sides} note="Only the formatting or data the editor does not show changed." />
  return (
    <div className="grid gap-1.5" data-testid="field-diff" data-kind="value">
      {jb && <div className={cn('rounded-md border border-red-500/20 bg-red-500/5 p-2 whitespace-pre-wrap [overflow-wrap:anywhere]', size, !bare && 'max-h-32 overflow-y-auto')}><span className="sr-only">{sides.before}: </span><del className="text-muted-foreground decoration-red-500/40">{jb}</del></div>}
      {(ja || !jb) ? <div className={cn('rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2 whitespace-pre-wrap [overflow-wrap:anywhere]', size, !bare && 'max-h-40 overflow-y-auto')}>
        <span className="sr-only">{sides.after}: </span><ins className="no-underline">{ja}</ins>
      </div> : <span className={cn('text-muted-foreground italic', size)}>Removed</span>}
    </div>
  )
}

/** TES-950: a value that did not change, read-only and muted. */
export function FieldValue({ value, field, refs }: { value: unknown; field?: DiffField; refs?: DiffRefs }) {
  const schema = useDiffSchema()
  const r = asRefs(value)
  if (r?.length) return <div className="flex flex-wrap gap-1.5">{r.map((x, i) => <RefChip key={i} r={x} refs={refs} tone="same" />)}</div>
  if (field?.type === 'json') return <StoredValues before={undefined} after={value} note="Data without a readable form." sides={{ before: 'Before', after: 'Stored value' }} />
  const text = valueText(value, '', readerOf(field, schema, (id) => refs?.[id]?.title))
  return text ? <p className="line-clamp-6 text-sm whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{text}</p> : <p className="text-sm text-muted-foreground italic">Empty</p>
}

/** TES-815: one field of a proposal: `key` is unique in the list (a path, or a document and a path). */
export interface FieldChangeItem { key: string; label: string; path?: string; before: unknown; after: unknown; badge?: ReactNode
  /** TES-843: the document types a reference field may point to (the document picker's); default: the types it refers to now. */
  refTypes?: string[]
  /** TES-950: the field, for the titles of the parts of an object or a list (FieldDiff). */
  field?: DiffField
  /** TES-950: beside the label (Restore field), and a view of its own in place of the diff. */
  action?: ReactNode; content?: ReactNode; richText?: FieldDiffProps['richText'] }

/** TES-843: a value of references or images the person may edit (one, or a list); null for anything else. */
export const refsOf = (v: unknown): { kind: 'ref' | 'image'; many: boolean } | null => {
  const r = asRefs(v)
  if (!r?.length) return null
  return { kind: r[0].kind, many: Array.isArray(v) }
}
/**
 * TES-771: a proposed value the person may edit before approving: text (a string, a number, Portable Text as its text).
 * TES-843: and references and images (one, or a list of them).
 */
export const editableChange = (c: Pick<FieldChangeItem, 'after'>) => typeof c.after === 'string' || typeof c.after === 'number' || !!refsOf(c.after)
/** Is an edited value the proposed one (text as its text, references and images as their JSON)? */
export const sameAsProposed = (edited: unknown, after: unknown) => (typeof edited === 'string' ? edited === asText(after) : JSON.stringify(edited) === JSON.stringify(after))

/**
 * TES-771: edit before approve. `values`: the edited value per key (text as a string; TES-843: references and images as
 * their value), absent: as proposed; `open`: the list shows the editors of the editable fields; `set(key, undefined)`
 * takes the proposed value back. `picked`: titles and thumbnails of what the person picked (the server's `refs` name
 * only what the proposal refers to). `private`: the document is private, so the image picker says which files stay
 * public and uploads private ones (AssetPickerDialog, as in the editor).
 */
export interface FieldEditing { open: boolean; values: Readonly<Record<string, unknown>>; set: (key: string, value: unknown, picked?: DiffRefs) => void; picked?: DiffRefs; disabled?: boolean; private?: boolean }

/**
 * TES-843: references or images being edited: each chip can be removed; one value is replaced with Change, a list gets
 * Add. Documents come from the document picker (of `types`), images from the media library. Items keep their keys.
 */
function RefsEditor({ value, kind, many, types, refs, label, disabled, private: isPrivate, onChange }: {
  value: unknown; kind: 'ref' | 'image'; many: boolean; types: string[]; refs?: DiffRefs; label: string; disabled?: boolean; private?: boolean
  onChange: (value: unknown, picked?: DiffRefs) => void
}) {
  const [library, setLibrary] = useState(false)
  const items = (Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]) as Record<string, unknown>[]
  const list = asRefs(value) ?? []
  const make = (id: string, base?: Record<string, unknown>): Record<string, unknown> => {
    const keep = base ? Object.fromEntries(Object.entries(base).filter(([k]) => !['_ref', 'asset', 'hotspot', 'crop', '_weak'].includes(k))) : {}
    const v: Record<string, unknown> = kind === 'image' ? { _type: 'image', ...keep, asset: { _type: 'reference', _ref: id } } : { _type: 'reference', ...keep, _ref: id }
    return many && !v._key ? { ...v, _key: newKey() } : v
  }
  const emit = (next: Record<string, unknown>[], picked?: DiffRefs) => onChange(many ? next : next[0] ?? null, picked)
  const add = (id: string, ref: DiffRefs[string]) => {
    if (list.some((r) => r.id === id)) return
    emit(many ? [...items, make(id)] : [make(id, items[0])], { [id]: ref })
  }
  return (
    <div className="space-y-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-1.5" data-testid="proposal-edit-refs">
      <div className="flex flex-wrap gap-1.5">
        {list.map((r, i) => (
          <span key={`${r.id}-${i}`} className="inline-flex max-w-full min-w-0 items-center gap-0.5">
            <RefChip r={r} refs={refs} tone="added" />
            <Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" disabled={disabled} aria-label={`Remove ${refs?.[r.id]?.title ?? r.id}`}
              onClick={() => emit(items.filter((_, j) => j !== i))} data-testid="proposal-edit-ref-remove"><X /></Button>
          </span>
        ))}
        {!list.length && <span className="px-1 text-xs text-muted-foreground italic">Cleared</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {kind === 'image'
          ? <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={() => setLibrary(true)} data-testid="proposal-edit-image">{many || !list.length ? <Plus /> : <Replace />}{many || !list.length ? 'Add an image' : 'Change image'}</Button>
          : <DocumentPicker types={types.length ? types : undefined} value="" label={`${many || !list.length ? 'Add to' : 'Change'} ${label}`} emptyLabel={many || !list.length ? 'Add a document…' : 'Change to…'} className="h-7 w-auto max-w-64 text-xs"
              onChange={(id, doc) => { if (id && doc) add(id, { title: doc.title, type: doc.type }) }} />}
      </div>
      {kind === 'image' && <AssetPickerDialog private={isPrivate} open={library} onOpenChange={setLibrary} kind="image"
        onSelect={(a) => { add(a._id, { title: a.title || a.originalFilename || a._id, type: a._type, ...(a.url ? { url: a.url } : {}) }); setLibrary(false) }} />}
    </div>
  )
}

const NONE: ReadonlySet<string> = new Set()
/**
 * TES-815: which fields of a proposal the person keeps (all at first): the checkboxes' state and what to apply. A new
 * `scope` (another proposal, a regenerated suggestion) starts again with every field ticked.
 */
export function useFieldSelection(keys: readonly string[], scope?: unknown) {
  const [state, setState] = useState<{ scope: unknown; skipped: ReadonlySet<string> }>({ scope, skipped: NONE })
  const skipped = Object.is(state.scope, scope) ? state.skipped : NONE
  const kept = keys.filter((k) => !skipped.has(k))
  const toggle = (key: string, on: boolean) => setState((s) => {
    const n = new Set(Object.is(s.scope, scope) ? s.skipped : NONE)
    if (on) n.delete(key); else n.add(key)
    return { scope, skipped: n }
  })
  /** The kept keys when some were unticked; undefined when all are kept (apply the proposal as a whole). */
  const partial = kept.length < keys.length ? kept : undefined
  return { skipped, kept, toggle, partial }
}

/**
 * TES-815: the changed fields of a proposal, a FieldDiff each. `selection`: a checkbox per field, the unticked ones
 * dimmed (Apply writes the ticked ones); `notApplied`: fields an applied proposal left out. `size` "md" is the dialog's
 * (labels with the field path), "sm" the chat card's.
 */
export function FieldChangeList({ changes, selection, notApplied, edited, editing, refs: given, max = 12, size = 'sm', idPrefix, className, layout = 'list', sides, dataset }: {
  changes: FieldChangeItem[]
  selection?: { skipped: ReadonlySet<string>; toggle: (key: string, on: boolean) => void; disabled?: boolean }
  notApplied?: ReadonlySet<string> | null
  /** TES-771: fields a person changed before the proposal was applied (a decided proposal's editedPaths). */
  edited?: ReadonlySet<string> | null
  /** TES-771: edit before approve (see FieldEditing). */
  editing?: FieldEditing
  /** TES-771: titles and image URLs of the references and images in the values. */
  refs?: DiffRefs
  max?: number; size?: 'sm' | 'md'; idPrefix: string; className?: string
  /** TES-950: "cards" gives each field a card with its label as the header (the document history). */
  layout?: 'list' | 'cards'
  /** TES-950: what the two sides are called; a proposal's by default. */
  sides?: DiffSides
  /** TES-950: the dataset the changes are from, when it is not the open one (for the titles of references). */
  dataset?: string
}) {
  const cards = layout === 'cards'
  // The titles of what the values refer to: the server's, or one query for all of them with this person's access.
  const found = useDiffRefs(given ? null : changes.map((c) => [c.before, c.after]), dataset)
  const refs = given ?? found
  return (
    <ul className={cn(cards ? 'space-y-3' : size === 'md' ? 'space-y-4' : 'space-y-2.5', className)}>
      {changes.slice(0, max).map((c) => {
        const off = selection ? selection.skipped.has(c.key) : !!notApplied?.has(c.key)
        const id = `${idPrefix}-${c.key}`
        const changedByPerson = !!editing && editing.values[c.key] !== undefined && !sameAsProposed(editing.values[c.key], c.after)
        const editOpen = !!editing?.open && !off && editableChange(c)
        const refKind = refsOf(c.after)
        const allRefs = editing?.picked ? { ...refs, ...editing.picked } : refs
        if (cards) {
          return (
            <li key={c.key} className="overflow-hidden rounded-lg border bg-card" data-testid="proposal-change" data-path={c.path ?? c.key}>
              <div className="flex min-h-10 items-center gap-2 border-b bg-muted/40 py-1 pr-1.5 pl-4">
                <h4 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium"><span className="truncate" title={c.label}>{c.label}</span>{c.badge}</h4>
                {c.action}
              </div>
              <div className="px-4 py-3">{c.content ?? <FieldDiff before={c.before} after={c.after} refs={allRefs} field={c.field} sides={sides} richText={c.richText} bare />}</div>
            </li>
          )
        }
        return (
          <li key={c.key} className="space-y-1" data-testid="proposal-change" data-path={c.path ?? c.key} data-skipped={off || undefined}>
            <div className="flex min-w-0 items-center gap-2">
              {selection && <Checkbox id={id} checked={!off} onCheckedChange={(v) => selection.toggle(c.key, v === true)} disabled={selection.disabled} aria-label={`Apply ${c.label}`} data-testid="proposal-keep" />}
              <label htmlFor={selection ? id : undefined} className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5', size === 'md' ? 'text-sm font-medium' : 'text-xs font-medium text-muted-foreground', off && 'line-through')}>
                <span className="truncate">{c.label}</span>
                {size === 'md' && c.path && <code className="truncate font-mono text-xs font-normal text-muted-foreground">{c.path}</code>}
                {c.badge}
                {(changedByPerson || edited?.has(c.key)) && <span className="rounded bg-muted px-1 text-[10px] font-normal text-muted-foreground no-underline" data-testid="proposal-edited">Edited</span>}
              </label>
              {off && !selection && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">Not applied</span>}
              {changedByPerson && !off && <Button type="button" variant="ghost" size="sm" className="ml-auto h-6 px-1.5 text-[11px]" disabled={editing!.disabled} onClick={() => editing!.set(c.key, undefined)}
                data-testid="proposal-edit-reset"><RotateCcw className="size-3" aria-hidden />As proposed</Button>}
            </div>
            {editOpen && refKind
              ? <RefsEditor value={editing!.values[c.key] !== undefined ? editing!.values[c.key] : c.after} kind={refKind.kind} many={refKind.many} label={c.label} refs={allRefs} disabled={editing!.disabled} private={editing!.private}
                  types={c.refTypes ?? [...new Set([...(asRefs(c.before) ?? []), ...(asRefs(c.after) ?? [])].map((r) => refs?.[r.id]?.type).filter((t): t is string => !!t))]}
                  onChange={(v, picked) => editing!.set(c.key, v, picked)} />
              : editOpen
              ? <Textarea value={String(editing!.values[c.key] ?? asText(c.after) ?? '')} onChange={(e) => editing!.set(c.key, e.target.value)} disabled={editing!.disabled} rows={Math.min(8, Math.max(2, Math.ceil(String(editing!.values[c.key] ?? c.after ?? '').length / 70)))}
                  className="text-xs" aria-label={`Edit ${c.label}`} data-testid="proposal-edit-value" />
              : <FieldDiff before={c.before} after={changedByPerson ? editing!.values[c.key] : c.after} refs={allRefs} field={c.field} label={c.label} sides={sides} richText={c.richText} className={cn(off && 'opacity-50')} />}
          </li>
        )
      })}
      {changes.length > max && <li className="text-xs text-muted-foreground">and {changes.length - max} more fields</li>}
    </ul>
  )
}
