// TES-771: Settings › Members › Approval rules. Who must approve what in Tasks, and how many people: a rule covers the
// tasks it matches (what they do, the document types and datasets, the risk) and names the roles or people who approve
// them and how many approvals each task needs (two for publishing, say). The server enforces them on every approval
// (the Studio, HTTP, decide_task); "Check" is the dry run (the open tasks each rule covers now). Everyone reads the
// rules; admins change them. Agents: update_settings { section: "approvals" } (PUT /v1/projects/:pid/approval-rules).
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, ShieldCheck, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { inboxApi, inboxKeys, refreshInbox, RISKS, RULE_ACTIONS, type ApprovalRule, type ApprovalSettings, type RulesAnswer } from '@/lib/inbox'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { SaveBar } from '@/components/app/SaveBar'
import { confirmDialog } from '@/components/app/confirm'
import { ReadOnlyNotice, SettingRow, SettingsHeader } from './shared'

const ACTION_LABEL: Record<string, string> = {
  publish: 'Publishing', schema: 'Schema changes', content: 'Content changes', call: 'Other agent calls', instruction: 'Agent instructions', automation: 'Automation steps',
}
const ROLES = ['owner', 'admin', 'editor', 'contributor', 'viewer']
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'rule'

export function ApprovalRulesSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const admin = p.can('admin')
  const ro = !admin || !!p.project.archivedAt
  const q = useQuery({ queryKey: inboxKeys.rules(p.pid), queryFn: () => inboxApi(p.pid).rules() })
  const [draft, setDraft] = useState<ApprovalSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [check, setCheck] = useState<RulesAnswer['affected'] | null>(null)
  useEffect(() => { setDraft(null); setCheck(null) }, [q.data])
  const saved = q.data?.approvals
  const cur = draft ?? saved
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved)
  const problems = useMemo(() => (cur?.rules ?? []).map((r) => (!r.id ? 'Give the rule a name.' : (r.count ?? 1) < 2 && !r.approvers?.roles?.length && !r.approvers?.users?.length ? 'Name the approvers, or ask for two or more approvals.' : null)), [cur])
  const ids = (cur?.rules ?? []).map((r) => r.id)
  const dupe = ids.some((x, i) => ids.indexOf(x) !== i)
  const set = (next: ApprovalSettings) => { setDraft(next); setCheck(null) }
  const setRule = (i: number, r: ApprovalRule) => cur && set({ ...cur, rules: cur.rules.map((x, j) => (j === i ? r : x)) })
  const add = (preset?: ApprovalRule) => cur && set({ ...cur, rules: [...cur.rules, preset ?? { id: `rule-${cur.rules.length + 1}`, title: '', actions: ['publish'], count: 2 }] })
  const remove = async (i: number) => {
    if (!cur) return
    const ok = await confirmDialog({ title: 'Remove this rule?', description: 'Tasks it covers need only their usual approval after you save.', confirmLabel: 'Remove', destructive: true })
    if (ok) set({ ...cur, rules: cur.rules.filter((_, j) => j !== i) })
  }
  const send = async (dryRun: boolean) => {
    if (!cur) return
    setBusy(true)
    try {
      const r = await inboxApi(p.pid).saveRules(cur, dryRun)
      if (dryRun) { setCheck(r.affected ?? []); return }
      qc.setQueryData(inboxKeys.rules(p.pid), r)
      refreshInbox(qc, p.pid)
      toast.success('Approval rules saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-6" data-testid="approval-rules">
      <SettingsHeader title="Approval rules" description="Who must approve what in Tasks, and how many people. Agents and tokens never count as approvers. Whether an agent's call waits for a person at all is the agent's autonomy (Settings › AI › Agents)." />
      <ReadOnlyNotice hidden="Changing the rules needs the admin role." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !cur ? <div className="space-y-3" aria-busy="true" aria-label="Loading the rules">{[0, 1].map((i) => <Skeleton key={i} className="h-40" />)}</div>
        : (
          <>
            {!cur.rules.length ? (
              <EmptyState icon={ShieldCheck} title="No approval rules" variant="card" data-testid="approval-rules-empty"
                action={ro ? undefined : <div className="flex flex-wrap justify-center gap-2">
                  <Button size="sm" onClick={() => add({ id: 'two-for-publish', title: 'Two people approve publishing and schema changes', actions: ['publish', 'schema'], count: 2 })} data-testid="approval-rules-preset"><Users />Two approvers for publishing</Button>
                  <Button size="sm" variant="outline" onClick={() => add()} data-testid="approval-rules-add-empty"><Plus />Add a rule</Button>
                </div>}>
                One approval from anyone who may decide a task is enough. Add a rule to ask for more approvals, or for approvals from certain roles or people.
              </EmptyState>
            ) : cur.rules.map((r, i) => <RuleCard key={i} rule={r} ro={ro} problem={problems[i] ?? (dupe && ids.indexOf(r.id) !== i ? 'Two rules have this name.' : null)} onChange={(x) => setRule(i, x)} onRemove={() => void remove(i)} affected={check?.find((a) => a.rule === r.id)?.tasks} />)}
            {!ro && cur.rules.length > 0 && <Button variant="outline" size="sm" onClick={() => add()} data-testid="approval-rules-add"><Plus />Add a rule</Button>}
            <SectionCard title="Reminders" description="An open task that waits longer than this reminds the people it waits for, once. Tasks that expire within a day remind them too.">
              <SettingRow label="Remind after" htmlFor="remind-after" description="0 turns waiting reminders off.">
                <div className="flex items-center gap-2">
                  <Input id="remind-after" type="number" min={0} max={720} className="h-8 w-20 tabular-nums" disabled={ro} value={cur.remindAfterHours ?? 24}
                    onChange={(e) => set({ ...cur, remindAfterHours: e.target.value === '' ? 0 : Math.max(0, Math.min(720, Math.round(Number(e.target.value)))) })} data-testid="approval-remind-after" />
                  <span className="text-sm text-muted-foreground">hours</span>
                </div>
              </SettingRow>
            </SectionCard>
            {!ro && (
              <SaveBar dirty={dirty} saving={busy} disabled={problems.some(Boolean) || dupe} onSave={() => send(false)} onReset={() => set(saved!)} saveTestId="approval-rules-save"
                status={dirty ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send(true)} data-testid="approval-rules-check">Check which open tasks they cover</Button> : undefined} />
            )}
          </>
        )}
    </div>
  )
}

function RuleCard({ rule, ro, problem, onChange, onRemove, affected }: { rule: ApprovalRule; ro: boolean; problem: string | null; onChange: (r: ApprovalRule) => void; onRemove: () => void; affected?: { id: string; title: string }[] }) {
  const toggle = (arr: string[] | undefined, v: string, on: boolean) => { const s = new Set(arr ?? []); if (on) s.add(v); else s.delete(v); return [...s] }
  const roles = rule.approvers?.roles ?? []
  const otherRoles = roles.filter((x) => !ROLES.includes(x))
  const approvers = (a: ApprovalRule['approvers']) => (a && (a.roles?.length || a.users?.length) ? a : undefined)
  const id = `rule-${rule.id}`
  return (
    <SectionCard title={rule.title || 'Untitled rule'} description={<span className="font-mono text-xs">{rule.id}</span>}
      actions={!ro ? <Button variant="ghost" size="icon-sm" aria-label={`Remove ${rule.title || `untitled rule ${rule.id}`}`} onClick={onRemove} data-testid="approval-rule-remove"><Trash2 /></Button> : undefined}>
      <div className="space-y-4" data-testid="approval-rule" data-id={rule.id}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-title`}>Name</Label>
            <Input id={`${id}-title`} disabled={ro} value={rule.title ?? ''} placeholder="Two people approve publishing" onChange={(e) => onChange({ ...rule, title: e.target.value, ...(rule.title ? {} : { id: slug(e.target.value) }) })} data-testid="approval-rule-title" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-count`}>Approvals needed</Label>
            <Input id={`${id}-count`} type="number" min={1} max={5} disabled={ro} className="w-20 tabular-nums" value={rule.count ?? 1} onChange={(e) => onChange({ ...rule, count: Math.max(1, Math.min(5, Math.round(Number(e.target.value) || 1))) })} data-testid="approval-rule-count" />
          </div>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Tasks that</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {RULE_ACTIONS.map((a) => (
              <label key={a} className="flex items-center gap-2 text-sm">
                <Checkbox disabled={ro} checked={!!rule.actions?.includes(a)} onCheckedChange={(v) => onChange({ ...rule, actions: toggle(rule.actions, a, v === true) })} data-testid={`approval-rule-action-${a}`} />{ACTION_LABEL[a]}
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">None ticked: every kind of task.</p>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-types`}>Document types</Label>
            <Input id={`${id}-types`} disabled={ro} placeholder="Any type" defaultValue={(rule.types ?? []).join(', ')} onBlur={(e) => onChange({ ...rule, types: list(e.target.value) })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-datasets`}>Datasets</Label>
            <Input id={`${id}-datasets`} disabled={ro} placeholder="Any dataset" defaultValue={(rule.datasets ?? []).join(', ')} onBlur={(e) => onChange({ ...rule, datasets: list(e.target.value) })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-risk`}>Risk</Label>
            <Select disabled={ro} value={rule.risk ?? 'any'} onValueChange={(v) => onChange({ ...rule, risk: v === 'any' ? undefined : v as ApprovalRule['risk'] })}>
              <SelectTrigger id={`${id}-risk`} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any risk</SelectItem>
                {RISKS.map((r) => <SelectItem key={r} value={r}>{r === 'high' ? 'High (publish, schema, delete)' : r === 'medium' ? 'Medium and higher' : 'Low and higher'}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Approved by</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {ROLES.map((r) => (
              <label key={r} className="flex items-center gap-2 text-sm capitalize">
                <Checkbox disabled={ro} checked={roles.includes(r)} onCheckedChange={(v) => onChange({ ...rule, approvers: approvers({ ...rule.approvers, roles: toggle(roles, r, v === true) }) })} data-testid={`approval-rule-role-${r}`} />{r}
              </label>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input aria-label="Custom roles" disabled={ro} placeholder="Custom roles, comma separated" defaultValue={otherRoles.join(', ')}
              onBlur={(e) => onChange({ ...rule, approvers: approvers({ ...rule.approvers, roles: [...roles.filter((x) => ROLES.includes(x)), ...list(e.target.value)] }) })} />
            <Input aria-label="People" disabled={ro} placeholder="People: emails, comma separated" defaultValue={(rule.approvers?.users ?? []).join(', ')}
              onBlur={(e) => onChange({ ...rule, approvers: approvers({ ...rule.approvers, users: list(e.target.value) }) })} data-testid="approval-rule-users" />
          </div>
          <p className="text-xs text-muted-foreground">Nobody named: anyone who may decide the task. Named: only them, and they still need the permission the task uses.</p>
        </fieldset>
        {problem && <p className="text-sm text-destructive" role="alert" data-testid="approval-rule-problem">{problem}</p>}
        {affected && (
          <div className="rounded-md bg-muted/50 px-3 py-2 text-sm" data-testid="approval-rule-affected">
            {affected.length ? <>Covers {affected.length} open {affected.length === 1 ? 'task' : 'tasks'} now: <span className="text-muted-foreground">{affected.slice(0, 5).map((t) => t.title).join(', ')}{affected.length > 5 ? ', …' : ''}</span></> : 'Covers no open task now.'}
          </div>
        )}
      </div>
    </SectionCard>
  )
}
