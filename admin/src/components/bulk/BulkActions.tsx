// TES-533: bulk actions on the documents selected in a list: the desk pane (DocumentList), and the full-width database
// (table, list and gallery). The selection bar offers publish, unpublish, Move to Trash, add to a release, set a field,
// run a saved AI action, and export. Every action opens one dialog: its options (a release, a field and value, an
// action), then a dry run over the selection that says how many change and which are skipped and why, then the
// run in small batches with progress and Stop, and a summary whose skipped documents link to themselves.
// The server does the work per document through the ordinary write pipeline (lib/bulk.ts, src/content/bulk.ts).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CircleCheck, Loader2, MoreHorizontal, Send, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ApiError, describeError } from '@/lib/api'
import type { TypeDef } from '@/lib/types'
import { fieldTitle } from '@/lib/schema'
import { cn } from '@/lib/utils'
import { MAX_BULK, bulkApi, commonSettable, reasonLabel, type BulkAction, type BulkOutcome, type BulkResult } from '@/lib/bulk'
import { invalidateReleases, useReleases } from '@/lib/releases'
import { useActions } from '@/lib/ai-actions'
import { useAgentStatus } from '@/lib/agent'
import { invalidateDesk } from '@/components/structure/api'
import { ACTIONS as REGISTRY, useScreenActions, type ActionId, type ScreenAction } from '@/lib/actions' // TES-785
import { ActionItems } from '@/components/app/ActionItems'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Progress } from '@/components/ui/progress'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PropertyInput } from '@/fields/properties'
import { NO_REPLACEMENT, ReplacePerson, canReplaceIn, replaceParam, type Replacement } from './ReplacePerson' // TES-985
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { plural } from '@/lib/format'
import { OptionalNote, noteToSend, type NoteDraft } from '@/components/corrections/Corrections' // TES-688
import { DelegateDialog, useDelegateAgents } from '@/components/ai/agents/CustomAgents' // TES-772
import { ErrorState } from '@/components/app/StateScreen' // TES-808
import { requestReviews, type Takedown } from '@/lib/reviews' // TES-584
import { refreshInbox } from '@/lib/inbox'
import { toastError } from '@/lib/toast'
import { ActionError } from '@/components/app/common'
import { useListState } from '@/screens/desk/listMemory' // TES-883

/** TES-772: the documents one run may be handed (the server's MAX_RUN_DOCUMENTS). */
const MAX_DELEGATE = 50

// The selection bar's menu and the ⌘K palette read one list (lib/actions.ts, TES-785): the registry gives each action's
// menu label, icon and whether it is destructive; this table adds what the dialog says.
interface ActionInfo { id: ActionId; label: string; done: (n: string) => string; will: string; cta: string; options?: boolean }
const ACTIONS: Record<BulkAction, ActionInfo> = {
  publish: { id: 'selection.publish', label: 'Publish', done: (n) => `Published ${n}`, will: 'will be published', cta: 'Publish' },
  unpublish: { id: 'selection.unpublish', label: 'Unpublish', done: (n) => `Unpublished ${n}`, will: 'will be unpublished and kept as drafts', cta: 'Unpublish' },
  trash: { id: 'selection.trash', label: 'Move to Trash', done: (n) => `Moved ${n} to the Trash`, will: 'will move to the Trash (restorable from there)', cta: 'Move to Trash' },
  addToRelease: { id: 'selection.addToRelease', label: 'Add to release', done: (n) => `Added ${n} to the release`, will: 'will be added to the release', cta: 'Add', options: true },
  setField: { id: 'selection.setField', label: 'Set a field', done: (n) => `Changed ${n}`, will: 'will change in the draft', cta: 'Set', options: true },
  runAction: { id: 'selection.runAiAction', label: 'Run an AI action', done: (n) => `Ran the action on ${n}`, will: 'will get the AI change in the draft', cta: 'Run', options: true },
}
const iconOf = (a: BulkAction) => REGISTRY[ACTIONS[a].id].icon

export interface BulkBarProps {
  /** The selected document ids (in list order). */
  picked: string[]
  /** "Select all": the rows loaded so far (undefined: no such button). */
  loaded?: number
  onSelectAll?: () => void
  /** Leave selecting (and clear the selection). */
  onStop: () => void
  /** The types the list shows (permissions, settable fields, AI actions). */
  types: TypeDef[]
  hrefFor: (id: string) => string
  onExport?: () => void
  className?: string
}

/** The selection bar: the count, select all, the actions and Export. */
export function BulkBar({ picked, loaded, onSelectAll, onStop, types, hrefFor, onExport, className }: BulkBarProps) {
  const p = useProject()
  const ai = useAgentStatus(p.papi, p.pid)
  const [action, setAction] = useState<BulkAction | null>(null)
  const n = picked.length
  const canPublish = p.can('content:publish') && types.every((t) => p.canWriteType(t.name))
  const canWrite = p.can('content:write') && types.every((t) => p.canWriteType(t.name))
  const actionsOff = ai.data?.actionsAgent?.enabled === false // TES-551 (W-G2): the actions agent is off
  const aiOn = p.moduleOn('ai') && !!ai.data?.enabled && !actionsOff && canWrite && types.length === 1
  const allowed: Record<BulkAction, boolean> = { publish: canPublish, unpublish: canPublish && !p.fieldsOnly, trash: canPublish && !p.fieldsOnly, addToRelease: canWrite, setField: canWrite && settable(p, types).length > 0, runAction: aiOn }
  const act = (a: BulkAction): ScreenAction => ({ id: ACTIONS[a].id, disabled: !n || !allowed[a], testId: `bulk-${a}`, run: () => setAction(a) })
  const exportAction: ScreenAction[] = onExport ? [{ id: 'selection.export', disabled: !n, testId: 'doc-selection-export', run: onExport }] : []
  const aiShown = p.moduleOn('ai')
  // TES-772: Delegate to an agent…: the selection goes to a background run (the agents module and an agent that is on).
  const delegates = useDelegateAgents()
  const [delegating, setDelegating] = useState(false)
  const delegate: ScreenAction[] = delegates.on && delegates.agents.length ? [{ id: 'selection.delegate', disabled: !n || (n > MAX_DELEGATE ? `At most ${MAX_DELEGATE} documents per run` : false), testId: 'bulk-delegate', run: () => setDelegating(true) }] : []
  // TES-785: the same actions in the ⌘K palette while rows are selected ("3 selected"), what is allowed only.
  useScreenActions('selection', n ? { kind: 'selection', key: 'list', title: `${n.toLocaleString()} selected`,
    actions: [act('publish'), act('unpublish'), act('addToRelease'), act('setField'), ...(aiShown ? [act('runAction')] : []), ...delegate, ...exportAction, act('trash')] } : null)
  return (
    <div className={cn('@container/bulk flex shrink-0 flex-wrap items-center gap-1 border-t bg-background p-2', className)} role="region" aria-label="Selection" data-testid="doc-selection-bar">
      <span className="px-1 text-sm font-medium tabular-nums" aria-live="polite">{n.toLocaleString()} selected</span>
      {onSelectAll && loaded !== undefined && n < loaded && <Button size="sm" variant="ghost" onClick={onSelectAll} data-testid="bulk-select-all">Select all {loaded.toLocaleString()}</Button>}
      <div className="flex-1" />
      {allowed.publish && <Button size="sm" variant="outline" className="@max-md/bulk:hidden" disabled={!n} onClick={() => setAction('publish')} data-testid="bulk-publish-button"><Send />Publish</Button>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="sm" disabled={!n} data-testid="bulk-actions"><MoreHorizontal />Actions</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <ActionItems actions={[act('publish'), act('unpublish')]} />
          <DropdownMenuSeparator />
          <ActionItems actions={[act('addToRelease'), act('setField'), ...(aiShown ? [act('runAction')] : []), ...delegate]} />
          {aiShown && actionsOff && <DropdownMenuLabel className="text-xs font-normal text-muted-foreground" data-testid="bulk-actions-off">AI actions are off for this project.</DropdownMenuLabel>}
          {onExport && <><DropdownMenuSeparator /><ActionItems actions={exportAction} /></>}
          <DropdownMenuSeparator />
          <ActionItems actions={[act('trash')]} />
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="icon-sm" variant="ghost" onClick={onStop} aria-label="Stop selecting" data-testid="bulk-stop"><X /></Button>
      {action && <BulkDialog action={action} ids={picked} types={types} hrefFor={hrefFor} onClose={() => setAction(null)} onDone={onStop} />}
      {delegating && <DelegateDialog documents={picked.map((id) => ({ id, title: '' }))} onClose={() => setDelegating(false)}
        initialTask={`Work on these ${picked.length === 1 ? 'document' : `${picked.length} documents`}: `} />}
    </div>
  )
}

type Phase = 'options' | 'checking' | 'review' | 'running' | 'done' | 'error'

/** One bulk action: options, the dry run's summary, the run with progress, the summary. */
export function BulkDialog({ action, ids, types, hrefFor, onClose, onDone }: { action: BulkAction; ids: string[]; types: TypeDef[]; hrefFor: (id: string) => string; onClose: () => void; onDone: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const A = ACTIONS[action]
  const Icon = iconOf(action)
  const bapi = bulkApi(p.pid, p.ds)
  const [phase, setPhase] = useState<Phase>(A.options ? 'options' : 'checking')
  const [error, setError] = useState<unknown>(null)
  const [check, setCheck] = useState<BulkResult | null>(null)
  const [outcomes, setOutcomes] = useState<BulkOutcome[]>([])
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [stopped, setStopped] = useState(false)
  const stop = useRef(false)
  const [doneRelease, setDoneRelease] = useState<string | null>(null)

  // ---------------------------------------------------------------- options
  const releasesQ = useReleases(p.pid, p.ds, action === 'addToRelease')
  const active = (releasesQ.data ?? []).filter((r) => r.state === 'active')
  const [release, setRelease] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const fields = useMemo(() => settable(p, types), [p, types])
  const [fieldName, setFieldName] = useState('')
  const field = fields.find((f) => f.name === fieldName)
  const [value, setValue] = useState<unknown>(undefined)
  const [clear, setClear] = useState(false)
  const [how, setHow] = useState<'set' | 'replace'>('set')
  const [replacement, setReplacement] = useState<Replacement>(NO_REPLACEMENT)
  const replacing = how === 'replace' && canReplaceIn(field)
  const insQ = useActions(p.pid, p.ds, types[0]?.name ?? null, action === 'runAction')
  const [insId, setInsId] = useState('')
  const ins = insQ.data?.actions.find((i) => i.id === insId)
  const [input, setInput] = useState('')
  // TES-688: publish: one optional note for readers, for the selected documents that are already published and whose
  // type keeps a corrections log (the dry run marks them correctionLog); first publishes and other types get none.
  const [note, setNote] = useState<NoteDraft | null>(null)

  const params = (): Record<string, unknown> | undefined => {
    if (action === 'publish') { const c = noteToSend(note); return c ? { correction: c } : undefined }
    if (action === 'addToRelease') return release === '__new' ? { release: { title: newTitle.trim() } } : { releaseId: release }
    if (action === 'setField' && replacing) return { field: fieldName, replace: replaceParam(field!, replacement) }
    if (action === 'setField') return { field: fieldName, value: clear ? null : value ?? null }
    if (action === 'runAction') return { actionId: insId, ...(input.trim() ? { input: input.trim() } : {}) }
    return undefined
  }
  const ready = action === 'addToRelease' ? (release === '__new' ? !!newTitle.trim() : !!release)
    : action === 'setField' ? replacing ? !!replaceParam(field!, replacement) : !!field && (clear || (value !== undefined && value !== null && value !== ''))
    : action === 'runAction' ? !!ins && (!ins.needsInput || !!input.trim()) : true

  // ---------------------------------------------------------------- the dry run
  const runCheck = async () => {
    setPhase('checking'); setError(null)
    try {
      const parts: BulkResult[] = []
      for (let i = 0; i < ids.length; i += MAX_BULK) parts.push(await bapi.run({ ids: ids.slice(i, i + MAX_BULK), action, params: params(), dryRun: true }))
      const results = parts.flatMap((r) => r.results)
      setCheck({ ...parts[0], total: results.length, ok: results.filter((r) => r.status === 'ok').length, skipped: results.filter((r) => r.status !== 'ok').length, results })
      setPhase('review')
    } catch (e) { setError(e); setPhase('error') }
  }
  // Actions without options check at once.
  useEffect(() => { if (!A.options) runCheck() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- the run
  const run = async () => {
    if (!check) return
    const todo = check.results.filter((r) => r.status === 'ok').map((r) => r.id)
    const size = action === 'runAction' ? 1 : 25 // AI: one model call per request, so Stop is quick
    let prm = params()
    const out: BulkOutcome[] = []
    stop.current = false
    setPhase('running'); setProgress({ done: 0, total: todo.length })
    for (let i = 0; i < todo.length; i += size) {
      if (stop.current) { out.push(...todo.slice(i).map((id) => notRun(check, id, 'stopped', 'Stopped before it ran'))); setStopped(true); break }
      const chunk = todo.slice(i, i + size)
      try {
        const r = await bapi.run({ ids: chunk, action, params: prm })
        out.push(...r.results)
        // A new release is created by the first batch; the others add to it.
        if (action === 'addToRelease' && r.release?.created && r.release.id) prm = { releaseId: r.release.id }
      } catch (e) {
        const err = e instanceof ApiError ? e : null
        out.push(...todo.slice(i).map((id) => notRun(check, id, err?.code ?? 'error', describeError(e).title)))
        setError(e); break
      }
      setProgress({ done: Math.min(todo.length, i + chunk.length), total: todo.length })
    }
    setOutcomes(out)
    if (action === 'addToRelease') setDoneRelease(typeof prm?.releaseId === 'string' ? prm.releaseId : null)
    setPhase('done')
    qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds] })
    invalidateDesk(qc, p.pid, p.ds)
    if (action === 'addToRelease') invalidateReleases(qc, p.pid, p.ds)
  }

  const takedown: Takedown | undefined = action === 'unpublish' ? 'unpublish' : action === 'trash' ? 'delete' : undefined // TES-973
  const running = phase === 'running' || phase === 'checking'
  const finish = () => { if (phase === 'done') onDone(); onClose() }
  const skippedBefore = check?.results.filter((r) => r.status !== 'ok') ?? []
  const okRun = outcomes.filter((r) => r.status === 'ok').length
  const skippedAll = [...skippedBefore, ...outcomes.filter((r) => r.status !== 'ok')]
  const notable = action === 'publish' ? (check?.results.filter((r) => r.status === 'ok' && r.correctionLog).length ?? 0) : 0
  const noted = outcomes.filter((r) => r.status === 'ok' && r.correction).length
  const releaseTitle = release === '__new' ? newTitle.trim() : active.find((r) => r.id === release)?.title ?? check?.release?.title
  const what = action === 'addToRelease' && releaseTitle ? ` “${releaseTitle}”` : action === 'setField' && field ? `: ${fieldTitle(field)}` : action === 'runAction' && ins ? `: ${ins.title}` : ''

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !running) finish() }}>
      <DialogContent className="flex max-h-[min(40rem,calc(100dvh-2rem))] flex-col gap-4 sm:max-w-lg" showCloseButton={!running} data-testid="bulk-dialog" data-phase={phase}
        onInteractOutside={(e) => { if (running) e.preventDefault() }} onEscapeKeyDown={(e) => { if (running) e.preventDefault() }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Icon className="size-4 text-muted-foreground" />{A.label}{what}</DialogTitle>
          <DialogDescription>{plural(ids.length, 'document')} selected.</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {phase === 'options' && action === 'addToRelease' && (
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="bulk-release">Release</Label>
                <Select value={release} onValueChange={setRelease} disabled={releasesQ.isLoading}>
                  <SelectTrigger id="bulk-release" className="w-full" data-testid="bulk-release"><SelectValue placeholder={releasesQ.isLoading ? 'Loading releases…' : 'Pick a release'} /></SelectTrigger>
                  <SelectContent>
                    {active.map((r) => <SelectItem key={r.id} value={r.id}>{r.title}</SelectItem>)}
                    {active.length > 0 && <SelectSeparator />}
                    <SelectItem value="__new">New release…</SelectItem>
                  </SelectContent>
                </Select>
                {releasesQ.error && <ErrorState size="compact" title="Could not load the releases" error={releasesQ.error} onRetry={() => releasesQ.refetch()} />}
                {!releasesQ.isLoading && !releasesQ.error && !active.length && <p className="text-xs text-muted-foreground">No active releases yet. Create one here.</p>}
              </div>
              {release === '__new' && (
                <div className="grid gap-1.5">
                  <Label htmlFor="bulk-release-title">Title of the new release</Label>
                  <Input id="bulk-release-title" autoFocus value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="e.g. Spring campaign" data-testid="bulk-release-title"
                    onKeyDown={(e) => { if (e.key === 'Enter' && ready) runCheck() }} />
                  <p className="text-xs text-muted-foreground">It is created when the documents are added.</p>
                </div>
              )}
            </div>
          )}
          {phase === 'options' && action === 'setField' && (
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="bulk-field">Field</Label>
                <Select value={fieldName} onValueChange={(v) => { const f = fields.find((x) => x.name === v); setFieldName(v); setValue(undefined); setClear(false); setReplacement(NO_REPLACEMENT); setHow(f?.type === 'byline' ? 'replace' : 'set') }}>
                  <SelectTrigger id="bulk-field" className="w-full" data-testid="bulk-field"><SelectValue placeholder="Pick a field" /></SelectTrigger>
                  <SelectContent>{fields.map((f) => <SelectItem key={f.name} value={f.name}>{fieldTitle(f)}</SelectItem>)}</SelectContent>
                </Select>
                {types.length > 1 && <p className="text-xs text-muted-foreground">Fields every selected type has.</p>}
              </div>
              {canReplaceIn(field) && (
                <ToggleGroup type="single" size="sm" variant="outline" value={how} onValueChange={(v) => v && setHow(v as 'set' | 'replace')} aria-label="What to do" data-testid="bulk-how">
                  <ToggleGroupItem value="set" className="px-3 text-xs">Set a value</ToggleGroupItem>
                  <ToggleGroupItem value="replace" className="px-3 text-xs">{field!.type === 'reference' ? 'Replace one with another' : 'Replace a person'}</ToggleGroupItem>
                </ToggleGroup>
              )}
              {replacing && <><ReplacePerson key={field!.name} field={field!} ids={ids} value={replacement} onChange={setReplacement} />
                <p className="text-xs text-muted-foreground">Everybody else in the field stays. Changes the drafts. Publish them afterwards to put the change live.</p></>}
              {field && !replacing && (
                <div className="grid gap-1.5">
                  <Label>New value{field.localized ? ` (${p.defaultLocale})` : ''}</Label>
                  {!clear && <div data-testid="bulk-value"><PropertyInput key={field.name} field={{ ...field, localized: false }} value={value} onChange={setValue} doc={{ _id: 'bulk', _type: types[0].name }} /></div>}
                  <label className="flex items-center gap-2 text-sm"><Switch checked={clear} onCheckedChange={setClear} data-testid="bulk-clear" />Clear the field instead</label>
                  <p className="text-xs text-muted-foreground">Changes the drafts. Publish them afterwards to put the change live.</p>
                </div>
              )}
            </div>
          )}
          {phase === 'options' && action === 'runAction' && (
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="bulk-action">Action</Label>
                <Select value={insId} onValueChange={setInsId} disabled={insQ.isLoading}>
                  <SelectTrigger id="bulk-action" className="w-full" data-testid="bulk-action"><SelectValue placeholder={insQ.isLoading ? 'Loading actions…' : 'Pick an action'} /></SelectTrigger>
                  <SelectContent>{(insQ.data?.actions ?? []).map((i) => <SelectItem key={i.id} value={i.id}>{i.title}{i.path ? ` · ${i.path}` : ''}</SelectItem>)}</SelectContent>
                </Select>
                {insQ.error && <ErrorState size="compact" title="Could not load the actions" error={insQ.error} onRetry={() => insQ.refetch()} />}
                {insQ.data && !insQ.data.actions.length && <p className="text-xs text-muted-foreground">This type has no saved AI actions yet. Save one from a document's ✨ menu (Save an action…).</p>}
              </div>
              {ins?.needsInput && (
                <div className="grid gap-1.5">
                  <Label htmlFor="bulk-input">Input</Label>
                  <Textarea id="bulk-input" value={input} onChange={(e) => setInput(e.target.value)} rows={3} maxLength={2000} placeholder="The text this action asks for" />
                </div>
              )}
              <p className="text-xs text-muted-foreground">Runs one document at a time and spends the project's AI budget. The changes go to the drafts.</p>
            </div>
          )}

          {phase === 'checking' && <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status" data-testid="bulk-checking"><Loader2 className="size-4 animate-spin" />Checking {plural(ids.length, 'document')}…</p>}

          {phase === 'review' && check && (
            <div className="grid grid-cols-1 gap-3" data-testid="bulk-review">
              {check.ok > 0
                ? <p className="text-sm"><strong className="tabular-nums" data-testid="bulk-ok-count">{plural(check.ok, 'document')}</strong> {A.will}.</p>
                : <Alert><AlertTitle>Nothing to do</AlertTitle><AlertDescription>None of the selected documents can be changed this way. The reasons are below.</AlertDescription></Alert>}
              {notable > 0 && <OptionalNote value={note} onChange={setNote} idPrefix="bulk-note"
                hint={<><span data-testid="bulk-note-count">{plural(notable, 'document')}</span> {notable === 1 ? 'is' : 'are'} already published and {notable === 1 ? 'keeps' : 'keep'} corrections and updates: {notable === 1 ? 'it gets' : 'each gets'} the note, dated at the publish. {check.ok - notable > 0 ? 'The others (first publishes, types without the log) get none.' : ''}</>} />}
              {check.skipped > 0 && <Skipped takedown={takedown} items={skippedBefore} hrefFor={hrefFor} title={`${plural(check.skipped, 'document')} skipped`} />}
            </div>
          )}

          {phase === 'running' && (
            <div className="grid gap-2 py-2" role="status" data-testid="bulk-running">
              <Progress value={progress.total ? (progress.done / progress.total) * 100 : 0} aria-label="Progress" />
              <p className="text-sm text-muted-foreground tabular-nums">{progress.done.toLocaleString()} of {progress.total.toLocaleString()} done…</p>
            </div>
          )}

          {phase === 'done' && (
            <div className="grid gap-3" data-testid="bulk-done">
              <p className="flex items-center gap-2 text-sm"><CircleCheck className="size-4 text-emerald-600 dark:text-emerald-400" /><span><strong data-testid="bulk-done-count">{A.done(plural(okRun, 'document'))}</strong>{noted ? `, ${noted.toLocaleString()} with a note for readers` : ''}{skippedAll.length ? `, ${skippedAll.length.toLocaleString()} skipped` : ''}.</span></p>
              {doneRelease && okRun > 0 && <p className="text-sm"><Link to={p.to('releases', doneRelease)} className="underline underline-offset-2" data-testid="bulk-open-release">Open the release</Link></p>}
              {stopped && <Alert><AlertTitle>Stopped</AlertTitle><AlertDescription>The documents that were not run yet are listed below.</AlertDescription></Alert>}
              {error ? <ActionError error={error}><p className="text-muted-foreground">The rest was not run.</p></ActionError> : null}
              {skippedAll.length > 0 && <Skipped takedown={takedown} items={skippedAll} hrefFor={hrefFor} title="Skipped" />}
            </div>
          )}

          {phase === 'error' && (
            <ActionError error={error} data-testid="bulk-error"><p className="text-muted-foreground">Nothing was changed.</p></ActionError>
          )}
        </div>

        <DialogFooter>
          {phase === 'options' && <><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={runCheck} disabled={!ready} data-testid="bulk-check">Check {plural(ids.length, 'document')}</Button></>}
          {phase === 'checking' && <Button variant="outline" disabled>Checking…</Button>}
          {phase === 'review' && check && <>
            {A.options && <Button variant="ghost" onClick={() => setPhase('options')} className="sm:mr-auto">Back</Button>}
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button variant={REGISTRY[A.id].destructive ? 'destructive' : 'default'} disabled={!check.ok} onClick={run} data-testid="bulk-run">{A.cta} {plural(check.ok, 'document')}</Button>
          </>}
          {phase === 'running' && <Button variant="outline" onClick={() => { stop.current = true }} data-testid="bulk-stop-run">Stop</Button>}
          {phase === 'done' && <Button onClick={finish} data-testid="bulk-close">Done</Button>}
          {phase === 'error' && <><Button variant="outline" onClick={onClose}>Close</Button><Button onClick={() => (A.options ? setPhase('options') : runCheck())}>{A.options ? 'Back' : 'Try again'}</Button></>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** A document the run did not reach, in the dry run's words (its title and type). */
function notRun(check: BulkResult, id: string, code: string, message: string): BulkOutcome {
  const was = check.results.find((r) => r.id === id)
  return { id, type: was?.type ?? null, title: was?.title ?? '', status: 'skipped', code, message }
}

/** Skipped documents grouped by reason; each links to its document. */
/** TES-584: what an approval rule holds can be sent for its review from here, all at once. */
function RequestReviews({ ids, takedown }: { ids: string[]; takedown?: Takedown }) {
  const p = useProject()
  const qc = useQueryClient()
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle')
  const send = async () => {
    setState('busy')
    try { for (let i = 0; i < ids.length; i += 50) await requestReviews(p.pid, p.ds, ids.slice(i, i + 50), { action: takedown }); setState('done') } catch (e) { toastError(e); setState('idle') } finally { refreshInbox(qc, p.pid) }
  }
  return (
    <div className="flex items-center justify-between gap-3 border-b px-3 py-1.5">
      <p className="text-xs text-muted-foreground">{state === 'done' ? 'Requested. The approvers find them in their Inbox.' : takedown ? `They stay published until somebody else approves ${takedown === 'delete' ? 'deleting' : 'unpublishing'} them.` : 'They are published after somebody else approved them.'}</p>
      {state !== 'done' && <Button size="sm" variant="outline" className="h-7" disabled={state === 'busy'} onClick={() => void send()} data-testid="bulk-request-reviews">{state === 'busy' && <Loader2 className="animate-spin" />}{ids.length === 1 ? 'Request the review' : `Request ${ids.length} reviews`}</Button>}
    </div>
  )
}

/** The fields this person may set in every selected type (TES-583: less what their limit leaves out). */
const settable = (p: { canWriteField: (name: string) => boolean }, types: TypeDef[]) => commonSettable(types).filter((f) => p.canWriteField(f.name))

function Skipped({ items, hrefFor, title, takedown }: { /** what the action does to published documents */ takedown?: Takedown; items: BulkOutcome[]; hrefFor: (id: string) => string; title: ReactNode }) {
  const groups = useMemo(() => {
    const m = new Map<string, BulkOutcome[]>()
    for (const x of items) { const k = x.code ?? 'skipped'; m.set(k, [...(m.get(k) ?? []), x]) }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length)
  }, [items])
  return (
    <section className="grid grid-cols-1 gap-2" aria-label="Skipped documents" data-testid="bulk-skipped">
      <h3 className="text-sm font-medium">{title}</h3>
      {groups.map(([code, list]) => (
        <div key={code} className="rounded-md border" data-testid="bulk-skip-group" data-code={code}>
          <p className="border-b bg-muted/40 px-3 py-1.5 text-xs font-medium">{reasonLabel(code)} <span className="text-muted-foreground tabular-nums">({list.length})</span></p>
          {code === 'review_required' && <RequestReviews ids={list.map((x) => x.id)} takedown={takedown} />}
          <ul className="max-h-48 divide-y overflow-y-auto">
            {list.slice(0, 100).map((x) => (
              <li key={x.id} className="px-3 py-1.5 text-sm">
                {x.type ? <Link to={hrefFor(x.id)} className="font-medium underline-offset-2 hover:underline" data-testid="bulk-skip-link">{x.title || <span className="italic text-muted-foreground">Untitled</span>}</Link>
                  : <span className="font-mono text-xs">{x.id}</span>}
                {x.message && code !== 'review_required' && <span className="line-clamp-3 text-xs text-muted-foreground [overflow-wrap:anywhere]" title={x.message}>{x.message}</span>}
              </li>
            ))}
            {list.length > 100 && <li className="px-3 py-1.5 text-xs text-muted-foreground">and {(list.length - 100).toLocaleString()} more</li>}
          </ul>
        </div>
      ))}
    </section>
  )
}

/**
 * The selection of a list: on or off (`selecting`), the picked ids, a toggle that selects the range from the last row
 * clicked when Shift is held, and select all (the rows loaded). `ids` are the rows in list order.
 */
const NONE_PICKED: Set<string> = new Set()
export function useBulkSelection(ids: string[]) {
  // TES-883: kept while a document of the list opens and closes.
  const [selecting, setSelecting] = useListState('selecting', false)
  const [picked, setPicked] = useListState<Set<string>>('picked', NONE_PICKED)
  const anchor = useRef<string | null>(null)
  const toggle = (id: string, range = false) => setPicked((cur) => {
    const next = new Set(cur)
    const want = !next.has(id)
    const a = anchor.current ? ids.indexOf(anchor.current) : -1
    const b = ids.indexOf(id)
    const [lo, hi] = range && a >= 0 && b >= 0 ? [Math.min(a, b), Math.max(a, b)] : [b, b]
    if (b < 0) { if (want) next.add(id); else next.delete(id) }
    else for (let i = lo; i <= hi; i++) { if (want) next.add(ids[i]); else next.delete(ids[i]) }
    anchor.current = id
    return next
  })
  const selectAll = () => setPicked(new Set(ids))
  const stop = () => { setSelecting(false); setPicked(new Set()); anchor.current = null }
  const start = () => setSelecting(true)
  /** Picked ids in list order (rows loaded later keep their place at the end). */
  const ordered = [...ids.filter((id) => picked.has(id)), ...[...picked].filter((id) => !ids.includes(id))]
  return { selecting, start, stop, picked, setPicked, toggle, selectAll, ordered }
}
export type BulkSelection = ReturnType<typeof useBulkSelection>
