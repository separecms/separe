// Type builder: the fields of a type as a dense list. Top-level fields are grouped by the type's tabs (a header per
// tab instead of a chip on every row) and, inside a tab, by fieldset. A group of fields or a list of items is one row
// that unfolds (folded by default; each kind of item of a list unfolds on its own). A long list can be filtered.
// A field is dragged by its handle to another place in its list, into another tab or fieldset, into a group or a list
// of items, or out of one (one drag-and-drop context over every list). The keyboard does the same: the handle (Space,
// the arrow keys, Space), or on a field Alt+↑ / Alt+↓ (reorder), Alt+→ (into the nearest group) and Alt+← (out of its
// group); the field's menu has the same moves in words. ↑ and ↓ walk the rows. A row opens the field's settings.
// Fields that an included reusable group brings are listed in their tab, locked.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCenter, pointerWithin, rectIntersection, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ArrowDown, ArrowLeftFromLine, ArrowRightToLine, ArrowUp, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleAlert, Component, Copy, CornerDownRight, EyeOff, Languages, Lock, MoreHorizontal,
  Plus, SearchX, Sparkles, Trash2, X,
} from 'lucide-react'
import {
  canMoveTo, fieldGroups, findField, inTarget, includesOf, isConditional, isRequired, kindInfo, moveFieldTo, moveTargets, movedGroups, outTarget, placeOf, primaryTab, privateReason, titleFromName, updateField,
  type BuilderContext, type Draft, type DraftField, type DraftType,
} from '@separecms/type-editor'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { DragHandle, type HandleProps } from '../sortable'
import { PRIVATE_HINT } from '@/components/app/Private' // TES-858
import { paletteIcon } from './kinds'
import { EmptyState } from '@/components/app/common'
import { plural } from '@/lib/format'
import { SearchField } from '@/components/app/SearchField'

/** The tab and the fieldset a top-level field sits in (undefined: none). */
export interface FieldPlace { group: string | undefined; fieldset: string | undefined }

export interface RowActions {
  select: (key: string) => void
  /** Open the palette for a list (owner null: the type). `place`: the tab the new field joins. */
  add: (owner: string | null, label?: string, place?: Partial<FieldPlace>) => void
  duplicate: (key: string) => void
  remove: (key: string) => void
  /** Put a field at a place in a list (owner null: the type; index: where it ends up, default the end). `place`: the tab and fieldset it joins. */
  moveTo: (key: string, owner: string | null, index?: number, place?: FieldPlace) => void
}

interface TreeProps { draft: Draft; ctx: BuilderContext; issues: Map<string, string[]>; selected: string | null; readOnly: boolean; actions: RowActions }
interface TreeState extends TreeProps {
  /** The field being dragged. */ active: string | null
  /** Fields cannot be dragged (read-only, or the list is filtered). */ fixed: boolean
  /** Move with the keyboard, keep the focus on the field and say what happened. */ nudge: (key: string, how: 'up' | 'down' | 'in' | 'out') => void
  isOpen: (path: string) => boolean
  toggle: (path: string) => void
  /** Unfold a list (by the key of the field or list item that holds it) and everything above it. */ reveal: (key: string) => void
  /** With a filter: the keys of the fields to show (a match, what holds one, what a match holds). Null: every field. */ shown: Set<string> | null
}

const Tree = createContext<TreeState | null>(null)
const useTree = () => useContext(Tree)!
const LIST = 'list:'
const ROOT = 'root:'
const SEP = '/'
const listId = (owner: string) => `${LIST}${owner}`
const runId = (id: string) => `${LIST}${ROOT}${id}`
const titleOf = (f: DraftField) => String(f.title || (f.name ? titleFromName(String(f.name)) : 'Untitled field'))
const segment = (n: DraftField) => String(n.name ?? n.type)
/** A list item's name for people: its title, else its name in words ("inlineImage" is "Inline image"). */
export const memberTitle = (m: DraftField, ctx?: BuilderContext): string =>
  String(m.title || ctx?.objectTypes.find((t) => t.name === m.type)?.title || (m.type === 'block' && !m.name ? 'Text' : titleFromName(String(m.name ?? m.type))))
const withFields = (f: DraftField) => (f.of ?? []).filter((m) => Array.isArray(m.fields))
const isGroup = (f: DraftField) => Array.isArray(f.fields) && f.type === 'object'
/** Does the row unfold: a group of fields, or a list whose items have fields of their own? */
const holds = (f: DraftField) => isGroup(f) || withFields(f).length > 0
/** One kind of item with fields and nothing else: its fields show right under the row. */
const soleMember = (f: DraftField) => ((f.of ?? []).length === 1 && withFields(f).length === 1 ? withFields(f)[0] : null)

// ------------------------------------------------------------------------------------------------ tabs and fieldsets

interface Run { id: string; group: string | undefined; fieldset: string | undefined; title?: string; fields: DraftField[] }
/** `shared`: fields listed under another tab that the form also shows on this one (TES-859, TES-860). */
interface TabGroup { name: string | undefined; title: string; runs: Run[]; total: number; shared?: { field: DraftField; from: string }[] }

const placeIn = (def: DraftType, f: DraftField): FieldPlace => ({
  group: primaryTab(def, f), // TES-859: a field on several tabs is listed under its first one
  fieldset: typeof f.fieldset === 'string' && (def.fieldsets ?? []).some((s) => s.name === f.fieldset) ? f.fieldset : undefined,
})
const samePlace = (a: FieldPlace, b: FieldPlace) => a.group === b.group && a.fieldset === b.fieldset

/**
 * The type's own fields as the form shows them: a section per tab (fields without a tab last), and in a tab the fields
 * in their order with each fieldset gathered at its first field. A type without tabs and fieldsets is one plain list.
 */
function rootLayout(def: DraftType): { grouped: boolean; tabs: TabGroup[] } {
  const groups = def.groups ?? []
  const sets = new Map((def.fieldsets ?? []).map((s) => [s.name, s.title || s.name]))
  const tabs: TabGroup[] = groups.map((g) => ({ name: g.name, title: g.title || g.name, runs: [], total: 0 }))
  const none: TabGroup = { name: undefined, title: 'No tab', runs: [], total: 0 }
  for (const f of def.fields) {
    const at = placeIn(def, f)
    const tab = tabs.find((t) => t.name === at.group) ?? none
    tab.total++
    let run = at.fieldset ? tab.runs.find((r) => r.fieldset === at.fieldset) : tab.runs[tab.runs.length - 1]
    if (!run || run.fieldset !== at.fieldset) {
      run = { id: [tab.name ?? '', at.fieldset ?? '', tab.runs.length].join(SEP), group: tab.name, fieldset: at.fieldset, title: at.fieldset ? sets.get(at.fieldset) : undefined, fields: [] }
      tab.runs.push(run)
    }
    run.fields.push(f)
    for (const g of fieldGroups(f)) {
      const other = g !== at.group ? tabs.find((t) => t.name === g) : undefined
      if (other) { (other.shared ??= []).push({ field: f, from: tab.title }); other.total++ }
    }
  }
  const grouped = groups.length > 0 || def.fields.some((f) => placeIn(def, f).fieldset)
  for (const t of tabs) if (!t.runs.length) t.runs.push({ id: [t.name ?? '', '', 0].join(SEP), group: t.name, fieldset: undefined, fields: [] })
  if (none.total || !groups.length) { if (!none.runs.length) none.runs.push({ id: ['', '', 0].join(SEP), group: undefined, fieldset: undefined, fields: [] }); tabs.push(none) }
  return { grouped, tabs }
}

interface Target { owner: string | null; index?: number; place?: FieldPlace }

/** Where a dragged field goes when it is over a list or over another field. */
function targetOf(d: Draft, key: string, over: string): Target | null {
  if (over.startsWith(LIST + ROOT)) {
    const run = rootLayout(d.def).tabs.flatMap((t) => t.runs).find((r) => runId(r.id) === over)
    if (!run || !canMoveTo(d, key, null)) return null
    const place = { group: run.group, fieldset: run.fieldset }
    const last = run.fields.filter((f) => f._k !== key).at(-1)
    if (!last) return { owner: null, place }
    const at = d.def.fields.indexOf(last), from = d.def.fields.findIndex((f) => f._k === key)
    return { owner: null, index: from >= 0 && from < at ? at : at + 1, place }
  }
  if (over.startsWith(LIST)) { const owner = over.slice(LIST.length); return canMoveTo(d, key, owner) ? { owner } : null }
  const at = placeOf(d, over)
  if (!at || !canMoveTo(d, key, at.owner)) return null
  return at.owner === null ? { ...at, place: placeIn(d.def, d.def.fields[at.index]) } : at
}

/** Move the field there; at the top level it also joins the tab and the fieldset of the place. */
function moveWith(d: Draft, key: string, to: Target): Draft {
  let next = moveFieldTo(d, key, to.owner, to.index)
  const f = to.owner === null && to.place ? next.def.fields.find((x) => x._k === key) : undefined
  // TES-859: the tab it left is replaced by the new one; its other tabs stay.
  if (f && to.place && !samePlace(placeIn(next.def, f), to.place)) next = updateField(next, key, { group: movedGroups(f, placeIn(next.def, f).group, to.place.group), fieldset: to.place.fieldset })
  return next
}

/** The path of a field or a list item, as names from the type down. */
function pathOf(list: DraftField[], key: string, base: string[] = []): string[] | null {
  for (const n of list) {
    const p = [...base, segment(n)]
    if (n._k === key) return p
    const inner = Array.isArray(n.fields) ? pathOf(n.fields, key, p) : null
    if (inner) return inner
    for (const m of n.of ?? []) {
      const mp = [...p, segment(m)]
      if (m._k === key) return mp
      const deep = Array.isArray(m.fields) ? pathOf(m.fields, key, mp) : null
      if (deep) return deep
    }
  }
  return null
}

// ------------------------------------------------------------------------------------------------ rows

function Chip({ children, tone, title }: { children: React.ReactNode; tone?: 'ai' | 'warn'; title?: string }) {
  return <span title={title} className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] leading-none whitespace-nowrap text-muted-foreground', tone === 'ai' && 'border-primary/40 bg-primary/10 text-primary', tone === 'warn' && 'border-destructive/40 bg-destructive/10 text-destructive')}>{children}</span>
}

/**
 * A field's title on the first line and its API name under it, in mono. Neither is ever cut: a long one wraps (a name
 * without spaces breaks anywhere).
 */
function FieldLabel({ title, name, className }: { title: string; name?: string; className?: string }) {
  return (
    <span className={cn('block min-w-0', className)} data-testid="field-label">
      <span className="block text-sm leading-5 font-medium [overflow-wrap:anywhere]" data-testid="field-title">{title}</span>
      {name && <code className="block font-mono text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]" data-testid="field-name">{name}</code>}
    </span>
  )
}

/** The kind's short word: "Byline: several people with roles" is "Byline" (the whole title is the tooltip). */
const shortKind = (title: string) => title.split(':')[0].trim() || title
/** A row's columns from a wide list up: the field (it takes what is left), its kind, its flags. */
const COLUMNS = '@2xl:grid-cols-[minmax(0,1fr)_8.5rem_11rem] @4xl:grid-cols-[minmax(0,1fr)_10rem_15rem]'

function Disclosure({ open, onClick, label }: { open: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" aria-expanded={open} aria-label={label} onClick={onClick}
      className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
      <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} aria-hidden />
    </button>
  )
}

function Row({ f, index, total, path, gutter }: { f: DraftField; index: number; total: number; path: string; /** Keep room for the fold arrow (a row of the list has one). */ gutter: boolean }) {
  const { draft, ctx, issues, selected, readOnly, fixed, actions, active, nudge, isOpen, toggle, reveal } = useTree()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: f._k, disabled: fixed })
  const kind = kindInfo(f, ctx)
  const Icon = paletteIcon(kind)
  const title = titleOf(f)
  const problems = issues.get(f._k) ?? []
  const targets = readOnly ? [] : moveTargets(draft, f._k)
  const into = readOnly ? null : inTarget(draft, f._k)
  const out = readOnly ? null : outTarget(draft, f._k)
  const container = holds(f)
  const open = container && isOpen(path)
  const sole = soleMember(f)
  const inside = isGroup(f) ? plural(f.fields!.length, 'field') : sole ? plural(sole.fields!.length, 'field') : container ? plural((f.of ?? []).length, 'kind of item', 'kinds of item') : null
  const onKey = (e: React.KeyboardEvent) => {
    if (readOnly || !e.altKey || e.target !== e.currentTarget) return
    const how = e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowRight' ? 'in' : e.key === 'ArrowLeft' ? 'out' : null
    if (!how) return
    e.preventDefault(); e.stopPropagation()
    nudge(f._k, how)
  }
  const isSelected = selected === f._k
  // TES-858, TES-859: a top-level field of a document type: private (and why), and the other tabs it shows on.
  const top = !findField(draft, f._k)?.owner
  const priv = top && draft.def.type === 'document' ? privateReason(draft.def, f) : null
  const first = top ? primaryTab(draft.def, f) : undefined
  const alsoOn = top ? fieldGroups(f).filter((g) => g !== first).map((g) => draft.def.groups?.find((x) => x.name === g)?.title).filter((x): x is string => !!x) : []
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} data-testid="builder-field" data-field={String(f.name ?? '')} data-kind={kind.id} data-key={f._k} data-selected={isSelected || undefined}
      className={cn('bg-card', isDragging && 'opacity-40', active && active !== f._k && 'transition-transform')}>
      <div className={cn('flex items-center gap-0.5 pr-1 pl-1 transition-colors hover:bg-accent/40', isSelected && 'bg-primary/8 shadow-[inset_3px_0_0_var(--color-primary)] hover:bg-primary/8', f._ai && 'bg-primary/5')}>
        {!readOnly && <DragHandle handle={{ ...attributes, ...listeners, ref: setActivatorNodeRef } as HandleProps} disabled={fixed} label={`Move ${title}. Press Space, then the arrow keys; Space drops it`} />}
        {container ? <Disclosure open={open} onClick={() => toggle(path)} label={`${open ? 'Hide' : 'Show'} what is inside ${title}`} /> : gutter ? <span className="w-6 shrink-0" aria-hidden /> : readOnly && <span className="w-1 shrink-0" aria-hidden />}
        <button type="button" data-row-main onClick={() => actions.select(f._k)} onKeyDown={onKey} aria-pressed={isSelected} aria-label={`${title}, ${kind.title}. Open settings`}
          aria-keyshortcuts={readOnly ? undefined : 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowRight Alt+ArrowLeft'}
          className={cn('grid min-h-11 min-w-0 flex-1 grid-cols-1 items-center gap-x-4 gap-y-1 rounded-md px-1.5 py-1.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50', COLUMNS)}>
          <FieldLabel title={title} name={String(f.name ?? '')} />
          {/* Narrow: the kind and the flags share a line under the name and wrap. Wide: each is a column of its own. */}
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @2xl:contents">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground" data-testid="field-kind" title={kind.title}>
              <span className="inline-flex min-w-0 items-center gap-1.5"><Icon className="size-3.5 shrink-0" aria-hidden /><span className="[overflow-wrap:anywhere] text-foreground/80">{shortKind(kind.title)}</span></span>
              {inside && <span className="[overflow-wrap:anywhere] @2xl:basis-full @2xl:pl-5">{inside}</span>}
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-1 empty:hidden @2xl:empty:block" data-testid="field-flags">
              {top && priv && <Chip title={`${priv}: ${PRIVATE_HINT.field}`}><EyeOff className="size-3" aria-hidden />Private</Chip>}{/* TES-858 */}
              {alsoOn.length > 0 && <Chip title={`One value, shown on each of its tabs`}>Also on {alsoOn.join(', ')}</Chip>}{/* TES-859 */}
              {isRequired(f) && <Chip>Required</Chip>}
              {f.localized === true && <Chip title="A value per language"><Languages className="size-3" aria-hidden />Per language</Chip>}
              {f.hidden === true && <Chip><EyeOff className="size-3" aria-hidden />Hidden</Chip>}
              {f.readOnly === true && <Chip><Lock className="size-3" aria-hidden />Read-only</Chip>}
              {isConditional(f) && <Chip title="Hidden, read-only or required while a condition holds">Conditional</Chip>}
              {f._ai && <Chip tone="ai"><Sparkles className="size-3" aria-hidden />Proposed</Chip>}
              {!f._saved && !f._ai && !draft.isNew && !readOnly && <Chip>New</Chip>}
              {problems.length > 0 && <Chip tone="warn"><CircleAlert className="size-3" aria-hidden />{plural(problems.length, 'problem')}</Chip>}
            </span>
          </span>
        </button>
        {!readOnly && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${title}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem disabled={index === 0} onSelect={() => nudge(f._k, 'up')}><ArrowUp />Move up<DropdownMenuShortcut>Alt ↑</DropdownMenuShortcut></DropdownMenuItem>
              <DropdownMenuItem disabled={index === total - 1} onSelect={() => nudge(f._k, 'down')}><ArrowDown />Move down<DropdownMenuShortcut>Alt ↓</DropdownMenuShortcut></DropdownMenuItem>
              {into && <DropdownMenuItem onSelect={() => nudge(f._k, 'in')}><ArrowRightToLine /><span className="truncate">Move into {into.title}</span><DropdownMenuShortcut>Alt →</DropdownMenuShortcut></DropdownMenuItem>}
              {out && <DropdownMenuItem onSelect={() => nudge(f._k, 'out')}><ArrowLeftFromLine /><span className="truncate">Move out to {out.title}</span><DropdownMenuShortcut>Alt ←</DropdownMenuShortcut></DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => actions.duplicate(f._k)}><Copy />Duplicate</DropdownMenuItem>
              {targets.length > 0 && <><DropdownMenuSeparator /><DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Move to</DropdownMenuLabel>
                {targets.map((t) => <DropdownMenuItem key={t.owner ?? 'top'} onSelect={() => { if (t.owner) reveal(t.owner); actions.moveTo(f._k, t.owner) }}><CornerDownRight /><span className="truncate">{t.title}</span></DropdownMenuItem>)}</>}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => actions.remove(f._k)}><Trash2 />Remove</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {open && (
        <Nested label={isGroup(f) ? `Fields of ${title}` : sole ? `Each item of ${title} has` : `Kinds of item in ${title}`} readOnly={readOnly}>
          {isGroup(f) ? <FieldList fields={f.fields!} owner={f._k} ownerTitle={title} path={path} />
            : sole ? <FieldList fields={sole.fields!} owner={sole._k} ownerTitle={title} path={`${path}${SEP}${segment(sole)}`} />
            : (f.of ?? []).map((m) => <Member key={m._k} m={m} path={`${path}${SEP}${segment(m)}`} />)}
        </Nested>
      )}
    </div>
  )
}

/** What a row holds, indented under it with a guide line. */
function Nested({ label, readOnly, children }: { label: string; readOnly: boolean; children: React.ReactNode }) {
  return <div role="group" aria-label={label} className={cn('mr-1 mb-1.5 border-l-2 border-border/80', readOnly ? 'ml-4' : 'ml-10')}>{children}</div>
}

/** One kind of item of a list: its name for people; its own fields unfold. */
function Member({ m, path }: { m: DraftField; path: string }) {
  const { ctx, isOpen, toggle, shown } = useTree()
  const label = memberTitle(m, ctx)
  const own = Array.isArray(m.fields)
  if (shown && !shown.has(m._k)) return null
  const open = own && isOpen(path)
  return (
    <div role="group" aria-label={`Item: ${label}`} data-member={segment(m)} className="border-b border-border/60 last:border-b-0">
      <div className="flex min-h-11 items-center gap-0.5 py-1 pr-2 pl-1">
        {own ? <Disclosure open={open} onClick={() => toggle(path)} label={`${open ? 'Hide' : 'Show'} the fields of ${label}`} /> : <span className="w-6 shrink-0" aria-hidden />}
        <Component className="mr-1.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <FieldLabel title={label} name={segment(m)} className="flex-1" />
        <span className="shrink-0 pl-3 text-xs whitespace-nowrap text-muted-foreground">{own ? plural(m.fields!.length, 'field') : 'Built in'}</span>
      </div>
      {open && <div className="mb-1.5 ml-4 border-l-2 border-border/80"><FieldList fields={m.fields!} owner={m._k} ownerTitle={label} path={path} /></div>}
    </div>
  )
}

/** The rows of one list, with its drop zone. `id`: the list for drag and drop; `owner`: where Add field puts a field. */
function Rows({ id, fields, all, path, empty, className, gutter }: { id: string; fields: DraftField[]; /** Without the filter. */ all: DraftField[]; path: string; empty?: React.ReactNode; className?: string; gutter?: boolean }) {
  const { fixed, active, draft } = useTree()
  const { setNodeRef, isOver } = useDroppable({ id, disabled: fixed })
  const owner = id.startsWith(LIST + ROOT) ? null : id.slice(LIST.length)
  const accepts = !!active && isOver && canMoveTo(draft, active, owner)
  return (
    <div ref={setNodeRef} data-list={owner ?? 'root'} className={cn('divide-y divide-border/60', accepts && 'outline-2 -outline-offset-2 outline-primary/50 outline-dashed', className)}>
      <SortableContext items={fields.map((f) => f._k)} strategy={verticalListSortingStrategy} disabled={fixed}>
        {fields.length === 0 ? empty : fields.map((f) => <Row key={f._k} f={f} index={all.indexOf(f)} total={all.length} path={`${path}${path ? SEP : ''}${segment(f)}`} gutter={gutter ?? all.some(holds)} />)}
      </SortableContext>
    </div>
  )
}

/** The fields of a group or of a list item. It takes dropped fields, also while it is empty. */
function FieldList({ fields, owner, ownerTitle, path }: { fields: DraftField[]; owner: string; ownerTitle: string; path: string }) {
  const { readOnly, actions, shown } = useTree()
  const visible = shown ? fields.filter((f) => shown.has(f._k)) : fields
  return (
    <div>
      <Rows id={listId(owner)} fields={visible} all={fields} path={path}
        empty={<EmptyState size="compact" className="py-3" title={fields.length ? 'No field in here matches' : readOnly ? 'No fields in here' : 'No fields in here yet'}>{!fields.length && !readOnly && 'Add one, or drag a field here.'}</EmptyState>} />
      {!readOnly && <Button type="button" variant="ghost" size="sm" className="m-1 h-7 text-xs" onClick={() => actions.add(owner, ownerTitle)} aria-label={`Add field to ${ownerTitle}`}><Plus />Add field</Button>}
    </div>
  )
}

/** Fields a reusable group brings into the type (`include`): shown where the form shows them, changed in the group. */
function Included({ type, ctx }: { type: string; ctx: BuilderContext }) {
  const group = ctx.objectTypes.find((t) => t.name === type)
  const fields = ctx.groupFields?.[type] ?? []
  return (
    <div role="group" aria-label={`Fields included from ${group?.title ?? type}`} data-testid="builder-included" data-group={type} className="border-t border-dashed bg-muted/20 first:border-t-0">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 pt-2 pb-1 text-xs text-muted-foreground">
        <Component className="size-3.5 shrink-0" aria-hidden /><span className="font-medium text-foreground">{group?.title ?? type}</span>
        <span>Included from a reusable group. Change these fields in the group.</span>
      </p>
      {group ? (
        <ul className="pb-1">
          {fields.map((f) => (
            <li key={f.name} className="flex min-h-11 items-center gap-2 px-3 py-1" data-testid="included-field" data-field={f.name}>
              <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /><FieldLabel title={f.title} name={f.name} className="flex-1" />
              <span className="max-w-[40%] shrink-0 pl-3 text-right text-xs text-muted-foreground [overflow-wrap:anywhere]">{shortKind(kindInfo({ type: f.type }, ctx).title)}</span>
            </li>
          ))}
          {!fields.length && <li className="px-3 py-1.5 text-sm text-muted-foreground">The group has no fields yet.</li>}
        </ul>
      ) : <p className="px-3 pb-2 text-sm text-destructive">This schema has no reusable group named “{type}”.</p>}
    </div>
  )
}

/** TES-860: fields listed under another tab that the form also shows on this one; they are changed where they are listed. */
function SharedHere({ shared }: { shared: { field: DraftField; from: string }[] }) {
  const { actions } = useTree()
  return (
    <div role="group" aria-label="Also shown on this tab" data-testid="builder-shared" className="border-t border-dashed bg-muted/20 first:border-t-0">
      <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground">Also shown on this tab. Each is listed, and changed, under its first tab.</p>
      <ul className="pb-1">
        {shared.map(({ field: f, from }) => (
          <li key={f._k} data-testid="shared-field" data-field={String(f.name ?? '')}>
            <button type="button" className="flex min-h-11 w-full items-center gap-2 px-3 py-1 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50" onClick={() => actions.select(f._k)} aria-label={`${f.title || titleFromName(String(f.name ?? ''))}, listed under ${from}. Open settings`}>
              <FieldLabel title={f.title || titleFromName(String(f.name ?? ''))} name={String(f.name ?? '')} className="flex-1" />
              <span className="shrink-0 text-xs text-muted-foreground">Listed under {from}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The type's own fields: a card per tab, a titled part per fieldset. */
function RootFields({ def, query }: { def: DraftType; query: string }) {
  const { readOnly, actions, shown, ctx } = useTree()
  const { grouped, tabs } = useMemo(() => rootLayout(def), [def])
  const included = includesOf(def)
  const tabOf = (g: string | string[] | undefined) => fieldGroups({ group: g }).find((x) => tabs.some((t) => t.name === x)) // TES-859: the first tab the type has
  const see = (list: DraftField[]) => (shown ? list.filter((f) => shown.has(f._k)) : list)
  // Included fields without a tab of their own show with the fields that have no tab.
  const sections = included.some((e) => !tabOf(e.group)) && !tabs.some((t) => t.name === undefined) ? [...tabs, { name: undefined, title: 'No tab', runs: [], total: 0 } satisfies TabGroup] : tabs
  const visible = sections.filter((t) => !shown || t.runs.some((r) => see(r.fields).length))
  if (shown && !visible.length) return <EmptyState icon={SearchX} role="status" variant="card" size="compact" className="py-8" data-testid="builder-no-match" title={`No field matches “${query}”`} />
  return (
    <>
      {visible.map((tab) => {
        const groups = shown ? [] : included.filter((e) => tabOf(e.group) === tab.name)
        return (
          <section key={tab.name ?? ''} aria-label={grouped ? (tab.name ? `Tab: ${tab.title}` : 'Fields without a tab') : 'Fields'} data-testid="builder-tab" data-tab={tab.name ?? ''}>
            {grouped && (
              <div className="flex min-h-8 items-center gap-2 px-1 pb-1">
                <h3 className="text-sm font-semibold">{tab.title}</h3>
                <span className="text-xs text-muted-foreground tabular-nums">{plural(tab.total, 'field')}</span>
                {!readOnly && tab.name && !shown && <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" aria-label={`Add field to the tab ${tab.title}`} onClick={() => actions.add(null, undefined, { group: tab.name })}><Plus /></Button>}
              </div>
            )}
            <div className="overflow-hidden rounded-lg border bg-card">
              {tab.runs.map((run) => {
                const fields = see(run.fields)
                if (shown && !fields.length) return null
                return (
                  <div key={run.id} role={run.fieldset ? 'group' : undefined} aria-label={run.fieldset ? `Fieldset: ${run.title}` : undefined} data-fieldset={run.fieldset} className="border-b border-border/60 last:border-b-0">
                    {run.fieldset && <p className="flex items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-1.5 text-xs font-medium text-muted-foreground">Fieldset<span className="text-foreground">{run.title}</span><span className="font-normal tabular-nums">{plural(run.fields.length, 'field')}</span></p>}
                    <Rows id={runId(run.id)} fields={fields} all={run.fields} path="" gutter={def.fields.some(holds)} className={run.fieldset ? 'ml-3 border-l-2 border-border/80' : undefined}
                      empty={tab.shared?.length ? null : <EmptyState size="compact" title={grouped && tab.name ? (readOnly ? 'No field is in this tab' : 'No field is in this tab yet') : readOnly ? 'This type has no fields' : 'No fields yet'}>
                        {!readOnly && (grouped && tab.name ? 'Add one, or drag a field here.' : 'Add the first one.')}</EmptyState>} />
                  </div>
                )
              })}
              {!shown && !!tab.shared?.length && <SharedHere shared={tab.shared} />}
              {groups.map((e) => <Included key={e.type} type={e.type} ctx={ctx} />)}
            </div>
          </section>
        )
      })}
    </>
  )
}

// ------------------------------------------------------------------------------------------------ the tree

/** The field tree of a draft, with drag and drop between every list. */
export function FieldRows(p: TreeProps) {
  const { draft, readOnly, actions, selected, issues, ctx } = p
  // While a field is dragged over another list it is shown there (a copy of the draft); the drop makes it one change.
  const [drag, setDrag] = useState<{ key: string; view: Draft } | null>(null)
  const [said, setSaid] = useState('')
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState<Set<string>>(() => new Set())
  const root = useRef<HTMLDivElement>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const view = drag?.view ?? draft

  // Everything that unfolds, and how many fields there are in all (the filter shows for a long list).
  const { holders, size } = useMemo(() => {
    const holders: string[] = []
    let size = 0
    const walk = (list: DraftField[], base: string) => {
      for (const f of list) {
        size++
        const path = `${base}${base ? SEP : ''}${segment(f)}`
        if (!holds(f)) continue
        holders.push(path)
        if (isGroup(f)) walk(f.fields!, path)
        for (const m of withFields(f)) { const mp = `${path}${SEP}${segment(m)}`; if (!soleMember(f)) holders.push(mp); walk(m.fields!, mp) }
      }
    }
    walk(draft.def.fields, '')
    return { holders, size }
  }, [draft])

  const reveal = useCallback((key: string, self = true) => {
    const path = pathOf(draft.def.fields, key)
    if (!path) return
    const upTo = self ? path.length : path.length - 1
    setOpened((prev) => {
      const next = new Set(prev)
      for (let i = 1; i <= upTo; i++) next.add(path.slice(0, i).join(SEP))
      return next.size === prev.size ? prev : next
    })
  }, [draft])
  // The selected field is in view: what holds it unfolds; a new group or list of items unfolds itself, ready for its fields.
  useEffect(() => {
    if (!selected) return
    const f = findField(draft, selected)
    if (f) reveal(selected, holds(f.node) && !f.node._saved)
  }, [selected]) // eslint-disable-line react-hooks/exhaustive-deps
  // So is every field with a problem.
  useEffect(() => { for (const key of issues.keys()) reveal(key, false) }, [issues]) // eslint-disable-line react-hooks/exhaustive-deps

  // The filter: a field shows when it matches, holds a match, or is inside a match.
  const q = query.trim().toLowerCase()
  const filter = useMemo(() => {
    if (!q) return null
    const shown = new Set<string>(), forced = new Set<string>()
    const hit = (f: DraftField) => `${titleOf(f)} ${String(f.name ?? '')} ${kindInfo(f, ctx).title}`.toLowerCase().includes(q)
    const all = (list: DraftField[]) => { for (const f of list) { shown.add(f._k); all(f.fields ?? []); for (const m of f.of ?? []) { shown.add(m._k); all(m.fields ?? []) } } }
    const walk = (list: DraftField[], base: string): boolean => {
      let any = false
      for (const f of list) {
        const path = `${base}${base ? SEP : ''}${segment(f)}`
        if (hit(f)) { shown.add(f._k); all(f.fields ?? []); for (const m of f.of ?? []) { shown.add(m._k); all(m.fields ?? []) }; any = true; continue }
        let inner = isGroup(f) && walk(f.fields!, path)
        for (const m of f.of ?? []) {
          const mp = `${path}${SEP}${segment(m)}`
          const own = memberTitle(m, ctx).toLowerCase().includes(q) || segment(m).toLowerCase().includes(q)
          if (own) all(m.fields ?? [])
          if (own || (Array.isArray(m.fields) && walk(m.fields, mp))) { shown.add(m._k); forced.add(mp); inner = true }
        }
        if (inner) { shown.add(f._k); forced.add(path); any = true }
      }
      return any
    }
    walk(view.def.fields, '')
    return { shown, forced }
  }, [q, view, ctx])
  const fixed = readOnly || !!filter

  // The deepest list or field under the pointer wins (a group's own fields over the group); the keyboard uses the closest.
  const collide = useCallback<CollisionDetection>((args) => {
    if (!args.pointerCoordinates) { const near = closestCenter(args); return (near.find((c) => !String(c.id).startsWith(LIST)) ? [near.find((c) => !String(c.id).startsWith(LIST))!] : near.slice(0, 1)) }
    const inside = pointerWithin(args)
    const hits = inside.length ? inside : rectIntersection(args)
    const area = (id: string | number) => { const r = args.droppableRects.get(id); return r ? r.width * r.height : Infinity }
    return [...hits].sort((a, b) => area(a.id) - area(b.id)).slice(0, 1)
  }, [])

  /** Is the field in that list already (the same group or list item; at the top level the same tab and fieldset)? */
  const there = (d: Draft, key: string, to: Target) => {
    const from = placeOf(d, key)
    if (!from || from.owner !== to.owner) return false
    return to.owner !== null || !to.place || samePlace(placeIn(d.def, d.def.fields[from.index]), to.place)
  }
  const onStart = (e: DragStartEvent) => setDrag({ key: String(e.active.id), view: draft })
  const onOver = (e: DragOverEvent) => {
    if (!drag || !e.over || e.over.id === e.active.id) return
    const to = targetOf(drag.view, drag.key, String(e.over.id))
    if (!to || there(drag.view, drag.key, to)) return // inside one list the sortable shows the gap itself
    setDrag({ key: drag.key, view: moveWith(drag.view, drag.key, to) })
  }
  const onEnd = (e: DragEndEvent) => {
    if (!drag) return
    let final = drag.view
    const over = e.over && e.over.id !== e.active.id ? String(e.over.id) : null
    if (over && !over.startsWith(LIST)) {
      const to = targetOf(final, drag.key, over)
      if (to && to.index !== undefined) final = moveWith(final, drag.key, to)
    }
    const at = placeOf(final, drag.key), was = placeOf(draft, drag.key)
    setDrag(null)
    if (!at || !was) return
    const place = at.owner === null ? placeIn(final.def, final.def.fields[at.index]) : undefined
    const joined = place && !(was.owner === null && samePlace(placeIn(draft.def, draft.def.fields[was.index]), place)) ? place : undefined
    if (at.owner !== was.owner || at.index !== was.index || joined) actions.moveTo(drag.key, at.owner, at.index, joined)
  }

  const nudge = useCallback((key: string, how: 'up' | 'down' | 'in' | 'out') => {
    const f = findField(draft, key)
    if (!f || readOnly) return
    const title = titleOf(f.node)
    if (how === 'up' || how === 'down') {
      // At the top level a field moves among the fields of its tab and fieldset.
      const sibs = f.owner ? f.list : rootLayout(draft.def).tabs.flatMap((t) => t.runs).find((r) => r.fields.includes(f.node))?.fields ?? f.list
      const at = sibs.indexOf(f.node), other = sibs[at + (how === 'up' ? -1 : 1)]
      if (!other) { setSaid(`${title} is ${how === 'up' ? 'first' : 'last'} already`); return }
      actions.moveTo(key, f.owner?._k ?? null, f.list.indexOf(other))
      setSaid(`${title} moved ${how}, now ${at + (how === 'up' ? 0 : 2)} of ${sibs.length}`)
    } else if (how === 'in') {
      const t = inTarget(draft, key)
      if (!t) { setSaid(`No group or list next to ${title} to move it into`); return }
      reveal(t.owner)
      actions.moveTo(key, t.owner)
      setSaid(`${title} moved into ${t.title}`)
    } else {
      const t = outTarget(draft, key)
      if (!t) { setSaid(`${title} is at the top level already`); return }
      actions.moveTo(key, t.owner, t.index)
      setSaid(`${title} moved out to ${t.title}`)
    }
    // The row may be drawn again in another list: put the focus back on it.
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-key="${key}"] [data-row-main]`)?.focus())
  }, [draft, readOnly, actions, reveal])

  // ↑ and ↓ (also Home and End) walk the rows; Alt with an arrow moves the field instead (the row's own handler).
  const onKey = (e: React.KeyboardEvent) => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
    if (!(e.target as HTMLElement).matches('[data-row-main]')) return
    const rows = [...(root.current?.querySelectorAll<HTMLElement>('[data-row-main]') ?? [])]
    const at = rows.indexOf(e.target as HTMLElement)
    const next = e.key === 'Home' ? rows[0] : e.key === 'End' ? rows.at(-1) : rows[at + (e.key === 'ArrowUp' ? -1 : 1)]
    e.preventDefault()
    next?.focus()
  }

  const isOpen = useCallback((path: string) => opened.has(path) || !!filter?.forced.has(path), [opened, filter])
  const toggle = useCallback((path: string) => setOpened((prev) => { const next = new Set(prev); if (!next.delete(path)) next.add(path); return next }), [])
  const state: TreeState = { ...p, draft: view, active: drag?.key ?? null, fixed, nudge, isOpen, toggle, reveal, shown: filter?.shown ?? null }
  const dragged = drag ? findField(view, drag.key)?.node : null
  const DragIcon = dragged ? paletteIcon(kindInfo(dragged, p.ctx)) : null
  const allOpen = holders.length > 0 && holders.every((h) => opened.has(h))
  const matches = filter ? [...filter.shown].filter((k) => findField(view, k)).length : 0
  return (
    <Tree.Provider value={state}>
      <div ref={root} className="@container space-y-3" onKeyDown={onKey} data-testid="field-rows">
        {(size > 8 || holders.length > 0 || !!query) && (
          <div className="flex flex-wrap items-center gap-2">
            {(size > 8 || !!query) && (
              <SearchField className="min-w-0 flex-1 basis-48 sm:max-w-xs" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }}
                  placeholder="Filter fields" aria-label="Filter fields by title, name or kind" inputClassName="h-8 pr-8" data-testid="field-filter">
                {query && <Button type="button" variant="ghost" size="icon-sm" className="absolute top-1/2 right-0.5 size-7 -translate-y-1/2" aria-label="Clear the filter" onClick={() => setQuery('')}><X /></Button>}
              </SearchField>
            )}
            {filter && <p role="status" className="text-xs text-muted-foreground tabular-nums">{matches} of {size} {size === 1 ? 'field' : 'fields'}{!readOnly && ' · clear the filter to reorder'}</p>}
            {holders.length > 0 && !filter && (
              <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => setOpened(allOpen ? new Set() : new Set(holders))}>
                {allOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}{allOpen ? 'Collapse all' : 'Expand all'}
              </Button>
            )}
          </div>
        )}
        <DndContext sensors={sensors} collisionDetection={collide} onDragStart={onStart} onDragOver={onOver} onDragEnd={onEnd} onDragCancel={() => setDrag(null)}>
          <RootFields def={view.def} query={query.trim()} />
          <DragOverlay dropAnimation={null}>
            {dragged && DragIcon && (
              <div className="flex w-64 max-w-[80vw] items-center gap-2.5 rounded-lg border border-primary bg-card p-2 shadow-lg">
                <span className="flex size-6 shrink-0 items-center justify-center rounded border bg-background text-muted-foreground"><DragIcon className="size-3.5" aria-hidden /></span>
                <FieldLabel title={titleOf(dragged)} name={String(dragged.name ?? '')} />
              </div>
            )}
          </DragOverlay>
        </DndContext>
        {!readOnly && <Button type="button" variant="outline" size="sm" className="w-full border-dashed" onClick={() => actions.add(null)} aria-label="Add field"><Plus />Add field</Button>}
        <p className="sr-only" role="status" aria-live="polite">{said}</p>
      </div>
    </Tree.Provider>
  )
}
