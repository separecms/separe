// TES-857: conditions without code. Rules in words ("Document › Category" "is" "News"), all or any of them, one level of
// groups; the stored shape is the condition object of @separecms/automation-values ({ all: [{ field, op, value }] }).
// A condition written in GROQ (by an agent or by hand) stays GROQ until the person starts over with rules.
import { useMemo, useState } from 'react'
import { Braces, ChevronDown, ListPlus, Plus, Trash2, X } from 'lucide-react'
import { AUTOMATION_CONDITION_OPS, OP_INFO, isConditionObject, type AutomationCondition, type AutomationConditionOp, type ConditionRule, type ValueKind } from '@separecms/automation-values'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { confirmDialog } from '@/components/app/confirm'
import { DurationInput } from './SchemaForm'
import { ExpressionEditor } from './ExpressionEditor'
import { ValueList, ValueText, findValue, useInsertTarget, useValues, valueLabel, type ValueGroup, type ValueOption } from './values-ui'
import type { Completion } from './graph'

type Mode = 'all' | 'any' | 'none'
interface Group { mode: Mode; items: (ConditionRule | Group)[] }
const isGroup = (x: ConditionRule | Group): x is Group => 'items' in x

/** The stored condition as a group the builder edits (a lone rule is "all of" one rule). */
function toGroup(c: AutomationCondition | undefined, depth = 0): Group | null {
  if (!c) return { mode: 'all', items: [] }
  if ('field' in c) return { mode: 'all', items: [c] }
  if ('not' in c) {
    const inner = c.not
    if (depth < 2 && 'any' in inner) { const g = toGroup({ all: inner.any }, depth + 1); return g ? { mode: 'none', items: g.items } : null }
    if ('field' in inner) return { mode: 'none', items: [inner] }
    return null
  }
  const list = 'all' in c ? c.all : c.any
  const items: (ConditionRule | Group)[] = []
  for (const x of list) {
    if ('field' in x) items.push(x)
    else if (depth < 1) { const g = toGroup(x, depth + 1); if (!g) return null; items.push(g) }
    else return null
  }
  return { mode: 'all' in c ? 'all' : 'any', items }
}
function fromGroup(g: Group): AutomationCondition | undefined {
  const items = g.items.map((x) => (isGroup(x) ? fromGroup(x) : x)).filter((x): x is AutomationCondition => !!x)
  if (!items.length) return undefined
  if (g.mode === 'none') return { not: { any: items } }
  return g.mode === 'any' ? { any: items } : { all: items }
}

export interface ConditionBuilderProps {
  id: string
  value: unknown
  onChange: (v: unknown) => void
  label: string
  disabled?: boolean
  /** Fields of the document itself (a document condition): their entries, shown first in the field list. */
  ownFields?: ValueGroup | null
  /** Extra values a rule can test (the waited-for event). */
  extraGroups?: ValueGroup[]
  /** GROQ completions for the expression view. */
  completions?: Completion[]
  invalid?: boolean
  /** What "no rules" means here ("Every document", "Always"). */
  emptyText?: string
}

export function ConditionBuilder({ id, value, onChange, label, disabled, ownFields, extraGroups = [], completions = [], invalid, emptyText = 'No rules: it always applies.' }: ConditionBuilderProps) {
  const catalog = useValues()
  const fieldGroups = useMemo(() => [...(ownFields ? [ownFields] : []), ...extraGroups, ...catalog], [ownFields, extraGroups, catalog])
  const valueGroups = useMemo(() => [...extraGroups, ...catalog], [extraGroups, catalog])
  const groq = typeof value === 'string' ? value : value && typeof value === 'object' && 'expr' in (value as object) ? String((value as { expr: unknown }).expr ?? '') : null
  const [asText, setAsText] = useState(false)
  const group = groq === null && (value === undefined || isConditionObject(value)) ? toGroup(value as AutomationCondition | undefined) : null

  if (groq !== null || asText || !group) {
    const text = groq ?? (value === undefined ? '' : typeof value === 'boolean' ? String(value) : JSON.stringify(value))
    const restart = async () => {
      if (text.trim() && !(await confirmDialog({ title: 'Start over with rules?', description: 'The GROQ condition is removed; add rules in its place.', confirmLabel: 'Start over' }))) return
      setAsText(false); onChange(undefined)
    }
    return (
      <div className="space-y-2" data-testid="condition-groq">
        <ExpressionEditor id={id} label={label} value={groq ?? ''} onChange={(v) => onChange(v || undefined)} completions={completions} invalid={invalid} placeholder='GROQ, e.g. $trigger.document.stock < 5' />
        {!disabled && <Button type="button" size="xs" variant="ghost" onClick={() => void restart()}><ListPlus />Use rules instead</Button>}
      </div>
    )
  }
  const set = (g: Group) => onChange(fromGroup(g))
  return (
    <div className="@container rounded-xl border bg-card" id={id} role="group" aria-label={label} data-testid="condition-builder">
      {group.items.length ? <div className="p-3"><GroupView group={group} onChange={set} fieldGroups={fieldGroups} valueGroups={valueGroups} disabled={disabled} top /></div>
        : <p className="px-4 py-5 text-center text-sm text-muted-foreground">{emptyText}</p>}
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2 border-t bg-muted/20 px-3 py-2">
          <AddButtons group={group} onChange={set} top />
          <Button type="button" size="sm" variant="ghost" className="ml-auto text-muted-foreground" onClick={() => setAsText(true)} data-testid="condition-as-groq"><Braces />Write it in GROQ</Button>
        </div>
      )}
    </div>
  )
}

const MODE_WORDS: Record<Mode, string> = { all: 'All of these are true', any: 'Any of these is true', none: 'None of these is true' }
const JOIN: Record<Mode, string> = { all: 'and', any: 'or', none: 'nor' }
/** The three parts of a rule in columns, so the rules of a condition line up. A narrow form puts them on two lines. */
const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.25rem] gap-2 @xl:grid-cols-[minmax(0,1.2fr)_10.5rem_minmax(0,1.1fr)_2.25rem]'
const newRule = (): ConditionRule => ({ field: '', op: '==', value: '' })

function AddButtons({ group, onChange, top }: { group: Group; onChange: (g: Group) => void; top?: boolean }) {
  const add = (x: ConditionRule | Group) => onChange({ ...group, items: [...group.items, x] })
  return (
    <>
      <Button type="button" size="sm" variant={top ? 'outline' : 'ghost'} className={top ? 'bg-background' : undefined} onClick={() => add(newRule())} data-testid="add-rule"><Plus />Add a rule</Button>
      {top && group.items.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => add({ mode: group.mode === 'any' ? 'all' : 'any', items: [newRule()] })}><ListPlus />Add a group</Button>}
    </>
  )
}

function GroupView({ group, onChange, fieldGroups, valueGroups, disabled, top, onRemove }: {
  group: Group; onChange: (g: Group) => void; fieldGroups: ValueGroup[]; valueGroups: ValueGroup[]; disabled?: boolean; top?: boolean; onRemove?: () => void
}) {
  const setItem = (i: number, x: ConditionRule | Group | null) => onChange({ ...group, items: x ? group.items.map((y, j) => (j === i ? x : y)) : group.items.filter((_, j) => j !== i) })
  return (
    <div className={cn('space-y-2', !top && 'rounded-lg border bg-muted/30 p-3')} data-condition-group={group.mode}>
      {/* A lone rule needs no "all of these", unless it says the opposite. */}
      {(group.items.length > 1 || !top || group.mode === 'none') && (
        <div className="flex items-center gap-2 pb-1">
          <Select value={group.mode} onValueChange={(m) => onChange({ ...group, mode: m as Mode })} disabled={disabled}>
            <SelectTrigger size="sm" className="w-auto bg-background font-medium" aria-label="How the rules combine"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(MODE_WORDS) as Mode[]).map((m) => <SelectItem key={m} value={m}>{MODE_WORDS[m]}</SelectItem>)}</SelectContent>
          </Select>
          {onRemove && !disabled && <Button type="button" size="icon-sm" variant="ghost" className="ml-auto text-muted-foreground" aria-label="Remove this group" title="Remove this group" onClick={onRemove}><X /></Button>}
        </div>
      )}
      {top && !isGroup(group.items[0]) && (
        <div className={cn(COLUMNS, 'hidden text-xs text-muted-foreground @xl:grid')} aria-hidden>
          <span>Value</span><span>Comparison</span><span>Compared with</span>
        </div>
      )}
      <ul className="space-y-2">
        {group.items.map((x, i) => (
          <li key={i} className="space-y-2">
            {i > 0 && <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground" data-join><span className="rounded-md border bg-background px-1.5 py-0.5">{JOIN[group.mode]}</span><span className="h-px flex-1 bg-border" aria-hidden /></p>}
            {isGroup(x)
              ? <GroupView group={x} onChange={(g) => setItem(i, g)} onRemove={() => setItem(i, null)} fieldGroups={fieldGroups} valueGroups={valueGroups} disabled={disabled} />
              : <RuleRow rule={x} onChange={(r) => setItem(i, r)} onRemove={() => setItem(i, null)} fieldGroups={fieldGroups} valueGroups={valueGroups} disabled={disabled} />}
          </li>
        ))}
      </ul>
      {!disabled && !top && <div className="flex flex-wrap gap-2 pt-1"><AddButtons group={group} onChange={onChange} /></div>}
    </div>
  )
}

const opsFor = (kind: ValueKind): AutomationConditionOp[] => AUTOMATION_CONDITION_OPS.filter((op) => OP_INFO[op].kinds.includes(kind) || kind === 'any')
const NUMERIC = /^-?\d+(?:\.\d+)?$/

function RuleRow({ rule, onChange, onRemove, fieldGroups, valueGroups, disabled }: {
  rule: ConditionRule; onChange: (r: ConditionRule) => void; onRemove: () => void; fieldGroups: ValueGroup[]; valueGroups: ValueGroup[]; disabled?: boolean
}) {
  const found = rule.field ? findValue(rule.field, fieldGroups)?.entry : undefined
  const kind = found?.kind ?? 'any'
  const options = found?.options
  const info = OP_INFO[rule.op] ?? OP_INFO['==']
  const ops = opsFor(kind)
  const setOp = (op: AutomationConditionOp) => {
    const need = OP_INFO[op].value
    const next: ConditionRule = { field: rule.field, op }
    if (need === 'list') next.value = Array.isArray(rule.value) ? rule.value : rule.value !== undefined && rule.value !== '' ? [rule.value] : []
    else if (need === 'duration') next.value = typeof rule.value === 'string' && /^P/.test(rule.value) ? rule.value : 'P30D'
    else if (need !== 'none') next.value = Array.isArray(rule.value) ? (rule.value[0] ?? '') : rule.value ?? ''
    onChange(next)
  }
  const setField = (field: string) => {
    const next = findValue(field, fieldGroups)?.entry
    const op = opsFor(next?.kind ?? 'any').includes(rule.op) ? rule.op : '=='
    // Another field's choice is not a choice here: start with an empty value.
    const stale = !!options && field !== rule.field && OP_INFO[op].value !== 'none'
    onChange({ ...rule, field, op, ...(stale ? { value: OP_INFO[op].value === 'list' ? [] : '' } : {}) })
  }
  const setValue = (v: unknown) => onChange({ ...rule, value: kind === 'number' && typeof v === 'string' && NUMERIC.test(v.trim()) ? Number(v) : v })
  const text = rule.value === undefined || rule.value === null || typeof rule.value === 'object' ? '' : String(rule.value)
  const list = Array.isArray(rule.value) ? rule.value.map(String) : []
  return (
    <div className={cn(COLUMNS, 'items-start')} data-rule>
      <div className="col-span-2 min-w-0 @xl:col-span-1"><FieldButton value={rule.field} groups={fieldGroups} onChange={setField} disabled={disabled} /></div>
      <Select value={rule.op} onValueChange={(v) => setOp(v as AutomationConditionOp)} disabled={disabled}>
        <SelectTrigger className="w-full min-w-0 bg-background max-@xl:col-start-1" aria-label="Comparison" data-testid="rule-op"><SelectValue /></SelectTrigger>
        <SelectContent>{(ops.includes(rule.op) ? ops : [rule.op, ...ops]).map((op) => <SelectItem key={op} value={op}>{OP_INFO[op].label}</SelectItem>)}</SelectContent>
      </Select>
      <div className="min-w-0" data-rule-value>
        {info.value === 'one' && (kind === 'boolean'
          ? <Select value={String(rule.value === true || rule.value === 'true')} onValueChange={(v) => setValue(v === 'true')} disabled={disabled}>
              <SelectTrigger className="w-full bg-background" aria-label="Value"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="true">Yes</SelectItem><SelectItem value="false">No</SelectItem></SelectContent>
            </Select>
          : options
            ? <ChoiceOrText key={rule.field} id={`${rule.field}-${rule.op}-v`} options={options} value={text} onChange={setValue} disabled={disabled} />
            : <ValueText id={`${rule.field}-${rule.op}-v`} label="Compared with" value={text} onChange={(v) => setValue(v ?? '')}
                placeholder={kind === 'number' ? 'A number' : kind === 'date' ? '2026-12-31' : 'Type or insert a value'} disabled={disabled} />)}
        {info.value === 'date' && <ValueText id={`${rule.field}-${rule.op}-d`} label="Date" value={text} onChange={(v) => setValue(v ?? '')} placeholder="2026-12-31" disabled={disabled} kinds={['date']} />}
        {info.value === 'duration' && <DurationInput id={`${rule.field}-${rule.op}-dur`} value={text} onChange={(v) => setValue(v ?? 'P30D')} label="How long" disabled={disabled} compact />}
        {info.value === 'list' && (options
          ? <ChoiceList options={options} values={list} onChange={setValue} disabled={disabled} />
          : <ValueList_ values={list} onChange={(v) => setValue(kind === 'number' ? v.map((x) => (NUMERIC.test(x) ? Number(x) : x)) : v)} disabled={disabled} />)}
      </div>
      {!disabled && <Button type="button" size="icon" variant="ghost" className="col-start-3 text-muted-foreground hover:text-destructive max-@xl:row-start-1 @xl:col-start-4" aria-label="Remove this rule" title="Remove this rule" onClick={onRemove}><Trash2 /></Button>}
    </div>
  )
}

/** The value a rule tests, picked from the list (or written as an expression). */
function FieldButton({ value, groups, onChange, disabled }: { value: string; groups: ValueGroup[]; onChange: (v: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(!value && !disabled)
  const pick = (e: string) => { onChange(e); setOpen(false) }
  const focused = useInsertTarget('the rule', pick, { disabled, onFocusOnly: !!value })
  const found = value ? findValue(value, groups) : null
  const Icon = found?.group.icon
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} onFocus={focused} title={value ? valueLabel(value, groups) : undefined} aria-label={`Value to test: ${value ? valueLabel(value, groups) : 'none yet'}`} data-testid="rule-field"
          className={cn('w-full justify-start gap-2 border-input bg-background font-normal', !value && 'text-muted-foreground')}>
          {Icon && <span className={cn('-ml-0.5 flex size-5 shrink-0 items-center justify-center rounded', found.group.cls)}><Icon className="size-3" /></span>}
          {/* The value's own name stays readable; where it comes from gives way first. */}
          {found && found.entry.depth > 0 ? <span className="flex min-w-0 flex-1"><span className="min-w-0 shrink-[4] truncate text-muted-foreground">{found.entry.short}</span><span className="shrink-0 px-1 text-muted-foreground" aria-hidden>›</span><span className="min-w-0 truncate">{found.entry.label}</span></span>
            : <span className="min-w-0 flex-1 truncate text-left">{value ? valueLabel(value, groups) : 'Choose a value'}</span>}
          <ChevronDown className="shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0"><ValueList groups={groups} onPick={pick} /></PopoverContent>
    </Popover>
  )
}

/** One of the known choices; anything else (a value of another step, an old choice) as text. */
function ChoiceOrText({ id, options, value, onChange, disabled }: { id: string; options: ValueOption[]; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const [typing, setTyping] = useState(!!value && !options.some((o) => o.value === value))
  if (typing) return (
    <div className="space-y-1">
      <ValueText id={id} label="Compared with" value={value} onChange={(v) => onChange(v ?? '')} placeholder="Type or insert a value" disabled={disabled} />
      {!disabled && <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => { setTyping(false); if (!options.some((o) => o.value === value)) onChange('') }}>Choose from the list</Button>}
    </div>
  )
  return (
    <Select value={value} onValueChange={(v) => (v === '__other' ? setTyping(true) : onChange(v))} disabled={disabled}>
      <SelectTrigger id={id} className="w-full min-w-0 bg-background" aria-label="Compared with" data-testid="rule-choice"><SelectValue placeholder="Choose" /></SelectTrigger>
      <SelectContent>
        {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
        <SelectSeparator />
        <SelectItem value="__other">Something else…</SelectItem>
      </SelectContent>
    </Select>
  )
}

const BOX = 'flex min-h-9 w-full flex-wrap items-center gap-1 rounded-md border bg-background px-1.5 py-1 shadow-xs dark:bg-input/30'
function Chip({ label, onRemove }: { label: string; onRemove?: () => void }) {
  return (
    <Badge variant="secondary" className="h-6 max-w-full gap-1 rounded-md pr-0.5 text-[0.8125rem] font-normal"><span className="truncate">{label}</span>
      {onRemove && <button type="button" className="rounded-sm p-0.5 outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50" aria-label={`Remove ${label}`} onClick={onRemove}><X className="size-3" /></button>}
    </Badge>
  )
}

/** "Is one of" with known choices: ticked in a list, shown as chips. */
function ChoiceList({ options, values, onChange, disabled }: { options: ValueOption[]; values: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const toggle = (v: string) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v])
  const all = [...options, ...values.filter((v) => !options.some((o) => o.value === v)).map((v) => ({ value: v, label: v }))]
  return (
    <div className={BOX}>
      {all.filter((o) => values.includes(o.value)).map((o) => <Chip key={o.value} label={o.label} onRemove={disabled ? undefined : () => toggle(o.value)} />)}
      {!disabled && (
        <Popover>
          <PopoverTrigger asChild><Button type="button" variant="ghost" size="xs" className="h-6 px-1.5 font-normal text-muted-foreground" data-testid="rule-choices"><Plus />{values.length ? 'Add' : 'Choose values'}</Button></PopoverTrigger>
          <PopoverContent align="start" className="w-64 p-1">
            <ul className="max-h-64 overflow-y-auto" aria-label="Choices">
              {all.map((o) => (
                <li key={o.value}><label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent"><Checkbox checked={values.includes(o.value)} onCheckedChange={() => toggle(o.value)} /><span className="min-w-0 truncate">{o.label}</span></label></li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}

/** Values of "is one of": chips plus a box to add more. */
function ValueList_({ values, onChange, disabled }: { values: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState('')
  const add = () => { const parts = draft.split(',').map((s) => s.trim()).filter(Boolean); if (parts.length) { onChange([...values, ...parts]); setDraft('') } }
  return (
    <div className={cn(BOX, 'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50')}>
      {values.map((v, i) => <Chip key={`${v}-${i}`} label={v} onRemove={disabled ? undefined : () => onChange(values.filter((_, j) => j !== i))} />)}
      <Input value={draft} disabled={disabled} onChange={(e) => setDraft(e.target.value)} onBlur={add} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add() } }}
        placeholder={values.length ? 'Add another' : 'Type a value, press Enter'} aria-label="Add a value" className="h-6 min-w-24 flex-1 border-0 px-1 shadow-none focus-visible:ring-0 dark:bg-transparent" />
    </div>
  )
}

/** A condition in one line of words, for the canvas and summaries. */
export function conditionWords(c: unknown, groups: ValueGroup[]): string {
  if (c === undefined || c === null || c === true) return ''
  if (typeof c === 'string') return c
  if (!isConditionObject(c)) return 'a GROQ condition'
  const one = (x: AutomationCondition): string => {
    if ('field' in x) {
      const options = findValue(x.field, groups)?.entry.options
      const word = (v: unknown) => options?.find((o) => o.value === v)?.label ?? String(v)
      const v = OP_INFO[x.op]?.value === 'none' ? '' : ` ${Array.isArray(x.value) ? x.value.map(word).join(', ') : x.value === undefined ? '' : word(x.value)}`
      return `${x.field ? valueLabel(x.field, groups) : '…'} ${OP_INFO[x.op]?.label ?? x.op}${v}`
    }
    if ('not' in x) return `not (${one(x.not)})`
    const list = 'all' in x ? x.all : x.any
    return list.map(one).join('all' in x ? ' and ' : ' or ')
  }
  return one(c)
}
