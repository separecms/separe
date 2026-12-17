// TES-857: values without code. The catalogue of what a step (or the trigger) can use, in words: the trigger's event
// and its document's fields, earlier steps' results by their titles, variables and the loop's item; the "Insert value"
// picker; and the text field that shows inserted values as chips. A chip is a placeholder `{{ $… }}` in the stored text
// (@separecms/automation-values), so agents and the engine read the same string.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Braces, CornerDownLeft } from 'lucide-react'
import { joinParts, onlyPlaceholder, textParts, type TextPart, type ValueKind } from '@separecms/automation-values'
import { useProject } from '@/lib/project'
import { fieldTitle, documentTypes, resolveFields } from '@/lib/schema'
import { formTypes } from '@/lib/forms'
import { sentenceCase } from '@/lib/labels'
import type { FieldDef, SchemaDef } from '@/lib/types'
import type { Step, StepTypeMeta, TriggerTypeMeta } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { earlierSteps, enclosingLoops, TRIGGER, type Def } from './graph'

// ---------------------------------------------------------------- the catalogue

export interface ValueEntry {
  /** The expression the placeholder holds ("$trigger.document.title"). */
  expr: string
  /** Its name in its group ("Title"), and the path of names for nested ones ("SEO › Description"). */
  label: string
  /** The group's short name for chips ("Document"). */
  short: string
  kind: ValueKind
  depth: number
  hint?: string
}
export interface ValueGroup { id: string; title: string; entries: ValueEntry[] }

type JSchema = { type?: string | string[]; title?: string; description?: string; properties?: Record<string, JSchema>; items?: JSchema; format?: string; enum?: unknown[] }
const jsonKind = (s: JSchema | undefined): ValueKind => {
  const t = Array.isArray(s?.type) ? s!.type.find((x) => x !== 'null') : s?.type
  if (s?.format === 'date-time' || s?.format === 'date') return 'date'
  return t === 'string' ? 'text' : t === 'number' || t === 'integer' ? 'number' : t === 'boolean' ? 'boolean' : t === 'array' ? 'list' : 'any'
}
const FIELD_KIND: Record<string, ValueKind> = {
  string: 'text', text: 'text', slug: 'text', email: 'text', url: 'text', color: 'text', number: 'number', boolean: 'boolean', date: 'date', datetime: 'date',
  array: 'list', tags: 'list', reference: 'text', blockContent: 'text', portableText: 'text',
}
export const fieldKind = (f: Pick<FieldDef, 'type'>): ValueKind => FIELD_KIND[f.type] ?? 'any'
const ident = (k: string) => (/^[A-Za-z_]\w*$/.test(k) ? `.${k}` : `[${JSON.stringify(k)}]`)

/** The fields of document types as entries under a prefix ("$trigger.document"), one level into objects. */
export function fieldEntries(schema: SchemaDef, types: string[], prefix: string, short: string, depth = 1): ValueEntry[] {
  const out: ValueEntry[] = []
  const seen = new Set<string>()
  const defs = types.length ? schema.types.filter((t) => types.includes(t.name)) : documentTypes(schema)
  const add = (fields: FieldDef[] | undefined, path: string, names: string[], d: number) => {
    for (const f of fields ?? []) {
      if (f.hidden === true || f.type === 'image' || f.type === 'file') continue
      const p = `${path}${ident(f.name)}`
      if (seen.has(p)) continue
      seen.add(p)
      const label = [...names, fieldTitle(f)].join(' › ')
      out.push({ expr: p, label, short, kind: fieldKind(f), depth: d })
      const sub = f.type === 'object' || f.fields ? resolveFields(f, schema) : []
      if (sub.length && d < 2) add(sub, p, [...names, fieldTitle(f)], d + 1)
    }
  }
  for (const t of defs.slice(0, 12)) add(t.fields, prefix, [], depth)
  return out
}

/** The fields of document types as relative paths (a document condition reads its own fields: "seo.description"). */
export function ownFieldEntries(schema: SchemaDef, types: string[]): ValueEntry[] {
  const meta: ValueEntry[] = [
    { expr: '_updatedAt', label: 'Last changed', short: 'Document', kind: 'date', depth: 1 },
    { expr: '_createdAt', label: 'Created', short: 'Document', kind: 'date', depth: 1 },
  ]
  return [...fieldEntries(schema, types, '', 'Document').map((e) => ({ ...e, expr: e.expr.replace(/^\./, '') })), ...meta]
}

function schemaEntries(s: JSchema | undefined, prefix: string, short: string, names: string[] = [], depth = 1, out: ValueEntry[] = []): ValueEntry[] {
  for (const [k, sub] of Object.entries(s?.properties ?? {})) {
    if (k === 'type' && prefix === '$trigger') continue
    const label = [...names, sub.title ?? sentenceCase(k)].join(' › ')
    out.push({ expr: `${prefix}${ident(k)}`, label, short, kind: jsonKind(sub), depth, hint: sub.title ? undefined : sub.description })
    if (sub.properties && depth < 2 && !['document', 'before', 'submission', 'first'].includes(k)) schemaEntries(sub, `${prefix}${ident(k)}`, short, [...names, sub.title ?? sentenceCase(k)], depth + 1, out)
  }
  return out
}

const DOC_KEYS: Record<string, string> = { document: 'The document', before: 'The document before the change', submission: 'The submission' }

/** The document types a trigger is about: its types, or the form for form triggers. */
export function triggerDocTypes(t: Def['trigger'], schema: SchemaDef): { types: string[]; form: boolean } {
  const tt = t as { types?: string[]; form?: string }
  if (t.type === 'form.submitted' || t.type === 'submission.status' || t.type === 'submission.assigned') return { types: tt.form ? [tt.form] : formTypes(schema).map((x) => x.name), form: true }
  return { types: tt.types ?? [], form: false }
}

/** The type a content.find step returns, when the step is one. */
const foundType = (s: Step | undefined) => (s?.type === 'content.find' && typeof (s.with as { type?: unknown })?.type === 'string' ? (s.with as { type: string }).type : null)

/** Everything a step (or the trigger, at = TRIGGER) can use, grouped. */
export function valueCatalog(def: Def, at: string, stepTypes: StepTypeMeta[], triggerTypes: TriggerTypeMeta[], schema: SchemaDef): ValueGroup[] {
  const metas = new Map(stepTypes.map((m) => [m.type, m]))
  const tmeta = triggerTypes.find((x) => x.type === def.trigger.type)
  const groups: ValueGroup[] = []
  // The trigger: its event, and the document or submission with the fields of its types.
  const scope = tmeta?.scopeSchema as JSchema | undefined
  const trig: ValueEntry[] = []
  const { types, form } = triggerDocTypes(def.trigger, schema)
  for (const [k, sub] of Object.entries(scope?.properties ?? {})) {
    if (k === 'type') continue
    const base = `$trigger${ident(k)}`
    if (k in DOC_KEYS) {
      const short = k === 'submission' ? 'Submission' : k === 'before' ? 'Before' : 'Document'
      trig.push({ expr: base, label: DOC_KEYS[k], short, kind: 'any', depth: 0 })
      trig.push(...fieldEntries(schema, types, base, short))
      if (!form) trig.push({ expr: `${base}._updatedAt`, label: 'Last changed', short, kind: 'date', depth: 1 })
      continue
    }
    if (k === 'input' && def.trigger.type !== 'incoming') {
      const input = (def.trigger as { input?: JSchema }).input
      if (input?.properties) { trig.push({ expr: base, label: 'What was entered', short: 'Input', kind: 'any', depth: 0 }); schemaEntries(input, base, 'Input', [], 1, trig); continue }
    }
    trig.push({ expr: base, label: sub.title ?? sentenceCase(k), short: 'Trigger', kind: jsonKind(sub), depth: 0, hint: sub.title ? undefined : sub.description })
    if (sub.properties) schemaEntries(sub, base, sub.title ?? 'Trigger', [], 1, trig)
  }
  groups.push({ id: 'trigger', title: tmeta ? `When: ${tmeta.title}` : 'The trigger', entries: trig })
  if (at === TRIGGER) return groups
  // Earlier steps' results, by the steps' titles.
  for (const id of earlierSteps(def, at, metas)) {
    const s = def.steps.find((x) => x.id === id)!
    const m = metas.get(s.type)
    const name = s.title || m?.title || id
    const out = m?.outputSchema as JSchema | undefined
    if (!out?.properties || !Object.keys(out.properties).length) continue
    const entries: ValueEntry[] = []
    for (const [k, sub] of Object.entries(out.properties)) {
      if (['mocked', 'dryRun', 'explain'].includes(k)) continue
      const base = `$steps.${id}${ident(k)}`
      entries.push({ expr: base, label: sub.title ?? sentenceCase(k), short: name, kind: jsonKind(sub), depth: 1, hint: sub.title ? undefined : sub.description })
      const ft = foundType(s)
      if (k === 'first' && ft) entries.push(...fieldEntries(schema, [ft], base, name, 2))
      else if (sub.properties) schemaEntries(sub, base, name, [sub.title ?? sentenceCase(k)], 2, entries)
    }
    groups.push({ id: `step:${id}`, title: `From: ${name}`, entries })
  }
  // The item of each loop around this step.
  for (const loop of enclosingLoops(def, at, metas)) {
    const s = def.steps.find((x) => x.id === loop)!
    const items = typeof (s.with as { items?: unknown })?.items === 'string' ? onlyPlaceholder((s.with as { items: string }).items) : null
    const src = items ? /^\$steps\.([A-Za-z]\w*)\.documents$/.exec(items)?.[1] : null
    const ft = src ? foundType(def.steps.find((x) => x.id === src)) : null
    const entries: ValueEntry[] = [{ expr: '$item', label: 'The current item', short: 'Item', kind: 'any', depth: 0 }]
    if (ft) entries.push(...fieldEntries(schema, [ft], '$item', 'Item'), { expr: '$item._id', label: 'Id', short: 'Item', kind: 'text', depth: 1 })
    entries.push({ expr: '$index', label: 'Its number (from 0)', short: 'Item', kind: 'number', depth: 1 })
    groups.push({ id: `loop:${loop}`, title: `Each item of: ${s.title || 'For each item'}`, entries })
  }
  // Variables of "Remember values" steps.
  const vars = new Set<string>()
  for (const s of def.steps) if (s.type === 'set' && s.id !== at) Object.keys(s.with ?? {}).forEach((k) => vars.add(k))
  if (vars.size) groups.push({ id: 'vars', title: 'Remembered values', entries: [...vars].map((v) => ({ expr: `$vars${ident(v)}`, label: v, short: 'Value', kind: 'any' as ValueKind, depth: 1 })) })
  groups.push({ id: 'run', title: 'This automation', entries: [
    { expr: '$automation.title', label: 'Its name', short: 'Automation', kind: 'text', depth: 1 },
    { expr: '$run.id', label: 'Run id', short: 'Run', kind: 'text', depth: 1 },
    { expr: '$trigger.at', label: 'When it started', short: 'Run', kind: 'date', depth: 1 },
  ] })
  return groups
}

/** The values of an event a step waits for ($event, in the shape of that trigger's event). */
export function eventGroup(event: Def['trigger'], def: Def, stepTypes: StepTypeMeta[], triggerTypes: TriggerTypeMeta[], schema: SchemaDef): ValueGroup | null {
  const [g] = valueCatalog({ ...def, trigger: event }, TRIGGER, stepTypes, triggerTypes, schema)
  if (!g) return null
  return { id: 'event', title: 'The event it waits for', entries: g.entries.map((e) => ({ ...e, expr: e.expr.replace(/^\$trigger/, '$event'), short: `Event ${e.short.toLowerCase()}` })) }
}

/** Words for an expression: "Document › Title", else the expression itself. */
export function valueLabel(expr: string, groups: ValueGroup[]): string {
  const e = expr.trim()
  for (const g of groups) for (const v of g.entries) if (v.expr === e) return v.depth === 0 ? v.label : `${v.short} › ${v.label}`
  const m = /^coalesce\((.+),\s*"([^"]*)"\)$/.exec(e)
  if (m) return `${valueLabel(m[1], groups)} (or “${m[2]}”)`
  return e.replace(/^\$trigger\./, 'Trigger › ').replace(/^\$steps\.([A-Za-z]\w*)\./, '$1 › ')
}
export const valueKind = (expr: string, groups: ValueGroup[]): ValueKind => {
  for (const g of groups) for (const v of g.entries) if (v.expr === expr) return v.kind
  return 'any'
}

/** The catalogue of the step being edited, for every field in its form. */
export const ValuesCtx = createContext<ValueGroup[]>([])
export const useValues = () => useContext(ValuesCtx)
export function useValueCatalog(def: Def, at: string, stepTypes: StepTypeMeta[], triggerTypes: TriggerTypeMeta[]): ValueGroup[] {
  const p = useProject()
  return useMemo(() => valueCatalog(def, at, stepTypes, triggerTypes, p.schema), [def, at, stepTypes, triggerTypes, p.schema])
}

// ---------------------------------------------------------------- the picker

/** "Insert value": the catalogue in a searchable list; an expression for people who want one. */
export function ValueList({ groups, onPick, kinds, allowCustom = true, onRemove }: {
  groups: ValueGroup[]; onPick: (expr: string) => void; kinds?: ValueKind[]; allowCustom?: boolean; onRemove?: () => void
}) {
  const [custom, setCustom] = useState<string | null>(null)
  if (custom !== null) return (
    <form className="space-y-2 p-3" onSubmit={(e) => { e.preventDefault(); if (custom.trim()) onPick(custom.trim()) }}>
      <p className="text-sm font-medium">A GROQ expression</p>
      <Input autoFocus value={custom} onChange={(e) => setCustom(e.target.value)} placeholder='coalesce($trigger.document.title, "Untitled")' className="font-mono text-xs" aria-label="Expression" />
      <p className="text-xs text-muted-foreground">Read values with <code>$trigger</code>, <code>$steps.&lt;id&gt;</code>, <code>$vars</code> or <code>$item</code>.</p>
      <div className="flex justify-end gap-2"><Button type="button" size="sm" variant="ghost" onClick={() => setCustom(null)}>Back</Button><Button type="submit" size="sm" disabled={!custom.trim()}><CornerDownLeft />Insert</Button></div>
    </form>
  )
  const fits = (v: ValueEntry) => !kinds || v.kind === 'any' || kinds.includes(v.kind) || (kinds.includes('text') && v.kind !== 'list')
  return (
    <Command className="max-h-[min(26rem,60svh)]" data-testid="value-picker">
      <CommandInput placeholder="Search values: title, email, date…" />
      <CommandList className="max-h-none">
        <CommandEmpty>Nothing matches.</CommandEmpty>
        {groups.map((g) => {
          const entries = g.entries.filter(fits)
          if (!entries.length) return null
          return (
            <CommandGroup key={g.id} heading={g.title}>
              {entries.map((v) => (
                <CommandItem key={v.expr} value={`${g.title} ${v.label} ${v.expr}`} onSelect={() => onPick(v.expr)} data-value-expr={v.expr} className="gap-2">
                  <span className={cn('min-w-0 flex-1 truncate', v.depth === 0 && 'font-medium')} style={{ paddingLeft: Math.max(0, v.depth - 1) * 12 }}>{v.label}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{KIND_WORD[v.kind]}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )
        })}
        {(allowCustom || onRemove) && <CommandSeparator />}
        {(allowCustom || onRemove) && (
          <CommandGroup>
            {onRemove && <CommandItem value="__remove remove this value" onSelect={onRemove}>Remove this value</CommandItem>}
            {allowCustom && <CommandItem value="__custom write an expression groq" onSelect={() => setCustom('')}><Braces />Write an expression…</CommandItem>}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  )
}
const KIND_WORD: Record<ValueKind, string> = { text: 'Text', number: 'Number', boolean: 'Yes / no', date: 'Date', list: 'List', any: '' }

/** A button that opens the value list and gives the picked expression. */
export function InsertValueButton({ onPick, kinds, disabled, label = 'Insert a value', compact }: { onPick: (expr: string) => void; kinds?: ValueKind[]; disabled?: boolean; label?: string; compact?: boolean }) {
  const groups = useValues()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Button type="button" size={compact ? 'icon-sm' : 'sm'} variant="outline" disabled={disabled} aria-label={label} title={label} onClick={() => setOpen(true)} data-testid="insert-value">
          <Braces />{!compact && 'Insert value'}
        </Button>
      </PopoverAnchor>
      <PopoverContent align="end" className="w-80 p-0">
        <ValueList groups={groups} kinds={kinds} onPick={(e) => { setOpen(false); onPick(e) }} />
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------- text with chips

const ZW = '​'
const CHIP = 'mx-0.5 inline-flex max-w-full cursor-pointer items-center rounded-md border border-primary/25 bg-primary/10 px-1.5 align-baseline text-[0.8125rem] leading-5 font-medium text-primary select-none hover:bg-primary/15 dark:bg-primary/20'

function chipNode(expr: string, label: string): HTMLSpanElement {
  const el = document.createElement('span')
  el.contentEditable = 'false'
  el.dataset.expr = expr
  el.className = CHIP
  el.textContent = label
  el.title = `{{ ${expr} }}`
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', `Value: ${label}`)
  return el
}
function serialize(root: HTMLElement): string {
  const parts: TextPart[] = []
  const walk = (n: Node, first: boolean) => {
    if (n.nodeType === Node.TEXT_NODE) { const t = (n.textContent ?? '').replaceAll(ZW, ''); if (t) parts.push({ text: t }); return }
    if (!(n instanceof HTMLElement)) return
    if (n.dataset.expr) { parts.push({ expr: n.dataset.expr }); return }
    if (n.tagName === 'BR') { if (!n.dataset.tail) parts.push({ text: '\n' }); return }
    if ((n.tagName === 'DIV' || n.tagName === 'P') && !first) parts.push({ text: '\n' })
    n.childNodes.forEach((c, i) => walk(c, i === 0))
  }
  root.childNodes.forEach((c, i) => walk(c, i === 0))
  // Text a person typed with braces stays braces only when it is not a value: typed "{{ $x }}" becomes a value.
  const raw = parts.map((p) => ('expr' in p ? `{{ ${p.expr} }}` : p.text)).join('')
  return raw
}
function render(root: HTMLElement, value: string, label: (expr: string) => string) {
  root.replaceChildren()
  for (const p of textParts(value)) root.append('expr' in p ? chipNode(p.expr, label(p.expr)) : document.createTextNode(p.text))
  if (value.endsWith('\n')) { const br = document.createElement('br'); br.dataset.tail = '1'; root.append(br) }
}

/**
 * Text that can hold values: typing writes text, "Insert value" (or typing {{) adds a value as a chip, clicking a chip
 * changes or removes it, Backspace deletes it. The stored string has a placeholder per chip.
 */
export function ValueText({ id, value, onChange, multiline, placeholder, disabled, invalid, describedBy, label, rows = 4, kinds }: {
  id: string; value: string; onChange: (v: string | undefined) => void; multiline?: boolean; placeholder?: string; disabled?: boolean; invalid?: boolean
  describedBy?: string; label: string; rows?: number; kinds?: ValueKind[]
}) {
  const groups = useValues()
  const ref = useRef<HTMLDivElement>(null)
  const emitted = useRef<string | null>(null)
  const saved = useRef<Range | null>(null)
  const editing = useRef<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)
  const [empty, setEmpty] = useState(!value)
  const labelOf = useCallback((e: string) => valueLabel(e, groups), [groups])

  // Outside changes (undo, another field, the JSON view) re-render; our own edits do not (the caret stays put).
  useEffect(() => {
    if (!ref.current || value === emitted.current) return
    render(ref.current, value, labelOf)
    emitted.current = value
    setEmpty(!value)
  }, [value, labelOf])
  // Chip labels follow renamed steps and loaded schemas.
  useEffect(() => { ref.current?.querySelectorAll<HTMLElement>('[data-expr]').forEach((el) => { el.textContent = labelOf(el.dataset.expr!) }) }, [labelOf])

  const emit = () => {
    const s = serialize(ref.current!)
    emitted.current = s
    setEmpty(!s)
    onChange(s || undefined)
  }
  const keepRange = () => {
    const sel = window.getSelection()
    if (sel?.rangeCount && ref.current?.contains(sel.anchorNode)) saved.current = sel.getRangeAt(0).cloneRange()
  }
  const insertAt = (node: Node) => {
    const root = ref.current!
    let range = saved.current
    if (!range || !root.contains(range.startContainer)) { range = document.createRange(); range.selectNodeContents(root); range.collapse(false) }
    range.deleteContents()
    range.insertNode(node)
    const after = document.createTextNode(ZW)
    node.parentNode!.insertBefore(after, node.nextSibling)
    range = document.createRange()
    range.setStart(after, 1); range.collapse(true)
    const sel = window.getSelection()
    sel?.removeAllRanges(); sel?.addRange(range)
    saved.current = range.cloneRange()
  }
  const pick = (expr: string) => {
    setOpen(false)
    if (editing.current) { editing.current.dataset.expr = expr; editing.current.textContent = labelOf(expr); editing.current.title = `{{ ${expr} }}`; editing.current = null }
    else { ref.current!.focus(); insertAt(chipNode(expr, labelOf(expr))) }
    emit()
  }
  /** Back in the text where the caret was (closing the list with Escape). */
  const refocus = () => requestAnimationFrame(() => {
    const root = ref.current
    if (!root || root.contains(document.activeElement)) return
    root.focus()
    const r = saved.current
    if (r && root.contains(r.startContainer)) { const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(r) }
  })
  const remove = () => { setOpen(false); editing.current?.remove(); editing.current = null; emit(); ref.current?.focus() }
  const insertText = (text: string) => {
    const sel = window.getSelection()
    if (!sel?.rangeCount) return
    const range = sel.getRangeAt(0)
    range.deleteContents()
    const node = document.createTextNode(text)
    range.insertNode(node)
    // A line break at the very end needs a trailing <br> to show the new line.
    if (text.endsWith('\n') && !node.nextSibling) { const br = document.createElement('br'); br.dataset.tail = '1'; node.after(br) }
    range.setStartAfter(node); range.collapse(true)
    sel.removeAllRanges(); sel.addRange(range)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (multiline && !e.metaKey && !e.ctrlKey) { insertText('\n'); emit() }
    }
  }
  const onInput = () => {
    // Typing {{ opens the list of values (the braces go away).
    const sel = window.getSelection()
    const n = sel?.anchorNode
    if (n?.nodeType === Node.TEXT_NODE && sel!.anchorOffset >= 2 && n.textContent!.slice(sel!.anchorOffset - 2, sel!.anchorOffset) === '{{') {
      const o = sel!.anchorOffset
      n.textContent = n.textContent!.slice(0, o - 2) + n.textContent!.slice(o)
      const r = document.createRange(); r.setStart(n, o - 2); r.collapse(true)
      sel!.removeAllRanges(); sel!.addRange(r)
      saved.current = r.cloneRange()
      editing.current = null
      setOpen(true)
    }
    emit()
  }
  const onClick = (e: React.MouseEvent) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-expr]')
    if (!chip || disabled) return
    editing.current = chip
    setOpen(true)
  }
  const onBlur = () => {
    keepRange()
    // Placeholders typed by hand become chips once the field is left.
    const s = serialize(ref.current!)
    if (textParts(s).some((p) => 'expr' in p) && ref.current!.querySelectorAll('[data-expr]').length !== textParts(s).filter((p) => 'expr' in p).length) render(ref.current!, s, labelOf)
  }
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) { editing.current = null; refocus() } }}>
      <PopoverAnchor asChild>
        <div className={cn('group/vt relative flex items-start rounded-md border bg-transparent shadow-xs transition-[color,box-shadow] dark:bg-input/30 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
          invalid && 'border-destructive ring-destructive/20 dark:ring-destructive/40', disabled && 'pointer-events-none opacity-50')}>
          <div
            ref={ref} id={id} role="textbox" aria-multiline={multiline || undefined} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid || undefined}
            contentEditable={!disabled} suppressContentEditableWarning tabIndex={disabled ? -1 : 0} spellCheck
            onInput={onInput} onKeyDown={onKeyDown} onKeyUp={keepRange} onMouseUp={keepRange} onBlur={onBlur} onClick={onClick}
            onPaste={(e) => { e.preventDefault(); insertText(e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').replace(multiline ? /$^/ : /\n+/g, ' ')); emit() }}
            onDrop={(e) => e.preventDefault()}
            data-value-text
            className={cn('min-w-0 flex-1 px-3 py-[0.4375rem] text-base leading-6 break-words whitespace-pre-wrap outline-none md:text-sm', multiline ? 'overflow-y-auto' : 'max-h-24 overflow-y-auto')}
            style={multiline ? { minHeight: `${rows * 1.5 + 0.875}rem`, maxHeight: '60vh' } : undefined}
          />
          {empty && placeholder && <span aria-hidden className="pointer-events-none absolute top-[0.4375rem] left-3 text-sm leading-6 text-muted-foreground">{placeholder}</span>}
          <Button type="button" size="icon-sm" variant="ghost" className="m-0.5 shrink-0 text-muted-foreground hover:text-foreground" disabled={disabled}
            aria-label={`${label}: insert a value`} title="Insert a value (or type {{)" data-testid="insert-value"
            onMouseDown={(e) => { e.preventDefault(); keepRange() }} onClick={() => { editing.current = null; setOpen(true) }}>
            <Braces />
          </Button>
        </div>
      </PopoverAnchor>
      <PopoverContent align="end" className="w-80 p-0" onCloseAutoFocus={(e) => e.preventDefault()}>
        <ValueList groups={groups} kinds={kinds} onPick={pick} onRemove={editing.current ? remove : undefined} />
      </PopoverContent>
    </Popover>
  )
}

/** The words of a stored text for summaries: placeholders as their labels in brackets. */
export function textSummary(s: string, groups: ValueGroup[]): string {
  return textParts(s).map((p) => ('expr' in p ? `[${valueLabel(p.expr, groups)}]` : p.text)).join('')
}
export { joinParts }
