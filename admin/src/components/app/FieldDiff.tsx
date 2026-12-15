// TES-770: one diff of a field value everywhere a change waits for a person (the assistant's proposals, agent runs in
// Tasks, AI actions): text as words removed and added in place (the word diff of @separecms/pt-diff, the one of a
// document's history), rich text as its plain text, and any other value as before and after. WordDiff is the words
// part, shared with the history's rich-text view (screens/editor/PtDiffView.tsx). TES-815: FieldChangeList is the list of
// a proposal's fields (a FieldDiff each, a checkbox each when the person may keep some), shared by the assistant's
// proposal cards and the editor's AI assist dialog. TES-771: references and images as chips with the titles and
// thumbnails the server resolved for the viewer (`refs`), and edit before approve: a text field of the list becomes a
// text area the person changes before approving (`editing`). Used by the review inbox (Tasks › AI proposals) too.
import { useState, type ReactNode } from 'react'
import { diffWords, type WordOp } from '@separecms/pt-diff'
import { FileText, ImageIcon, RotateCcw } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { thumb } from '@/lib/asset-urls'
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
const json = (v: unknown) => (v === null || v === undefined || v === '' ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2))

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
function RefChip({ r, refs, tone }: { r: Ref; refs?: DiffRefs; tone: 'removed' | 'added' }) {
  const x = refs?.[r.id]
  const Icon = r.kind === 'image' ? ImageIcon : FileText
  return (
    <span className={cn('inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-background py-0.5 pr-2 pl-0.5 text-xs', tone === 'removed' && 'line-through decoration-destructive/60 opacity-70')}
      data-testid="field-diff-ref" data-ref={r.id} title={x ? `${x.title} (${x.type})` : r.id}>
      {r.kind === 'image' && x?.url ? <img src={thumb(x.url, 128)} alt="" className="size-12 shrink-0 rounded border bg-muted object-cover" loading="lazy" />
        : <span className="flex size-6 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground"><Icon className="size-3.5" aria-hidden /></span>}
      <span className="truncate">{x?.title ?? <span className="font-mono">{r.id}</span>}</span>
    </span>
  )
}

/** The change of one field: before and after in place for text, side by side otherwise. */
export function FieldDiff({ before, after, refs, className }: { before: unknown; after: unknown; /** TES-771: titles and image URLs of what the values refer to */ refs?: DiffRefs; className?: string }) {
  const rb = asRefs(before), ra = asRefs(after)
  if (rb && ra && (rb.length || ra.length)) {
    return (
      <div className={cn('grid gap-1.5', className)} data-testid="field-diff" data-kind="refs">
        {rb.length > 0 && <div className="flex flex-wrap gap-1.5 rounded-md border border-red-500/20 bg-red-500/5 p-1.5"><span className="sr-only">Current: </span>{rb.map((r, i) => <RefChip key={i} r={r} refs={refs} tone="removed" />)}</div>}
        <div className={cn('flex flex-wrap gap-1.5 rounded-md border p-1.5', ra.length ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-dashed')}>
          <span className="sr-only">Proposed: </span>{ra.length ? ra.map((r, i) => <RefChip key={i} r={r} refs={refs} tone="added" />) : <span className="px-1 text-xs text-muted-foreground italic">Cleared</span>}
        </div>
      </div>
    )
  }
  const b = asText(before), a = asText(after)
  if (b !== null && a !== null) {
    if (!a) {
      return (
        <div className={cn('max-h-40 overflow-y-auto rounded-md border border-dashed p-2 text-xs', className)} data-testid="field-diff" data-kind="cleared">
          {b && <del className="block text-muted-foreground decoration-red-500/40 whitespace-pre-wrap [overflow-wrap:anywhere]"><span className="sr-only">Removed: </span>{b}</del>}
          <span className="text-muted-foreground italic">Cleared</span>
        </div>
      )
    }
    return (
      <div className={cn('max-h-48 overflow-y-auto rounded-md border bg-muted/20 p-2', className)} data-testid="field-diff" data-kind={b ? 'text' : 'added'}>
        <WordDiff words={b ? diffWords(b, a) : [{ op: '+', text: a }]} className="text-xs" />
      </div>
    )
  }
  const jb = json(before), ja = json(after)
  return (
    <div className={cn('grid gap-1.5', className)} data-testid="field-diff" data-kind="value">
      {jb && <div className="max-h-32 overflow-y-auto rounded-md border border-red-500/20 bg-red-500/5 p-2 text-xs whitespace-pre-wrap"><span className="sr-only">Current: </span><del className="text-muted-foreground decoration-red-500/40">{jb}</del></div>}
      <div className={cn('max-h-40 overflow-y-auto rounded-md border p-2 text-xs whitespace-pre-wrap', ja ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-dashed')}>
        <span className="sr-only">Proposed: </span>{ja ? <ins className="no-underline">{ja}</ins> : <span className="text-muted-foreground italic">Cleared</span>}
      </div>
    </div>
  )
}

/** TES-815: one field of a proposal: `key` is unique in the list (a path, or a document and a path). */
export interface FieldChangeItem { key: string; label: string; path?: string; before: unknown; after: unknown; badge?: ReactNode }

/** TES-771: a proposed value the person may edit before approving: text (a string, a number, Portable Text as its text). */
export const editableChange = (c: Pick<FieldChangeItem, 'after'>) => typeof c.after === 'string' || typeof c.after === 'number'

/**
 * TES-771: edit before approve. `values`: the edited text per key (absent: as proposed); `open`: the list shows text
 * areas for the editable fields; `set(key, undefined)` takes the proposed value back.
 */
export interface FieldEditing { open: boolean; values: Readonly<Record<string, string>>; set: (key: string, value: string | undefined) => void; disabled?: boolean }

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
export function FieldChangeList({ changes, selection, notApplied, edited, editing, refs, max = 12, size = 'sm', idPrefix, className }: {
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
}) {
  return (
    <ul className={cn(size === 'md' ? 'space-y-4' : 'space-y-2.5', className)}>
      {changes.slice(0, max).map((c) => {
        const off = selection ? selection.skipped.has(c.key) : !!notApplied?.has(c.key)
        const id = `${idPrefix}-${c.key}`
        const changedByPerson = !!editing && editing.values[c.key] !== undefined && editing.values[c.key] !== asText(c.after)
        const editOpen = !!editing?.open && !off && editableChange(c)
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
            {editOpen
              ? <Textarea value={editing!.values[c.key] ?? asText(c.after) ?? ''} onChange={(e) => editing!.set(c.key, e.target.value)} disabled={editing!.disabled} rows={Math.min(8, Math.max(2, Math.ceil(String(editing!.values[c.key] ?? c.after ?? '').length / 70)))}
                  className="text-xs" aria-label={`Edit ${c.label}`} data-testid="proposal-edit-value" />
              : <FieldDiff before={c.before} after={changedByPerson ? editing!.values[c.key] : c.after} refs={refs} className={cn(off && 'opacity-50')} />}
          </li>
        )
      })}
      {changes.length > max && <li className="text-xs text-muted-foreground">and {changes.length - max} more fields</li>}
    </ul>
  )
}
