// TES-281: the automation builder. One working copy of the definition is shared by the canvas and the side panel; it is
// validated live (POST …/validate) and saved as a draft version. Enabling makes the draft the active version. The test
// panel dry-runs what is on screen. TES-825: the canvas is the one step editor (below 768 px the steps outline stands
// in for it); the JSON is an advanced view in a sheet (⋯ › Edit as JSON). Tabs: steps (the canvas), settings, runs and
// versions; a run opens on its own page (RunPage).
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle, ArrowLeft, BellRing, Braces, CheckCircle2, ChevronUp, FlaskConical, GitCompareArrows, History, Loader2, MoreHorizontal, Play, Save, ShieldAlert, ShieldX, Trash2, TriangleAlert,
  PauseCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { undoable } from '@/lib/undo'
import { useProject } from '@/lib/project'
import { useDebounced, useMediaQuery, useShortcut } from '@/lib/hooks'
import { ago } from '@/lib/time'
import {
  automationsApi, autoKeys, invalidateAutomations, isActive, summarizeTrigger, useAutomation, useRun, useSecrets, useStepTypes, useTriggerTypes,
  type AutomationDefinition, type AutomationRecord, type AutomationVersion, type Run, type Step, type StepStatus,
} from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ErrorState, modKey } from '@/components/app/common'
import { HookKeyDialog, takeHookKey, type OnceSecrets } from '@/components/automations/HookKeyDialog'
import { confirmDialog } from '@/components/app/confirm'
import { BuilderCtx, useBuilder, type BuilderCtxValue, type Selection } from '@/components/automations/context'
import { addStep as addStepTo, branchesOf, emptyBranches, idFromType, issuesByNode, makeRoom, placeNear, removeStep as removeStepFrom, setPosition, uniqueId, type Def, type Where } from '@/components/automations/graph'
import { StepsView } from '@/components/automations/StepsView'
import { NodeDialog } from '@/components/automations/StepDialog'
import { issueText } from '@/components/automations/SchemaForm'
import { StepPalette } from '@/components/automations/StepPalette'
import { ProblemsList } from '@/components/automations/ProblemsList'
import { JsonTab } from '@/components/automations/JsonTab'
import { TestPanel } from '@/components/automations/TestPanel'
import { RunList } from '@/components/automations/RunViews'
import { SecretDialog } from '@/components/automations/SecretsTab'
import { VersionsView } from '@/components/automations/VersionsView'
import { diffDefinitions } from '@separecms/automation-diff'
import { RolesPeoplePicker } from '@/components/app/scope-pickers'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { BackLink } from '@/components/app/detail-page'
import { ToneBadge } from '@/components/app/ToneBadge'

// The canvas and @xyflow/react are their own lazy chunk: phones (steps view) never load them.
const Canvas = lazy(() => import('@/components/automations/Canvas'))
const RunAutomationDialog = lazy(() => import('@/components/automations/RunAutomationDialog'))

type View = 'canvas' | 'settings' | 'runs' | 'versions'
const VIEWS: View[] = ['canvas', 'settings', 'runs', 'versions']
const noUi = (d: Def | null) => { if (!d) return ''; const { ui: _ui, ...rest } = d; return JSON.stringify(rest) }

export function Builder({ id }: { id: string }) {
  const p = useProject()
  const q = useAutomation(p.pid, id)
  const stepTypes = useStepTypes(p.pid)
  const triggerTypes = useTriggerTypes(p.pid)
  if (q.error) return (
    <div className="mx-auto max-w-lg space-y-4 p-8">
      <ErrorState error={q.error} onRetry={() => q.refetch()} />
      <BackLink to={p.to('automations')} testId="automation-back">All automations</BackLink>
    </div>
  )
  if (stepTypes.error || triggerTypes.error) return <div className="mx-auto max-w-lg p-8"><ErrorState error={stepTypes.error ?? triggerTypes.error} onRetry={() => { stepTypes.refetch(); triggerTypes.refetch() }} /></div>
  if (!q.data || !stepTypes.data || !triggerTypes.data) return (
    <div className="flex h-full flex-col" aria-busy="true">
      <div className="flex items-center gap-3 border-b p-3"><Skeleton className="size-8" /><Skeleton className="h-6 w-56" /><div className="flex-1" /><Skeleton className="h-8 w-40" /></div>
      <div className="flex-1 space-y-2 p-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="mx-auto h-16 max-w-xl rounded-xl" />)}</div>
    </div>
  )
  return <Loaded automation={q.data} stepTypes={stepTypes.data} triggerTypes={triggerTypes.data} />
}

function Loaded({ automation, stepTypes, triggerTypes }: { automation: AutomationRecord; stepTypes: BuilderCtxValue['stepTypes']; triggerTypes: BuilderCtxValue['triggerTypes'] }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { tab } = useParams()
  const [params] = useSearchParams()
  const id = automation.id
  const api = automationsApi(p.pid)
  const canWrite = p.can('automations:write')
  const canRun = p.can('automations:run')
  const wide = useMediaQuery('(min-width: 768px)')
  const [jsonOpen, setJsonOpen] = useState(false)
  const large = useMediaQuery('(min-width: 1024px)')
  const metas = useMemo(() => new Map(stepTypes.map((m) => [m.type, m])), [stepTypes])
  const secretsQ = useSecrets(p.pid, canWrite)

  // ---- view (in the URL so it survives reloads and can be linked; the old steps and json tabs open the canvas)
  const fallback: View = 'canvas'
  const view: View = VIEWS.includes(tab as View) ? tab as View : fallback
  const setView = (v: View) => navigate({ pathname: p.to('automations', id, v === fallback ? undefined : v), search: v === 'runs' ? params.toString() : '' }, { replace: true })

  // ---- working copy
  const [draft, setDraft] = useState<Def>(automation.draft)
  const [base, setBase] = useState(() => JSON.stringify(automation.draft))
  const dirty = JSON.stringify(draft) !== base
  // A newer server draft (another tab, an agent) replaces the working copy only when there are no local edits.
  useEffect(() => {
    const s = JSON.stringify(automation.draft)
    if (s !== base && !dirty) { setDraft(automation.draft); setBase(s) }
  }, [automation.draft]) // eslint-disable-line react-hooks/exhaustive-deps
  const edit = useCallback((fn: (d: Def) => Def) => { if (canWrite) setDraft((d) => fn(d)) }, [canWrite])
  // TES-674: an in-app link (the back arrow included) asks before it drops the changes; closing the tab asks in the browser.
  useUnsavedChangesGuard(dirty, 'Your changes to this automation are not saved yet. Leave without saving?')

  // ---- live validation (layout-only edits do not re-validate)
  const debounced = useDebounced(draft, 400)
  const vkey = noUi(debounced)
  const vq = useQuery({ queryKey: [...autoKeys.all(p.pid), 'validate', vkey], queryFn: () => api.validate(debounced), placeholderData: keepPreviousData, staleTime: Infinity, retry: false })
  const issues = vq.data?.issues ?? []
  const byNode = useMemo(() => issuesByNode(draft, issues), [draft, issues])
  const errors = issues.filter((i) => i.level === 'error').length
  const validating = vq.isFetching || noUi(draft) !== vkey

  // ---- selection, panels
  const [selection, setSelection] = useState<Selection>({ node: null })
  const [aside, setAside] = useState<'test' | null>(null)
  // TES-857: a selected trigger or step opens in a dialog (NodeDialog); the test panel stays beside the canvas.
  const select = useCallback((node: string | null, field?: string) => {
    setSelection({ node, field, nonce: field !== undefined ? Date.now() : undefined })
    if (node && view !== 'canvas') setView(fallback)
  }, [view, fallback]) // eslint-disable-line react-hooks/exhaustive-deps
  const closePanel = () => setSelection({ node: null })

  // ---- step palette
  const [palette, setPalette] = useState<Where | null>(null)
  const pick = (type: string) => {
    if (!palette) return
    const meta = metas.get(type)
    const sid = uniqueId(draft, idFromType(type))
    const step = { id: sid, type, ...emptyBranches(type, meta) } as Step
    const at = placeNear(draft, palette, metas)
    // TES-774: the steps below move down to make room, so an inserted step lands right under the one before it.
    edit((d) => { let next = addStepTo(at ? makeRoom(d, at, metas) : d, step, palette, metas); if (at) next = setPosition(next, sid, at); return next })
    select(sid)
    setPalette(null)
  }
  const removeStep = useCallback(async (sid: string) => {
    const s = draft.steps.find((x) => x.id === sid)
    if (!s) return
    const nested = branchesOf(s, metas.get(s.type)).reduce((n, b) => n + b.ids.length, 0)
    if (nested && !(await confirmDialog({ title: `Delete “${s.title || sid}”?`, description: `Its branches hold ${nested} step${nested === 1 ? '' : 's'}; they stay and move to the main flow.`, confirmLabel: 'Delete step', destructive: true }))) return
    const before = draft
    setDraft((d) => removeStepFrom(d, sid, metas))
    if (selection.node === sid) closePanel()
    undoable(`Deleted “${s.title || sid}”`, { undone: 'Step restored', undo: () => setDraft(before) }) // TES-787: the toast's Undo or ⌘Z
  }, [draft, metas, selection.node]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- test run (polled while active)
  const [testStart, setTestStart] = useState<Run | null>(null)
  const testLive = useRun(p.pid, testStart && isActive(testStart.status) ? testStart.id : null)
  const testRun = (testLive.data?.id === testStart?.id ? testLive.data : null) ?? testStart
  const testStatus = useMemo(() => new Map<string, StepStatus>((testRun?.steps ?? []).map((s) => [s.stepId, s.status])), [testRun])

  // ---- secrets dialog (from a step's secret picker)
  const [secretOpen, setSecretOpen] = useState(false)

  // ---- save / enable / disable
  const [busy, setBusy] = useState<string | null>(null)
  const applyServer = (a: AutomationRecord) => {
    qc.setQueryData(autoKeys.one(p.pid, id), a)
    invalidateAutomations(qc, p.pid)
  }
  const save = async (): Promise<AutomationRecord | null> => {
    if (!canWrite) return null
    setBusy('save')
    try {
      const a = await api.save(draft, { ifVersion: automation.draftVersion })
      setDraft(a.draft); setBase(JSON.stringify(a.draft))
      applyServer(a)
      toast.success('Saved', { description: a.enabled ? 'Runs keep using the version that is on until you turn on the new one.' : `Version ${a.draftVersion}.` })
      return a
    } catch (e) { toastError(e); return null } finally { setBusy(null) }
  }
  useShortcut('automation.save', (e) => { e.preventDefault(); if (dirty) void save() }, canWrite)
  const enable = async (version?: number) => {
    let current = automation
    if (dirty && version === undefined) { const a = await save(); if (!a) return; current = a }
    setBusy('enable')
    try {
      const a = await api.enable(id, version)
      // The incoming hook key comes back once, when enabling first creates it; keep it out of the query cache.
      const hook = takeHookKey(a)
      if (hook) setHookKey(hook)
      applyServer(a)
      if (a.approval?.state === 'pending') toast.info('Waiting for approval', { description: 'An admin approves enabling automations with external or destructive steps.' })
      else toast.success('Turned on', { description: `Runs use version ${a.activeVersion ?? version ?? current.draftVersion}.` })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const disable = async () => {
    setBusy('enable')
    try { applyServer(await api.disable(id)); toast.success('Turned off', { description: 'Nothing starts new runs; open runs finish.' }) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const remove = async () => {
    if (!(await confirmDialog({ title: `Delete “${automation.title}”?`, description: 'The automation, its versions and its run history are deleted. Waiting runs are cancelled.', confirmLabel: 'Delete automation', destructive: true }))) return
    try { await api.remove(id); invalidateAutomations(qc, p.pid); toast.success('Automation deleted'); navigate(p.to('automations')) } catch (e) { toastError(e) }
  }
  const [hookKey, setHookKey] = useState<OnceSecrets | null>(null)
  // TES-774: rollback is a new draft version on the server (every version stays); the active one runs until enabled.
  const restore = async (v: AutomationVersion) => {
    const what = diffDefinitions(automation.draft, v.definition).summary
    const ok = await confirmDialog({
      title: `Restore v${v.version} as a new draft?`,
      description: <>It is saved as v{automation.draftVersion + 1} ({what.toLowerCase()} against the saved draft). Every version stays in the list.{dirty ? ' Your unsaved changes are dropped.' : ''}{automation.enabled ? ' Runs keep using the active version until you enable the draft.' : ''}</>,
      confirmLabel: 'Restore', destructive: dirty,
    })
    if (!ok) return
    try {
      const r = await api.restore(id, v.version, { ifVersion: automation.draftVersion })
      if (!r.restored || !r.automation) { setDraft(automation.draft); toast.info('Nothing to restore', { description: `v${v.version} is the same as the saved draft.` }); return }
      setDraft(r.automation.draft); setBase(JSON.stringify(r.automation.draft))
      applyServer(r.automation)
      toast.success(`Restored v${v.version} as v${r.automation.draftVersion}`, { description: automation.enabled ? 'Enable the draft to make it run.' : undefined })
    } catch (e) { toastError(e) }
  }
  const [runOpen, setRunOpen] = useState(false)
  const manual = draft.trigger.type === 'manual'

  const ctx: BuilderCtxValue = {
    pid: p.pid, def: draft, edit, stepTypes, triggerTypes, metas, issues, byNode, validating, selection, select,
    addStep: (where) => setPalette(where ?? { end: true }), removeStep: (sid) => void removeStep(sid),
    testRun, testStatus, secrets: secretsQ.data ?? [], newSecret: () => setSecretOpen(true), canWrite,
    extras: { runAs: automation.runAs, nextFireAt: automation.nextFireAt, incoming: automation.incoming, alert: automation.alert },
  }
  const acknowledge = async () => {
    setBusy('ack')
    try { await api.acknowledgeAlert(id); invalidateAutomations(qc, p.pid); toast.success('Alert acknowledged', { description: 'No new alert until a run succeeds and the failures start again.' }) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const pending = automation.approval?.state === 'pending'
  const rejected = automation.approval?.state === 'rejected'

  const panel = aside === 'test' ? <TestPanel run={testRun} onRun={setTestStart} onClose={() => setAside(null)} /> : null

  return (
    <BuilderCtx.Provider value={ctx}>
      <div className="flex h-full min-h-0 flex-col" data-testid="automation-builder">
        {/* header */}
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2 sm:px-4">
          <Button variant="ghost" size="icon-sm" asChild><Link to={p.to('automations')} aria-label="All automations"><ArrowLeft /></Link></Button>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h1 className="truncate text-base font-semibold sm:text-lg">{draft.title || automation.title}</h1>
              {dirty && <ToneBadge tone="warn" data-testid="unsaved">Unsaved changes</ToneBadge>}
            </div>
            <p className="truncate text-xs text-muted-foreground" data-testid="builder-summary">{summarizeTrigger(draft.trigger, triggerTypes.find((t) => t.type === draft.trigger.type)?.title, p.schema)}{automation.enabled && automation.nextFireAt ? <> · next run {ago(automation.nextFireAt)}</> : null}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ProblemsButton errors={errors} warnings={issues.length - errors} validating={validating} />
            <Button size="sm" variant={aside === 'test' ? 'secondary' : 'outline'} onClick={() => setAside(aside === 'test' ? null : 'test')} aria-pressed={aside === 'test'} data-testid="open-test"><FlaskConical />Test</Button>
            {canWrite && <Button size="sm" variant={dirty ? 'default' : 'outline'} disabled={!dirty || !!busy} onClick={() => void save()} title={`Save draft (${modKey}S)`} data-testid="save-draft">
              {busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />}Save
            </Button>}
            <label className={cn('flex h-8 items-center gap-2 rounded-md border px-2.5 text-sm', !canWrite && 'opacity-60')}>
              {busy === 'enable' ? <Loader2 className="size-4 animate-spin" /> : null}
              {/* TES-335: one state indicator: the switch and its label (there used to be a badge too) */}
              <span className={cn('sr-only sm:not-sr-only', automation.enabled ? 'text-success' : 'text-muted-foreground')} data-testid="enabled-badge" title={automation.enabled ? `Runs version ${automation.activeVersion}` : undefined}>{automation.enabled ? 'On' : 'Off'}</span>
              <Switch checked={automation.enabled} disabled={!canWrite || !!busy} onCheckedChange={(on) => void (on ? enable() : disable())} aria-label="Turn the automation on" data-testid="builder-enabled" />
            </label>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="More actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {manual && canRun && <DropdownMenuItem disabled={!automation.enabled} onSelect={() => setRunOpen(true)}><Play />Run now…</DropdownMenuItem>}
                <DropdownMenuItem onSelect={() => setJsonOpen(true)} data-testid="edit-json"><Braces />Edit as JSON</DropdownMenuItem>
                {canWrite && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => void remove()}><Trash2 />Delete automation</DropdownMenuItem></>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {automation.paused && <Banner tone="amber" icon={<PauseCircle className="size-4" />} testId="paused-banner">
          <span className="font-medium">Paused {ago(automation.paused.at)}.</span> {automation.paused.message}. Its runs used a credential limited to that person's permissions. {p.can('admin') ? 'Review the steps, then enable it: the run-as credential is bound to you.' : 'A project admin enables it again.'}
        </Banner>}
        {automation.alert?.state === 'open' && !automation.paused && <Banner tone="red" icon={<BellRing className="size-4" />} testId="alert-banner"
          actions={<>
            <Button size="xs" variant="outline" className="bg-background" onClick={() => navigate(p.to('automations', id, 'runs', automation.alert?.lastRunId ?? undefined))}>{automation.alert.lastRunId ? 'Last run' : 'See runs'}</Button>
            {canWrite && <Button size="xs" variant="destructive" disabled={!!busy} onClick={() => void acknowledge()} data-testid="acknowledge-alert">{busy === 'ack' ? <Loader2 className="animate-spin" /> : null}Acknowledge</Button>}
          </>}>
          <span className="font-medium">Runs are failing.</span> {automation.alert.failures} failed run{automation.alert.failures === 1 ? '' : 's'} in a row since {ago(automation.alert.since)}{automation.alert.error?.message ? <>: {automation.alert.error.message}</> : '.'}
        </Banner>}
        {pending && <Banner tone="amber" icon={<ShieldAlert className="size-4" />} testId="approval-banner">
          <span className="font-medium">Waiting for approval.</span> Enabling was requested {automation.approval?.requestedBy ? `by ${automation.approval.requestedBy} ` : ''}{ago(automation.approval?.at)}; it has external or destructive steps, so a person approves it under All tasks › Requests, or turns it on here.
        </Banner>}
        {rejected && <Banner tone="red" icon={<ShieldX className="size-4" />}><span className="font-medium">Enabling was rejected.</span> Change the steps or ask an admin, then enable again.</Banner>}
        {automation.enabled && automation.hasChanges && !pending && (
          <Banner tone="sky" icon={<GitCompareArrows className="size-4" />} testId="draft-differs"
            actions={<>
              <Button size="xs" variant="outline" className="bg-background" onClick={() => setView('versions')}>Compare</Button>
              {canWrite && <Button size="xs" disabled={!!busy} onClick={() => void enable(dirty ? undefined : automation.draftVersion)}>Turn on the changes</Button>}
            </>}>
            <span className="font-medium">You have saved changes that are not on yet.</span> Runs use version {automation.activeVersion} until you turn on version {automation.draftVersion}.
          </Banner>
        )}

        {/* views */}
        <div className="overflow-x-auto border-b px-3 py-1.5 [scrollbar-width:none] sm:px-4">
          <Tabs value={view} onValueChange={(v) => setView(v as View)}>
            <TabsList className="h-8">
              <TabsTrigger value="canvas">Steps</TabsTrigger>
              <TabsTrigger value="settings">Settings</TabsTrigger>
              <TabsTrigger value="runs">Runs</TabsTrigger>
              <TabsTrigger value="versions" className="gap-1.5" data-testid="versions-tab"><History className="hidden sm:block" />Versions</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto">
              {view === 'canvas' && (wide
                ? <Suspense fallback={<div className="flex h-full items-center justify-center text-muted-foreground"><Loader2 className="size-5 animate-spin" aria-label="Loading the canvas" /></div>}><Canvas /></Suspense>
                : <StepsView />)}
              {view === 'settings' && <SettingsView />}
              {view === 'runs' && <div className="w-full p-3 sm:p-4">{/* 2026-12-21: the full width, from the tabs' left edge (a tool's list) */}<RunList pid={p.pid} automationId={id} automations={[automation]} /></div>}
              {view === 'versions' && <VersionsView pid={p.pid} automation={automation} draft={draft} canWrite={canWrite} onRestore={restore} onEnable={(v) => enable(v.version)} />}
            </div>
            {view === 'canvas' && <ProblemsBar errors={errors} total={issues.length} />}
          </div>
          {large && panel && <aside className="w-[420px] shrink-0 border-l bg-background" aria-label="Test">{panel}</aside>}
        </div>
      </div>
      {!large && (
        <Sheet open={!!panel} onOpenChange={(o) => { if (!o) setAside(null) }}>
          <SheetContent className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md" showCloseButton={false} aria-describedby={undefined}>
            <SheetHeader className="sr-only"><SheetTitle>Test</SheetTitle><SheetDescription>Try the automation with sample data.</SheetDescription></SheetHeader>
            {panel}
          </SheetContent>
        </Sheet>
      )}
      <NodeDialog />
      <StepPalette open={!!palette} onOpenChange={(o) => !o && setPalette(null)} stepTypes={stepTypes} onPick={pick}
        context={paletteContext(palette)} />
      <Sheet open={jsonOpen} onOpenChange={setJsonOpen}>
        <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-4xl" data-testid="json-sheet">
          <SheetHeader className="border-b"><SheetTitle>Edit as JSON</SheetTitle><SheetDescription>The same definition agents write with upsert_automation. Paste a definition to replace the steps.</SheetDescription></SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4"><JsonTab /></div>
        </SheetContent>
      </Sheet>
      <SecretDialog pid={p.pid} open={secretOpen} onOpenChange={setSecretOpen} />
      <HookKeyDialog hook={hookKey} onClose={() => setHookKey(null)} />
      {runOpen && <Suspense fallback={null}><RunAutomationDialog automation={automation} open={runOpen} onOpenChange={setRunOpen} /></Suspense>}
    </BuilderCtx.Provider>
  )
}

function Banner({ tone, icon, children, actions, testId }: { tone: 'amber' | 'sky' | 'red'; icon: ReactNode; children: ReactNode; actions?: ReactNode; testId?: string }) {
  const cls = { amber: 'border-amber-500/30 bg-amber-500/10 [&>svg]:text-amber-600 dark:[&>svg]:text-amber-400', sky: 'border-sky-500/30 bg-sky-500/10 [&>svg]:text-sky-600 dark:[&>svg]:text-sky-400', red: 'border-destructive/30 bg-destructive/10 [&>svg]:text-destructive' }[tone]
  return (
    <div role="status" data-testid={testId} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2 text-sm', cls)}>
      {icon}<span className="min-w-0 flex-1">{children}</span>{actions && <span className="flex gap-2">{actions}</span>}
    </div>
  )
}

function ProblemsButton({ errors, warnings, validating }: { errors: number; warnings: number; validating: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className={cn('gap-1.5', errors ? 'text-destructive' : warnings ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')} data-testid="validation-status"
          aria-label={validating ? 'Checking' : errors ? `${errors} problems` : warnings ? `${warnings} warnings` : 'Valid'}>
          {validating ? <Loader2 className="animate-spin" /> : errors ? <AlertCircle /> : warnings ? <TriangleAlert /> : <CheckCircle2 className="text-emerald-600 dark:text-emerald-400" />}
          <span className="hidden sm:inline">{validating ? 'Checking' : errors ? `${errors} problem${errors === 1 ? '' : 's'}` : warnings ? `${warnings} warning${warnings === 1 ? '' : 's'}` : 'Valid'}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-96 w-[min(26rem,calc(100vw-2rem))] overflow-y-auto p-0">
        <ProblemsList onPicked={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

function ProblemsBar({ errors, total }: { errors: number; total: number }) {
  const [open, setOpen] = useState(false)
  if (!total) return null
  return (
    <div className="shrink-0 border-t bg-background">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 px-4 py-1.5 text-left text-xs font-medium outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset" data-testid="problems-bar">
        {errors ? <AlertCircle className="size-3.5 text-destructive" /> : <TriangleAlert className="size-3.5 text-amber-600" />}
        Problems <Badge variant="secondary" className="h-4 px-1 text-[10px] tabular-nums">{total}</Badge>
        <ChevronUp className={cn('ml-auto size-3.5 transition-transform', !open && 'rotate-180')} />
      </button>
      {open && <div className="max-h-48 overflow-y-auto border-t"><ProblemsList /></div>}
    </div>
  )
}

/** Title, description and run settings (concurrency, timeout, error handling, retention, run-as). */
function SettingsView() {
  const { def, edit, canWrite, byNode } = useBuilder()
  const s = def.settings ?? {}
  const setS = (patch: Partial<NonNullable<AutomationDefinition['settings']>>) => edit((d) => {
    const next = { ...(d.settings ?? {}), ...patch } as Record<string, unknown>
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k]
    return { ...d, settings: Object.keys(next).length ? next as AutomationDefinition['settings'] : undefined }
  })
  const num = (v: string) => (v === '' ? undefined : Number(v))
  const general = (byNode.get('*') ?? []).filter((i) => !i.path.startsWith('settings.alerts'))
  return (
    <div className="w-full max-w-2xl space-y-6 p-4 sm:p-6" data-testid="settings-view">{/* a form: readable width, from the tabs' left edge */}
      {general.length > 0 && <ul className="space-y-1">{general.map((i, n) => <li key={n} className={cn('text-sm', i.level === 'error' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400')}>{issueText(i)}</li>)}</ul>}
      <section className="space-y-4">
        <div className="space-y-1.5"><Label htmlFor="af-title">Title</Label><Input id="af-title" value={def.title} onChange={(e) => edit((d) => ({ ...d, title: e.target.value }))} disabled={!canWrite} /></div>
        <div className="space-y-1.5"><Label htmlFor="af-desc">Description</Label><Textarea id="af-desc" rows={3} value={def.description ?? ''} placeholder="What it does and why; agents read this too." onChange={(e) => edit((d) => ({ ...d, description: e.target.value || undefined }))} disabled={!canWrite} /></div>
      </section>
      <section className="space-y-4">
        <h2 className="text-sm font-semibold">Runs</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="af-conc">Runs at the same time</Label><Input id="af-conc" type="number" min={1} max={50} placeholder="5" value={s.concurrency ?? ''} onChange={(e) => setS({ concurrency: num(e.target.value) })} disabled={!canWrite} /></div>
          <div className="space-y-1.5"><Label htmlFor="af-timeout">Run timeout (s)</Label><Input id="af-timeout" type="number" min={1} max={86400} placeholder="3600" value={s.timeoutSeconds ?? ''} onChange={(e) => setS({ timeoutSeconds: num(e.target.value) })} disabled={!canWrite} /></div>
          <div className="space-y-1.5">
            <Label htmlFor="af-onerror">When a step fails</Label>
            <Select value={s.onError ?? 'stop'} onValueChange={(v) => setS({ onError: v === 'stop' ? undefined : v as 'continue' })} disabled={!canWrite}>
              <SelectTrigger id="af-onerror" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="stop">Stop the run</SelectItem><SelectItem value="continue">Continue with the next step</SelectItem></SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5"><Label htmlFor="af-keep">Keep run logs (days)</Label><Input id="af-keep" type="number" min={1} max={365} placeholder="30" value={s.keepRunsDays ?? ''} onChange={(e) => setS({ keepRunsDays: num(e.target.value) })} disabled={!canWrite} /></div>
        </div>
      </section>
      <AlertSettings />
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Runs as</h2>
        <p className="text-sm text-muted-foreground">{def.runAs?.credential
          ? <>The agent credential <code className="text-xs">{def.runAs.credential}</code>. Steps can do only what it may do.</>
          : <>A credential created when you first enable it, with your permissions limited to what the steps need. It never has more than you.</>}</p>
      </section>
    </div>
  )
}

type Alerts = NonNullable<NonNullable<AutomationDefinition['settings']>['alerts']>
/** settings.alerts (0.10): after N failed runs in a row, notify roles and people (Studio and email) and POST a signed webhook. */
function AlertSettings() {
  const { def, edit, canWrite, byNode, extras, secrets, newSecret } = useBuilder()
  const a = def.settings?.alerts
  const secretMissing = canWrite && !!a?.webhook && !secrets.some((x) => x.name === 'ALERTS_WEBHOOK_SECRET')
  const on = !!a
  const setAlerts = (next: Alerts | undefined) => edit((d) => {
    const settings = { ...(d.settings ?? {}) } as NonNullable<AutomationDefinition['settings']>
    if (next) settings.alerts = next; else delete settings.alerts
    return { ...d, settings: Object.keys(settings).length ? settings : undefined }
  })
  const patch = (p: Partial<Alerts>) => {
    const next = { ...(a ?? {}), ...p } as Record<string, unknown>
    for (const [k, v] of Object.entries(p)) if (v === undefined) delete next[k]
    setAlerts(next as Alerts)
  }
  const notify = a?.notify ?? {}
  const setNotify = (p: Partial<NonNullable<Alerts['notify']>>) => {
    const n = { ...notify, ...p } as Record<string, unknown>
    for (const [k, v] of Object.entries(p)) if (v === undefined || (Array.isArray(v) && !v.length)) delete n[k]
    patch({ notify: Object.keys(n).length ? n as Alerts['notify'] : undefined })
  }
  const issues = [...byNode.values()].flat().filter((i) => i.path.startsWith('settings.alerts'))
  const webhookIssue = issues.find((i) => i.path.startsWith('settings.alerts.webhook') && i.code !== 'alert_secret_missing')
  const webhookBad = !!a?.webhook && !/^https?:\/\/\S+$/.test(a.webhook)
  const nobody = on && !notify.roles?.length && !notify.users?.length && !a?.webhook
  const state = extras.alert
  return (
    <section className="space-y-4" data-testid="alert-settings" aria-labelledby="af-alerts-h">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <h2 id="af-alerts-h" className="text-sm font-semibold">Alerts</h2>
          <p className="text-sm text-muted-foreground">Tell people when runs keep failing. One alert per failing streak; a successful run resolves it. Dry runs and cancelled runs never count.</p>
        </div>
        <Switch checked={on} onCheckedChange={(v) => setAlerts(v ? { afterFailures: 1, notify: { roles: ['admin'] } } : undefined)} disabled={!canWrite} aria-label="Alert when runs fail" data-testid="alerts-enabled" />
      </div>
      {state && state.state !== 'resolved' && (
        <p className={cn('rounded-md border p-2.5 text-sm', state.state === 'open' ? 'border-destructive/30 bg-destructive/5' : 'bg-muted/30')}>
          {state.state === 'open' ? <><span className="font-medium text-destructive">Open alert:</span> {state.failures} failed run{state.failures === 1 ? '' : 's'} in a row since {ago(state.since)}.</> : <>Alert acknowledged{state.acknowledgedBy ? ` by ${state.acknowledgedBy}` : ''} {ago(state.acknowledgedAt)}; it resolves with the next successful run.</>}
        </p>
      )}
      {on && (
        <div className="space-y-4 rounded-lg border p-3 sm:p-4">
          <div className="space-y-1.5">
            <Label htmlFor="af-alert-after">After this many failed runs in a row</Label>
            <Input id="af-alert-after" type="number" min={1} max={100} inputMode="numeric" className="w-28" placeholder="1" value={a?.afterFailures ?? ''} disabled={!canWrite}
              onChange={(e) => patch({ afterFailures: e.target.value === '' ? undefined : Math.max(1, Math.round(Number(e.target.value))) })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="af-alert-who">Notify</Label>
            <RolesPeoplePicker id="af-alert-who" value={{ roles: notify.roles, users: notify.users }} onChange={(v) => setNotify({ roles: v?.roles, users: v?.users })} disabled={!canWrite} />
            <p className="text-xs text-muted-foreground">Members with these roles, and these people, see the alert in the Studio.</p>
          </div>
          <label className="flex items-center justify-between gap-3 rounded-md border p-3">
            <span className="space-y-0.5"><span className="block text-sm font-medium">Send an email too</span><span className="block text-xs text-muted-foreground">On by default: through the server mailer (Settings › Email), to the people above.</span></span>
            <Switch checked={notify.email !== false} onCheckedChange={(v) => setNotify({ email: v ? undefined : false })} disabled={!canWrite} aria-label="Send an email too" />
          </label>
          <div className="space-y-1.5">
            <Label htmlFor="af-alert-webhook">Webhook URL <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="af-alert-webhook" type="url" inputMode="url" placeholder="https://hooks.example.com/separe" value={a?.webhook ?? ''} disabled={!canWrite}
              aria-invalid={webhookBad || !!webhookIssue || undefined} aria-describedby="af-alert-webhook-h" onChange={(e) => patch({ webhook: e.target.value.trim() || undefined })} />
            <p id="af-alert-webhook-h" className={cn('text-xs', webhookBad || webhookIssue ? 'text-destructive' : 'text-muted-foreground')}>
              {webhookIssue?.message ?? (webhookBad ? 'Enter an http(s) URL.' : <>Receives a POST with <code>{'{ automation, run, error, failures }'}</code>, signed like project webhooks with the automation secret <code>ALERTS_WEBHOOK_SECRET</code> (add it under Secrets).</>)}
            </p>
          </div>
          {secretMissing && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs" data-testid="alert-secret-missing">
              <TriangleAlert className="size-3.5 shrink-0 text-amber-600" />
              <span className="min-w-0 flex-1">The webhook is not sent until the project has the automation secret <code>ALERTS_WEBHOOK_SECRET</code>; it signs the request.</span>
              {canWrite && <Button size="xs" variant="outline" className="bg-background" onClick={newSecret}>Add the secret</Button>}
            </div>
          )}
          {nobody && <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400"><TriangleAlert className="size-3.5" />Nobody is notified yet: pick a role, a person or a webhook.</p>}
          {issues.filter((i) => !i.path.startsWith('settings.alerts.webhook') && !(secretMissing && i.code === 'alert_secret_missing')).map((i, n) => <p key={n} className={cn('text-xs', i.level === 'error' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400')}>{i.message}</p>)}
        </div>
      )}
    </section>
  )
}

/** The step palette's line about where the new step goes. */
function paletteContext(where: Where | null): string {
  if (!where || 'end' in where) return 'Add at the end'
  if ('start' in where) return 'Add at the start'
  if ('branch' in where) return `Add to ${where.branch.key.replace(/^cases\./, '')} of ${where.branch.parent}${where.index === 0 ? ', first' : ''}`
  return where.before ? `Insert between ${where.after} and ${where.before}` : `Add after ${where.after}`
}
