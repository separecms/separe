// TES-857: conditions without code. Rules in words ("Document › Category" "is" "News"), all or any of them, one level of
// groups; the stored shape is the condition object of @separecms/automation-values ({ all: [{ field, op, value }] }).
// A condition written in GROQ (by an agent or by hand) stays GROQ until the person starts over with rules.
import { useMemo, useState } from 'react'
import { Braces, ChevronDown, ListPlus, Plus, Trash2, X } from 'lucide-react'
import { AUTOMATION_CONDITION_OPS, OP_INFO, isConditionObject, type AutomationCondition, type AutomationConditionOp, type ConditionRule, type ValueKind } from '@separecms/automation-values'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { confirmDialog } from '@/components/app/confirm'
import { DurationInput } from './SchemaForm'
import { ExpressionEditor } from './ExpressionEditor'
import { ValueList, ValueText, useValues, valueKind, valueLabel, type ValueGroup } from './values-ui'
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
    <div className="space-y-2" id={id} role="group" aria-label={label} data-testid="condition-builder">
      <GroupView group={group} onChange={set} fieldGroups={fieldGroups} valueGroups={valueGroups} disabled={disabled} top emptyText={emptyText} />
      {!disabled && (
        <div className="flex justify-end">
          <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setAsText(true)} data-testid="condition-as-groq"><Braces />Write it in GROQ</Button>
        </div>
      )}
    </div>
  )
}

const MODE_WORDS: Record<Mode, string> = { all: 'all of these are true', any: 'any of these is true', none: 'none of these is true' }

function GroupView({ group, onChange, fieldGroups, valueGroups, disabled, top, emptyText, onRemove }: {
  group: Group; onChange: (g: Group) => void; fieldGroups: ValueGroup[]; valueGroups: ValueGroup[]; disabled?: boolean; top?: boolean; emptyText?: string; onRemove?: () => void
}) {
  const setItem = (i: number, x: ConditionRule | Group | null) => onChange({ ...group, items: x ? group.items.map((y, j) => (j === i ? x : y)) : group.items.filter((_, j) => j !== i) })
  const add = (x: ConditionRule | Group) => onChange({ ...group, items: [...group.items, x] })
  const newRule = (): ConditionRule => ({ field: '', op: '==' as AutomationConditionOp, value: '' })
  return (
    <div className={cn('space-y-2', !top && 'rounded-lg border border-dashed bg-muted/20 p-2.5')} data-condition-group={group.mode}>
      {(group.items.length > 1 || !top) && (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">{top ? 'When' : 'And'}</span>
          <Select value={group.mode} onValueChange={(m) => onChange({ ...group, mode: m as Mode })} disabled={disabled}>
            <SelectTrigger size="sm" className="h-7 w-auto gap-1 text-sm" aria-label="How the rules combine"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(MODE_WORDS) as Mode[]).map((m) => <SelectItem key={m} value={m}>{MODE_WORDS[m]}</SelectItem>)}</SelectContent>
          </Select>
          {onRemove && !disabled && <Button type="button" size="icon-sm" variant="ghost" className="ml-auto" aria-label="Remove this group" onClick={onRemove}><X /></Button>}
        </div>
      )}
      {!group.items.length && top && <p className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">{emptyText}</p>}
      <ul className="space-y-2">
        {group.items.map((x, i) => (
          <li key={i}>
            {isGroup(x)
              ? <GroupView group={x} onChange={(g) => setItem(i, g)} onRemove={() => setItem(i, null)} fieldGroups={fieldGroups} valueGroups={valueGroups} disabled={disabled} />
              : <RuleRow rule={x} onChange={(r) => setItem(i, r)} onRemove={() => setItem(i, null)} fieldGroups={fieldGroups} valueGroups={valueGroups} disabled={disabled} first={i === 0} mode={group.mode} />}
          </li>
        ))}
      </ul>
      {!disabled && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="xs" variant="outline" onClick={() => add(newRule())} data-testid="add-rule"><Plus />Add a rule</Button>
          {top && group.items.length > 0 && <Button type="button" size="xs" variant="ghost" onClick={() => add({ mode: 'any', items: [newRule()] })}><ListPlus />Add a group</Button>}
        </div>
      )}
    </div>
  )
}

const opsFor = (kind: ValueKind): AutomationConditionOp[] => AUTOMATION_CONDITION_OPS.filter((op) => OP_INFO[op].kinds.includes(kind) || kind === 'any')
const NUMERIC = /^-?\d+(?:\.\d+)?$/

function RuleRow({ rule, onChange, onRemove, fieldGroups, valueGroups, disabled, first, mode }: {
  rule: ConditionRule; onChange: (r: ConditionRule) => void; onRemove: () => void; fieldGroups: ValueGroup[]; valueGroups: ValueGroup[]; disabled?: boolean; first: boolean; mode: Mode
}) {
  const kind = rule.field ? valueKind(rule.field, fieldGroups) : 'any'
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
  const setValue = (v: unknown) => onChange({ ...rule, value: kind === 'number' && typeof v === 'string' && NUMERIC.test(v.trim()) ? Number(v) : v })
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-lg border bg-card p-2" data-rule>
      <span className="mt-1.5 w-10 shrink-0 text-right text-xs text-muted-foreground">{first ? 'If' : mode === 'any' ? 'or' : mode === 'none' ? 'nor' : 'and'}</span>
      <FieldButton value={rule.field} groups={fieldGroups} onChange={(field) => onChange({ ...rule, field, ...(opsFor(valueKind(field, fieldGroups)).includes(rule.op) ? {} : { op: '==' as const }) })} disabled={disabled} />
      <Select value={rule.op} onValueChange={(v) => setOp(v as AutomationConditionOp)} disabled={disabled}>
        <SelectTrigger size="sm" className="h-8 w-auto min-w-28" aria-label="Comparison" data-testid="rule-op"><SelectValue /></SelectTrigger>
        <SelectContent>{(ops.includes(rule.op) ? ops : [rule.op, ...ops]).map((op) => <SelectItem key={op} value={op}>{OP_INFO[op].label}</SelectItem>)}</SelectContent>
      </Select>
      <div className="min-w-40 flex-1">
        {info.value === 'one' && (kind === 'boolean'
          ? <Select value={String(rule.value === true || rule.value === 'true')} onValueChange={(v) => setValue(v === 'true')} disabled={disabled}>
              <SelectTrigger size="sm" className="h-8 w-full" aria-label="Value"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="true">Yes</SelectItem><SelectItem value="false">No</SelectItem></SelectContent>
            </Select>
          : <ValueText id={`${rule.field}-${rule.op}-v`} label="Value" value={rule.value === undefined || rule.value === null ? '' : typeof rule.value === 'string' ? rule.value : String(rule.value)} onChange={(v) => setValue(v ?? '')}
              placeholder={kind === 'number' ? 'A number' : kind === 'date' ? '2026-12-31' : 'A value'} disabled={disabled} />)}
        {info.value === 'date' && <ValueText id={`${rule.field}-${rule.op}-d`} label="Date" value={typeof rule.value === 'string' ? rule.value : ''} onChange={(v) => setValue(v ?? '')} placeholder="2026-12-31, or insert a date" disabled={disabled} kinds={['date']} />}
        {info.value === 'duration' && <DurationInput id={`${rule.field}-${rule.op}-dur`} value={typeof rule.value === 'string' ? rule.value : ''} onChange={(v) => setValue(v ?? 'P30D')} label="How long" disabled={disabled} />}
        {info.value === 'list' && <ValueList_ values={Array.isArray(rule.value) ? rule.value.map(String) : []} onChange={(v) => setValue(kind === 'number' ? v.map((x) => (NUMERIC.test(x) ? Number(x) : x)) : v)} disabled={disabled} />}
      </div>
      {!disabled && <Button type="button" size="icon-sm" variant="ghost" className="shrink-0" aria-label="Remove this rule" onClick={onRemove}><Trash2 /></Button>}
    </div>
  )
}

/** The value a rule tests, picked from the list (or written as an expression). */
function FieldButton({ value, groups, onChange, disabled }: { value: string; groups: ValueGroup[]; onChange: (v: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(!value && !disabled)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled} className={cn('h-8 max-w-64 justify-between gap-1 font-normal', !value && 'text-muted-foreground')} aria-label="Value to test" data-testid="rule-field">
          <span className="truncate">{value ? valueLabel(value, groups) : 'Choose a value'}</span><ChevronDown className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0"><ValueList groups={groups} onPick={(e) => { onChange(e); setOpen(false) }} /></PopoverContent>
    </Popover>
  )
}

/** Values of "is one of": chips plus a box to add more. */
function ValueList_({ values, onChange, disabled }: { values: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState('')
  const add = () => { const parts = draft.split(',').map((s) => s.trim()).filter(Boolean); if (parts.length) { onChange([...values, ...parts]); setDraft('') } }
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
      {values.map((v, i) => (
        <Badge key={`${v}-${i}`} variant="secondary" className="gap-1 pr-0.5 font-normal">{v}
          {!disabled && <button type="button" className="rounded-sm p-0.5 hover:bg-foreground/10" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((_, j) => j !== i))}><X className="size-3" /></button>}
        </Badge>
      ))}
      <Input value={draft} disabled={disabled} onChange={(e) => setDraft(e.target.value)} onBlur={add} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add() } }}
        placeholder={values.length ? '' : 'Type a value, press Enter'} aria-label="Add a value" className="h-6 min-w-24 flex-1 border-0 px-1 shadow-none focus-visible:ring-0 dark:bg-transparent" />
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
      const v = OP_INFO[x.op]?.value === 'none' ? '' : ` ${Array.isArray(x.value) ? x.value.join(', ') : x.value === undefined ? '' : String(x.value)}`
      return `${x.field ? valueLabel(x.field, groups) : '…'} ${OP_INFO[x.op]?.label ?? x.op}${v}`
    }
    if ('not' in x) return `not (${one(x.not)})`
    const list = 'all' in x ? x.all : x.any
    return list.map(one).join('all' in x ? ' and ' : ' or ')
  }
  return one(c)
}
