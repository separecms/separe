// TES-935: the rules of a standing goal, picked from the schema: a field, what is wrong with it, a value. No GROQ: the
// server checks the rules and writes the filter (src/ai/goals/rules.ts, whose operators per field kind this file uses).
// The value inputs are the Query builder's. Also what the check finds right now, before the goal is saved.
import { useMemo } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Loader2, Plus, X } from 'lucide-react'
import { goalRuleOps, ruleCounts, ruleNeedsValue, MAX_GOAL_RULES, type GoalMatch, type GoalRule, type GoalRuleOp } from '../../../../../src/ai/goals/rules.ts' // relative, as the Query builder's operators
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
import { documentTypes } from '@/lib/schema'
import { goalKeys, goalsApi, type GoalCheck } from '@/lib/ai-agents'
import { ActionError } from '@/components/app/StateScreen'
import { cn } from '@/lib/utils'
import { fieldsOf, opLabel, titleField, type BuilderContext, type BuilderField } from '@/screens/query/builder'
import { ValueInput } from '@/screens/query/QueryBuilder'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/** A row while it is edited: the value as typed. */
export interface RuleDraft { field: string; op: GoalRuleOp; value: string }

function ruleLabel(op: GoalRuleOp, f?: BuilderField): string {
  switch (op) {
    case 'empty': return 'is empty'
    case 'not_empty': return 'is not empty'
    case 'shorter_than': return 'is shorter than'
    case 'longer_than': return 'is longer than'
    case 'older_than': return 'is older than'
    case 'newer_than': return 'is newer than'
    default: return opLabel(op, f?.kind ?? 'string')
  }
}

/** The fields every one of the types has, in the first type's order. */
export function useRuleFields(types: string[]): BuilderField[] {
  const p = useProject()
  return useMemo(() => {
    const ctx: BuilderContext = { schema: p.schema, locales: p.locales, defaultLocale: p.defaultLocale, types: documentTypes(p.schema).map((t) => t.name) }
    const computed = new Set(documentTypes(p.schema).flatMap((t) => t.fields.filter((f) => f.type === 'rollup' || f.type === 'formula').map((f) => `${t.name}.${f.name}`)))
    const [first, ...rest] = types.map((t) => fieldsOf(t, ctx).filter((f) => f.path !== '_id' && f.path !== '_lang' && !computed.has(`${t}.${f.path}`)))
    return (first ?? []).filter((f) => rest.every((list) => list.some((x) => x.path === f.path && x.kind === f.kind)))
  }, [p.schema, p.locales, p.defaultLocale, types])
}

export const newRule = (fields: BuilderField[]): RuleDraft => ({ field: (titleField(fields) ?? fields[0])?.path ?? '', op: 'empty', value: '' })
export const ruleDrafts = (rules: GoalRule[] | undefined): RuleDraft[] => (rules ?? []).map((r) => ({ field: r.field, op: r.op, value: r.value === undefined ? '' : String(r.value) }))
/** The rows as the API takes them; null while one is not complete. */
export function rulesOf(rows: RuleDraft[], fields: BuilderField[]): GoalRule[] | null {
  const out: GoalRule[] = []
  for (const r of rows) {
    if (!r.field) return null
    if (!ruleNeedsValue(r.op)) { out.push({ field: r.field, op: r.op }); continue }
    const numeric = !!ruleCounts(r.op) || fields.find((f) => f.path === r.field)?.kind === 'number'
    if (!r.value.trim() || (numeric && !Number.isFinite(Number(r.value)))) return null
    out.push({ field: r.field, op: r.op, value: numeric ? Number(r.value) : r.value })
  }
  return out.length ? out : null
}

/** The rules as one sentence part: "SEO › Description is empty, or it is shorter than 120 characters". */
export function rulesText(rules: GoalRule[], match: GoalMatch | undefined, fields: BuilderField[]): string {
  return rules.map((r) => {
    const f = fields.find((x) => x.path === r.field)
    const value = f?.list?.find((c) => c.value === String(r.value))?.title ?? r.value
    return `${f?.label ?? r.field} ${ruleLabel(r.op, f)}${r.value === undefined ? '' : ` ${value}${ruleCounts(r.op) ? ` ${ruleCounts(r.op)}` : ''}`}`
  }).join(match === 'all' ? ', and ' : ', or ')
}

export function GoalRules({ rows, match, types, onChange, onMatch }: { rows: RuleDraft[]; match: GoalMatch; types: string[]; onChange: (rows: RuleDraft[]) => void; onMatch: (m: GoalMatch) => void }) {
  const p = useProject()
  const fields = useRuleFields(types)
  if (!types.length) return <p className="text-sm text-muted-foreground" data-testid="goal-rules-no-types">Pick the document types first: the rules use their fields.</p>
  const set = (i: number, r: RuleDraft) => onChange(rows.map((x, j) => (j === i ? r : x)))
  return (
    <div className="space-y-2" data-testid="goal-rules">
      <div className="flex min-h-7 flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>A document misses the goal when</span>
        {rows.length > 1 && (
          <Select value={match} onValueChange={(v) => onMatch(v as GoalMatch)}>
            <SelectTrigger size="sm" className="h-7 text-xs" aria-label="How the rules combine" data-testid="goal-match"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="any">any of these is true</SelectItem><SelectItem value="all">all of these are true</SelectItem></SelectContent>
          </Select>
        )}
      </div>
      <ul className="space-y-2" aria-label="Rules">
        {rows.map((r, i) => {
          const f = fields.find((x) => x.path === r.field)
          const ops = f ? goalRuleOps(f) : [r.op]
          const counts = ruleCounts(r.op)
          return (
            <li key={i} className="flex items-start gap-1.5" data-testid="goal-rule" data-field={r.field} data-op={r.op}>
              <div className={cn('grid min-w-0 flex-1 gap-1.5', ruleNeedsValue(r.op) ? 'sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.1fr)]' : 'sm:grid-cols-[minmax(0,2.5fr)_minmax(0,1fr)]')}>
                <Select value={r.field} onValueChange={(path) => { const next = fields.find((x) => x.path === path)!; const o = goalRuleOps(next); set(i, { field: path, op: o.includes(r.op) ? r.op : o[0], value: next.kind === f?.kind && !next.list ? r.value : '' }) }}>
                  <SelectTrigger size="sm" className="w-full min-w-0" aria-label={`Rule ${i + 1}: field`} title={f?.label} aria-invalid={(!!r.field && !f) || undefined} data-testid="goal-rule-field"><SelectValue placeholder="Field">{f?.label ?? r.field}</SelectValue></SelectTrigger>
                  <SelectContent position="popper" className="max-h-72">{fields.map((x) => <SelectItem key={x.path} value={x.path}>{x.label}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={r.op} onValueChange={(op) => set(i, { ...r, op: op as GoalRuleOp, value: ruleCounts(op as GoalRuleOp) === counts ? r.value : '' })}>
                  <SelectTrigger size="sm" className="w-full min-w-0" aria-label={`Rule ${i + 1}: what is wrong`} data-testid="goal-rule-op"><SelectValue /></SelectTrigger>
                  <SelectContent position="popper">{ops.map((op) => <SelectItem key={op} value={op}>{ruleLabel(op, f)}</SelectItem>)}</SelectContent>
                </Select>
                {!ruleNeedsValue(r.op) ? null : counts ? (
                  <div className="flex items-center gap-2">
                    <Input type="number" min={1} step={1} className="h-8 min-w-0 flex-1 tabular-nums" value={r.value} onChange={(e) => set(i, { ...r, value: e.target.value })} aria-label={`Rule ${i + 1}: ${counts}`} data-testid="goal-rule-value" />
                    <span className="text-xs text-muted-foreground">{counts}</span>
                  </div>
                ) : f && <ValueInput n={i + 1} field={f} op={r.op as never} value={r.value} lang={p.defaultLocale} onChange={(value) => set(i, { ...r, value })} />}
              </div>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => onChange(rows.filter((_, j) => j !== i))} disabled={rows.length === 1} aria-label={`Remove rule ${i + 1}`}><X /></Button>
            </li>
          )
        })}
      </ul>
      <Button type="button" size="xs" variant="outline" onClick={() => onChange([...rows, { ...newRule(fields), field: rows.at(-1)?.field || newRule(fields).field }])} disabled={rows.length >= MAX_GOAL_RULES || !fields.length} data-testid="goal-rule-add"><Plus />Add a rule</Button>
    </div>
  )
}

/** What the check finds now, with the agent's access (POST …/goals/try): nothing is saved. `check` null: not complete yet. */
export function CheckPreview({ agentId, check, dataset }: { agentId: string; check: GoalCheck | null; dataset: string | null }) {
  const p = useProject()
  const key = useDebounced(check ? JSON.stringify({ check, dataset }) : '', 400)
  const q = useQuery({ queryKey: [...goalKeys.list(p.pid, agentId), 'try', key], enabled: !!key, retry: false, staleTime: 15_000, placeholderData: keepPreviousData,
    queryFn: () => { const x = JSON.parse(key) as { check: GoalCheck; dataset: string | null }; return goalsApi(p.pid, agentId).try(x.check, x.dataset) } })
  if (!check) return null
  if (q.error) return <ActionError error={q.error} title="The check could not be tried" onRetry={() => q.refetch()} data-testid="goal-preview-error" />
  const r = q.data
  return (
    <div className="flex min-h-9 items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs" role="status" aria-busy={q.isFetching || undefined} data-testid="goal-preview" data-missing={r?.missing}>
      {!r ? <span className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Looking for documents that miss it</span>
        : <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="font-medium">{r.examined === 0 ? 'The agent sees no documents to check.' : r.missing === 0 ? `None of ${r.examined} documents miss it now.` : `${r.missing} of ${r.examined} documents miss it now.`}</span>
            {r.missing > 0 && <span className="text-muted-foreground"> {r.documents.slice(0, 3).map((d) => d.title).join(', ')}{r.missing > 3 ? ` and ${r.missing - 3} more` : ''}</span>}
          </span>}
    </div>
  )
}
