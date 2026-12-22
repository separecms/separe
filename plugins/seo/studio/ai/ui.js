// Small form building blocks for the AI visibility pages (plain ES module, no JSX): labelled fields, switches, a
// segmented control, a rows editor and a debounce hook. Everything renders the Studio's shadcn/ui components.
import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { Button, Input, Label, Switch, Textarea, cn, icons } from '@separecms/studio'

export const icon = (name) => icons[name] ?? icons.Info

/** A value that settles `ms` after its last change (live previews). */
export function useDebounced(value, ms = 400) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/** Label, control, hint. `children` is a function of the control id. */
export function Field({ label, hint, children, className, id: given }) {
  const auto = useId()
  const id = given ?? auto
  return h('div', { className: cn('min-w-0 space-y-1.5', className) },
    label ? h(Label, { htmlFor: id, className: 'text-xs font-medium' }, label) : null,
    children(id, hint ? `${id}-hint` : undefined),
    hint ? h('p', { id: `${id}-hint`, className: 'text-xs text-muted-foreground' }, hint) : null)
}

/** A text input or textarea bound to a string. */
export function TextField({ label, hint, value, onChange, placeholder, disabled, multiline, rows = 3, mono, type = 'text', className, testId, inputRef }) {
  return h(Field, { label, hint, className }, (id, describedBy) => h(multiline ? Textarea : Input, {
    id, type: multiline ? undefined : type, value: value ?? '', placeholder, disabled, rows: multiline ? rows : undefined, ref: inputRef,
    'aria-describedby': describedBy, 'data-testid': testId,
    className: cn(mono && 'font-mono text-xs', multiline && 'min-h-0'),
    // The Studio's Textarea sizes to its content (field-sizing: content), which ignores `rows`: keep at least `rows`
    // lines (plus its padding and border), and grow with longer text.
    style: multiline ? { minHeight: `calc(${rows}lh + 1rem + 2px)` } : undefined,
    onChange: (e) => onChange(type === 'number' ? (e.target.value === '' ? undefined : Number(e.target.value)) : e.target.value),
  }))
}

/** A switch with its label and hint on the left. */
export function SwitchField({ label, hint, checked, onChange, disabled, testId }) {
  const id = useId()
  return h('div', { className: 'flex items-start justify-between gap-3' },
    h('div', { className: 'min-w-0 space-y-0.5' },
      h(Label, { htmlFor: id, className: 'text-sm font-normal' }, label),
      hint ? h('p', { className: 'text-xs text-muted-foreground' }, hint) : null),
    h(Switch, { id, checked: !!checked, onCheckedChange: onChange, disabled, 'data-testid': testId, className: 'mt-0.5 shrink-0' }))
}

/**
 * A row of mutually exclusive choices (radio group): arrow keys move between them, Enter/Space or a click chooses.
 * `options`: [{ value, label, hint? }].
 */
export function Segmented({ label, value, options, onChange, disabled, testId, className }) {
  const refs = useRef([])
  const at = Math.max(0, options.findIndex((o) => o.value === value))
  const move = (i) => { const n = (i + options.length) % options.length; onChange(options[n].value); refs.current[n]?.focus() }
  return h('div', {
    role: 'radiogroup', 'aria-label': label, 'data-testid': testId,
    className: cn('inline-flex max-w-full flex-wrap gap-1 rounded-lg border bg-muted/40 p-1', className),
    onKeyDown: (e) => {
      if (disabled) return
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(at + 1) }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(at - 1) }
    },
  }, options.map((o, i) => h('button', {
    key: o.value, type: 'button', role: 'radio', 'aria-checked': o.value === value, tabIndex: o.value === value ? 0 : -1, disabled,
    ref: (el) => { refs.current[i] = el }, title: o.hint, 'data-value': o.value,
    onClick: () => onChange(o.value),
    className: cn('min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50',
      o.value === value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'),
  }, o.label)))
}

/** Move an item of a list (keyboard reordering, drag and drop). */
export const moveItem = (list, from, to) => {
  if (to < 0 || to >= list.length || from === to) return list
  const next = list.slice()
  const [x] = next.splice(from, 1)
  next.splice(to, 0, x)
  return next
}

const key = () => Math.random().toString(36).slice(2, 10)

/**
 * Rows of small inputs (links, contacts, company ids): add, remove, move up and down. `columns`:
 * [{ key, label, placeholder?, type?, wide? }]. Rows keep a `_key`.
 */
export function RowsEditor({ rows, columns, onChange, addLabel = 'Add', disabled, testId, empty }) {
  const list = Array.isArray(rows) ? rows : []
  const set = (i, k, v) => onChange(list.map((r, j) => (j === i ? { ...r, [k]: v } : r)))
  return h('div', { className: 'space-y-2', 'data-testid': testId },
    !list.length && empty ? h('p', { className: 'text-xs text-muted-foreground' }, empty) : null,
    list.map((r, i) => h('div', { key: r._key ?? i, className: 'flex min-w-0 items-start gap-1.5 rounded-lg border bg-background p-2' },
      h('div', { className: 'grid min-w-0 flex-1 gap-1.5 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]' },
        columns.map((c) => h(Input, {
          key: c.key, value: r[c.key] ?? '', placeholder: c.placeholder ?? c.label, 'aria-label': `${c.label} ${i + 1}`, disabled, type: c.type ?? 'text',
          className: cn('h-8 text-sm', c.wide && 'sm:col-span-2'), onChange: (e) => set(i, c.key, e.target.value),
        }))),
      h('div', { className: 'flex shrink-0 flex-col gap-0.5 sm:flex-row' },
        h(Button, { type: 'button', size: 'icon-sm', variant: 'ghost', disabled: disabled || i === 0, 'aria-label': `Move row ${i + 1} up`, onClick: () => onChange(moveItem(list, i, i - 1)) }, h(icon('ArrowUp'))),
        h(Button, { type: 'button', size: 'icon-sm', variant: 'ghost', disabled: disabled || i === list.length - 1, 'aria-label': `Move row ${i + 1} down`, onClick: () => onChange(moveItem(list, i, i + 1)) }, h(icon('ArrowDown'))),
        h(Button, { type: 'button', size: 'icon-sm', variant: 'ghost', disabled, 'aria-label': `Remove row ${i + 1}`, onClick: () => onChange(list.filter((_, j) => j !== i)) }, h(icon('Trash2')))))),
    h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled, onClick: () => onChange([...list, { _key: key() }]) }, h(icon('Plus')), addLabel))
}

/** Toggle chips for a set of strings (document types of a section). */
export function Chips({ label, options, value, onChange, disabled, hint }) {
  const set = new Set(Array.isArray(value) ? value : [])
  return h('fieldset', { className: 'min-w-0 space-y-1.5' },
    h('legend', { className: 'text-xs font-medium' }, label),
    h('div', { className: 'flex flex-wrap gap-1.5' }, options.map((o) => h('button', {
      key: o, type: 'button', 'aria-pressed': set.has(o), disabled,
      className: cn('rounded-full border px-2.5 py-1 font-mono text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        set.has(o) ? 'border-primary bg-primary text-primary-foreground' : 'bg-background text-muted-foreground hover:text-foreground'),
      onClick: () => { const n = new Set(set); if (n.has(o)) n.delete(o); else n.add(o); onChange([...n]) },
    }, o))),
    hint ? h('p', { className: 'text-xs text-muted-foreground' }, hint) : null)
}

export const newKey = key
