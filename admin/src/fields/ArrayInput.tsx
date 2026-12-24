// Arrays: tags / primitive lists, and sortable object cards (dnd-kit) with collapse, duplicate, remove and an "Add item" menu.
// WS-G (page builder): visual section picker, insert above/below, copy/paste as JSON, move to top/bottom,
// hide/show + schedule on page-builder arrays, variant switcher. Those parts are marked "WS-G".
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Box, ChevronRight, Copy, Database, Film, GripVertical, ImageIcon, Images, Link2, MoreHorizontal, Plus, SquareCode, SquarePlay, Star, Table2, Trash2, Type, X, Repeat2 } from 'lucide-react'
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, ClipboardCopy, ClipboardPaste, Eye, EyeOff, ListPlus, MessageSquarePlus } from 'lucide-react'
import { useLocation } from 'react-router'
import { useDocumentComments } from '@/lib/comments' // feat/comment-attachments
import { BLOCK_PARAM } from '@/lib/links'
import { CommentMarker, useBlockThreads } from '@/components/comments/inline'
import { toast } from 'sonner'
import { kindOf, memberTypeName, memberTitle, resolveFields, newMemberValue, clone, isObj, namedType, sentenceCase, PRIMITIVE_TYPES } from '@/lib/schema'
import { newKey } from '@/lib/pt'
import { display, TITLE_FIELDS } from '@/lib/preview'
import type { FieldDef, MemberDef, MemberVariant } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SectionPicker } from '@/components/pagebuilder/SectionPicker'
import { SchedulePopover, VariantSwitcher, VisibilityBadge, VisibilityToggle } from '@/components/pagebuilder/ItemControls'
import { copyItems, currentVariant, effectiveMember, hasVariants, isPageBuilderArray, newItemFor, parseItems, readClipboard, rememberClipboard, variantTitle, wantsPicker, withVisibility, VARIANT_FIELD, type PickChoice } from '@/components/pagebuilder/model'
import { cn } from '@/lib/utils'
import { RefListCtx, useForm, focusWithin, issuesUnder, type WidgetProps } from './context'
import { CompactReferences, ReferenceInput } from './ReferenceInput'
import { SelectInput } from './SelectInput'
import { QUIET, useAutoFocusRef } from './properties/compact'
import { FieldInput, FieldList, IssueList } from './Field'
import { listOf } from './primitives'
import { RefImage } from '@/components/media/RefImage'
import { EmptyState } from '@/components/app/common'
import { PluginBoundary } from '@/components/plugins/PluginBoundary'
import { pluginIcon, usePluginArrayItemPreview } from '@/components/plugins/PluginsProvider'
import type { ArrayItemPreview } from '@separecms/studio'
import { ToneBadge } from '@/components/app/ToneBadge'

export function ArrayInput(props: WidgetProps) {
  const f = useForm()
  const of: MemberDef[] = props.field.of ?? []
  const primitive = of.length > 0 && of.every((m) => PRIMITIVE_TYPES.has(kindOf(m, f.schema)))
  // 0.54 (TES-443): as a property: references as chips, a list as a multi-select, other strings as tags.
  if (props.variant === 'property') {
    if (of.length && of.every((m) => m.type === 'reference')) return <CompactReferences {...props} multiple />
    const list = listOf(props.field) ?? listOf(of[0])
    if (primitive && list) return <SelectInput {...props} field={{ ...props.field, options: { ...props.field.options, list, multiple: true } }} />
    if (primitive) return <TagInput id={props.id} items={Array.isArray(props.value) ? props.value : []} onChange={(v) => props.onChange(v.length ? v : undefined)} readOnly={props.readOnly} numeric={of[0].type === 'number'} quiet autoFocus={props.autoFocus} label={props.field.title ?? props.field.name} />
  }
  return primitive ? <PrimitiveArray {...props} /> : <ObjectArray {...props} />
}

// ---------------------------------------------------------------- primitives
function PrimitiveArray({ field, value, onChange, path, readOnly, id }: WidgetProps) {
  const f = useForm()
  const items: any[] = Array.isArray(value) ? value : []
  const member: MemberDef = field.of[0]
  const set = (arr: any[]) => onChange(arr.length ? arr : undefined)
  // Sanity: the list sits on the array (checkboxes); older schemas put it on the member.
  const list = listOf(field) ?? listOf(member)
  if (list) {
    return (
      <div id={id} className="flex flex-wrap gap-x-5 gap-y-2">
        {list.map((o) => (
          <Label key={String(o.value)} className="flex items-center gap-2 font-normal">
            <Checkbox disabled={readOnly} checked={items.includes(o.value)} onCheckedChange={(c) => set(c ? [...items, o.value] : items.filter((x) => x !== o.value))} />{o.title}
          </Label>
        ))}
      </div>
    )
  }
  if (field.options?.layout === 'tags' && member.type !== 'boolean') return <TagInput id={id} items={items} onChange={set} readOnly={readOnly} numeric={member.type === 'number'} />
  return (
    <div className="space-y-2">
      {items.map((v, i) => (
        <div key={i} data-path={`${path}[${i}]`} className="flex items-start gap-2">
          <div className="flex-1"><FieldInput field={member} value={v} path={`${path}[${i}]`} id={`${id}-${i}`} readOnly={readOnly} onChange={(nv) => { const a = [...items]; a[i] = nv; set(a.filter((x) => x !== undefined)) }} /></div>
          {!readOnly && <Button type="button" variant="ghost" size="icon" aria-label="Remove" onClick={() => set(items.filter((_, j) => j !== i))}><X /></Button>}
          <IssueList issues={f.issueMap.get(`${path}[${i}]`) ?? []} />
        </div>
      ))}
      {!readOnly && <Button type="button" variant="outline" size="sm" onClick={() => set([...items, member.type === 'boolean' ? false : member.type === 'number' ? 0 : ''])}><Plus />Add {memberTitle(member, f.schema).toLowerCase()}</Button>}
    </div>
  )
}

export function TagInput({ items, onChange, readOnly, id, numeric, placeholder = 'Add a tag and press Enter', quiet, autoFocus, label }: {
  items: any[]; onChange: (v: any[]) => void; readOnly?: boolean; id?: string; numeric?: boolean; placeholder?: string
  /** 0.54 (TES-443): the compact look of a property row (no border until focused; Escape clears the text and leaves). */
  quiet?: boolean; autoFocus?: boolean; label?: string
}) {
  const [text, setText] = useState('')
  const ref = useAutoFocusRef<HTMLInputElement>(autoFocus)
  const dropped = useRef(false) // Escape: the typed text is dropped, not added on blur
  const add = (raw: string) => {
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean).map((s) => (numeric ? Number(s) : s)).filter((s) => !(numeric && Number.isNaN(s)))
    const next = [...items]
    for (const p of parts) if (!next.includes(p)) next.push(p)
    onChange(next); setText('')
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); if (text.trim()) add(text); else if (quiet && e.key === 'Enter') e.currentTarget.blur() }
    else if (e.key === 'Escape' && quiet) { e.preventDefault(); e.stopPropagation(); dropped.current = true; setText(''); e.currentTarget.blur() }
    else if (e.key === 'Backspace' && !text && items.length) onChange(items.slice(0, -1))
  }
  return (
    <div className={quiet ? cn(QUIET, 'flex cursor-text flex-wrap items-center gap-1 focus-within:bg-background focus-within:ring-2 focus-within:ring-ring/50')
      : 'flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border bg-transparent px-2 py-1.5 shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30'} onClick={(e) => (e.currentTarget.querySelector('input') as HTMLInputElement | null)?.focus()}>
      {items.map((t, i) => (
        <Badge key={`${t}-${i}`} variant="secondary" className="gap-1 pr-1">{String(t)}
          {!readOnly && <button type="button" aria-label={`Remove ${t}`} className="rounded-sm p-0.5 hover:bg-foreground/10" onClick={() => onChange(items.filter((_, j) => j !== i))}><X className="size-3" /></button>}
        </Badge>
      ))}
      {!readOnly && <input ref={ref} id={id} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onBlur={() => { if (dropped.current) { dropped.current = false; return } if (text.trim()) add(text) }} placeholder={items.length ? '' : quiet ? 'Empty' : placeholder}
        className={cn('h-6 min-w-24 flex-1 bg-transparent text-sm outline-none', quiet ? 'min-w-16 placeholder:text-muted-foreground/60' : 'placeholder:text-muted-foreground')} aria-label={label ? `Add to ${label}` : 'Add tag'} />}
    </div>
  )
}

// ---------------------------------------------------------------- objects
export function memberFor(of: MemberDef[], item: any): MemberDef | undefined {
  return of.find((m) => memberTypeName(m) === item?._type) ?? (item?._type === 'reference' ? of.find((m) => m.type === 'reference') : undefined) ?? (of.length === 1 ? of[0] : undefined)
}
const MEMBER_ICONS: Record<string, typeof Box> = { image: ImageIcon, reference: Link2, block: Type, gallery: Images, code: SquareCode, table: Table2, embed: SquarePlay, video: Film, databaseView: Database, syncedBlock: Repeat2 } // TES-351; TES-391 video; TES-522 linked views; TES-482 (N4)
export function memberIcon(m: MemberDef | undefined, schema: any) {
  const k = m ? kindOf(m, schema) : 'unknown'
  return MEMBER_ICONS[k] ?? Box
}
function memberDescription(m: MemberDef, schema: any) {
  if (m.description) return m.description
  const k = kindOf(m, schema)
  if (k === 'reference') return `Link to ${(m.to ?? []).map((t) => t.type).join(', ')}`
  if (k === 'image') return 'An image with optional fields'
  const fields = resolveFields(m, schema)
  return fields.length ? fields.slice(0, 4).map((x) => x.title ?? x.name).join(', ') : ''
}

export function AddItemMenu({ members, onAdd, label = 'Add item', disabled, blocked }: { members: MemberDef[]; onAdd: (m: MemberDef) => void; label?: string; disabled?: boolean
  /** L2: why a member can't be added right now (per-layout max), or undefined. */
  blocked?: (m: MemberDef) => string | undefined }) {
  const f = useForm()
  if (members.length === 1) return <Button type="button" variant="outline" size="sm" disabled={disabled || !!blocked?.(members[0])} onClick={() => onAdd(members[0])}><Plus />{label !== 'Add item' ? label : `Add ${memberTitle(members[0], f.schema)}`}</Button>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" variant="outline" size="sm" disabled={disabled}><Plus />{label}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Choose a type</DropdownMenuLabel>
        {members.map((m, i) => { const Icon = memberIcon(m, f.schema); const why = blocked?.(m); return (
          <DropdownMenuItem key={i} disabled={!!why} onSelect={() => onAdd(m)} className="items-start gap-3 py-2">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-muted/50"><Icon className="size-3.5" /></span>
            <span className="min-w-0"><span className="block text-sm font-medium">{memberTitle(m, f.schema)}</span><span className="block truncate text-xs text-muted-foreground">{why ?? memberDescription(m, f.schema)}</span></span>
          </DropdownMenuItem>
        ) })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function reKey(v: any) {
  if (Array.isArray(v)) v.forEach((x) => { if (isObj(x) && x._key) x._key = newKey(); reKey(x) })
  else if (isObj(v)) Object.values(v).forEach(reKey)
}
export function duplicateItem(item: any) { const c = clone(item); c._key = newKey(); reKey(c); return c }

/** L2: flexible content and other wrappers configure the card list (members, limits, labels). */
export interface ArrayConfig {
  members?: MemberDef[]
  min?: number
  max?: number
  /** Per-member limits (flexible layouts): count in this list and the layout's own max. */
  memberMax?: (m: MemberDef) => number | undefined
  addLabel?: string
  noun?: string
}

export function ObjectArray({ field, value, onChange, path, readOnly, level = 0, cfg = {} }: WidgetProps & { cfg?: ArrayConfig }) {
  const f = useForm()
  const items: any[] = Array.isArray(value) ? value : []
  // 2026-11-22: members that list a named object type (a plugin's section) carry the type's picker metadata.
  const members: MemberDef[] = useMemo(() => (cfg.members ?? field.of ?? []).map((m: MemberDef) => effectiveMember(m, f.schema)), [cfg.members, field.of, f.schema])
  // Sanity-style limits: an error-level `max` / `min` validation rule on the array.
  const rules = (Array.isArray(field.validation) ? field.validation : field.validation ? [field.validation] : []).filter((r: any) => r && (r.level ?? 'error') === 'error')
  const ruleMax = rules.map((r: any) => r.max).filter((n: unknown): n is number => typeof n === 'number')
  const ruleMin = rules.map((r: any) => r.min).filter((n: unknown): n is number => typeof n === 'number')
  const max = cfg.max ?? (ruleMax.length ? Math.min(...ruleMax) : Infinity)
  const min = cfg.min ?? (ruleMin.length ? Math.max(...ruleMin) : 0)
  const full = items.length >= max
  const countOf = (m: MemberDef) => items.filter((it) => it?._type === memberTypeName(m)).length
  const blocked = (m: MemberDef): string | undefined => {
    if (full) return `Limit of ${max} reached`
    const lim = cfg.memberMax?.(m)
    return lim !== undefined && countOf(m) >= lim ? `At most ${lim} ${memberTitle(m, f.schema)}` : undefined
  }
  const [fresh, setFresh] = useState<Set<string>>(() => new Set())
  // 0.44 (TES-423): arrays of references list each document once (unless `unique: false`): the pickers mark the ones
  // already added, and paste and duplicate skip them. A new row is a pending picker, stored only once a document is picked.
  const refsOnly = members.length > 0 && members.every((m) => kindOf(m, f.schema) === 'reference')
  const repeats = rules.some((r: any) => r.unique === false)
  const taken = useMemo(() => (refsOnly && !repeats ? new Set(items.map((it) => it?._ref).filter((r): r is string => typeof r === 'string' && !!r)) : null), [items, refsOnly, repeats])
  const [pending, setPending] = useState<{ key: string; member: MemberDef; at: number } | null>(null)
  // 0.44 (TES-424): the primary item (options.primary, expanded to { field, title }) lives in a top-level sibling field.
  const po = field.options?.primary
  const primary = refsOnly && f.setField && path === field.name && po && typeof po === 'object' && typeof po.field === 'string' ? po as { field: string; title?: string } : null
  const storedPrimary: string | undefined = primary ? f.doc?.[primary.field]?._ref : undefined
  const refsIn = (arr: any[]) => arr.map((it) => it?._ref).filter((r): r is string => typeof r === 'string' && !!r)
  const primaryRef = primary ? (storedPrimary && refsIn(items).includes(storedPrimary) ? storedPrimary : refsIn(items)[0]) : undefined
  const setPrimary = (ref: string | undefined) => f.setField!(primary!.field, ref ? { _type: 'reference', _ref: ref } : undefined)
  const set = (arr: any[]) => {
    onChange(arr.length ? arr : undefined)
    if (!primary) return
    // Removing the primary moves it to the first remaining item; reordering keeps it; an empty list clears it.
    const refs = refsIn(arr)
    const next = storedPrimary && refs.includes(storedPrimary) ? storedPrimary : refs[0]
    if (next !== storedPrimary) setPrimary(next)
  }
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const keys = items.map((it, i) => it?._key ?? `i${i}`)
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    set(arrayMove(items, keys.indexOf(String(e.active.id)), keys.indexOf(String(e.over.id))))
  }
  const add = (m: MemberDef) => {
    if (kindOf(m, f.schema) === 'reference') return setPending({ key: newKey(), member: m, at: items.length }) // TES-423
    const v = newMemberValue(m, f.schema, newKey()); setFresh(new Set([...fresh, v._key])); set([...items, v])
  }
  // ---- WS-G: picker, insert at position, paste
  const pageBuilder = isPageBuilderArray({ ...field, of: members }, f.schema)
  const [picker, setPicker] = useState<{ at: number; title: string } | null>(null)
  const noun = cfg.noun ?? (pageBuilder ? 'section' : 'item')
  const insertAt = (at: number, values: any[]) => {
    const a = [...items]
    a.splice(at, 0, ...values)
    setFresh((s) => new Set([...s, ...values.map((v) => v._key)]))
    set(a)
  }
  const insert = (at: number, where?: 'above' | 'below') => {
    if (full) return void toast.warning(`This list holds at most ${max} ${noun}s`)
    if (members.length === 1 && kindOf(members[0], f.schema) === 'reference') return setPending({ key: newKey(), member: members[0], at }) // TES-423
    if (members.length === 1 && !wantsPicker(members, f.schema)) return insertAt(at, [newItemFor({ member: members[0] }, f.schema)])
    setPicker({ at, title: where ? `Insert ${noun} ${where}` : `Add ${noun}` })
  }
  const pasteText = (text: string, at: number) => {
    const r = parseItems(text, members, f.schema)
    if (r.error) return void toast.error('Nothing to paste', { description: r.error })
    if (taken) { // TES-423: documents already in the list (or twice in the paste) are skipped
      const seen = new Set(taken)
      const before = r.items.length
      r.items = r.items.filter((it: any) => typeof it?._ref !== 'string' || (seen.has(it._ref) ? false : (seen.add(it._ref), true)))
      const dupes = before - r.items.length
      if (dupes && !r.items.length) return void toast.warning(dupes === 1 ? 'That document is already in this list' : 'Those documents are already in this list')
      if (dupes) toast.info(`Skipped ${dupes} already in this list`)
    }
    if (!r.items.length) return void toast.error(`Cannot paste ${r.rejected.join(', ')} here`, { description: `This list accepts: ${members.map((m) => memberTitle(m, f.schema)).join(', ')}` })
    insertAt(at, r.items)
    toast.success(r.items.length === 1 ? `Pasted ${memberTitle(memberFor(members, r.items[0]) ?? members[0], f.schema)}` : `Pasted ${r.items.length} ${noun}s`,
      r.rejected.length ? { description: `Skipped ${r.rejected.length} item(s) of a type this list does not accept.` } : undefined)
  }
  const paste = async (at: number) => pasteText(await readClipboard(), at)
  // TES-423: the row "Add" opens. Not part of the value (so not validated, not counted) until a document is picked.
  const pendingRow = pending && (
    <div data-pending-row className="flex items-center gap-1 rounded-lg border border-dashed bg-card p-1.5 shadow-xs">
      <span className="flex size-7 shrink-0 items-center justify-center text-muted-foreground/40" aria-hidden><GripVertical className="size-4" /></span>
      <div className="min-w-0 flex-1">
        <ReferenceInput field={pending.member} value={{ _key: pending.key, _type: 'reference' }} path={`${path}[${pending.at}]`} id={`f-${path}-new`} autoOpen
          onCancel={() => setPending(null)}
          onChange={(v) => { setPending(null); if (v?._ref && !taken?.has(v._ref)) insertAt(pending.at, [{ ...v, _key: pending.key }]) }} />
      </div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Cancel new item" onClick={() => setPending(null)}><X /></Button>
    </div>
  )
  return (
    <div className="space-y-2">
      {items.length === 0 && !pending && <EmptyState title="No items yet" variant="card" size="compact" />}
      <RefListCtx.Provider value={taken}>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          {items.map((item, i) => (<Fragment key={keys[i]}>
            {pending && pending.at === i && pendingRow}
            <ArrayItemCard sortId={keys[i]} item={item} index={i} count={items.length} member={memberFor(members, item)} path={`${path}[${i}]`} readOnly={readOnly} level={level}
              startOpen={fresh.has(item?._key) || items.length === 1}
              onChange={(v) => { const a = [...items]; a[i] = v; set(a) }}
              onMove={(d) => set(arrayMove(items, i, Math.max(0, Math.min(items.length - 1, i + d))))}
              onDuplicate={() => {
                if (taken && item?._ref) return void toast.warning('Each document is listed once', { description: 'Add another document instead.' }) // TES-423
                const m = memberFor(members, item); const why = m ? blocked(m) : undefined; if (why) return void toast.warning(why); const c = duplicateItem(item); const a = [...items]; a.splice(i + 1, 0, c); setFresh(new Set([...fresh, c._key])); set(a)
              }}
              primary={primary && item?._ref ? { is: item._ref === primaryRef, title: primary.title ?? 'Primary', onMake: () => setPrimary(item._ref) } : undefined}
              onRemove={() => set(items.filter((_, j) => j !== i))}
              removeBlocked={items.length <= min ? `At least ${min} ${noun}${min === 1 ? '' : 's'} required` : undefined}
              pageBuilder={pageBuilder}
              onMoveTo={(to) => set(arrayMove(items, i, to === 'top' ? 0 : items.length - 1))}
              onInsert={(where) => insert(where === 'above' ? i : i + 1, where)}
              onPaste={f.settings ? undefined : (text) => (text === undefined ? paste(i + 1) : pasteText(text, i + 1))} />
          </Fragment>))}
          {pending && pending.at >= items.length && pendingRow}
        </SortableContext>
      </DndContext>
      </RefListCtx.Provider>
      {primary && <IssueList issues={f.issueMap.get(primary.field) ?? []} />}
      {primary && items.length > 1 && !readOnly && !field.description && <p className="text-xs text-muted-foreground">The starred row is the {(primary.title ?? 'primary item').toLowerCase()}. Breadcrumbs, the article section and URLs use it.</p>}
      {!readOnly && members.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {wantsPicker(members, f.schema)
            ? <Button type="button" variant="outline" size="sm" disabled={full || !!pending} onClick={() => insert(items.length)}><Plus />{cfg.addLabel ?? `Add ${noun}`}</Button>
            : <AddItemMenu members={members} onAdd={add} disabled={full || !!pending} blocked={cfg.memberMax ? blocked : undefined} label={cfg.addLabel ?? (members.length > 1 ? `Add ${noun}` : undefined)} />}
          {(max !== Infinity || min > 0) && <span className={cn('text-xs text-muted-foreground', items.length < min && 'text-amber-600 dark:text-amber-400')} aria-live="polite">{items.length}{max !== Infinity ? ` / ${max}` : ''}{items.length < min ? ` · at least ${min}` : ''}</span>}
          {!f.settings && <Tooltip><TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => paste(items.length)}><ClipboardPaste />Paste</Button>
          </TooltipTrigger><TooltipContent>Paste {noun}s copied as JSON from any document</TooltipContent></Tooltip>}
        </div>
      )}
      {picker && <SectionPicker open onOpenChange={(o) => !o && setPicker(null)} members={members} schema={f.schema} pid={f.pid} ds={f.ds} title={picker.title} blocked={cfg.memberMax ? blocked : undefined}
        onPick={(c: PickChoice) => insertAt(picker.at, [newItemFor(c, f.schema)])} />}
    </div>
  )
}

/** Fieldsets of a member that points at a named object type. */
export const namedFieldsets = (m: MemberDef, schema: any) => (m.fields ? undefined : namedType(schema, m.type)?.fieldsets)

/**
 * 2026-11-22: the body of a collapsed card from a plugin's `arrayItemPreviews`. The frame stays the Studio's: the
 * header above (drag handle, title, variant, visibility, schedule, the ⋯ menu and its shortcuts) and the expand on
 * double click. A crash shows the built-in summary with a notice naming the plugin.
 */
function ItemPreview({ plug, item, member, title, variant, hidden, index, count, readOnly, onEdit }: {
  plug: ArrayItemPreview & { plugin: string; preview: NonNullable<ArrayItemPreview['preview']> }; item: any; member: MemberDef; title: string
  variant: MemberVariant | null; hidden: boolean; index: number; count: number; readOnly?: boolean; onEdit: () => void
}) {
  const f = useForm()
  const fields = resolveFields(member, f.schema)
  const named = namedType(f.schema, member.type)
  const schemaType = { name: memberTypeName(member), type: member.type, title, description: member.description ?? named?.description, fields, options: member.options }
  const fallback = <DefaultItemSummary item={item} fields={fields} />
  const Preview = plug.preview
  return (
    <div className={cn('border-t p-3', hidden && 'opacity-60')} data-testid="array-item-preview" data-plugin={plug.plugin} data-type={schemaType.name}
      onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('button,a,input,textarea,select')) onEdit() }}>
      <PluginBoundary plugin={plug.plugin} where={`the “${title}” preview`} fallback={fallback} fallbackLabel="the default card">
        <Preview value={item} schemaType={schemaType} variant={variant ? { value: variant.value, title: variantTitle(variant) } : null} hidden={hidden}
          index={index} count={count} readOnly={!!readOnly} onEdit={onEdit} renderDefault={() => fallback} />
      </PluginBoundary>
    </div>
  )
}

/** The built-in summary inside a card: the first filled-in text fields, label and value. */
function DefaultItemSummary({ item, fields }: { item: any; fields: FieldDef[] }) {
  const f = useForm()
  const rows = fields
    .filter((fd) => fd.name !== VARIANT_FIELD && ['string', 'text', 'url', 'email', 'number'].includes(kindOf(fd, f.schema)) && item?.[fd.name] !== undefined)
    .map((fd) => [fd.title ?? sentenceCase(fd.name), display(item[fd.name], f.locale)] as const).filter(([, v]) => !!v).slice(0, 3)
  if (!rows.length) return <p className="text-sm text-muted-foreground" data-testid="array-item-default-summary">Nothing filled in yet.</p>
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm" data-testid="array-item-default-summary">
      {rows.map(([k, v]) => <Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className="truncate">{v}</dd></Fragment>)}
    </dl>
  )
}

/** `not`: a text the card shows already. */
function itemSummary(item: any, member: MemberDef | undefined, f: ReturnType<typeof useForm>, not = '') {
  if (!item || !member) return ''
  const variants = hasVariants(member, f.schema) // the header shows the variant as a badge already
  for (const fd of resolveFields(member, f.schema)) {
    if (variants && fd.name === VARIANT_FIELD) continue
    if (['string', 'text', 'url', 'email', 'slug'].includes(kindOf(fd, f.schema)) && item[fd.name] !== undefined) {
      const t = display(item[fd.name], f.locale)
      if (t && t.toLowerCase() !== not.toLowerCase()) return t
    }
  }
  return ''
}

/** An entry of a settings list by its own title: every row has the same type there, so the type's name says nothing. */
const settingsItemTitle = (item: any, member: MemberDef | undefined, f: ReturnType<typeof useForm>) =>
  (f.settings ? TITLE_FIELDS.map((k) => display(item?.[k], f.locale)).find(Boolean) || itemSummary(item, member, f) : '')

export function ArrayItemCard({ sortId, item, index, count, member, path, readOnly, level = 0, startOpen, onChange, onMove, onDuplicate, onRemove, pageBuilder, onMoveTo, onInsert, onPaste, removeBlocked, titleOverride, summaryOverride, openSignal, primary }: {
  sortId: string; item: any; index: number; count: number; member?: MemberDef; path: string; readOnly?: boolean; level?: number; startOpen?: boolean
  onChange: (v: any) => void; onMove: (d: number) => void; onDuplicate: () => void; onRemove: () => void
  // L2 (repeater / flexible): min reached, custom row title and summary, collapse/expand all.
  removeBlocked?: string; titleOverride?: string; summaryOverride?: string; openSignal?: { open: boolean; n: number }
  // WS-G
  pageBuilder?: boolean; onMoveTo?: (to: 'top' | 'bottom') => void; onInsert?: (where: 'above' | 'below') => void
  /** Paste below this item: `text` from a paste event, or undefined to read the clipboard. */
  onPaste?: (text?: string) => void
  /** 0.44 (TES-424): arrays with a primary item: whether this row is it, the option's title and "Make primary". */
  primary?: { is: boolean; title: string; onMake: () => void }
}) {
  const f = useForm()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: sortId, disabled: readOnly })
  const kind = member ? kindOf(member, f.schema) : 'unknown'
  const inline = kind === 'reference'
  const [open, setOpen] = useState(!!startOpen)
  useEffect(() => { if (!open && focusWithin(f.focus, path)) setOpen(true) }, [f.focus])
  useEffect(() => { if (openSignal) setOpen(openSignal.open) }, [openSignal?.n])
  // feat/comment-attachments: comment on this item (a page-builder section, any array item) from its menu; its open
  // threads show as a marker on its header; ?block=<its _key> (Show in page, a link to a thread) opens it and flashes it.
  const comments = useDocumentComments()
  const arrayPath = path.replace(/\[\d+\]$/, '')
  const itemKey = typeof item?._key === 'string' ? item._key : undefined
  const threads = useBlockThreads(arrayPath, itemKey)
  const commentOn = comments && itemKey ? () => comments.start({ field: arrayPath, block: itemKey }) : null
  const cardRef = useRef<HTMLDivElement | null>(null)
  const { search } = useLocation()
  const wanted = useMemo(() => new URLSearchParams(search).get(BLOCK_PARAM), [search])
  useEffect(() => {
    if (!itemKey || wanted !== itemKey) return
    setOpen(true)
    const el = cardRef.current
    const t = setTimeout(() => {
      el?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
      el?.setAttribute('data-block-highlight', '')
      setTimeout(() => el?.removeAttribute('data-block-highlight'), 2400)
    }, 80)
    return () => clearTimeout(t)
  }, [wanted, itemKey])
  const nested = issuesUnder(f.issueMap, path)
  const errors = nested.filter((i) => i.level === 'error').length
  const warnings = nested.length - errors
  // 2026-11-22: a plugin's preview for this item type (arrayItemPreviews): its icon on the header, its body in the collapsed card.
  const plug = usePluginArrayItemPreview(member && kind === 'object' ? memberTypeName(member) : undefined)
  const Icon = plug?.icon ? pluginIcon(plug.icon) : memberIcon(member, f.schema)
  const ownTitle = settingsItemTitle(item, member, f)
  const title = titleOverride ?? (ownTitle || (member ? memberTitle(member, f.schema) : `Unknown type “${item?._type}”`))
  const summary = summaryOverride ?? itemSummary(item, member, f, ownTitle)
  const thumbRef = kind === 'image' ? item?.asset?._ref : undefined
  // ---- WS-G: visibility, variants, clipboard
  const hidden = item?._hidden === true
  const variant = kind === 'object' ? currentVariant(member, item, f.schema) : undefined
  const copy = async () => { await copyItems([item]); toast.success(`Copied ${title}`, { description: 'Paste it into any list that accepts it (⌘V on a card, or the Paste button).' }) }
  const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))
  const headerKeys = readOnly ? undefined : {
    onKeyDown: (e: React.KeyboardEvent) => {
      if (isTyping(e.target) || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'd') return
      e.preventDefault(); onDuplicate()
    },
    onCopy: (e: React.ClipboardEvent) => {
      if (f.settings || isTyping(e.target) || window.getSelection()?.toString()) return
      e.preventDefault()
      const text = JSON.stringify(item, null, 2)
      e.clipboardData.setData('text/plain', text); rememberClipboard(text)
      toast.success(`Copied ${title}`)
    },
    onPaste: (e: React.ClipboardEvent) => {
      if (isTyping(e.target) || !onPaste) return
      e.preventDefault(); onPaste(e.clipboardData.getData('text/plain'))
    },
  }

  const body = () => {
    if (!member) return <pre className="overflow-auto rounded-md bg-muted p-3 font-mono text-xs">{JSON.stringify(item, null, 2)}</pre>
    if (kind === 'object') {
      const list = <FieldList fields={resolveFields(member, f.schema)} fieldsets={member.fieldsets ?? namedFieldsets(member, f.schema)} value={item} path={path} level={level} exclude={hasVariants(member, f.schema) ? [VARIANT_FIELD] : []} onChange={(v) => onChange({ ...v, _type: item._type ?? memberTypeName(member), _key: item._key })} />
      if (!hasVariants(member, f.schema)) return list
      return (
        <div className="space-y-5">
          <VariantSwitcher member={member} item={item} schema={f.schema} pid={f.pid} ds={f.ds} readOnly={readOnly} onChange={(value) => onChange({ ...item, [VARIANT_FIELD]: value })} />
          <IssueList issues={f.issueMap.get(`${path}.${VARIANT_FIELD}`) ?? []} />
          {list}
        </div>
      )
    }
    return <FieldInput field={member} value={item} path={path} id={`f-${path}`} readOnly={readOnly} level={level}
      onChange={(v) => onChange(v ? { ...v, _key: item._key, _type: v._type ?? item._type } : { _key: item._key, _type: item._type })} />
  }
  return (
    <div ref={(el) => { setNodeRef(el); cardRef.current = el }} data-path={path} data-item-key={itemKey} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn('group/item rounded-lg border bg-card shadow-xs', hidden && 'border-dashed bg-muted/40 shadow-none', isDragging && 'relative z-10 shadow-lg ring-2 ring-ring/40', errors > 0 && 'border-destructive/50')}>
      <div className="flex items-center gap-1 p-1.5" {...headerKeys}>
        {!readOnly && <button type="button" {...attributes} {...listeners} aria-label={`Reorder ${title} (item ${index + 1})`} className="flex size-7 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none active:cursor-grabbing"><GripVertical className="size-4" /></button>}
        {inline ? <div className="min-w-0 flex-1">{body()}</div> : (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
            {thumbRef ? <RefImage pid={f.pid} ds={f.ds} assetRef={thumbRef} params="w=48&h=48&fit=crop&auto=format" alt="" className="size-6 shrink-0 rounded object-cover" fallback={<Icon className="size-4 shrink-0 text-muted-foreground" />} /> : <Icon className="size-4 shrink-0 text-muted-foreground" />}
            <span className={cn('shrink-0 text-sm font-medium', hidden && 'text-muted-foreground')}>{title}</span>
            {variant && <Badge variant="secondary" className="h-5 shrink-0 px-1.5 text-[10px] font-normal">{variantTitle(variant)}</Badge>}
            {summary && <span className={cn('truncate text-sm text-muted-foreground', hidden && 'opacity-60')}>{summary}</span>}
            <VisibilityBadge item={item} className={cn(errors === 0 && warnings === 0 || open ? 'ml-auto' : '')} />
            {!open && errors > 0 && <Badge variant="destructive" className="ml-auto h-5 px-1.5 text-[10px]">{errors} error{errors > 1 ? 's' : ''}</Badge>}
            {!open && !errors && warnings > 0 && <ToneBadge tone="warn" className="ml-auto h-5 px-1.5 text-[10px]">{warnings} warning{warnings > 1 ? 's' : ''}</ToneBadge>}
          </button>
        )}
        {threads.length > 0 && <CommentMarker threads={threads} />}
        {readOnly && commentOn && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Comment on ${title}`} title={`Comment on ${title}`} onClick={commentOn} data-testid="array-item-comment"><MessageSquarePlus /></Button>}
        {!readOnly && pageBuilder && !inline && <><SchedulePopover item={item} onChange={onChange} label={title} /><VisibilityToggle item={item} onChange={onChange} label={title} /></>}
        {primary && (readOnly ? (primary.is && <span className="flex size-7 shrink-0 items-center justify-center" role="img" aria-label={primary.title}><Star className="size-4 fill-amber-400 text-amber-500" /></span>) : (
          <Tooltip><TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-pressed={primary.is} aria-label={primary.is ? primary.title : `Make ${primary.title.toLowerCase()}`} data-primary={primary.is || undefined}
              onClick={() => { if (!primary.is) primary.onMake() }} className={cn(!primary.is && 'text-muted-foreground')}>
              <Star className={cn(primary.is && 'fill-amber-400 text-amber-500')} />
            </Button>
          </TooltipTrigger><TooltipContent>{primary.is ? primary.title : `Make ${primary.title.toLowerCase()}`}</TooltipContent></Tooltip>
        ))}
        {!readOnly && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${title}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {onMoveTo && <DropdownMenuItem disabled={index === 0} onSelect={() => onMoveTo('top')}><ArrowUpToLine />Move to top</DropdownMenuItem>}
              <DropdownMenuItem disabled={index === 0} onSelect={() => onMove(-1)}><ArrowUp />Move up</DropdownMenuItem>
              <DropdownMenuItem disabled={index === count - 1} onSelect={() => onMove(1)}><ArrowDown />Move down</DropdownMenuItem>
              {onMoveTo && <DropdownMenuItem disabled={index === count - 1} onSelect={() => onMoveTo('bottom')}><ArrowDownToLine />Move to bottom</DropdownMenuItem>}
              <DropdownMenuSeparator />
              {onInsert && <DropdownMenuItem onSelect={() => onInsert('above')}><ListPlus />Insert above…</DropdownMenuItem>}
              {onInsert && <DropdownMenuItem onSelect={() => onInsert('below')}><ListPlus />Insert below…</DropdownMenuItem>}
              {primary && <DropdownMenuItem disabled={primary.is} onSelect={primary.onMake}><Star />{primary.is ? primary.title : `Make ${primary.title.toLowerCase()}`}</DropdownMenuItem>}
              <DropdownMenuItem onSelect={onDuplicate}><Copy />Duplicate<DropdownMenuShortcut>⌘D</DropdownMenuShortcut></DropdownMenuItem>
              {!f.settings && <DropdownMenuItem onSelect={copy}><ClipboardCopy />Copy<DropdownMenuShortcut>⌘C</DropdownMenuShortcut></DropdownMenuItem>}
              {commentOn && <DropdownMenuItem onSelect={commentOn} data-testid="array-item-comment"><MessageSquarePlus />Comment</DropdownMenuItem>}
              {onPaste && <DropdownMenuItem onSelect={() => onPaste()}><ClipboardPaste />Paste below<DropdownMenuShortcut>⌘V</DropdownMenuShortcut></DropdownMenuItem>}
              {(pageBuilder || hidden) && !inline && <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onChange(withVisibility(item, { _hidden: !hidden }))}>{hidden ? <><Eye />Show on site</> : <><EyeOff />Hide from site</>}</DropdownMenuItem>
              </>}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={!!removeBlocked} onSelect={onRemove}><Trash2 />{removeBlocked ?? 'Remove'}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {!open && !inline && plug?.preview && member && (
        <ItemPreview plug={plug as typeof plug & { preview: NonNullable<typeof plug.preview> }} item={item} member={member} title={title} variant={variant ?? null} hidden={hidden}
          index={index} count={count} readOnly={readOnly} onEdit={() => setOpen(true)} />
      )}
      {open && !inline && <div className="border-t px-4 py-4">{body()}</div>}
      {(f.issueMap.get(path) ?? []).length > 0 && <IssueList className="px-4 pb-3" issues={f.issueMap.get(path) ?? []} />}
    </div>
  )
}
