// 0.54 (TES-449): a note's own properties (`extraProperties`; TES-650: the built-in note type only, a project's pages
// have only their type's fields): free-form properties of one note. Each row's name opens a menu: rename, change the kind, move up or down, delete. Values
// are edited with the same compact inputs as schema properties (the field inputs with `variant="property"`); select
// and multi-select options live on the property and are created by typing a new one in the picker.
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Pencil, Target, Trash2, Type } from 'lucide-react'
import type { ExtraProperty, ExtraPropertyKind, FieldDef, ValidationIssue } from '@/lib/types'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useForm } from '../context'
import { FieldInput } from '../Field'
import { CompactReferences } from '../ReferenceInput'
import { SelectInput } from '../SelectInput'
import { EXTRA_KINDS, extraKindTitle, extraNameError, moveItem, retypeExtra, withExtraValue } from './model'
import { PropertyRow, rowHeadClass } from './PropertyRow'
import { EXTRA_ICON } from './icons'


/** TES-482: the document types a relation property can point to (form submissions are not pages to relate). */
export const relationTypes = (schema: { types: { name: string; type: string; title?: string; form?: unknown }[] } | undefined) =>
  (schema?.types ?? []).filter((t) => t.type === 'document' && !t.form)

/**
 * The rows of a document's per-document properties. `onChange` receives the whole new list (undefined when empty).
 * `renameKey`: the property just added, whose name opens for editing.
 */
export function ExtraProperties({ items, onChange, readOnly, renameKey, onRenamed, issuesFor }: {
  items: ExtraProperty[]
  onChange: (next: ExtraProperty[] | undefined) => void
  readOnly?: boolean
  renameKey?: string | null
  onRenamed?: () => void
  issuesFor?: (index: number) => ValidationIssue[]
}) {
  const set = (next: ExtraProperty[]) => onChange(next.length ? next : undefined)
  return (
    <>
      {items.map((prop, i) => (
        <ExtraRow key={prop._key} prop={prop} index={i} items={items} readOnly={readOnly} issues={issuesFor?.(i) ?? []}
          startRename={renameKey === prop._key} onRenamed={onRenamed}
          onChange={(p) => set(items.map((x) => (x._key === prop._key ? p : x)))}
          onMove={(to) => set(moveItem(items, i, to))}
          onDelete={() => set(items.filter((x) => x._key !== prop._key))} />
      ))}
    </>
  )
}

function ExtraRow({ prop, index, items, readOnly, issues, startRename, onRenamed, onChange, onMove, onDelete }: {
  prop: ExtraProperty; index: number; items: ExtraProperty[]; readOnly?: boolean; issues: ValidationIssue[]; startRename?: boolean; onRenamed?: () => void
  onChange: (p: ExtraProperty) => void; onMove: (to: number) => void; onDelete: () => void
}) {
  const f = useForm()
  const [renaming, setRenaming] = useState(!!startRename)
  useEffect(() => { if (startRename) setRenaming(true) }, [startRename])
  const id = `x-${prop._key}`
  const Icon = EXTRA_ICON[prop.kind] ?? Type
  const error = issues.some((i) => i.level === 'error')
  const name = renaming
    ? <RenameInput prop={prop} items={items} onDone={(n) => { setRenaming(false); onRenamed?.(); if (n !== null && n !== prop.name) onChange({ ...prop, name: n }) }} />
    : prop.name
  return (
    <PropertyRow path={`extraProperties[_key=="${prop._key}"]`} icon={Icon} name={name} issues={issues} testId="extra-property"
      menu={(head) => renaming || readOnly
        ? <div className={cn(rowHeadClass(error), 'hover:bg-transparent')}>{head}</div>
        : (
          <DropdownMenu>
            <DropdownMenuTrigger className={rowHeadClass(error)} aria-label={`${prop.name}: property menu`} data-testid="extra-property-menu">{head}</DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">This note only · {extraKindTitle(prop.kind)}</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => setRenaming(true)}><Pencil />Rename</DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger><Icon />Type</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-48">
                  <DropdownMenuRadioGroup value={prop.kind} onValueChange={(k) => onChange(retypeExtra(prop, k as ExtraPropertyKind))}>
                    {EXTRA_KINDS.map((k) => { const KI = EXTRA_ICON[k.kind]; return <DropdownMenuRadioItem key={k.kind} value={k.kind}><KI className="text-muted-foreground" />{k.title}</DropdownMenuRadioItem> })}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              {prop.kind === 'relation' && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger data-testid="extra-relation-targets"><Target />Links to</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-72 w-52 overflow-y-auto">
                    <DropdownMenuCheckboxItem checked={!prop.to?.length} onCheckedChange={() => { const { to: _t, ...rest } = prop; onChange(rest) }} onSelect={(e) => e.preventDefault()}>Any type</DropdownMenuCheckboxItem>
                    <DropdownMenuSeparator />
                    {relationTypes(f?.schema).map((t) => {
                      const on = !!prop.to?.includes(t.name)
                      return (
                        <DropdownMenuCheckboxItem key={t.name} checked={on} onSelect={(e) => e.preventDefault()} onCheckedChange={() => {
                          const next = on ? (prop.to ?? []).filter((x) => x !== t.name) : [...(prop.to ?? []), t.name]
                          const { to: _t, ...rest } = prop
                          onChange(next.length ? { ...rest, to: next } : rest)
                        }}>{t.title ?? t.name}</DropdownMenuCheckboxItem>
                      )
                    })}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={index === 0} onSelect={() => onMove(index - 1)}><ArrowUp />Move up</DropdownMenuItem>
              <DropdownMenuItem disabled={index === items.length - 1} onSelect={() => onMove(index + 1)}><ArrowDown />Move down</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />Delete property</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}>
      <ExtraInput id={id} prop={prop} readOnly={readOnly} invalid={error} onChange={(v) => onChange(v)} />
    </PropertyRow>
  )
}

function RenameInput({ prop, items, onDone }: { prop: ExtraProperty; items: ExtraProperty[]; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(prop.name)
  const [touched, setTouched] = useState(false)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { requestAnimationFrame(() => { ref.current?.focus(); ref.current?.select() }) }, [])
  const err = extraNameError(text, items, prop._key)
  const done = useRef(false)
  const finish = (name: string | null) => { if (done.current) return; done.current = true; onDone(name) }
  return (
    <span className="relative block">
      <input ref={ref} value={text} aria-label="Property name" aria-invalid={(touched && !!err) || undefined} aria-describedby={err ? `${prop._key}-name-error` : undefined}
        onChange={(e) => { setText(e.target.value); setTouched(true) }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') { e.preventDefault(); if (!err) finish(text.trim()); else setTouched(true) }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null) }
        }}
        onBlur={() => finish(err ? null : text.trim())}
        className="h-7 w-full min-w-0 rounded border bg-background px-1.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring/50 aria-invalid:border-destructive" />
      {touched && err && <span id={`${prop._key}-name-error`} role="alert" className="absolute top-full left-0 z-10 mt-1 w-64 rounded-md border bg-popover px-2 py-1 text-xs text-destructive shadow-md">{err}</span>}
    </span>
  )
}

/** The field a per-document property is edited as: the same compact inputs as schema properties. */
function fieldFor(prop: ExtraProperty): FieldDef {
  const base = { name: 'value', title: prop.name }
  const list = [...new Set([...(prop.options ?? []), ...(Array.isArray(prop.value) ? prop.value.map(String) : typeof prop.value === 'string' && prop.kind === 'select' ? [prop.value] : [])])]
  switch (prop.kind) {
    case 'number': return { ...base, type: 'number' }
    case 'checkbox': return { ...base, type: 'boolean' }
    case 'date': return { ...base, type: 'date' }
    case 'url': return { ...base, type: 'url', options: { allowRelative: true } }
    case 'select': return { ...base, type: 'string', options: { list, allowCustom: true } }
    case 'multiSelect': return { ...base, type: 'string', options: { list, allowCustom: true, multiple: true } }
    case 'person': return { ...base, type: 'user' }
    default: return { ...base, type: 'string' }
  }
}

/**
 * The compact value editor of a per-document property; `onChange` receives the updated property. A select keeps a value
 * typed in its picker as a new option.
 */
export function ExtraInput({ prop, onChange, readOnly, id, autoFocus }: { prop: ExtraProperty; onChange: (p: ExtraProperty) => void; readOnly?: boolean; invalid?: boolean; id?: string; autoFocus?: boolean }) {
  const f = useForm()
  const field = fieldFor(prop)
  const iid = id ?? `x-${prop._key}`
  const common = { field, id: iid, path: `extraProperties[_key=="${prop._key}"].value`, readOnly, autoFocus, variant: 'property' as const }
  if (prop.kind === 'select' || prop.kind === 'multiSelect') {
    return <SelectInput {...common} value={prop.value} onChange={(v) => {
      const vals = Array.isArray(v) ? v.map(String) : v === undefined ? [] : [String(v)]
      onChange(withExtraValue({ ...prop, options: [...new Set([...(prop.options ?? []), ...vals])] }, v))
    }} />
  }
  // TES-482: a relation: weak references, picked with the reference picker (chips that open the documents).
  if (prop.kind === 'relation') {
    const to = (prop.to?.length ? prop.to : relationTypes(f?.schema).map((t) => t.name)).map((type) => ({ type }))
    return <CompactReferences {...common} multiple field={{ name: 'value', title: prop.name, type: 'array', of: [{ type: 'reference', weak: true, to }] }}
      value={Array.isArray(prop.value) ? prop.value : undefined} onChange={(v) => onChange(withExtraValue(prop, v))} />
  }
  if (prop.kind === 'person') {
    return <FieldInput {...common} value={typeof prop.value === 'string' ? { _type: 'userRef', id: prop.value } : undefined}
      onChange={(v) => onChange(withExtraValue(prop, (v as { id?: string } | undefined)?.id))} />
  }
  return <FieldInput {...common} value={prop.value} onChange={(v) => onChange(withExtraValue(prop, v))} />
}
