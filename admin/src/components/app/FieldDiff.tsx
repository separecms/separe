// TES-770: one diff of a field value everywhere a change waits for a person (the assistant's proposals, agent runs in
// Tasks, AI actions): text as words removed and added in place (the word diff of @separecms/pt-diff, the one of a
// document's history), rich text as its plain text, and any other value as before and after. WordDiff is the words
// part, shared with the history's rich-text view (screens/editor/PtDiffView.tsx). TES-815: FieldChangeList is the list of
// a proposal's fields (a FieldDiff each, a checkbox each when the person may keep some), shared by the assistant's
// proposal cards and the editor's AI assist dialog.
import { useState, type ReactNode } from 'react'
import { diffWords, type WordOp } from '@separecms/pt-diff'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'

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
function asText(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v) && v.length && v.every(isBlock)) {
    return v.map((b) => b.children.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('')).join('\n\n')
  }
  return null
}
const json = (v: unknown) => (v === null || v === undefined || v === '' ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2))

/** The change of one field: before and after in place for text, side by side otherwise. */
export function FieldDiff({ before, after, className }: { before: unknown; after: unknown; className?: string }) {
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
export function FieldChangeList({ changes, selection, notApplied, max = 12, size = 'sm', idPrefix, className }: {
  changes: FieldChangeItem[]
  selection?: { skipped: ReadonlySet<string>; toggle: (key: string, on: boolean) => void; disabled?: boolean }
  notApplied?: ReadonlySet<string> | null
  max?: number; size?: 'sm' | 'md'; idPrefix: string; className?: string
}) {
  return (
    <ul className={cn(size === 'md' ? 'space-y-4' : 'space-y-2.5', className)}>
      {changes.slice(0, max).map((c) => {
        const off = selection ? selection.skipped.has(c.key) : !!notApplied?.has(c.key)
        const id = `${idPrefix}-${c.key}`
        return (
          <li key={c.key} className="space-y-1" data-testid="proposal-change" data-path={c.path ?? c.key} data-skipped={off || undefined}>
            <div className="flex min-w-0 items-center gap-2">
              {selection && <Checkbox id={id} checked={!off} onCheckedChange={(v) => selection.toggle(c.key, v === true)} disabled={selection.disabled} aria-label={`Apply ${c.label}`} data-testid="proposal-keep" />}
              <label htmlFor={selection ? id : undefined} className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5', size === 'md' ? 'text-sm font-medium' : 'text-xs font-medium text-muted-foreground', off && 'line-through')}>
                <span className="truncate">{c.label}</span>
                {size === 'md' && c.path && <code className="truncate font-mono text-xs font-normal text-muted-foreground">{c.path}</code>}
                {c.badge}
              </label>
              {off && !selection && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">Not applied</span>}
            </div>
            <FieldDiff before={c.before} after={c.after} className={cn(off && 'opacity-50')} />
          </li>
        )
      })}
      {changes.length > max && <li className="text-xs text-muted-foreground">and {changes.length - max} more fields</li>}
    </ul>
  )
}
