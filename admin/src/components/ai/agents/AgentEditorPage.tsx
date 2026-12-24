// TES-551 (M2): one custom agent on its own page, Settings › AI › Agents › <agent> (settings/ai/agents/<slug>, and
// settings/ai/agents/new to create one). Every field of the agent: name, slug (create only), description, on/off,
// instructions, role and scope, tools (toolsets, allow, deny), autonomy and what waits for a person, its budget and the
// per-run limits. Each change is checked with a dry run (the server's own validation, so its errors and hints show at the
// field) before Save is offered. One column (TES-820): an existing agent's spend, state, owner, credential and ids sit in
// a strip under the header; the single tools and the per-run limits fold away until they are needed. A required field
// shows its error once it was left or after a Create; Run starts a run, Delete removes it (its runs stay). TES-626:
// below, project admins find the agent's Evals (its eval cases and eval runs, components/ai/evals/EvalsView;
// ?evalRun=<id>, ?fromRun=<run id>). TES-772: the strip starts with what the agent may do in one line; under the strip,
// "What it did" (AgentActivity: its last 7 days and latest runs with their report line).
// TES-935: the form asks one question, "How much may it do alone?" (Suggest changes, Write drafts, Publish too), and shows
// what the answer comes to as Can / Asks first / Cannot: the server's list from the dry run (./Abilities.tsx,
// src/ai/abilities.ts), so it is what a run meets. Everything else (slug, role and scope, tools, the choice per action,
// quiet hours, budget and limits) sits under Advanced, which opens by itself when a field in it needs a fix. After Create
// the page starts at the top with Run in focus. No icon before the title.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CheckCircle2, ChevronRight, Copy, Eye, FlaskConical, ListTree, Loader2, Lock, MoreHorizontal, Play, RotateCcw, Save, SearchX, ShieldAlert, Trash2, TriangleAlert } from 'lucide-react'
import { Notice } from '@/components/app/Notice'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ToneBadge, TONE_TEXT } from '@/components/app/ToneBadge'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { agentApi, agentKeys, SPECIAL_TOOLSETS } from '@/lib/agent'
import { documentTypes } from '@/lib/schema'
import { browserZone } from '@/lib/time'
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { TimeZonePicker } from '@/components/app/filter-bar'
import { fmtUsd, PERIOD_NOUN, type BudgetPeriod } from '@/lib/ai-governance'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { instructionKeys } from '@/lib/instructions'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import {
  AUTONOMY_HINT, AUTONOMY_LABEL, AUTONOMY_QUESTION, DEFAULT_LIMITS, DEFAULT_REQUIRE_APPROVAL, LIMIT_FIELDS, ROLE_HINT, ROLE_LABEL, TRUST_ACTIONS, TRUST_CHOICE_LABEL, abilityReason, aiAgentKeys, coversAction, customAgentsApi, withLevel, withoutOverriddenTrust,
  type AgentAbilities, type AgentInput, type AgentRole, type AgentView, type Autonomy, type TrustChoice, type TrustLevel,
} from '@/lib/ai-agents'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { EvalsView } from '@/components/ai/evals/EvalsView'
import { StandingGoals } from './StandingGoals' // TES-773
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { WriteScopeEditor, limitOf, limitProblem, type WriteLimit } from '@/components/access/WriteScopeEditor' // TES-583
import { SectionCard } from '@/components/app/common'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton, IdRow } from '@/components/app/detail-page'
import { confirmDialog } from '@/components/app/confirm'
import { BudgetBar } from '@/components/ai/parts'
import { BudgetControl, LimitsGrid, budgetLimitProblems, budgetOf, budgetText, limitsOf, limitsText, type LimitsText } from './agent-fields'
import { MultiPicker, type PickOption } from '@/components/ai/instructions/parts'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { RunAgentDialog } from './CustomAgents'
import { TemplateUpdateDialog } from './AgentTemplates'
import { AgentActivity, settingsLine } from './AgentActivity' // TES-772
import { AbilityList, UnreadableTypes } from './Abilities' // TES-935
import { slugify } from '@/lib/slug'
import { TimeAgo } from '@/components/app/TimeAgo'
import { PRIVATE_MEDIA } from '@/components/access/TypeScopeEditor' // TES-982
import { PUBLIC_MEDIA, PUBLIC_MEDIA_RUNS } from '@/lib/agent'

interface Draft {
  slug: string; slugTouched: boolean; name: string; description: string; enabled: boolean; role: AgentRole; instructions: string
  toolsets: string[]; allow: string[]; deny: string[]; datasets: string[]; readTypes: string[]; writeTypes: string[]
  autonomy: Autonomy; requireApproval: string[]; ownBudget: boolean; budgetLimit: string; budgetPeriod: BudgetPeriod
  limits: LimitsText; /** TES-583 */ writeLimit: WriteLimit
  /** TES-935: the role before “Publish too” made it Editor (lib/ai-agents.ts withLevel). */ roleBefore: AgentRole | null
  /** TES-773 */ trust: Record<string, TrustLevel>; quietOn: boolean; quietFrom: string; quietTo: string; quietTz: string
}
const localTz = () => browserZone()
const SLUG_RE = /^[a-z][a-z0-9-]{1,39}$/
/** Fields a fresh form leaves empty: their errors wait until the field was left or a Create was tried. */
const GATED = new Set(['name', 'slug'])
/** The fields of the first two sections; every other one is under Advanced. */
const BASIC = new Set(['name', 'description', 'instructions', 'autonomy'])
const isPrivate = (t: { visibility?: string }) => t.visibility === 'private'
const slugOf = (name: string) => slugify(name, 40)

function draftOf(a: AgentView | null): Draft {
  if (!a) {
    return { slug: '', slugTouched: false, name: '', description: '', enabled: true, role: 'contributor', instructions: '', toolsets: ['core'], allow: [], deny: [], datasets: [], readTypes: [], writeTypes: [],
      autonomy: 'approve', requireApproval: [...DEFAULT_REQUIRE_APPROVAL], ownBudget: true, budgetLimit: '5', budgetPeriod: 'day', limits: limitsText(DEFAULT_LIMITS), writeLimit: limitOf(null),
      roleBefore: null, trust: {}, quietOn: false, quietFrom: '20:00', quietTo: '07:00', quietTz: localTz() }
  }
  // "*" is every type without its private content: alone it is the empty choice, next to private types it stays.
  const stored = a.scope.types?.read ?? []
  const read = stored.length === 1 && stored[0] === '*' ? [] : stored
  return {
    slug: a.slug, slugTouched: true, name: a.name, description: a.description, enabled: a.enabled, role: a.role ?? 'contributor', instructions: a.instructions ?? '',
    toolsets: a.tools.toolsets, allow: a.tools.allow ?? [], deny: a.tools.deny ?? [], datasets: a.scope.datasets ?? [], readTypes: read, writeTypes: a.scope.types?.write ?? [],
    autonomy: a.autonomy, requireApproval: a.requireApproval, ...budgetText(a.budget),
    limits: limitsText({ ...DEFAULT_LIMITS, ...a.limits }), writeLimit: limitOf(a.scope.writeScope),
    roleBefore: null, trust: a.trust ?? {}, quietOn: !!a.quietHours, quietFrom: a.quietHours?.from ?? '20:00', quietTo: a.quietHours?.to ?? '07:00', quietTz: a.quietHours?.timezone ?? localTz(),
  }
}

/** Client checks before the dry run: what is missing or out of range, by field. */
function problems(d: Draft, creating: boolean): Record<string, string> {
  const out: Record<string, string> = {}
  if (!d.name.trim()) out.name = 'Give the agent a name.'
  else if (d.name.trim().length > 60) out.name = 'At most 60 characters.'
  const slug = d.slug || slugOf(d.name)
  if (creating && slug && (!SLUG_RE.test(slug) || ['assistant', 'actions', 'new', 'runs', 'pause', 'all'].includes(slug))) out.slug = '2 to 40 lowercase letters, digits and dashes, starting with a letter (not assistant, actions or new).'
  if (d.instructions.length > 8000) out.instructions = 'At most 8,000 characters.'
  if (d.role !== 'viewer' && limitProblem(d.writeLimit, [])) out['write-limit'] = `${limitProblem(d.writeLimit, [])}.`
  Object.assign(out, budgetLimitProblems(d))
  if (d.autonomy === 'auto' && d.role !== 'editor') out.autonomy = '“Publish too” needs the Editor role (Advanced).'
  if (d.quietOn && (!/^\d\d:\d\d$/.test(d.quietFrom) || !/^\d\d:\d\d$/.test(d.quietTo) || d.quietFrom === d.quietTo)) out.quietHours = 'Pick a start and an end that differ.'
  return out
}

function inputOf(d: Draft, creating: boolean): AgentInput {
  const types = d.readTypes.length || d.writeTypes.length ? { read: d.readTypes.length ? d.readTypes : ['*'], ...(d.writeTypes.length ? { write: d.writeTypes } : {}) } : undefined
  return {
    ...(creating ? { slug: d.slug || slugOf(d.name) } : {}),
    name: d.name.trim(), description: d.description.trim(), enabled: d.enabled, role: d.role, instructions: d.instructions,
    tools: { toolsets: d.toolsets.length ? d.toolsets : ['core'], ...(d.allow.length ? { allow: d.allow } : {}), ...(d.deny.length ? { deny: d.deny } : {}) },
    scope: { ...(d.datasets.length ? { datasets: d.datasets } : {}), ...(types ? { types } : {}), ...(d.role !== 'viewer' && d.writeLimit.scope ? { writeScope: d.writeLimit.scope } : {}) },
    autonomy: d.autonomy, requireApproval: d.requireApproval,
    budget: budgetOf(d),
    limits: limitsOf(d.limits),
    trust: withoutOverriddenTrust(d.autonomy, d.requireApproval, d.trust), quietHours: d.quietOn ? { from: d.quietFrom, to: d.quietTo, timezone: d.quietTz } : null,
  }
}

type Check = { state: 'idle' | 'checking' } | { state: 'ok'; key: string; changed?: string[] } | { state: 'refused'; key: string; error: ApiError }

export function AgentEditorPage({ id }: { id: string }) {
  const p = useProject()
  const creating = id === 'new'
  const listTo = p.to('settings', 'ai', 'agents')
  const back = <BackLink to={listTo} testId="agent-editor-back">Agents</BackLink>
  const q = useQuery({ queryKey: aiAgentKeys.one(p.pid, id), queryFn: () => customAgentsApi(p.pid).get(id), enabled: !creating, retry: false, staleTime: 5_000 })
  if (!creating && q.error) {
    const missing = q.error instanceof ApiError && (q.error.status === 404)
    return (
      <DetailMissing back={back} testId="agent-editor" missing={missing} icon={SearchX} title="Agent not found" heading="Agent" backTo={listTo} backLabel="Back to the agents" error={q.error} onRetry={() => q.refetch()}>
        No custom agent of this project has this slug. It was deleted, or the AI agents module is off.
      </DetailMissing>
    )
  }
  if (!creating && !q.data) return <DetailSkeleton back={back} label="Loading the agent" testId="agent-editor" cards={4} />
  if (q.data && q.data.kind !== 'custom') {
    return (
      <DetailMissing back={back} testId="agent-editor" missing icon={Bot} title={`${q.data.name} is a built-in agent`} heading="Agent" backTo={listTo} backLabel="Back to the agents">
        The assistant and the AI actions are edited on the Agents page: their name, description, on/off and instructions.
      </DetailMissing>
    )
  }
  return <Editor key={q.data ? `${q.data.id}-${q.data.version}` : 'new'} agent={q.data ?? null} back={back} />
}

function Editor({ agent, back }: { agent: AgentView | null; back: ReactNode }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const creating = !agent
  const canWrite = p.can('admin') && !p.project.archivedAt
  const saved = useMemo(() => draftOf(agent), [agent])
  const [d, setD] = useState<Draft>(saved)
  const [undone, setUndone] = useState(0) // TES-583: the limit form starts again from the saved limit
  const set = (patch: Partial<Draft>) => setD((cur) => ({ ...cur, ...patch }))
  const dirty = JSON.stringify(d) !== JSON.stringify(saved)
  useUnsavedChangesGuard(dirty && canWrite, `The changes to ${agent?.name ?? 'the new agent'} are not saved. Leave without saving?`)
  const local = problems(d, creating)
  const input = useMemo(() => inputOf(d, creating), [d, creating])
  const reqKey = JSON.stringify(input)
  const [check, setCheck] = useState<Check>({ state: 'idle' })
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const seq = useRef(0)
  /** What the settings on the screen come to, from the last dry run; the saved agent's own while nothing changed. */
  const [checked, setAbilities] = useState<AgentAbilities | null>(null)
  const abilities = creating || dirty ? checked ?? agent?.abilities ?? null : agent.abilities ?? null
  const fid = (x: string) => `agent-${x}`

  // The dry run: the server checks the draft (role within yours, autonomy, scope, tool names) and saves nothing.
  useEffect(() => {
    // TES-935: a form without a name yet is checked under a stand-in, so what the agent may do shows from the start.
    const unnamed = creating && Object.keys(local).some((k) => GATED.has(k))
    if (!canWrite || (!dirty && !creating) || Object.keys(local).some((k) => !(creating && GATED.has(k)))) { setCheck({ state: 'idle' }); return }
    const body = unnamed ? { ...input, name: 'New agent', slug: 'unnamed-agent' } : input
    const n = ++seq.current
    setCheck({ state: 'checking' })
    const t = setTimeout(async () => {
      try {
        const r = creating ? await customAgentsApi(p.pid).create(body, true) : await customAgentsApi(p.pid).update(agent!.slug, input, true)
        if (n !== seq.current) return
        setAbilities(r.agent.abilities ?? null)
        setCheck({ state: 'ok', key: reqKey, changed: 'changed' in r ? r.changed : undefined })
      } catch (e) {
        if (n !== seq.current) return
        if (e instanceof ApiError) setCheck({ state: 'refused', key: reqKey, error: e }); else setCheck({ state: 'idle' })
      }
    }, 500)
    return () => clearTimeout(t)
  }, [reqKey, dirty, canWrite]) // eslint-disable-line react-hooks/exhaustive-deps

  const refused = check.state === 'refused' && check.key === reqKey ? check.error : null
  const fieldOf = (e: ApiError | null): string | null => {
    if (!e) return null
    if (e.code === 'ai_autonomy_not_allowed') return 'autonomy'
    if (e.code === 'ai_agent_slug_taken') return 'slug'
    if (e.code === 'ai_agent_exceeds_owner') return 'role'
    const f = typeof e.details?.field === 'string' ? e.details.field as string : null
    if (!f) return null
    if (f.startsWith('limits.')) return f
    if (f.startsWith('scope')) return 'scope'
    if (f.startsWith('tools')) return 'tools'
    if (f.startsWith('budget')) return 'budget'
    if (f.startsWith('trust')) return 'trust'
    if (f.startsWith('quietHours')) return 'quietHours'
    return f
  }
  const serverField = fieldOf(refused)
  // A required field (the name, and the slug made from it) shows its error once it was left or after a Create, not on a
  // fresh form; a value typed out of range shows at once.
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [attempted, setAttempted] = useState(false)
  const touch = (field: string) => () => setTouched((t) => (t[field] ? t : { ...t, [field]: true }))
  const shown = (field: string) => attempted || !GATED.has(field) || !!touched[field] || (field === 'slug' && !!touched.name)
  const shownLocal = Object.keys(local).filter(shown)
  const err = (field: string): string | undefined => (shown(field) ? local[field] : undefined) ?? (serverField === field && refused ? `${refused.message}${refused.hint ? `. ${refused.hint}` : ''}` : undefined)
  const ready = check.state === 'ok' && check.key === reqKey && !Object.keys(local).length

  const submit = () => {
    const first = Object.keys(local)[0]
    if (first) {
      setAttempted(true)
      if (!BASIC.has(first)) setAdvancedOpen(true)
      const find = () => document.getElementById(fid(first.startsWith('limits.') ? `limit-${first.slice(7)}` : first))
      if (first.startsWith('limits.')) setLimitsOpen(true)
      requestAnimationFrame(() => { const at = find(); at?.focus(); at?.scrollIntoView({ block: 'center', behavior: 'smooth' }) })
      return
    }
    void save()
  }
  const save = async () => {
    if (!ready) return
    setSaving(true)
    try {
      const r = creating ? await customAgentsApi(p.pid).create(input) : await customAgentsApi(p.pid).update(agent!.slug, input)
      await qc.invalidateQueries({ queryKey: instructionKeys.agents(p.pid) })
      void qc.invalidateQueries({ queryKey: instructionKeys.all })
      toast.success(creating ? `${r.agent.name} created` : `${r.agent.name} saved`)
      if (creating) navigate(p.to('settings', 'ai', 'agents', r.agent.slug), { replace: true, state: { created: true } })
    } catch (e) {
      if (e instanceof ApiError) setCheck({ state: 'refused', key: reqKey, error: e })
      toastError(e)
    } finally { setSaving(false) }
  }
  // TES-551: a copy of an organization template takes the template's newer fields (TemplateUpdateDialog: dry run first).
  const [updating, setUpdating] = useState(false)
  const remove = async () => {
    if (!agent) return
    if (!(await confirmDialog({ title: `Delete ${agent.name}?`, description: 'Its credential and instructions are deleted and its active runs stop. Its past runs stay in the run list. This cannot be undone.', confirmLabel: 'Delete agent', destructive: true }))) return
    try {
      await customAgentsApi(p.pid).remove(agent.slug)
      await qc.invalidateQueries({ queryKey: instructionKeys.agents(p.pid) })
      toast.success(`${agent.name} deleted`)
      navigate(p.to('settings', 'ai', 'agents'), { replace: true })
    } catch (e) { toastError(e) }
  }

  // Options of the pickers: datasets and types of the project, the tool catalog (groups and tools).
  const catalog = useQuery({ queryKey: agentKeys.catalog(p.pid), queryFn: () => agentApi(p.papi).catalog(), retry: false, staleTime: 300_000 })
  const groups: PickOption[] = (catalog.data?.groups ?? []).map((g) => ({ value: g.name, label: g.title, hint: g.description }))
  const tools: PickOption[] = (catalog.data?.tools ?? []).map((t) => ({ value: t.name, label: t.title || t.name }))
  // TES-713: the toolsets (one name each, as in ?toolsets= and get_project_context); a stored name that is not one is flagged.
  const toolsetOptions: PickOption[] = [...SPECIAL_TOOLSETS, ...(catalog.data?.toolsets ?? [])].map((t) => ({ value: t.name, label: t.title, hint: t.description }))
  const unknownToolsets = catalog.data ? d.toolsets.filter((v) => !toolsetOptions.some((o) => o.value === v)) : []
  // Policy entries that are no group of the catalog get their words too (a chip shows labels; the id is its tooltip).
  const approvalOptions: PickOption[] = [{ value: 'writes', label: 'Every change' }, ...(groups.some((g) => g.value === 'admin') ? [] : [{ value: 'admin', label: 'Project administration' }]), ...groups, ...tools]
  const datasetOptions: PickOption[] = p.datasets.map((x) => ({ value: x.name, label: x.name }))
  const typeOptions: PickOption[] = documentTypes(p.schema).map((t) => ({ value: t.name, label: t.title ?? t.name, ...(isPrivate(t) ? { hint: 'Private: only when it is named here' } : {}) }))
  const readOptions: PickOption[] = [{ value: '*', label: 'Every type', hint: 'Without private content' }, { value: PRIVATE_MEDIA, label: 'Private media files', hint: 'Files and folders of the media library set to private' }, ...typeOptions]
  // Naming a private type on top of "every type" adds it; naming another type means only that one.
  const setRead = (v: string[]) => set({ readTypes: !d.readTypes.length && v.length === 1 && (v[0] === PRIVATE_MEDIA || documentTypes(p.schema).some((t) => t.name === v[0] && isPrivate(t))) ? ['*', ...v] : v.length === 1 && v[0] === '*' ? [] : v })
  // A viewer does not read form submissions, so naming a form would open nothing.
  const openable = (abilities?.unreadable ?? []).filter((t) => !(t.form && d.role === 'viewer') && !d.readTypes.includes(t.type))
  const disabled = !canWrite
  const limitTypes = useMemo(() => ({ read: d.readTypes.length ? d.readTypes : ['*'], write: d.writeTypes.length ? d.writeTypes : null }), [d.readTypes, d.writeTypes])
  const title = creating ? (d.name.trim() || 'New agent') : agent!.name
  const limitErrors = LIMIT_FIELDS.some((f) => err(`limits.${f.key}`))
  // TES-932: ?limit=<key> (from a run stopped at it) opens the limits and goes to that field; "budget" goes to the budget.
  const asked = useSearchParams()[0].get('limit')
  const [advancedOpen, setAdvancedOpen] = useState(!!asked)
  const advancedError = Object.keys(local).filter(shown).some((k) => !BASIC.has(k)) || (!!serverField && !BASIC.has(serverField))
  // TES-935: a new agent's page starts at its top, with Run in focus.
  const location = useLocation()
  const [created] = useState((location.state as { created?: boolean } | null)?.created === true)
  const top = useRef<HTMLDivElement>(null)
  const runButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!created) return
    top.current?.scrollIntoView({ block: 'start' })
    runButton.current?.focus({ preventScroll: true })
    navigate(location.pathname, { replace: true, state: null }) // once: a later save or a reload stays where the person is
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [limitsOpen, setLimitsOpen] = useState(() => LIMIT_FIELDS.some((f) => f.key === asked))
  useEffect(() => {
    if (!asked) return
    document.getElementById(asked === 'budget' ? 'agent-budget-own' : `agent-limit-${asked}`)?.focus() // the browser scrolls it into view
  }, [asked])
  const [singleOpen, setSingleOpen] = useState(() => !!(saved.allow.length || saved.deny.length))
  const limitsSummary = `${d.limits.maxSteps} model calls · ${d.limits.maxToolCalls} tool calls · ${d.limits.maxRunMinutes} min · ${Number.isFinite(Number(d.limits.maxRunUsd)) ? fmtUsd(Number(d.limits.maxRunUsd)) : d.limits.maxRunUsd} a run · ${d.limits.runsPerDay} runs a day`
  const advancedSummary = [`${ROLE_LABEL[d.role]} role`, d.toolsets.length ? toolsetOptions.filter((o) => d.toolsets.includes(o.value)).map((o) => o.label).join(', ') || d.toolsets.join(', ') : 'Core tools',
    d.ownBudget ? `${Number.isFinite(Number(d.budgetLimit)) ? fmtUsd(Number(d.budgetLimit)) : d.budgetLimit} a ${d.budgetPeriod}` : 'the project’s budget', d.quietOn && `quiet ${d.quietFrom}–${d.quietTo}`, d.role !== 'viewer' && d.writeLimit.scope && 'limited changes'].filter(Boolean).join(' · ')
  const singleSummary = d.allow.length || d.deny.length
    ? [d.allow.length && `${d.allow.length} also allowed`, d.deny.length && `${d.deny.length} never allowed`].filter(Boolean).join(' · ')
    : 'Allow or block one tool on top of the toolsets'

  return (
    <div ref={top} className="max-w-4xl scroll-mt-20 space-y-5 pb-4" data-testid="agent-editor" data-state="ready" data-agent={agent?.slug ?? 'new'}>
      <DetailHeader back={back}
        title={title}
        badges={<>
          <Badge variant="secondary" className="font-normal">Custom agent</Badge>
          {agent && <span className="font-mono text-xs text-muted-foreground">{agent.slug}</span>}
          {agent && !agent.enabled && <Badge variant="outline" className="font-normal text-muted-foreground">Off</Badge>}
          {agent?.paused && <ToneBadge tone="warn" className="font-normal">Turned off by Separe</ToneBadge>}
        </>}
        subtitle={agent ? <span className="whitespace-nowrap">Version {agent.version} · created <TimeAgo date={agent.createdAt} /> · updated <TimeAgo date={agent.updatedAt} /></span> : 'Works in the background with its own instructions, tools and budget.'}
        actions={agent && <>
          <Button variant="outline" size="sm" asChild><Link to={`${p.to('settings', 'ai', 'calls')}?show=runs&agent=${encodeURIComponent(agent.slug)}`} data-testid="agent-runs"><ListTree />Runs</Link></Button>
          {p.can('admin') && <Button variant="outline" size="sm" asChild><Link to={`${p.to('settings', 'ai', 'instructions', 'prompt')}?surface=agent_run&agent=${encodeURIComponent(agent.slug)}`} data-testid="agent-preview-prompt"><Eye />Preview prompt</Link></Button>}
          <Button ref={runButton} size="sm" variant={created ? 'default' : 'outline'} onClick={() => setRunning(true)} disabled={!agent.enabled || dirty} title={!agent.enabled ? 'Turn the agent on to run it' : dirty ? 'Save your changes first' : undefined} data-testid="agent-run"><Play />Run</Button>
          {canWrite && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="icon-sm" variant="outline" aria-label="More actions" data-testid="agent-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem variant="destructive" onSelect={remove} data-testid="agent-delete"><Trash2 />Delete agent…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>} />

      {agent?.paused && (
        <Notice title={<>Separe turned this agent off <TimeAgo date={agent.paused.at} /></>} data-testid="agent-paused">{agent.paused.message}. An agent never does more than the person who set it up; turning it on again makes you its owner.</Notice>
      )}

      {agent && <StatusStrip agent={agent} />}
      {agent && <AgentActivity agent={agent} />}

      <form className="min-w-0 space-y-5" onSubmit={(e) => { e.preventDefault(); submit() }} noValidate aria-label={`${title}: settings`}>
        <SectionCard title="About"
          actions={(
            <label htmlFor={fid('enabled')} className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <Switch id={fid('enabled')} checked={d.enabled} onCheckedChange={(v) => set({ enabled: v })} disabled={disabled} aria-describedby={fid('enabled-hint')} data-testid="agent-enabled-switch" />
              {d.enabled ? 'On' : 'Off'}
            </label>
          )}>
          <div className="grid gap-4">
            <Field id={fid('name')} label="Name" error={err('name')}>
              <Input id={fid('name')} value={d.name} maxLength={60} disabled={disabled} onBlur={touch('name')} onChange={(e) => set({ name: e.target.value, ...(creating && !d.slugTouched ? { slug: slugOf(e.target.value) } : {}) })}
                placeholder="e.g. SEO reviewer" aria-invalid={!!err('name') || undefined} data-testid="agent-name" />
            </Field>
            <Field id={fid('description')} label="Description" error={err('description')}>
              <Textarea id={fid('description')} rows={2} maxLength={500} value={d.description} disabled={disabled} onChange={(e) => set({ description: e.target.value })} className="min-h-0" placeholder="e.g. Checks the SEO title and description of blog posts" data-testid="agent-description" />
            </Field>
            <p id={fid('enabled-hint')} className={cn('text-xs text-muted-foreground', d.enabled && 'sr-only')}>Off: no new run starts and active runs stop before their next step. Its settings and runs are kept.</p>
          </div>
        </SectionCard>

        <SectionCard title="Instructions" description="Its job and how to do it. They follow the server’s, the organization’s and the project’s instructions.">
          {agent?.template && (
            <div className="mb-4 flex flex-col gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm sm:flex-row sm:items-center" data-testid="agent-template" data-locked={agent.template.locked}>
              {agent.template.locked ? <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <Copy className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
              <p className="min-w-0 flex-1">
                Copied from the organization template <code className="font-mono text-xs">{agent.template.slug}</code> (version {agent.template.version}).{' '}
                <span className="text-muted-foreground">{agent.template.locked ? 'The template locks these instructions: add instructions of your own next to them in Settings › AI › Instructions.' : 'The copy is this project’s to change.'} Update from template takes the template’s newer settings and keeps what this project changed.</span>
              </p>
              {canWrite && <Button type="button" variant="outline" size="sm" onClick={() => setUpdating(true)} disabled={dirty} title={dirty ? 'Save your changes first' : undefined} data-testid="agent-update-from-template">Update from template</Button>}
            </div>
          )}
          <Field id={fid('instructions')} label="Instructions" srLabel error={err('instructions')} hint={<>{d.instructions.length.toLocaleString('en')} / 8,000 characters. Longer reference material goes into the agent’s on-request instructions (Settings › AI › Instructions).</>}>
            <Textarea id={fid('instructions')} rows={6} value={d.instructions} disabled={disabled || !!agent?.template?.locked} onChange={(e) => set({ instructions: e.target.value })} className="font-mono text-[13px]"
              placeholder={'For example:\nYou review blog posts for SEO. Check the title and the meta description.\nWrite the fixes as drafts; never publish.'} aria-invalid={!!err('instructions') || undefined} data-testid="agent-instructions" />
          </Field>
        </SectionCard>

        <SectionCard title={AUTONOMY_QUESTION}>
          <div className="grid gap-4">
            <RadioGroup value={d.autonomy} onValueChange={(v) => set(withLevel(d, v as Autonomy, d.roleBefore))} disabled={disabled} className="grid gap-2 sm:grid-cols-3" aria-label={AUTONOMY_QUESTION}>
              {(['suggest', 'approve', 'auto'] as const).map((a) => (
                <Choice key={a} id={fid(`autonomy-${a}`)} value={a} checked={d.autonomy === a} title={AUTONOMY_LABEL[a]} hint={AUTONOMY_HINT[a]} testId={`agent-autonomy-${a}`} disabled={disabled} />
              ))}
            </RadioGroup>
            {err('autonomy') && <p className="text-xs text-destructive" data-testid="agent-error-autonomy">{err('autonomy')}</p>}
            {abilities ? <AbilityList abilities={abilities} stale={check.state === 'checking' || !!refused} />
              : check.state === 'refused' || Object.keys(local).some((k) => !GATED.has(k)) ? <p className="text-xs text-muted-foreground">What it may do shows here once the settings are valid.</p> : canWrite && <Skeleton className="h-28 rounded-lg" />}
            <UnreadableTypes types={abilities?.unreadable} text={d.instructions} action={(types) => !disabled && openable.filter((t) => types.includes(t)).slice(0, 3).map((t) => (
              <Button key={t.type} type="button" size="xs" variant="outline" onClick={() => set({ readTypes: [...(d.readTypes.length ? d.readTypes : ['*']), t.type] })} data-testid="agent-let-read" data-type={t.type}>Let it read {t.title}</Button>
            ))} />
          </div>
        </SectionCard>

        <Collapsible open={advancedOpen || advancedError} onOpenChange={setAdvancedOpen} className="rounded-xl border" data-testid="agent-advanced" data-open={advancedOpen || advancedError || undefined}>
          <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-2 rounded-xl px-4 py-3 text-left outline-none hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:px-5" data-testid="agent-advanced-toggle">
            <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" aria-hidden />
            <span className="shrink-0 text-sm font-semibold">Advanced</span>
            <span className="min-w-0 truncate text-xs text-muted-foreground">{advancedSummary}</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-5 border-t bg-muted/20 p-3 sm:p-4">
        <SectionCard title="Access" description="It works with a credential of its own and never does more than you can. You become its owner; if you lose that access, Separe turns it off.">
          <div className="grid gap-5">
            <fieldset className="grid gap-2" aria-describedby={err('role') ? `${fid('role')}-err` : undefined}>
              <legend className="mb-1 text-sm font-medium">Role</legend>
              <RadioGroup value={d.role} onValueChange={(v) => set({ ...(v !== 'editor' && d.autonomy === 'auto' ? withLevel(d, 'approve', null) : {}), role: v as AgentRole, roleBefore: null })} disabled={disabled} className="grid gap-2 sm:grid-cols-3">
                {(['viewer', 'contributor', 'editor'] as const).map((r) => (
                  <Choice key={r} id={fid(`role-${r}`)} value={r} checked={d.role === r} title={ROLE_LABEL[r]} hint={ROLE_HINT[r]} disabled={disabled} testId={`agent-role-${r}`} />
                ))}
              </RadioGroup>
              {err('role') && <p id={`${fid('role')}-err`} className="text-xs text-destructive" data-testid="agent-error-role">{err('role')}</p>}
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="grid content-start gap-1.5">
                <Label htmlFor={fid('datasets')}>Datasets</Label>
                <MultiPicker id={fid('datasets')} label="Datasets" fill values={d.datasets} options={datasetOptions} onChange={(v) => set({ datasets: v })} placeholder="Every dataset" disabled={disabled} />
              </div>
              <div className="grid content-start gap-1.5">
                <Label htmlFor={fid('read-types')}>Reads types</Label>
                <MultiPicker id={fid('read-types')} label="Reads types" fill values={d.readTypes} options={readOptions} onChange={setRead} placeholder={d.readTypes.length ? 'Add a type' : 'Every type'} disabled={disabled} />
              </div>
              <div className="grid content-start gap-1.5">
                <Label htmlFor={fid('write-types')}>Writes types</Label>
                <MultiPicker id={fid('write-types')} label="Writes types" fill values={d.writeTypes} options={typeOptions} onChange={(v) => set({ writeTypes: v })} placeholder={d.writeTypes.length ? 'Add a type' : 'Every type it reads'} disabled={disabled || d.role === 'viewer'} />
                {d.role === 'viewer' && <p className="text-xs text-muted-foreground">A viewer writes nothing.</p>}
              </div>
            </div>
            {d.role !== 'viewer' && (
              <div id={fid('write-limit')} tabIndex={-1} className="space-y-2 outline-none" data-testid="agent-write-limit">
                <WriteScopeEditor key={`${agent?.version ?? 'new'}-${undone}`} subject="agent" value={d.writeLimit} onChange={(writeLimit) => set({ writeLimit })} permissions={[]}
                  types={limitTypes} idPrefix="agent-limit" disabled={disabled} />
                {err('write-limit') && <p className="text-xs text-destructive">{err('write-limit')}</p>}
              </div>
            )}
            {err('scope') && <p className="text-xs text-destructive">{err('scope')}</p>}
          </div>
        </SectionCard>

        <SectionCard title="Tools" description="What it may call. The agent tools themselves are never offered to an agent.">
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor={fid('toolsets')}>Toolsets</Label>
              <MultiPicker id={fid('toolsets')} label="Toolsets" values={d.toolsets} options={toolsetOptions} onChange={(v) => set({ toolsets: v })} placeholder="Add a toolset" invalid={unknownToolsets} disabled={disabled} />
              <p className="text-xs text-muted-foreground">Core tools read, write drafts and publish documents and assets. Add a toolset (Releases and schedules, Media, Translation…) for more.{!d.toolsets.length && ' None picked: the core tools.'}</p>
              {unknownToolsets.length > 0 && (
                <p className="text-xs text-destructive" role="alert" data-testid="agent-toolsets-unknown">
                  {unknownToolsets.map((v) => `“${v}”`).join(', ')} {unknownToolsets.length > 1 ? 'are not toolsets' : 'is not a toolset'} and {unknownToolsets.length > 1 ? 'give' : 'gives'} no tools. Remove {unknownToolsets.length > 1 ? 'them' : 'it'} and pick a toolset instead; saving is refused until then.
                </p>
              )}
              {!!agent?.toolList?.leftOut.length && (
                <Notice size="sm" title={<>{agent.toolList.leftOut.length} {agent.toolList.leftOut.length === 1 ? 'tool is' : 'tools are'} left out: a run is offered at most {agent.toolList.max} tools, cut by name</>} data-testid="agent-tools-left-out">
                  {agent.toolList.leftOut.join(', ')}. Remove a toolset or never allow tools it does not need.
                </Notice>
              )}
            </div>
            <Fold title="Single tools" summary={singleSummary} open={singleOpen || !!err('tools')} onOpenChange={setSingleOpen} testId="agent-single-tools">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid content-start gap-1.5">
                  <Label htmlFor={fid('allow')}>Also allow</Label>
                  <MultiPicker id={fid('allow')} label="Also allow" fill values={d.allow} options={tools} onChange={(v) => set({ allow: v })} placeholder="Add a tool" free disabled={disabled} />
                </div>
                <div className="grid content-start gap-1.5">
                  <Label htmlFor={fid('deny')}>Never allow</Label>
                  <MultiPicker id={fid('deny')} label="Never allow" fill values={d.deny} options={[...groups, ...tools]} onChange={(v) => set({ deny: v })} placeholder="Add a tool or group" free disabled={disabled} />
                </div>
              </div>
              {err('tools') && <p className="mt-2 text-xs text-destructive">{err('tools')}</p>}
            </Fold>
          </div>
        </SectionCard>

        <SectionCard title="Per action" description="Change one action, whatever the level says. Deleting, people, tokens, agents, settings and AI setup always wait for a person.">
          <div className="grid gap-5">
            <div className="flex items-start justify-between gap-4 rounded-lg border p-3">{/* TES-982: asks at every level, unless an admin turns it off */}
              <Label htmlFor={fid('media-public')} className="flex-col items-start gap-0.5"><span>Ask before it makes media public</span><span className="font-normal text-xs text-muted-foreground">A private file becomes public: also with a move out of a private folder. Off: the level above and the media action decide.</span></Label>
              <Switch id={fid('media-public')} checked={!d.requireApproval.includes(PUBLIC_MEDIA_RUNS)} disabled={disabled} data-testid="agent-media-public"
                onCheckedChange={(v) => set({ requireApproval: [...d.requireApproval.filter((x) => x !== PUBLIC_MEDIA && x !== PUBLIC_MEDIA_RUNS), ...(v ? [] : [PUBLIC_MEDIA_RUNS])] })} />
            </div>
            <TrustPerAction d={d} set={set} abilities={abilities} disabled={disabled} fid={fid} error={err('trust')} />
            <div className="grid gap-1.5">
              <Label htmlFor={fid('approval')}>Also ask a person first</Label>
              <MultiPicker id={fid('approval')} label="Also ask a person first" values={d.requireApproval.filter(extraApproval)} options={approvalOptions.filter((o) => extraApproval(o.value))}
                onChange={(v) => set({ requireApproval: [...d.requireApproval.filter((x) => !extraApproval(x)), ...v] })} placeholder="Add a tool or group" free disabled={disabled} />
              <p className="text-xs text-muted-foreground">Tools and groups beyond the actions above. Their calls wait for a person at every level. “Every change” covers the four actions too. The ask-first list of whoever starts a run adds to it.</p>
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Quiet hours" description="Runs started by automations, schedules and standing goals wait until the quiet hours end. Runs a person starts begin at once."
          actions={(
            <label htmlFor={fid('quiet')} className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <Switch id={fid('quiet')} checked={d.quietOn} onCheckedChange={(v) => set({ quietOn: v })} disabled={disabled} data-testid="agent-quiet-switch" />
              {d.quietOn ? 'On' : 'Off'}
            </label>
          )}>
          {d.quietOn ? (
            <div className="grid gap-4 sm:grid-cols-3" data-testid="agent-quiet">
              <Field id={fid('quiet-from')} label="From">
                <DateTimeInput kind="time" id={fid('quiet-from')} value={d.quietFrom} disabled={disabled} onChange={(v) => set({ quietFrom: v })} className="w-full" timeClassName="w-full" data-testid="agent-quiet-from" />
              </Field>
              <Field id={fid('quiet-to')} label="Until">
                <DateTimeInput kind="time" id={fid('quiet-to')} value={d.quietTo} disabled={disabled} onChange={(v) => set({ quietTo: v })} className="w-full" timeClassName="w-full" data-testid="agent-quiet-to" />
              </Field>
              <Field id={fid('quiet-tz')} label="Time zone" error={err('quietHours')}>
                <TimeZonePicker id={fid('quiet-tz')} value={d.quietTz} disabled={disabled} onChange={(z) => set({ quietTz: z })} size="default" testId="agent-quiet-tz" />
              </Field>
            </div>
          ) : <p className="text-sm text-muted-foreground">Off: automatic runs start whenever they are due.</p>}
        </SectionCard>

        <SectionCard title="Budget and limits" description="A run stops when it reaches a limit.">
          <div className="grid gap-4">
            <BudgetControl id={fid('budget')} value={d} onChange={set} disabled={disabled} error={err('budget')} testId="agent-budget" />
            <Fold title="Limits per run" summary={limitsSummary} open={limitsOpen || limitErrors} onOpenChange={setLimitsOpen} testId="agent-limits">
              <LimitsGrid idPrefix={fid('limit')} values={d.limits} onChange={(limits) => set({ limits })} disabled={disabled} errorOf={err} testIdPrefix="agent-limit" />
            </Fold>
          </div>
        </SectionCard>

        <SectionCard title="Slug">
          <Field id={fid('slug')} label="Slug" error={err('slug')} hint={creating ? 'Its name in automations, MCP and URLs. Made from the name; fixed once created.' : 'Fixed when the agent was created.'}>
            <Input id={fid('slug')} value={creating ? d.slug : agent!.slug} maxLength={40} disabled={disabled || !creating} className="font-mono sm:max-w-80" onBlur={touch('slug')} onChange={(e) => set({ slug: e.target.value.toLowerCase(), slugTouched: true })}
              placeholder="made from the name" aria-invalid={!!err('slug') || undefined} data-testid="agent-slug" />
          </Field>
        </SectionCard>

          </CollapsibleContent>
        </Collapsible>

        {canWrite && (creating || dirty) && (
          <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-2 rounded-xl border bg-background/95 px-3 py-2.5 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/80" data-testid="agent-savebar">
            <CheckLine check={check} reqKey={reqKey} local={local} shownLocal={shownLocal} refused={refused} serverField={serverField} creating={creating} />
            <span className="flex-1" />
            {!creating && <Button type="button" variant="ghost" size="sm" onClick={() => { setD(saved); setUndone((n) => n + 1) }} disabled={saving}><RotateCcw />Undo</Button>}
            {creating && <Button type="button" variant="ghost" size="sm" asChild><Link to={p.to('settings', 'ai', 'agents')}>Cancel</Link></Button>}
            <Button type="submit" size="sm" disabled={saving || (!Object.keys(local).length && !ready)} data-testid="agent-save">{saving ? <Loader2 className="animate-spin" /> : <Save />}{creating ? 'Create agent' : 'Save'}</Button>
          </div>
        )}
      </form>

      {agent && agent.kind === 'custom' && p.can('admin') && <StandingGoals agent={agent} />}
      {agent && p.can('admin') && (
        <section className="space-y-4 border-t pt-6" aria-labelledby="agent-evals-title" data-testid="agent-evals">
          <div className="space-y-1">
            <h2 id="agent-evals-title" className="flex items-center gap-2 text-base font-semibold"><FlaskConical className="size-4 text-muted-foreground" aria-hidden />Evals</h2>
            <p className="text-sm text-muted-foreground">Test this agent before you change it or its instructions: a task and checks of what a good run does. Evals run the cases as dry runs on the real model, so nothing is changed, and show what passed.</p>
          </div>
          <EvalsView agent={{ id: agent.id, slug: agent.slug }} />
        </section>
      )}
      <RunAgentDialog agent={running ? agent : null} onClose={() => setRunning(false)} />
      {agent?.template && canWrite && <TemplateUpdateDialog pid={p.pid} agent={agent} open={updating} onClose={() => setUpdating(false)} />}
    </div>
  )
}

/** An existing agent at a glance, under the header: its spend, state, owner and credential, then its ids. */
function StatusStrip({ agent: a }: { agent: AgentView }) {
  const s = a.spend
  return (
    <section aria-label="Agent" className="min-w-0 rounded-xl border bg-card" data-testid="agent-facts">
      {/* TES-935: what it does alone, the same list as in the form; its role, quiet hours and budget in one line. */}
      <div className="space-y-2 border-b px-4 py-3">
        <p className="text-sm [overflow-wrap:anywhere]" data-testid="agent-may-do"><span className="font-medium">{AUTONOMY_LABEL[a.autonomy]}</span> <span className="text-muted-foreground">· {settingsLine(a)}</span></p>
        {a.abilities && <AbilityList abilities={a.abilities} />}
      </div>
      <dl className="grid divide-y sm:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] sm:divide-x sm:divide-y-0">
        <Cell label="Spend" testId="agent-spend">
          {s ? <>
            <BudgetBar spent={s.spentUsd} limit={s.limitUsd} period={s.period} resetsAt={s.resetsAt} />
            <p className="mt-1 text-xs text-muted-foreground tabular-nums">{s.runs} run{s.runs === 1 ? '' : 's'} {PERIOD_NOUN[s.period]}{s.reservedUsd > 0 ? ` · ${fmtUsd(s.reservedUsd)} held by active runs` : ''}</p>
          </> : <span className="text-muted-foreground">The project’s budget only</span>}
        </Cell>
        <Cell label="State">{a.paused ? <span className={TONE_TEXT.warn}>Turned off by Separe</span> : a.enabled ? <span className={cn("inline-flex items-center gap-1", TONE_TEXT.ok)}><CheckCircle2 className="size-3.5" aria-hidden />On</span> : 'Off'}</Cell>
        <Cell label="Owner">{a.owner ? a.owner.label : <span className="text-muted-foreground">None</span>}</Cell>
        <Cell label="Acts as">{a.credential ? a.credential.label : <span className={cn("flex items-center gap-1", TONE_TEXT.warn)}><ShieldAlert className="size-3.5 shrink-0" aria-hidden />No credential: save to make one</span>}</Cell>
      </dl>
      <dl className="grid gap-x-6 gap-y-1 border-t bg-muted/30 px-4 py-2 sm:grid-cols-2" aria-label="Technical ids">
        {a.credential && <IdRow label="Credential" value={a.credential.id} />}
        <IdRow label="Agent id" value={a.id} />
      </dl>
    </section>
  )
}

function Cell({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="min-w-0 space-y-1 px-4 py-3" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

/** A part of a section that folds away: its title and a one-line summary of what is inside. */
function Fold({ title, summary, open, onOpenChange, testId, children }: { title: string; summary: string; open: boolean; onOpenChange: (open: boolean) => void; testId: string; children: ReactNode }) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="rounded-lg border" data-testid={testId} data-open={open || undefined}>
      <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2 text-left outline-none hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" aria-hidden />
        <span className="shrink-0 text-sm font-medium">{title}</span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{summary}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t px-3 py-3">{children}</CollapsibleContent>
    </Collapsible>
  )
}

function CheckLine({ check, reqKey, local, shownLocal, refused, serverField, creating }: { check: Check; reqKey: string; local: Record<string, string>; shownLocal: string[]; refused: ApiError | null; serverField: string | null; creating: boolean }) {
  const box = 'flex min-w-0 items-start gap-1.5 text-xs'
  const n = shownLocal.length
  // A fresh form is not wrong yet: say what it needs, in plain text, until a field was left or Create was tried.
  if (!n && Object.keys(local).length) return <p className={cn(box, 'text-muted-foreground')} data-testid="agent-check" data-state="incomplete">{local.name ? (creating ? 'Name the agent to create it.' : 'Name the agent to save it.') : Object.values(local)[0]}</p>
  if (n) return <p className={cn(box, 'text-destructive')} data-testid="agent-check" data-state="invalid"><TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />{n === 1 ? local[shownLocal[0]] : `${n} fields need a fix.`}</p>
  if (refused) {
    return (
      <p className={cn(box, 'text-destructive')} data-testid="agent-check" data-state="refused" data-code={refused.code} role="alert">
        <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 [overflow-wrap:anywhere]">{refused.message}{!serverField && refused.hint && <span className="block text-muted-foreground">{refused.hint}</span>}</span>
      </p>
    )
  }
  if (check.state === 'ok' && check.key === reqKey) return <p className={cn(box, TONE_TEXT.ok)} data-testid="agent-check" data-state="ok"><CheckCircle2 className="mt-px size-3.5 shrink-0" aria-hidden />{creating ? 'Checked: ready to create' : 'Checked: ready to save'}</p>
  return <p className={cn(box, 'text-muted-foreground')} data-testid="agent-check" data-state="checking" role="status"><Loader2 className="mt-px size-3.5 shrink-0 animate-spin" aria-hidden />Checking with a dry run…</p>
}

function Field({ id, label, error, hint, children, srLabel }: { id: string; label: string; error?: string; hint?: ReactNode; children: ReactNode; srLabel?: boolean }) {
  return (
    <div className="grid content-start gap-1.5" data-field={id}>
      <Label htmlFor={id} className={cn(srLabel && 'sr-only')}>{label}</Label>
      {children}
      {error ? <p className="text-xs text-destructive" data-testid={`${id}-error`}>{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

/** One choice of a radio group as a card: the radio, its title, what it means, and why it is disabled. */
function Choice({ id, value, checked, title, hint, disabled, reason, testId }: { id: string; value: string; checked: boolean; title: string; hint: string; disabled?: boolean; reason?: string; testId: string }) {
  return (
    <label htmlFor={id} className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors', checked ? 'border-brand/50 bg-brand/5' : 'hover:bg-accent/40', disabled && 'cursor-not-allowed opacity-70 hover:bg-transparent')}
      data-testid={testId} data-checked={checked || undefined}>
      <RadioGroupItem id={id} value={value} disabled={disabled} className="mt-0.5" />
      <span className="min-w-0 space-y-0.5">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
        {reason && <span className={cn("block text-xs", TONE_TEXT.warn)}>{reason}</span>}
      </span>
    </label>
  )
}

/**
 * TES-773: per action, the choice (as the level says, ask a person first, propose, act and notify, act silently) and
 * what it comes to: the action's row of the agent's list (TES-935: from the server, so it cannot say two things). What
 * the agent cannot do whatever is chosen (its role, its tools, Never allow) has no choice, and a wider ask-first entry
 * (Every change, a group) decides for the action until it goes.
 */
function TrustPerAction({ d, set, abilities, disabled, fid, error }: { d: Draft; set: (patch: Partial<Draft>) => void; abilities: AgentAbilities | null; disabled: boolean; fid: (x: string) => string; error?: string }) {
  const choiceOf = (entry: string): TrustChoice => (d.requireApproval.includes(entry) ? 'ask' : d.trust[entry] ?? 'default')
  const pick = (entry: string, c: TrustChoice) => {
    const trust = { ...d.trust }
    delete trust[entry]
    if (c === 'propose' || c === 'notify' || c === 'silent') trust[entry] = c
    const requireApproval = d.requireApproval.filter((x) => x !== entry)
    if (c === 'ask') requireApproval.push(entry)
    set({ trust, requireApproval })
  }
  const others = Object.keys(d.trust).filter((k) => !TRUST_ACTIONS.some((a) => a.entry === k))
  return (
    <fieldset className="grid gap-2" data-testid="agent-trust">
      <legend className="sr-only">Per action</legend>
      <ul className="divide-y rounded-lg border">
        {TRUST_ACTIONS.map((a) => {
          const c = choiceOf(a.entry)
          const x = abilities?.list.find((y) => y.id === a.entry)
          const never = x?.outcome === 'cannot' && (x.by === 'role' || x.by === 'tools' || x.by === 'never_allow')
          const wider = d.requireApproval.some((e) => e !== a.entry && coversAction(e, a.entry))
          return (
            <li key={a.entry} className="grid items-center gap-x-4 gap-y-1 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_14rem]" data-testid="agent-trust-row" data-entry={a.entry} data-choice={never ? 'none' : c} data-outcome={x?.outcome}>
              <div className="min-w-0">
                <Label htmlFor={fid(`trust-${a.entry}`)} className="text-sm font-medium">{a.label}</Label>
                {x && <p className="text-xs text-muted-foreground" data-testid="agent-trust-effect">{[OUTCOME_LABEL[x.outcome], abilityReason(x)].filter(Boolean).join(' ')}</p>}
              </div>
              {never ? <span className="text-sm text-muted-foreground">No choice</span> : (
                <Select value={c} onValueChange={(v) => pick(a.entry, v as TrustChoice)} disabled={disabled || wider}>
                  <SelectTrigger id={fid(`trust-${a.entry}`)} className="w-full" data-testid={`agent-trust-${a.entry}`}><SelectValue /></SelectTrigger>
                  <SelectContent position="popper">
                    {(['default', 'ask', 'propose', 'notify', 'silent'] as const).map((y) => <SelectItem key={y} value={y}>{TRUST_CHOICE_LABEL[y]}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
            </li>
          )
        })}
      </ul>
      {others.length > 0 && <p className="text-xs text-muted-foreground" data-testid="agent-trust-other">Also set over the API: {others.map((k) => `${k} (${TRUST_CHOICE_LABEL[d.trust[k]]})`).join(', ')}.</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </fieldset>
  )
}
/** An entry of the ask-first list that no row above it stands for. */
const extraApproval = (e: string) => e !== PUBLIC_MEDIA && e !== PUBLIC_MEDIA_RUNS && !TRUST_ACTIONS.some((a) => a.entry === e)
const OUTCOME_LABEL = { can: 'It does this alone.', asks: 'It asks a person first.', cannot: 'It cannot do this.' } as const
