// TES-551 (M6): organization agent templates. OrgAgentTemplates is the card in Organization settings › AI › Instructions:
// the organization's templates (role, version, locked instructions, how many projects copied one), and for its
// administrators New, Edit and Delete in a dialog that edits every field of a template (role, autonomy, toolsets, single
// tools, the ask-first list, budget, limits, instructions and the lock). CopyTemplateDialog is "From a template" in a
// project's Settings › AI › Agents: pick a template, check the slug and name, and the copy opens on its agent page (it
// starts off). A copy is an agent of the project, not a link. TemplateUpdateDialog is the agent page's "Update from
// template": what the update takes and what it keeps (the project's own changes), with "Take the template's" per kept
// field, checked with a dry run before it applies.
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Bot, ChevronRight, Copy, Loader2, Lock, Pencil, Plus, Puzzle, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import {
  AUTONOMY_LABEL, DEFAULT_LIMITS, DEFAULT_REQUIRE_APPROVAL, LIMIT_FIELDS, ROLE_HINT, ROLE_LABEL, TEMPLATE_FIELD_LABEL, agentTemplateKeys, agentTemplatesApi, aiAgentKeys,
  type AgentLimits, type AgentRole, type AgentTemplate, type AgentTemplateInput, type AgentTools, type AgentView, type Autonomy, type TemplateChange, type TemplateField, type TemplateUpdate,
} from '@/lib/ai-agents'
import { SPECIAL_TOOLSETS } from '@/lib/agent'
import { fmtUsd, PERIOD_LABEL, type BudgetPeriod } from '@/lib/ai-governance'
import { instructionKeys } from '@/lib/instructions'
import { MultiPicker, type PickOption } from '@/components/ai/instructions/parts'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { BudgetControl, LimitsGrid, budgetLimitProblems, budgetOf, budgetText, limitsOf, limitsText } from './agent-fields'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ActionError, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'

const moduleOff = (e: unknown) => e instanceof ApiError && e.code === 'module_disabled'

/** Organization settings › AI › Agents. */
export function OrgAgentTemplates({ oid, canWrite }: { oid: string; canWrite: boolean }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: agentTemplateKeys.org(oid), queryFn: () => agentTemplatesApi.org(oid).list(), retry: false })
  const [edit, setEdit] = useState<AgentTemplate | 'new' | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: agentTemplateKeys.org(oid) })
  const remove = async (t: AgentTemplate) => {
    const copies = t.copies ?? 0
    if (!(await confirmDialog({ title: `Delete the ${t.name} template?`, description: copies ? `${copies} project agent${copies === 1 ? ' was' : 's were'} copied from it. They stay as agents of their projects, and their instructions are no longer locked.` : 'No project copied it yet.', confirmLabel: 'Delete template', destructive: true }))) return
    try { await agentTemplatesApi.org(oid).remove(t.id); toast.success('Template deleted'); void refresh() } catch (e) { toastError(e) }
  }
  if (moduleOff(q.error)) {
    return (
      <section className="flex items-start gap-3 rounded-xl border border-dashed px-4 py-4" data-testid="org-agent-templates-off">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground" aria-hidden><Puzzle className="size-4" /></span>
        <div className="min-w-0 space-y-0.5"><h2 className="text-sm font-semibold">Agent templates</h2><p className="text-xs text-muted-foreground">Custom agents come with the AI agents module, which is off for this organization. Turn it on under Modules to define agents your projects copy.</p></div>
      </section>
    )
  }
  return (
    <SectionCard title="Agent templates" id="org-agent-templates"
      description="Custom agents your projects copy. A copy belongs to its project; a template with locked instructions keeps the copies' instructions as written here."
      actions={canWrite ? <Button size="sm" onClick={() => setEdit('new')} data-testid="agent-template-new"><Plus />New template</Button> : undefined} bodyClassName="px-0 py-0 sm:px-0">
      {q.error ? <div className="p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
        : !q.data ? <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading agent templates"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
        : q.data.length === 0 ? <EmptyState size="compact" icon={Bot} title="No agent templates yet" className="m-4" data-testid="agent-templates-empty">{canWrite ? 'Define an agent once, for example a brand writer with the house style, and let every project copy it.' : 'Organization administrators define them.'}</EmptyState>
        : (
          <ul className="divide-y" data-testid="agent-templates">
            {q.data.map((t) => (
              <li key={t.id} className="flex min-w-0 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:px-5" data-testid="agent-template" data-slug={t.slug}>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="flex min-w-0 flex-wrap items-baseline gap-x-2"><span className="font-medium [overflow-wrap:anywhere]">{t.name}</span><span className="font-mono text-[11px] text-muted-foreground">{t.slug}</span></p>
                  {t.description && <p className="line-clamp-2 text-xs text-muted-foreground">{t.description}</p>}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">{ROLE_LABEL[t.role]}</Badge>
                    <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">Autonomy: {AUTONOMY_LABEL[t.autonomy]}</Badge>
                    {t.instructionsLocked && <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal" title="Projects cannot change the copies' instructions"><Lock className="size-3" aria-hidden />Locked instructions</Badge>}
                    <span className="text-[11px] text-muted-foreground tabular-nums">Version {t.version}{t.copies !== undefined ? ` · ${t.copies} cop${t.copies === 1 ? 'y' : 'ies'}` : ''}</span>
                  </div>
                </div>
                {canWrite && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button variant="ghost" size="sm" onClick={() => setEdit(t)} aria-label={`Edit ${t.name}`} data-testid="agent-template-edit"><Pencil />Edit</Button>
                    <Button variant="ghost" size="icon" className="size-8 text-muted-foreground hover:text-destructive" onClick={() => remove(t)} aria-label={`Delete ${t.name}`} data-testid="agent-template-delete"><Trash2 /></Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      {edit && <TemplateDialog oid={oid} template={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { void refresh() }} />}
    </SectionCard>
  )
}

const ROLES: AgentRole[] = ['viewer', 'contributor', 'editor']
const AUTONOMIES: Autonomy[] = ['suggest', 'approve', 'auto']

/** Toolsets and tool groups the dialog suggests (an organization has no project's catalog; the server checks every name). */
const TOOLSET_OPTIONS: PickOption[] = [...SPECIAL_TOOLSETS.map((t) => ({ value: t.name, label: t.title, hint: t.description })),
  ...['content', 'pages', 'data', 'releases', 'media', 'schema', 'i18n', 'collaboration', 'forms', 'automations', 'email', 'analytics'].map((n) => ({ value: n, label: n }))]
const APPROVAL_OPTIONS: PickOption[] = [{ value: 'writes', label: 'Every change' }, { value: 'content.publish', label: 'Publishing' }, { value: 'admin', label: 'Project administration' },
  { value: 'media', label: 'Media' }, { value: 'automations', label: 'Automations' }]

function TemplateDialog({ oid, template: t, onClose, onSaved }: { oid: string; template: AgentTemplate | null; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState({
    name: t?.name ?? '', slug: t?.slug ?? '', description: t?.description ?? '', role: (t?.role ?? 'contributor') as AgentRole, autonomy: (t?.autonomy ?? 'approve') as Autonomy,
    toolsets: t?.tools.toolsets ?? ['core'], allow: t?.tools.allow ?? [], deny: t?.tools.deny ?? [], requireApproval: t?.requireApproval ?? [...DEFAULT_REQUIRE_APPROVAL],
    ...budgetText(t ? t.budget : { limitUsd: 5, period: 'day' }), limits: limitsText({ ...DEFAULT_LIMITS, ...(t?.limits ?? {}) }),
    instructions: t?.instructions ?? '', locked: t?.instructionsLocked ?? false,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [limitsOpen, setLimitsOpen] = useState(false)
  const set = (patch: Partial<typeof d>) => setD((x) => ({ ...x, ...patch }))
  const local = budgetLimitProblems(d)
  if (d.autonomy === 'auto' && d.role !== 'editor') local.autonomy = 'Auto needs the Editor role.'
  // The server's refusal shows at its field (details.field), the rest under the form.
  const serverField = error && typeof error.details?.field === 'string' ? (error.details.field as string) : null
  const err = (field: string) => local[field] ?? (serverField === field || (field === 'budget' && serverField?.startsWith('budget')) ? error?.message : undefined)
  const limitErrors = LIMIT_FIELDS.some((f) => err(`limits.${f.key}`))
  const save = async () => {
    if (Object.keys(local).length) { if (limitErrors) setLimitsOpen(true); return }
    setBusy(true); setError(null)
    const tools: AgentTools = { toolsets: d.toolsets.length ? d.toolsets : ['core'], ...(d.allow.length ? { allow: d.allow } : {}), ...(d.deny.length ? { deny: d.deny } : {}) }
    const body: AgentTemplateInput = { name: d.name.trim(), description: d.description.trim(), role: d.role, autonomy: d.autonomy, tools, requireApproval: d.requireApproval,
      budget: budgetOf(d), limits: limitsOf(d.limits), instructions: d.instructions, instructionsLocked: d.locked, ...(!t && d.slug.trim() ? { slug: d.slug.trim() } : {}) }
    try {
      if (t) await agentTemplatesApi.org(oid).update(t.id, body); else await agentTemplatesApi.org(oid).create(body)
      toast.success(t ? 'Template saved' : 'Template created', { description: t ? 'Copies keep their settings until a project updates them from the template.' : 'Projects of the organization can copy it now.' })
      onSaved(); onClose()
    } catch (e) {
      if (e instanceof ApiError) { setError(e); if (typeof e.details?.field === 'string' && (e.details.field as string).startsWith('limits.')) setLimitsOpen(true) } else toastError(e)
    } finally { setBusy(false) }
  }
  const limitsSummary = LIMIT_FIELDS.filter((f) => d.limits[f.key] !== String(DEFAULT_LIMITS[f.key])).map((f) => `${f.label} ${d.limits[f.key]}`).join(' · ') || 'The defaults'
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="agent-template-dialog">
        <DialogHeader>
          <DialogTitle>{t ? `Edit ${t.name}` : 'New agent template'}</DialogTitle>
          <DialogDescription>Each project copies it as a custom agent and sets its datasets and types there. Projects take a newer version with Update from template.</DialogDescription>
        </DialogHeader>
        <form id="agent-template-form" className="grid gap-5" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="tpl-name">Name</Label><Input id="tpl-name" value={d.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} placeholder="Brand writer" autoFocus data-testid="tpl-name" /></div>
            <div className="grid gap-1.5"><Label htmlFor="tpl-slug">Slug</Label><Input id="tpl-slug" value={d.slug} maxLength={40} onChange={(e) => set({ slug: e.target.value })} placeholder="From the name" disabled={!!t} className="font-mono" aria-describedby="tpl-slug-help" data-testid="tpl-slug" /><p id="tpl-slug-help" className="text-xs text-muted-foreground">{t ? 'Copies name it; it does not change.' : 'Lowercase letters, digits and dashes.'}</p></div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="tpl-desc">Description</Label><Input id="tpl-desc" value={d.description} maxLength={500} onChange={(e) => set({ description: e.target.value })} placeholder="What it does, for the people who copy it" data-testid="tpl-description" /></div>
          <div className="grid gap-1.5">
            <Label id="tpl-role-label">Role</Label>
            <RadioGroup value={d.role} onValueChange={(v) => set({ role: v as AgentRole, ...(v !== 'editor' && d.autonomy === 'auto' ? { autonomy: 'approve' as Autonomy } : {}) })} aria-labelledby="tpl-role-label" className="grid gap-2 sm:grid-cols-3">
              {ROLES.map((r) => (
                <label key={r} htmlFor={`tpl-role-${r}`} className="flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 has-[[data-state=checked]]:border-brand/50">
                  <RadioGroupItem id={`tpl-role-${r}`} value={r} className="mt-0.5" />
                  <span className="space-y-0.5"><span className="block text-sm font-medium">{ROLE_LABEL[r]}</span><span className="block text-xs text-muted-foreground">{ROLE_HINT[r]}</span></span>
                </label>
              ))}
            </RadioGroup>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="tpl-autonomy">Autonomy</Label>
              <Select value={d.autonomy} onValueChange={(v) => set({ autonomy: v as Autonomy })}>
                <SelectTrigger id="tpl-autonomy" className="w-full" aria-invalid={!!err('autonomy') || undefined} data-testid="tpl-autonomy"><SelectValue /></SelectTrigger>
                <SelectContent position="popper">{AUTONOMIES.map((a) => <SelectItem key={a} value={a} disabled={a === 'auto' && d.role !== 'editor'}>{AUTONOMY_LABEL[a]}{a === 'auto' && d.role !== 'editor' ? ' (needs Editor)' : ''}</SelectItem>)}</SelectContent>
              </Select>
              {err('autonomy') && <p className="text-xs text-destructive">{err('autonomy')}</p>}
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="tpl-toolsets">Toolsets</Label>
              <MultiPicker id="tpl-toolsets" label="Toolsets" fill values={d.toolsets} options={TOOLSET_OPTIONS} onChange={(v) => set({ toolsets: v })} placeholder="Add a toolset" free />
              <p className="text-xs text-muted-foreground">{err('tools.toolsets') ?? 'None picked: the core tools.'}</p>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="tpl-allow">Also allow</Label>
              <MultiPicker id="tpl-allow" label="Also allow" fill values={d.allow} options={[]} onChange={(v) => set({ allow: v })} placeholder="Type a tool name" free />
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="tpl-deny">Never allow</Label>
              <MultiPicker id="tpl-deny" label="Never allow" fill values={d.deny} options={[]} onChange={(v) => set({ deny: v })} placeholder="Type a tool name" free />
            </div>
            {(err('tools.allow') || err('tools.deny')) && <p className="text-xs text-destructive sm:col-span-2">{err('tools.allow') ?? err('tools.deny')}</p>}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="tpl-approval">Ask a person first</Label>
            <MultiPicker id="tpl-approval" label="Ask a person first" values={d.requireApproval} options={APPROVAL_OPTIONS} onChange={(v) => set({ requireApproval: v })} placeholder="Add a tool or group" free disabled={d.autonomy === 'suggest'} />
            <p className="text-xs text-muted-foreground">{err('requireApproval') ?? (d.autonomy === 'suggest' ? 'With Suggest, every change waits as a proposal.' : 'Calls to these wait in Tasks until a person approves them, also with Auto.')}</p>
          </div>
          <div className="grid gap-3">
            <p className="text-sm font-medium">Budget and limits</p>
            <BudgetControl id="tpl-budget" value={d} onChange={set} error={err('budget')} testId="tpl-budget" />
            <Collapsible open={limitsOpen || limitErrors} onOpenChange={setLimitsOpen} className="rounded-lg border" data-testid="tpl-limits">
              <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2 text-left outline-none hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" aria-hidden />
                <span className="shrink-0 text-sm font-medium">Limits per run</span>
                <span className="min-w-0 truncate text-xs text-muted-foreground">{limitsSummary}</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="border-t px-3 py-3">
                <LimitsGrid idPrefix="tpl-limit" values={d.limits} onChange={(limits) => set({ limits })} errorOf={err} testIdPrefix="tpl-limit" className="lg:grid-cols-3" />
              </CollapsibleContent>
            </Collapsible>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="tpl-instructions">Instructions</Label>
            <Textarea id="tpl-instructions" rows={6} maxLength={8000} value={d.instructions} onChange={(e) => set({ instructions: e.target.value })} placeholder="What the agent does and how: the house style, what to check, what to report." data-testid="tpl-instructions" />
          </div>
          <label htmlFor="tpl-locked" className="flex items-start gap-3 rounded-lg border px-3 py-2.5">
            <Switch id="tpl-locked" checked={d.locked} onCheckedChange={(v) => set({ locked: v })} className="mt-0.5" data-testid="tpl-locked" />
            <span className="space-y-0.5"><span className="block text-sm font-medium">Lock the instructions</span><span className="block text-xs text-muted-foreground">Projects cannot change the copies' instructions; they take a newer text with Update from template. A lock puts the text in the prompt; it does not make a model obey.</span></span>
          </label>
          {error && !serverField?.match(/^(limits\.|budget|autonomy|requireApproval|tools\.)/) && <ActionError error={error} data-testid="tpl-error" />}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" form="agent-template-form" disabled={busy || !d.name.trim()} data-testid="tpl-save">{busy && <Loader2 className="animate-spin" />}{t ? 'Save template' : 'Create template'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------------------------------------ update from template

const WHY: Record<TemplateChange['why'], string> = {
  template_changed: 'Changed in the template', project_override: 'Changed in this project: kept', taken: 'Changed in this project: takes the template’s', locked: 'Locked by the template',
}
const listOr = (v: unknown, none: string) => (Array.isArray(v) && v.length ? v.join(', ') : none)
/** One value of a field, in words. */
function valueText(field: TemplateField, v: unknown): string {
  if (field === 'role') return ROLE_LABEL[v as AgentRole] ?? String(v ?? '')
  if (field === 'autonomy') return AUTONOMY_LABEL[v as Autonomy] ?? String(v ?? '')
  if (field === 'budget') { const b = v as { limitUsd: number; period: BudgetPeriod } | null; return b ? `${fmtUsd(b.limitUsd)} per ${PERIOD_LABEL[b.period].toLowerCase()}` : 'The project’s budget only' }
  if (field === 'requireApproval') return listOr(v, 'Nothing extra')
  if (field === 'tools') { const t = (v ?? { toolsets: [] }) as AgentTools; return [listOr(t.toolsets, 'core'), t.allow?.length ? `also ${t.allow.join(', ')}` : '', t.deny?.length ? `never ${t.deny.join(', ')}` : ''].filter(Boolean).join('; ') }
  if (field === 'icon') return v ? String(v) : 'None'
  return String(v ?? '') || '(empty)'
}
/** For limits, only the ones that differ. */
function limitLines(a: unknown, b: unknown): { label: string; from: string; to: string }[] {
  const x = (a ?? {}) as Partial<AgentLimits>, y = (b ?? {}) as Partial<AgentLimits>
  return LIMIT_FIELDS.filter((f) => x[f.key] !== y[f.key]).map((f) => ({ label: f.label, from: String(x[f.key] ?? '–'), to: String(y[f.key] ?? '–') }))
}

/** "Update from template" on a copy's agent page: what changes, what the project keeps, then apply. */
export function TemplateUpdateDialog({ pid, agent, open, onClose }: { pid: string; agent: AgentView; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const [take, setTake] = useState<TemplateField[]>([])
  const plan = useQuery({ queryKey: ['ai-agent-template-update', pid, agent.slug, agent.version, take], queryFn: () => agentTemplatesApi.project(pid).update(agent.slug, { dryRun: true, take }), enabled: open, retry: false, placeholderData: (prev) => prev })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const close = () => { if (!busy) { onClose(); setTake([]); setError(null) } }
  const apply = async () => {
    setBusy(true); setError(null)
    try {
      const r: TemplateUpdate = await agentTemplatesApi.project(pid).update(agent.slug, { take })
      await qc.invalidateQueries({ queryKey: instructionKeys.agents(pid) })
      toast.success(`${agent.name} updated from its template`, { description: r.kept.length ? `Kept this project’s ${r.kept.map((f) => TEMPLATE_FIELD_LABEL[f].toLowerCase()).join(', ')}.` : `It has version ${r.to} of the template.` })
      onClose(); setTake([])
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(false) }
  }
  const p = plan.data
  const refused = plan.error instanceof ApiError ? plan.error : null
  const toggle = (f: TemplateField, on: boolean) => setTake((cur) => (on ? [...new Set([...cur, f])] : cur.filter((x) => x !== f)))
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="template-update-dialog">
        <DialogHeader>
          <DialogTitle>Update from the template?</DialogTitle>
          <DialogDescription>
            {p ? p.from === p.to ? <>This copy has version {p.to} of <span className="font-mono">{agent.template?.slug}</span>, the latest. </>
              : <>Version {p.from} → {p.to} of <span className="font-mono">{agent.template?.slug}</span>. </> : null}
            What the template changed is taken. What this project changed since its copy stays, unless you take the template’s value. The name, datasets, types and the on switch stay this project’s.
          </DialogDescription>
        </DialogHeader>
        {!p && plan.isLoading ? <div className="space-y-2" aria-busy="true" aria-label="Checking the update"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
          : !p && plan.error && !refused ? <ErrorState size="compact" error={plan.error} onRetry={() => plan.refetch()} />
          : p && !p.changes.length ? <EmptyState size="compact" icon={RefreshCw} title={p.changed ? 'Nothing to take' : 'Already up to date'} data-testid="template-update-none">{p.changed ? `The settings match. Updating records version ${p.to} of the template.` : `It has version ${p.to} of the template.`}</EmptyState>
          : p ? (
            <ul className="divide-y rounded-lg border" data-testid="template-update-changes">
              {p.changes.map((c) => {
                const lines = c.field === 'limits' ? limitLines(c.project, c.template) : null
                const long = c.field === 'instructions' || c.field === 'description'
                return (
                  <li key={c.field} className="grid gap-1.5 px-3 py-2.5" data-testid="template-update-change" data-field={c.field} data-action={c.action}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-medium">{TEMPLATE_FIELD_LABEL[c.field]}</span>
                      <Badge variant={c.action === 'take' ? 'secondary' : 'outline'} className="h-5 px-1.5 text-[11px] font-normal">{c.action === 'take' ? 'Takes the template’s' : 'Keeps this project’s'}</Badge>
                      <span className="text-xs text-muted-foreground">{WHY[c.why]}</span>
                      {(c.why === 'project_override' || c.why === 'taken') && (
                        <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs">
                          <Checkbox checked={take.includes(c.field)} onCheckedChange={(v) => toggle(c.field, v === true)} data-testid="template-update-take" aria-label={`Take the template’s ${TEMPLATE_FIELD_LABEL[c.field].toLowerCase()}`} />
                          Take the template’s
                        </label>
                      )}
                    </div>
                    {lines ? (
                      <ul className="grid gap-0.5 text-xs">
                        {lines.map((l) => <li key={l.label} className="flex flex-wrap items-center gap-1.5"><span className="text-muted-foreground">{l.label}</span><span className="tabular-nums">{l.from}</span><ArrowRight className="size-3 text-muted-foreground" aria-label="to" /><span className={cn('tabular-nums', c.action === 'take' && 'font-medium')}>{l.to}</span></li>)}
                      </ul>
                    ) : long ? (
                      <div className="grid gap-1.5 text-xs sm:grid-cols-2">
                        <div className="min-w-0"><p className="text-muted-foreground">This project</p><p className="line-clamp-4 whitespace-pre-wrap [overflow-wrap:anywhere]">{valueText(c.field, c.project)}</p></div>
                        <div className="min-w-0"><p className="text-muted-foreground">Template</p><p className={cn('line-clamp-4 whitespace-pre-wrap [overflow-wrap:anywhere]', c.action === 'take' && 'font-medium')}>{valueText(c.field, c.template)}</p></div>
                      </div>
                    ) : (
                      <p className="flex flex-wrap items-center gap-1.5 text-xs [overflow-wrap:anywhere]"><span>{valueText(c.field, c.project)}</span><ArrowRight className="size-3 text-muted-foreground" aria-label="to" /><span className={cn(c.action === 'take' && 'font-medium')}>{valueText(c.field, c.template)}</span></p>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : null}
        {refused && <ActionError error={refused} data-testid="template-update-refused" />}
        {error && <ActionError error={error} data-testid="template-update-error" />}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
          <Button onClick={apply} disabled={busy || !p || !p.changed || !!refused || plan.isFetching} data-testid="template-update-apply">{busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}Update</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Settings › AI › Agents › From a template: copy one of the organization's templates into the project. */
export function CopyTemplateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const q = useQuery({ queryKey: agentTemplateKeys.project(p.pid), queryFn: () => agentTemplatesApi.project(p.pid).list(), enabled: open, retry: false })
  const [pick, setPick] = useState<string | null>(null)
  const [slug, setSlug] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const chosen = q.data?.find((t) => t.id === pick) ?? null
  const close = () => { if (!busy) { onClose(); setPick(null); setSlug(''); setName(''); setError(null) } }
  const choose = (t: AgentTemplate) => { setPick(t.id); setSlug(t.slug); setName(t.name); setError(null) }
  const copy = async () => {
    if (!chosen) return
    setBusy(true); setError(null)
    try {
      const a = await agentTemplatesApi.project(p.pid).copy({ template: chosen.id, slug: slug.trim() || undefined, name: name.trim() || undefined })
      await qc.invalidateQueries({ queryKey: aiAgentKeys.list(p.pid) })
      toast.success(`${a.name} added`, { description: 'It starts off: check its datasets and budget, then turn it on.' })
      onClose(); setPick(null)
      navigate(p.to('settings', 'ai', 'agents', a.slug))
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="copy-template-dialog">
        <DialogHeader>
          <DialogTitle>Add an agent from a template</DialogTitle>
          <DialogDescription>Your organization's agents, ready to copy. The copy belongs to this project; a locked template keeps its instructions.</DialogDescription>
        </DialogHeader>
        {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
          : !q.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading templates"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
          : q.data.length === 0 ? <EmptyState size="compact" icon={Bot} title="No templates in your organization" data-testid="copy-template-empty">Organization administrators add them in Organization settings › AI › Instructions.</EmptyState>
          : (
            <form id="copy-template-form" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void copy() }}>
              <RadioGroup value={pick ?? ''} onValueChange={(v) => { const t = q.data!.find((x) => x.id === v); if (t) choose(t) }} aria-label="Template" className="grid gap-2" data-testid="copy-template-list">
                {q.data.map((t) => (
                  <label key={t.id} htmlFor={`ct-${t.id}`} className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 has-[[data-state=checked]]:border-brand/50 has-[[data-state=checked]]:bg-brand/5" data-slug={t.slug}>
                    <RadioGroupItem id={`ct-${t.id}`} value={t.id} className="mt-0.5" />
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-baseline gap-x-2"><span className="text-sm font-medium">{t.name}</span><span className="text-xs text-muted-foreground">{ROLE_LABEL[t.role]} · version {t.version}</span>{t.instructionsLocked && <Lock className="size-3 self-center text-muted-foreground" aria-label="Locked instructions" />}</span>
                      {t.description && <span className="line-clamp-2 block text-xs text-muted-foreground">{t.description}</span>}
                    </span>
                  </label>
                ))}
              </RadioGroup>
              {chosen && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="grid gap-1.5"><Label htmlFor="ct-name">Name</Label><Input id="ct-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} data-testid="copy-template-name" /></div>
                  <div className="grid gap-1.5"><Label htmlFor="ct-slug">Slug</Label><Input id="ct-slug" value={slug} maxLength={40} onChange={(e) => setSlug(e.target.value)} className="font-mono" data-testid="copy-template-slug" /></div>
                </div>
              )}
              {error && <ActionError error={error} data-testid="copy-template-error" />}
            </form>
          )}
        <DialogFooter>
          {q.data?.length === 0 ? <Button variant="outline" onClick={close}>Close</Button> : (
            <>
              <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
              <Button type="submit" form="copy-template-form" disabled={busy || !chosen} data-testid="copy-template-go">{busy ? <Loader2 className="animate-spin" /> : <Copy />}Add agent</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
