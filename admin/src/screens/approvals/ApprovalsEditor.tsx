// TES-771, TES-890: Approvals, the approval rules of one level: a project (Settings › Members › Approvals), an organization
// (Organization settings › Approvals) or the server (Server admin › Approvals). A rule covers what it matches (what is
// done, the document types and datasets, the risk) and says who approves it, how many people, and whether agents' calls
// it covers wait at all. The rules of the levels above hold too and show read-only with their level. The server enforces
// them on every approval; "Check" is the dry run (the open tasks each rule covers now). Agents read the rules
// (get_settings { section: "approvals" }); only people change them.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Inbox, Plus, ShieldCheck, Trash2, UserCheck, Users } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { refreshInbox } from '@/lib/inbox'
import { OUTSIDE_INBOX_PATH, outsideTasksKey, RISKS, RULE_ACTIONS, rulesApi, rulesKey, type ApprovalRule, type ApprovalSettings, type InheritedRule, type RuleLevel, type RulesAnswer, type RulesAt } from '@/lib/approvals'
import { BUILTIN_ROLE_INFO } from '@/lib/ai-governance'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { SaveBar } from '@/components/app/SaveBar'
import { confirmDialog } from '@/components/app/confirm'
import { ReadOnlyNotice, SettingRow, SettingsHeader } from '@/screens/settings/shared'
import { DatasetPicker, RolesPeoplePicker, TypePicker, type RolesPeopleSource } from '@/components/app/scope-pickers'

const ACTION_LABEL: Record<string, string> = {
  publish: 'Publishing', schema: 'Schema changes', content: 'Content changes', call: 'Other agent calls', instruction: 'Agent instructions', automation: 'Automation steps',
}
const RISK_LABEL: Record<string, string> = { low: 'Low: proposed instructions', medium: 'Medium: drafts, other calls', high: 'High: publishing, schema, deleting' }
const LEVEL_LABEL: Record<RuleLevel, string> = { instance: 'Server', organization: 'Organization', project: 'Project' }
/** The roles a rule above projects can name: the administrators, and the built-in roles people have in each project. */
export const LEVEL_ROLES: RolesPeopleSource['roles'] = [
  { id: 'instance:admin', label: 'Instance admin', hint: 'The admins of this server' },
  { id: 'organization:administrator', label: 'Organization administrator', hint: 'The administrators of the organization it happens in' },
  ...BUILTIN_ROLE_INFO.map((r) => ({ id: r.id, label: r.label, hint: `${r.desc} (in the project it happens in)` })),
]
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'rule'

const hoursInWords = (h: number) => (h % 24 ? `${h} hour${h === 1 ? '' : 's'}` : h === 24 ? 'a day' : `${h / 24} days`)
/** Waiting reminders on (the stored hours again, or a day) or off (0). */
const remind = (cur: ApprovalSettings, saved: ApprovalSettings, on: boolean): ApprovalSettings => ({ ...cur, remindAfterHours: on ? saved.remindAfterHours || 24 : 0 })

/** Settings › Members › Approvals: every member reads the rules, admins change them. */
export function ProjectApprovals() {
  const p = useProject()
  return (
    <ApprovalsEditor at={{ level: 'project', id: p.pid }} readOnly={!p.can('admin') || !!p.project.archivedAt} notice={<ReadOnlyNotice hidden="Changing the rules needs the admin role." />}
      description="Who must approve what in this project, how many people, and which calls of agents wait. Agents and tokens never count as approvers." />
  )
}

export function ApprovalsEditor({ at, description, readOnly: ro = false, notice, source }: {
  at: RulesAt; description: string; readOnly?: boolean; notice?: ReactNode
  /** The roles and people a rule above projects can name; a project's own come from the open project. */ source?: RolesPeopleSource
}) {
  const qc = useQueryClient()
  const rules = rulesApi(at)
  const project = at.level === 'project' ? at.id : null
  const q = useQuery({ queryKey: rulesKey(at), queryFn: rules.get })
  const [draft, setDraft] = useState<ApprovalSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [check, setCheck] = useState<RulesAnswer['affected'] | null>(null)
  useEffect(() => { setDraft(null); setCheck(null) }, [q.data])
  const saved = q.data?.approvals
  const cur = draft ?? saved
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved)
  const problems = useMemo(() => (cur?.rules ?? []).map((r) => (!r.id ? 'Give the rule a name.' : (r.count ?? 1) < 2 && !r.hold && !r.review && !r.approvers?.roles?.length && !r.approvers?.users?.length ? 'The rule changes nothing yet: name the approvers, ask for two or more approvals, or let agents\' calls wait.' : null)), [cur])
  const ids = (cur?.rules ?? []).map((r) => r.id)
  const dupe = ids.some((x, i) => ids.indexOf(x) !== i)
  const set = (next: ApprovalSettings) => { setDraft(next); setCheck(null) }
  const setRule = (i: number, r: ApprovalRule) => cur && set({ ...cur, rules: cur.rules.map((x, j) => (j === i ? r : x)) })
  const add = (preset?: ApprovalRule) => cur && set({ ...cur, rules: [...cur.rules, preset ?? { id: newId(`rule-${cur.rules.length + 1}`), title: '', actions: ['publish'], count: 2 }] })
  const newId = (base: string) => { let id = base; for (let n = 2; ids.includes(id); n++) id = `${base}-${n}`; return id }
  const addReview = () => add({ id: newId('review-before-publishing'), title: 'Review before publishing', review: true, count: 1 })
  /** A recommended rule of a level above: switched off here, on again, or changed here by a rule that stands in for it. */
  const switchOff = (key: string, off: boolean) => cur && set({ ...cur, off: off ? [...(cur.off ?? []), key] : (cur.off ?? []).filter((k) => k !== key) })
  const changeHere = (r: InheritedRule) => { const { level, state: _s, enforcement: _e, replaces: _r, ...copy } = r; add({ ...copy, id: newId(r.id), replaces: `${level}:${r.id}` }) }
  const remove = async (i: number) => {
    if (!cur) return
    const ok = await confirmDialog({ title: 'Remove this rule?', description: cur.rules[i].review ? 'After you save, whoever may publish publishes what it covered without a review, unless another rule asks for one.' : "After you save, what it covers needs only its usual approval, and agents' calls it holds run if nothing else holds them. Calls that wait already keep waiting for a person.", confirmLabel: 'Remove', destructive: true })
    if (ok) set({ ...cur, rules: cur.rules.filter((_, j) => j !== i) })
  }
  const send = async (dryRun: boolean) => {
    if (!cur) return
    setBusy(true)
    try {
      const r = await rules.save(cur, dryRun)
      if (dryRun) { setCheck(r.affected ?? []); return }
      qc.setQueryData(rulesKey(at), r)
      // A rule above projects shows in every project below it.
      void qc.invalidateQueries({ queryKey: ['approval-rules'], refetchType: 'none', predicate: (x) => x.queryKey[1] !== at.level })
      if (project) refreshInbox(qc, project); else void qc.invalidateQueries({ queryKey: outsideTasksKey })
      toast.success('Approval rules saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-6" data-testid="approval-rules" data-level={at.level}>
      <SettingsHeader title="Approvals" description={description}
        actions={project ? undefined : <Button variant="outline" size="sm" asChild><Link to={OUTSIDE_INBOX_PATH} data-testid="approvals-inbox"><Inbox />What waits now</Link></Button>} />
      {notice}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !cur ? <div className="space-y-3" aria-busy="true" aria-label="Loading the rules">{[0, 1].map((i) => <Skeleton key={i} className="h-40" />)}</div>
        : (
          <>
            <InheritedRules rules={q.data!.inherited} source={source} ro={ro} off={cur.off ?? []} replaced={cur.rules.flatMap((r) => (r.replaces ? [r.replaces] : []))} onOff={switchOff} onChange={changeHere} />
            {!cur.rules.length ? (
              <EmptyState icon={ShieldCheck} title="No rules here" variant="card" data-testid="approval-rules-empty"
                action={ro ? undefined : <div className="flex flex-wrap justify-center gap-2">
                  <Button size="sm" onClick={() => add({ id: 'two-for-publish', title: 'Two people approve publishing and schema changes', actions: ['publish', 'schema'], count: 2 })} data-testid="approval-rules-preset"><Users />Two approvers for agents</Button>
                  <Button size="sm" variant="outline" onClick={addReview} data-testid="approval-rules-review-empty"><UserCheck />Review before publishing</Button>
                  <Button size="sm" variant="outline" onClick={() => add()} data-testid="approval-rules-add-empty"><Plus />Add a rule</Button>
                </div>}>
                One approval from anyone who may decide is enough, and an agent's call waits when its connection or its autonomy says so. Add a rule to ask for more people, for certain roles, or to make agents' calls wait. A review before publishing covers people too: what they publish goes live after somebody else approved it.
              </EmptyState>
            ) : cur.rules.map((r, i) => <RuleCard key={i} rule={r} level={at.level} inherited={q.data!.inherited} idPrefix={`${at.level}-rule-${i}`} source={source} ro={ro} problem={problems[i] ?? (dupe && ids.indexOf(r.id) !== i ? 'Two rules have this name.' : null)} onChange={(x) => setRule(i, x)} onRemove={() => void remove(i)} affected={check?.find((a) => a.rule === r.id)?.tasks} />)}
            {!ro && cur.rules.length > 0 && <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => add()} data-testid="approval-rules-add"><Plus />Add a rule</Button>
              <Button variant="outline" size="sm" onClick={addReview} data-testid="approval-rules-review"><UserCheck />Review before publishing</Button></div>}
            {project && <SectionCard title="Reminders" description="An open task that waits too long reminds the people it waits for, once. Tasks that expire within a day remind them too.">
              <SettingRow label="Remind about waiting tasks" htmlFor="remind-after" description={cur.remindAfterHours === 0 ? 'Off: only tasks that are about to expire remind people.' : <span data-testid="approval-remind-hours">{`After ${hoursInWords(cur.remindAfterHours ?? 24)}.`}</span>}>
                {/* TES-970: on or off. Hours set over the API or in a settings file stay in force, and show above. */}
                <Switch id="remind-after" disabled={ro} checked={cur.remindAfterHours !== 0} onCheckedChange={(v) => set(remind(cur, saved!, v))} data-testid="approval-remind-after" />
              </SettingRow>
            </SectionCard>}
            {!ro && (
              <SaveBar dirty={dirty} saving={busy} disabled={problems.some(Boolean) || dupe} onSave={() => send(false)} onReset={() => set(saved!)} saveTestId="approval-rules-save"
                status={dirty ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send(true)} data-testid="approval-rules-check">Check which open tasks they cover</Button> : undefined} />
            )}
          </>
        )}
    </div>
  )
}

/** The rules of the levels above. A required one holds here too; a recommended one can be changed or switched off here. */
function InheritedRules({ rules, source, ro, off, replaced, onOff, onChange }: { rules: InheritedRule[]; source?: RolesPeopleSource; ro: boolean; off: string[]; replaced: string[]; onOff: (key: string, off: boolean) => void; onChange: (r: InheritedRule) => void }) {
  if (!rules.length) return null
  const role = (id: string) => source?.roles.find((r) => r.id === id)?.label ?? LEVEL_ROLES.find((r) => r.id === id)?.label ?? 'a role of the organization'
  const says = (r: ApprovalRule) => {
    const who = [...(r.approvers?.roles ?? []).map(role), ...(r.approvers?.users?.length ? [`${r.approvers.users.length} named ${r.approvers.users.length === 1 ? 'person' : 'people'}`] : [])]
    return [
      r.review ? 'Review before publishing' : r.actions?.length ? r.actions.map((a) => ACTION_LABEL[a] ?? a).join(', ') : 'Everything that waits',
      r.types?.length ? `${r.types.join(', ')} documents` : '', r.datasets?.length ? `in ${r.datasets.join(', ')}` : '', r.risk?.length ? `${r.risk.join(', ')} risk` : '',
      `${r.count ?? 1} ${(r.count ?? 1) === 1 ? 'approval' : 'approvals'}${who.length ? ` by ${who.join(' or ')}` : ''}`,
      r.review && r.takedown ? 'unpublishing and deleting too' : '', r.hold ? "agents' calls wait" : '', r.review && r.exception === false ? 'no exceptions' : '',
    ].filter(Boolean).join(' · ')
  }
  return (
    <SectionCard title="Rules from the levels above" description="A required rule holds here too, and only its own level changes it. A recommended rule holds until you change it or switch it off here.">
      <ul className="-my-3 divide-y" data-testid="approval-rules-inherited">
        {rules.map((r) => {
          const key = `${r.level}:${r.id}`, isOff = off.includes(key), isReplaced = replaced.includes(key), recommended = r.enforcement === 'recommended'
          return (
          <li key={`${r.level}:${r.id}`} className="flex items-start gap-3 py-3" data-testid="approval-rule-inherited" data-id={r.id} data-level={r.level}>
            <span className="min-w-0 flex-1 space-y-0.5"><span className="block text-sm font-medium">{r.title || r.id}</span><span className="block text-xs text-muted-foreground">{says(r)}</span></span>
            {recommended && !ro && !isReplaced && <>
              {!isOff && <Button variant="ghost" size="sm" onClick={() => onChange(r)} data-testid="approval-rule-change-here">Change here</Button>}
              <Button variant="ghost" size="sm" onClick={() => onOff(key, !isOff)} data-testid="approval-rule-off">{isOff ? 'Switch on' : 'Switch off here'}</Button>
            </>}
            {(isOff || isReplaced) && <Badge variant="secondary" className="shrink-0 font-normal" data-testid="approval-rule-state">{isOff ? 'Off here' : 'Changed here'}</Badge>}
            {r.review && <Badge variant="outline" className="shrink-0 font-normal">{recommended ? 'Recommended' : 'Required'}</Badge>}
            <Badge variant="outline" className="shrink-0 font-normal">{LEVEL_LABEL[r.level]}</Badge>
          </li>
          )
        })}
      </ul>
    </SectionCard>
  )
}

function RuleCard({ rule, level, inherited, idPrefix: id, source, ro, problem, onChange, onRemove, affected }: { rule: ApprovalRule; level: RuleLevel; inherited: InheritedRule[]; idPrefix: string; source?: RolesPeopleSource; ro: boolean; problem: string | null; onChange: (r: ApprovalRule) => void; onRemove: () => void; affected?: { id: string; title: string }[] }) {
  const from = rule.replaces ? inherited.find((r) => `${r.level}:${r.id}` === rule.replaces) : undefined
  const toggle = (arr: string[] | undefined, v: string, on: boolean) => { const s = new Set(arr ?? []); if (on) s.add(v); else s.delete(v); return [...s] }
  return (
    <SectionCard title={<>{rule.title || 'New rule'} {rule.id && <span className="ml-1 font-mono text-xs font-normal text-muted-foreground" title="The rule's id">{rule.id}</span>}</>}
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
        {rule.review ? (
          <p className="text-sm text-muted-foreground" data-testid="approval-rule-review">What people publish goes live after somebody who did not change it approved exactly that content. Publish becomes Request review.{from ? ` This rule stands in for “${from.title || from.id}” (${LEVEL_LABEL[from.level]}).` : ''}</p>
        ) : <fieldset className="space-y-2">
          <legend className="text-sm font-medium">What it covers</legend>
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-3">
            {RULE_ACTIONS.map((a) => (
              <label key={a} className="flex items-center gap-2 text-sm">
                <Checkbox disabled={ro} checked={!!rule.actions?.includes(a)} onCheckedChange={(v) => onChange({ ...rule, actions: toggle(rule.actions, a, v === true) })} data-testid={`approval-rule-action-${a}`} />{ACTION_LABEL[a]}
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">None ticked: everything that waits for a person. On an agent's draft, Content changes covers Approve and Publishing covers Publish.</p>
        </fieldset>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-types`}>Document types</Label>
            <TypePicker id={`${id}-types`} disabled={ro} value={rule.types ?? []} onChange={(v) => onChange({ ...rule, types: v })} testId="approval-rule-types" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-datasets`}>Datasets</Label>
            <DatasetPicker id={`${id}-datasets`} disabled={ro} value={rule.datasets ?? []} onChange={(v) => onChange({ ...rule, datasets: v })} testId="approval-rule-datasets" />
          </div>
        </div>
        {!rule.review && <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Risk</legend>
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-3">
            {RISKS.map((x) => (
              <label key={x} className="flex items-center gap-2 text-sm">
                <Checkbox disabled={ro} checked={!!rule.risk?.includes(x)} onCheckedChange={(v) => onChange({ ...rule, risk: toggle(rule.risk, x, v === true) })} data-testid={`approval-rule-risk-${x}`} />{RISK_LABEL[x]}
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">None ticked: any risk.</p>
        </fieldset>}
        <div className="flex items-start justify-between gap-4 rounded-md border p-3">
          <Label htmlFor={`${id}-hold`} className="flex-col items-start gap-0.5"><span>Agents' calls wait</span><span className="leading-normal font-normal text-muted-foreground">A call that an agent makes over MCP or in a run waits for a person when the rule covers it. Programs that write over the HTTP API are not held. Off: the rule only says who approves what waits anyway.</span></Label>
          <Switch id={`${id}-hold`} disabled={ro} checked={!!rule.hold} onCheckedChange={(v) => onChange({ ...rule, hold: v || undefined, ...(v ? { enforcement: undefined } : {}) })} data-testid="approval-rule-hold" />
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Approved by</legend>
          <div data-testid="approval-rule-approvers"><RolesPeoplePicker id={`${id}-approvers`} disabled={ro} source={source} value={rule.approvers ?? {}} onChange={(a) => onChange({ ...rule, approvers: a })} /></div>
          <p className="text-xs text-muted-foreground">{rule.review ? 'Nobody named: anyone who may publish the document. Named: only them, and they still need to be able to publish it.' : 'Nobody named: anyone who may decide it. Named: only them, and they still need the permission it uses.'}</p>
        </fieldset>
        {rule.review && (
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <Label htmlFor={`${id}-takedown`} className="flex-col items-start gap-0.5"><span>Unpublishing and deleting need a review too</span><span className="leading-normal font-normal text-muted-foreground">A published document stays live until somebody else approves taking it down. Off: whoever may publish it takes it down at once. Drafts that were never published are not held.</span></Label>
            <Switch id={`${id}-takedown`} disabled={ro} checked={!!rule.takedown} onCheckedChange={(v) => onChange({ ...rule, takedown: v || undefined })} data-testid="approval-rule-takedown" />
          </div>
        )}
        {rule.review && (
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <Label htmlFor={`${id}-exception`} className="flex-col items-start gap-0.5"><span>Administrators may go without the review</span><span className="leading-normal font-normal text-muted-foreground">A project administrator signed in to the Studio writes why, and Activity keeps the reason. Agents and tokens never can.</span></Label>
            <Switch id={`${id}-exception`} disabled={ro} checked={rule.exception !== false} onCheckedChange={(v) => onChange({ ...rule, exception: v ? undefined : false })} data-testid="approval-rule-exception" />
          </div>
        )}
        {rule.review && level !== 'project' && (
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <Label htmlFor={`${id}-recommended`} className="flex-col items-start gap-0.5"><span>{level === 'instance' ? 'Organizations and projects may change it' : 'Projects may change it'}</span><span className="leading-normal font-normal text-muted-foreground">On: a recommendation, which the level below can change or switch off. Off: required, and the level below can only add stricter rules.{rule.hold ? " A rule that makes agents' calls wait is always required." : ''}</span></Label>
            <Switch id={`${id}-recommended`} disabled={ro || !!rule.hold} checked={rule.enforcement === 'recommended'} onCheckedChange={(v) => onChange({ ...rule, enforcement: v ? 'recommended' : undefined })} data-testid="approval-rule-recommended" />
          </div>
        )}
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
