// ✨ AI assist in the editor (TES-050): field and document menus that run agent actions as a dry run,
// show the proposed change as a diff, and apply exactly that proposal on accept. Output always lands in the draft.
// 0.20 (TES-328): plugins add items to the same menus (assistActions); their proposals use the same review dialog.
// TES-517 (C5), TES-551 (W-G2): the project's saved AI actions ("Actions", src/ai/saved-actions.ts) are part of the
// menus too, with "Save an action…" / "Manage actions…" (components/agent/AiActions.tsx). Fields and types with
// options.aiAssist.exclude get no ✨ button (Sanity's convention). TES-815: the review dialog shows the shared field diff
// (FieldChangeList, as the assistant's proposals) and, for a suggestion of several fields of this document, a checkbox
// each: Accept writes the ticked fields only.
import { createContext, useContext, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Check, FileText, Globe, ImageIcon, Languages, ListPlus, Loader2, Minimize2, PenLine, RefreshCw, Search, Sparkles, Wand2 } from 'lucide-react'
import { toast } from 'sonner'
import { useOptionalProject, useProject } from '@/lib/project'
import { describeError } from '@/lib/api'
import { agentApi, useAgentStatus, type AgentActionRequest, type AgentActionResult } from '@/lib/agent'
import { fieldTitle, isPortableText } from '@/lib/schema'
import type { FieldDef, SchemaDef, TypeDef } from '@/lib/types'
import { useForm } from '@/fields/context'
import { PluginBoundary } from '@/components/plugins/PluginBoundary'
import { PluginPanelMenuItems, usePanelGroups } from '@/components/plugins/EditorSlots'
import { pluginIcon, usePluginAssistActions, usePluginsContext } from '@/components/plugins/PluginsProvider'
import type { AssistAction, AssistChange, AssistItem, AssistTarget } from '@/components/plugins/types'
import { actionsApi, useActions, type AiAction } from '@/lib/ai-actions'
import { AiActionsDialog, actionIcon, targetKind } from './AiActions'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { FieldChangeList, useFieldSelection } from '@/components/app/FieldDiff'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActionError, CopyButton, EmptyState, Kbd, modKey } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { isFormType } from '@/lib/forms' // TES-826

type Req = Omit<AgentActionRequest, 'documentId' | 'dryRun'>
/** What the review dialog shows, from a core agent action or a plugin's proposal. */
export interface View { changes: AssistChange[]; suggestion?: { altText: string; assetId: string }; validationErrors: number; model?: string | null; tokens?: number; note?: string; canAccept: boolean
  /** TES-815: the person may keep some of the fields (a core or saved action's suggestion for one existing document). */
  canChoose?: boolean }
/** `accept(paths)`: the kept fields' paths, or none for the whole suggestion. */
export interface Produced { view: View; accept?: (paths?: string[]) => Promise<unknown>; discard?: () => void | Promise<void> }
export interface Job {
  title: string; plugin?: string
  /** TES-837: the review line under the title (default: the draft's). */
  review?: string
  ask?: { label?: string; placeholder?: string }
  phase: 'ask' | 'loading' | 'ready' | 'error' | 'applying'
  produce: (instruction?: string) => Promise<Produced>
  result?: Produced; error?: unknown; instruction?: string
}
interface AgentAssistValue {
  /** The core agent actions are available (an LLM on the server). */
  enabled: boolean
  /** The person may write this document (plugin items need it too). */
  canWrite: boolean
  id: string
  typeDef: TypeDef
  locale: string
  openPanel: (key: string) => void
  llm: { available: boolean; model: string | null }
  /** 0.37 (TES-374): why this person has no AI here (ai_disabled, ai_forbidden, ai_budget_exceeded), when the project has a model. */
  aiOff: string | null
  /** TES-549: AI may not send this dataset's files (a private dataset without settings.ai.privateMedia): no alt text from the image. */
  mediaBlocked: boolean
  run: (req: Req, title: string, opts?: { ask?: boolean }) => void
  /** Run a plugin assist item: save, produce the proposal, show the diff. */
  runItem: (item: AssistItem, plugin?: string) => void
  /** TES-517 (C5): the saved AI actions of this document type (every path), and running or managing them. */
  actions: AiAction[]
  runAction: (action: AiAction) => void
  manageActions: (path: string) => void
}
const Ctx = createContext<AgentAssistValue | null>(null)
export const useAgentAssist = () => useContext(Ctx)

/** Sanity's `options.aiAssist.exclude` on a field, an array member or a type. */
export const aiExcluded = (def: object | undefined | null) => {
  const a = (def as { options?: { aiAssist?: { exclude?: unknown } } } | null | undefined)?.options?.aiAssist
  return !!a && typeof a === 'object' && a.exclude === true
}

/** Is a field path (or one of the objects on the way) excluded? Walks named object types through the schema. */
export function aiExcludedPath(typeDef: TypeDef, schema: SchemaDef | undefined, path: string): boolean {
  let fields: FieldDef[] | undefined = typeDef.fields
  for (const seg of path.split('.')) {
    const f: FieldDef | undefined = fields?.find((x) => x.name === seg)
    if (!f) return false
    if (aiExcluded(f)) return true
    const named: TypeDef | undefined = schema?.types.find((t) => t.name === f.type)
    if (named && aiExcluded(named)) return true
    fields = f.fields ?? (named?.type === 'object' ? named.fields : undefined)
  }
  return false
}

const coreView = (r: AgentActionResult): View => ({
  changes: r.changes.map((c) => ({ ...c, created: r.documents.find((d) => d.id === c.documentId)?.created })),
  suggestion: typeof r.suggestion?.altText === 'string' ? { altText: r.suggestion.altText, assetId: r.suggestion.assetId } : undefined, validationErrors: r.validation.errors.length, model: r.model,
  tokens: r.usage.inputTokens ? r.usage.inputTokens + (r.usage.outputTokens ?? 0) : undefined, canAccept: !!r.proposalId,
  canChoose: !!r.proposalId && r.changes.length > 1 && r.changes.length <= 12 && r.documents.length === 1 && !r.documents[0].created,
})

const IMPROVE = 'Improve clarity, flow and grammar. Keep the meaning, the facts and roughly the same length.'
const SHORTEN = 'Make it about half as long. Keep the key information.'

/**
 * Wraps the editor form. `flush` saves pending edits first; `onApplied` reloads the document after an accepted
 * suggestion; `openPanel` opens a plugin document panel (`<plugin>.<panel>`).
 */
type ProviderProps = { id: string; typeDef: TypeDef; locale: string; readOnly: boolean; flush: () => Promise<boolean>; onApplied: () => void | Promise<void>; openPanel?: (key: string) => void; children: ReactNode }

/**
 * 0.54: while the AI module is off there is no ✨ at all (no field buttons, no document menu, no status request).
 * TES-826: nor on a form submission: it holds a visitor's personal data.
 */
export function AgentAssistProvider(props: ProviderProps) {
  const p = useProject()
  return p.moduleOn('ai') && !isFormType(props.typeDef) ? <AgentAssistProviderOn {...props} /> : <>{props.children}</>
}

function AgentAssistProviderOn({ id, typeDef, locale, readOnly, flush, onApplied, openPanel, children }: ProviderProps) {
  const p = useProject()
  const qc = useQueryClient()
  const status = useAgentStatus(p.papi, p.pid)
  const [job, setJob] = useState<Job | null>(null)
  const canWrite = !readOnly && p.can('content:write') && !typeDef.name.startsWith('separe.') && !aiExcluded(typeDef)
  // TES-551 (W-G2): with the actions agent off, no ✨ action or saved action is offered (each would answer 403).
  const actionsOff = !!status.data?.enabled && status.data.actionsAgent?.enabled === false
  const enabled = !!status.data?.enabled && canWrite && !actionsOff
  const aapi = agentApi(p.papi)
  const saved = useActions(p.pid, p.ds, typeDef.name, enabled)
  const [manage, setManage] = useState<{ path: string } | null>(null)

  const start = async (j: Job, instruction?: string) => {
    setJob({ ...j, instruction, phase: 'loading', error: undefined, result: undefined })
    try {
      if (!(await flush())) { setJob({ ...j, phase: 'error', error: new Error('Save your changes first (the draft could not be saved).') }); return }
      const result = await j.produce(instruction)
      setJob({ ...j, instruction, phase: 'ready', result })
    } catch (error) { setJob({ ...j, instruction, phase: 'error', error }) }
  }
  const run: AgentAssistValue['run'] = (req, title, opts) => {
    const j: Job = {
      title, phase: opts?.ask ? 'ask' : 'loading', ask: opts?.ask ? {} : undefined,
      produce: async (instruction) => {
        const r = await aapi.run(p.ds, { ...req, ...(instruction ? { instruction } : {}), documentId: id, dryRun: true })
        return { view: coreView(r), accept: r.proposalId ? (paths) => aapi.apply(p.ds, r.proposalId!, paths) : undefined, discard: r.proposalId ? () => aapi.discard(p.ds, r.proposalId!) : undefined }
      },
    }
    if (opts?.ask) setJob(j); else start(j)
  }
  const runItem: AgentAssistValue['runItem'] = (item, plugin) => {
    if (!item.run) return
    const j: Job = {
      title: item.title, plugin, phase: item.input ? 'ask' : 'loading', ask: item.input,
      produce: async (input) => {
        const r = await item.run!(input)
        const tokens = r.usage?.inputTokens ? r.usage.inputTokens + (r.usage.outputTokens ?? 0) : undefined
        return { view: { changes: r.changes ?? [], validationErrors: 0, model: r.model, tokens, note: r.note, canAccept: (r.changes ?? []).length > 0 }, accept: r.accept, discard: r.discard }
      },
    }
    if (item.input) setJob(j); else start(j)
  }
  const runAction: AgentAssistValue['runAction'] = (ins) => {
    const j: Job = {
      title: ins.title, phase: ins.needsInput ? 'ask' : 'loading',
      ask: ins.needsInput ? { label: `“${ins.title}” asks for input. It is sent with the prompt.`, placeholder: 'e.g. the angle, a keyword, facts to use' } : undefined,
      produce: async (input) => {
        const r = await actionsApi(p.pid, p.ds).run(ins.id, { documentId: id, locale, ...(input ? { input } : {}) })
        return { view: coreView({ ...r, action: 'generate' }), accept: r.proposalId ? (paths) => aapi.apply(p.ds, r.proposalId!, paths) : undefined, discard: r.proposalId ? () => aapi.discard(p.ds, r.proposalId!) : undefined }
      },
    }
    if (ins.needsInput) setJob(j); else start(j)
  }
  const close = () => { void job?.result?.discard?.(); setJob(null) }
  const accept = async (paths?: string[]) => {
    if (!job?.result?.accept) return
    setJob({ ...job, phase: 'applying' })
    try {
      await job.result.accept(paths)
      const all = job.result.view.changes.length
      const n = paths?.length ?? all
      toast.success('Suggestion applied to the draft', { description: `${n === all ? '' : `${n} of `}${all} field${all === 1 ? '' : 's'} changed` })
      setJob(null)
      qc.invalidateQueries({ queryKey: ['agent-reviews', p.pid, p.ds] })
      await onApplied()
    } catch (error) { setJob({ ...job, phase: 'error', error }) }
  }

  return (
    <Ctx.Provider value={{ enabled, canWrite, id, typeDef, locale, run, runItem, actions: saved.data?.actions ?? [], runAction, manageActions: (path) => setManage({ path }), openPanel: openPanel ?? (() => {}), llm: { available: !!status.data?.enabled, model: status.data?.model ?? null },
      aiOff: actionsOff ? 'actions_agent_disabled' : status.data && !status.data.enabled && status.data.available !== false && status.data.reason && status.data.reason !== 'llm_not_configured' ? status.data.reason : null,
      mediaBlocked: !!status.data?.mediaBlockedDatasets?.includes(p.ds) }}>
      {children}
      <Dialog open={!!job} onOpenChange={(o) => { if (!o) close() }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto shadow-2xl sm:max-w-2xl" overlayClassName="bg-black/5 backdrop-blur-none supports-backdrop-filter:backdrop-blur-none dark:bg-black/30"
          // TES-350: the dialog opens while the result loads, so the first tabbable element is Close; focus the dialog
          // itself instead (Tab still reaches Close, and the instruction box focuses itself).
          onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.focus?.() }}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && job?.phase === 'ready' && job.result?.view.canAccept) { e.preventDefault(); (e.currentTarget.querySelector('[data-testid="ai-assist-accept"]') as HTMLButtonElement | null)?.click() } }}>
          {job && <JobView job={job} model={status.data?.model} onInstruction={(instruction) => start(job, instruction)} onRetry={() => start(job, job.instruction)} onAccept={accept} onClose={close} />}
        </DialogContent>
      </Dialog>
      {enabled && <AiActionsDialog open={!!manage} onOpenChange={(o) => { if (!o) setManage(null) }} typeDef={typeDef} path={manage?.path ?? ''} onRun={runAction} />}
    </Ctx.Provider>
  )
}

/** The review dialog's body: ask, loading, error, and the proposal as a field diff (TES-837: the media file's AI actions use it too). */
export function JobView({ job, model, onInstruction, onRetry, onAccept, onClose }: { job: Job; model?: string | null; onInstruction: (s: string) => void; onRetry: () => void; onAccept: (paths?: string[]) => void; onClose: () => void }) {
  const p = useProject()
  const [text, setText] = useState(job.instruction ?? '')
  const r = job.result?.view
  // TES-815: the fields the person keeps (each new suggestion starts with all of them ticked).
  const sel = useFieldSelection(r?.canChoose ? r.changes.map((c) => c.path) : [], job.result)
  const choose = !!r?.canChoose && job.phase === 'ready'
  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><Sparkles className={cn('size-4', AI_TINT)} />{job.title}</DialogTitle>
        <DialogDescription>{job.phase === 'ask' ? (job.ask?.label ?? 'Describe what you want. The result is shown for review before anything changes.') : (job.review ?? 'Review the suggestion. Accepting writes it to the draft; nothing is published.')}</DialogDescription>
      </DialogHeader>
      {job.phase === 'ask' && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onInstruction(text.trim()) }}>
          <Textarea autoFocus aria-label={job.ask?.label ?? 'Instruction'} value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder={job.ask?.placeholder ?? 'e.g. Rewrite for a technical audience and mention the free trial'}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && text.trim()) { e.preventDefault(); onInstruction(text.trim()) } }} />
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button disabled={!text.trim()}><Wand2 />Generate <Kbd className="ml-1 border-primary-foreground/20 bg-transparent text-primary-foreground/80">{modKey}↵</Kbd></Button></DialogFooter>
        </form>
      )}
      {job.phase === 'loading' && (
        <div className="space-y-3 py-2" aria-live="polite">
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Writing{model ? ` with ${model}` : ''}…</div>
          {[0, 1].map((i) => <div key={i} className="h-16 animate-pulse rounded-lg bg-muted" />)}
        </div>
      )}
      {job.phase === 'error' && (
        <>
          <ActionError error={job.error} />
          <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button><Button onClick={onRetry}><RefreshCw />Try again</Button></DialogFooter>
        </>
      )}
      {(job.phase === 'ready' || job.phase === 'applying') && r && (
        <>
          {r.suggestion ? (
            <div className="space-y-2">
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm">{r.suggestion.altText}</div>
              <p className="text-xs text-muted-foreground">This image field has no alt sub-field, so nothing is written. Copy the text, or save it on the asset.</p>
            </div>
          ) : (
            <FieldChangeList size="md" max={50} idPrefix="ai-assist"
              changes={r.changes.map((c) => ({ key: r.canChoose ? c.path : `${c.documentId ?? ''}:${c.path}`, path: c.path, label: c.label, before: c.before, after: c.after,
                badge: c.created ? <Badge variant="secondary" className="h-5 text-[10px]">new document</Badge> : undefined }))}
              selection={r.canChoose ? { skipped: sel.skipped, toggle: sel.toggle, disabled: job.phase === 'applying' } : undefined} />
          )}
          {!r.suggestion && r.changes.length === 0 && <EmptyState variant="card" size="compact" title="No change was suggested.">Try again, or change the instruction.</EmptyState>}
          {r.validationErrors > 0 && <p className="text-xs text-amber-600 dark:text-amber-400">The draft still has {r.validationErrors} validation issue{r.validationErrors === 1 ? '' : 's'} in other fields.</p>}
          <p className="text-xs text-muted-foreground">{[r.note, r.model, r.tokens ? `${r.tokens} tokens` : ''].filter(Boolean).join(' · ')}{job.plugin ? ` · plugin ${job.plugin}` : ''}</p>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="ghost" onClick={onRetry} disabled={job.phase === 'applying'}><RefreshCw />Regenerate</Button>
            <div className="flex gap-2">
              <Button variant="outline" onClick={onClose} disabled={job.phase === 'applying'}>{r.suggestion ? 'Close' : 'Reject'}</Button>
              {r.suggestion ? (
                <>
                  <CopyButton text={r.suggestion!.altText} variant="outline" size="sm" className="h-9" toast="Alt text copied" />
                  <Button onClick={async () => {
                    try { await p.papi.mutate(p.ds, [{ patch: { id: r.suggestion!.assetId, set: { altText: r.suggestion!.altText } } }]); toast.success('Alt text saved on the asset'); onClose() } catch (e) { toast.error(describeError(e).title) }
                  }}><ImageIcon />Save to asset</Button>
                </>
              ) : (
                <Button onClick={() => onAccept(sel.partial)} disabled={job.phase === 'applying' || !r.canAccept || (choose && !sel.kept.length)} title={choose && !sel.kept.length ? 'Tick a field to accept, or reject the suggestion' : undefined} data-testid="ai-assist-accept">
                  {job.phase === 'applying' ? <Loader2 className="animate-spin" /> : <Check />}{choose && sel.partial ? `Accept ${sel.kept.length} of ${r.changes.length}` : choose ? 'Accept all' : 'Accept'} <Kbd className="ml-1 border-primary-foreground/20 bg-transparent text-primary-foreground/80">{modKey}↵</Kbd></Button>
              )}
            </div>
          </DialogFooter>
        </>
      )}
    </>
  )
}

/** TES-335: the AI accent in brand tokens (cobalt on light, sky on dark), not violet. */
export const AI_TINT = 'text-brand'

const TEXT_KINDS = new Set(['string', 'text', 'url', 'email', 'slug'])
function assistable(field: FieldDef, kind: string): 'text' | 'image' | 'value' | null {
  if (field.readOnly || field.hidden) return null
  // Without an alt sub-field the server returns a suggestion only (copy / save on the asset).
  if (kind === 'image') return 'image'
  if (TEXT_KINDS.has(kind) || (kind === 'array' && isPortableText(field))) return 'text'
  if (kind === 'array' && (field.of ?? []).every((m) => m.type === 'string' && !m.name)) return 'value'
  if (kind === 'object') return 'value'
  return null
}

/** TES-517 (C5), TES-551: the saved AI actions of a field or the document, and "Save an action…" / "Manage actions…". */
function SavedActions({ items, onRun, onManage, header }: { items: AiAction[]; onRun: (action: AiAction) => void; onManage: () => void; header: boolean }) {
  return (
    <>
      {header && <DropdownMenuSeparator />}
      {items.length > 0 && <DropdownMenuLabel className="text-xs text-muted-foreground">Actions</DropdownMenuLabel>}
      {items.map((ins) => {
        const Icon = actionIcon(ins.icon)
        return (
          <DropdownMenuItem key={ins.id} onSelect={() => onRun(ins)} data-testid="ai-action-item">
            <Icon /><span className="truncate">{ins.title}</span>{ins.visibility === 'private' && <span className="ml-auto pl-2 text-xs text-muted-foreground">only you</span>}
          </DropdownMenuItem>
        )
      })}
      <DropdownMenuItem onSelect={onManage} data-testid="ai-actions-manage"><ListPlus />{items.length ? 'Manage actions…' : 'Save an action…'}</DropdownMenuItem>
    </>
  )
}

/** The plugins' ✨ items for a target (one component per plugin, so its useItems hook keeps a stable order). */
function PluginAssistSection({ action, target, onRun, header = true }: { action: AssistAction & { plugin: string; pluginTitle: string }; target: AssistTarget; onRun: (item: AssistItem, plugin: string) => void; header?: boolean }) {
  const r = action.useItems(target)
  const label = r.label ?? action.pluginTitle
  const row = (it: AssistItem) => {
    const Icon = pluginIcon(it.icon ?? 'Sparkles')
    if (it.children?.length) return (
      <DropdownMenuSub key={it.key}>
        <DropdownMenuSubTrigger disabled={it.disabled}><Icon />{it.title}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="max-w-72">{it.children.map(row)}</DropdownMenuSubContent>
      </DropdownMenuSub>
    )
    return (
      <DropdownMenuItem key={it.key} disabled={it.disabled} onSelect={() => { if (it.onSelect) it.onSelect(); else onRun(it, action.plugin) }}>
        <Icon /><span className="truncate">{it.title}</span>{it.hint && <span className="ml-auto pl-2 text-xs text-muted-foreground">{it.hint}</span>}
      </DropdownMenuItem>
    )
  }
  return (
    <>
      {/* TES-335: no separator and label when this section is the menu's first (the menu heading already says it) */}
      {header && <DropdownMenuSeparator />}
      {header && <DropdownMenuLabel className="text-xs text-muted-foreground">{label}</DropdownMenuLabel>}
      {r.loading ? <DropdownMenuItem disabled><Loader2 className="animate-spin" />Loading…</DropdownMenuItem>
        : r.error ? <DropdownMenuItem disabled className="text-destructive"><AlertCircle />{describeError(r.error).title}</DropdownMenuItem>
        : r.items.map(row)}
    </>
  )
}

type BaseTarget = Omit<AssistTarget, 'openPanel' | 'llm' | 'options'>
/** The plugin actions that apply to a target, each with the target as that plugin sees it (its options, its panels). */
function usePluginAssist(base: BaseTarget | null) {
  const a = useAgentAssist()
  const { server } = usePluginsContext()
  const actions = usePluginAssistActions(a?.typeDef.name ?? '')
  if (!base || !a?.canWrite) return []
  return actions.map((x) => {
    const target: AssistTarget = { ...base, llm: a.llm, options: server.find((s) => s.name === x.plugin)?.options ?? {}, openPanel: (name) => a.openPanel(`${x.plugin}.${name}`) }
    let ok = false
    try { ok = x.appliesTo ? !!x.appliesTo(target) : true } catch { ok = false }
    return ok ? { action: x, target } : null
  }).filter((x): x is { action: typeof actions[number]; target: AssistTarget } => !!x)
}

/** Small ✨ button in a field's label row. `path` is the field path without locale; `locale` is set for localized fields. */
export function AgentFieldButton({ field, path, kind, locale }: { field: FieldDef; path: string; kind: string; locale?: string }) {
  const a = useAgentAssist()
  const p = useOptionalProject()
  const form = useForm()
  const off = !a || !p || /[[\]]/.test(path) || aiExcluded(field) || aiExcludedPath(a.typeDef, p.schema, path)
  const loc = locale ?? a?.locale ?? ''
  const target: BaseTarget | null = off || !a ? null : { kind: 'field', documentId: a.id, type: a.typeDef.name, typeDef: a.typeDef, document: form?.doc ?? {}, locale: loc, path, field, fieldKind: kind, localized: !!locale }
  const plugins = usePluginAssist(target)
  if (off || !a || !p || !target) return null
  const mode0 = a.enabled ? assistable(field, kind) : null
  const mode = mode0 === 'image' && a.mediaBlocked ? null : mode0 // TES-549: no image to the provider from a blocked dataset
  const instructable = a.enabled && !!targetKind(p.schema, field)
  const saved = instructable ? a.actions.filter((i) => i.path === path) : []
  // A field shows ✨ only when it has something to run: a built-in action, a saved action or a plugin's. "Save an action…"
  // alone (a date, a number) is not a reason; new actions start from the document's ✨ menu or Settings › AI.
  if (!mode && !saved.length && !plugins.length) return null
  const title = fieldTitle(field) // TES-335: "Excerpt", never the raw name "excerpt"
  const others = p.locales.filter((l) => l.id !== loc)
  return (
    <DropdownMenu>
      <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`AI assist for ${title}`} data-testid="field-ai-assist"
          className={cn(AI_TINT, 'opacity-75 hover:bg-accent hover:opacity-100 focus-visible:opacity-100 group-hover/field:opacity-100 data-[state=open]:bg-accent data-[state=open]:opacity-100')}>
          <Sparkles />
        </Button>
      </DropdownMenuTrigger></TooltipTrigger><TooltipContent>AI assist for {title}</TooltipContent></Tooltip>
      <DropdownMenuContent align="start" className="w-60 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel className="text-xs text-muted-foreground">AI assist · {title}{locale ? ` · ${locale.toUpperCase()}` : ''}</DropdownMenuLabel>
        {mode === 'image' && !a.mediaBlocked && (
          <DropdownMenuItem onSelect={() => a.run({ action: 'altText', path, locale: loc }, `Alt text for ${title}`)}><ImageIcon />Generate alt text</DropdownMenuItem>
        )}
        {mode && mode !== 'image' && (
          <>
            <DropdownMenuItem onSelect={() => a.run({ action: 'generate', paths: [path], locale: loc }, `Generate ${title}`)}><Wand2 />Generate</DropdownMenuItem>
            {mode === 'text' && <DropdownMenuItem onSelect={() => a.run({ action: 'transform', paths: [path], locale: loc, instruction: IMPROVE }, `Improve ${title}`)}><PenLine />Improve writing</DropdownMenuItem>}
            {mode === 'text' && <DropdownMenuItem onSelect={() => a.run({ action: 'transform', paths: [path], locale: loc, instruction: SHORTEN }, `Shorten ${title}`)}><Minimize2 />Shorten</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => a.run({ action: 'transform', paths: [path], locale: loc }, `Rewrite ${title}`, { ask: true })}><Sparkles />Custom instruction…</DropdownMenuItem>
            {locale && others.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger><Languages />Translate to…</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {others.map((l) => <DropdownMenuItem key={l.id} onSelect={() => a.run({ action: 'translate', paths: [path], from: loc, to: [l.id] }, `Translate ${title} to ${l.title}`)}>{l.title}<span className="ml-auto font-mono text-xs text-muted-foreground">{l.id}</span></DropdownMenuItem>)}
                    {others.length > 1 && <DropdownMenuItem onSelect={() => a.run({ action: 'translate', paths: [path], from: loc, to: others.map((l) => l.id) }, `Translate ${title} to all locales`)}><Globe />All locales</DropdownMenuItem>}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </>
            )}
          </>
        )}
        {instructable && <SavedActions items={saved} onRun={a.runAction} onManage={() => a.manageActions(path)} header={!!mode} />}
        {plugins.map(({ action, target: t }, i) => (
          <PluginBoundary key={`${action.plugin}.${action.name}`} plugin={action.plugin} where="the AI assist menu" compact>
            <PluginAssistSection action={action} target={t} onRun={a.runItem} header={!!mode || instructable || i > 0} />
          </PluginBoundary>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The editor header's AI menu (TES-335): the document's ✨ assist actions and saved AI actions, then the AI panels
 * plugins add (AI readiness), so the header has one AI button however many AI plugins are on.
 */
export function AgentDocMenu({ typeDef, openPanel = null, onTogglePanel }: { typeDef: TypeDef; openPanel?: string | null; onTogglePanel?: (key: string | null) => void }) {
  const a = useAgentAssist()
  const p = useProject()
  const form = useForm()
  const target: BaseTarget | null = a ? { kind: 'document', documentId: a.id, type: typeDef.name, typeDef, document: form?.doc ?? {}, locale: a.locale } : null
  const plugins = usePluginAssist(target)
  const panels = usePanelGroups(typeDef.name).ai.filter(() => !!onTogglePanel)
  const assist = !!a && !!target && (a.enabled || plugins.length > 0)
  // TES-551 (W-G2): with the actions agent off the menu stays, with one quiet line that says why.
  const actionsNote = !!a && a.aiOff === 'actions_agent_disabled' && a.canWrite
  if (!a || (!assist && !panels.length && !actionsNote)) return null
  const panelOpen = panels.some((x) => `${x.plugin}.${x.name}` === openPanel)
  const others = p.locales.filter((l) => l.id !== a.locale)
  const localized = typeDef.fields.some((f) => f.localized)
  const docI18n = (typeDef as TypeDef & { i18n?: string }).i18n === 'document'
  return (
    <DropdownMenu>
      <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="AI assist" data-testid="editor-ai-menu" className={cn(AI_TINT, (panelOpen) && 'bg-accent')}><Sparkles /></Button>
      </DropdownMenuTrigger></TooltipTrigger><TooltipContent>AI assist</TooltipContent></Tooltip>
      <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]">
        {assist && (
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="text-xs font-medium">AI assist</span>
            <span className="text-xs font-normal text-muted-foreground">Results go to the draft for review</span>
          </DropdownMenuLabel>
        )}
        {a.enabled && (
          <>
            <DropdownMenuItem onSelect={() => a.run({ action: 'generate', locale: a.locale }, 'Fill empty fields')}><Wand2 />Fill empty fields</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => a.run({ action: 'generate', locale: a.locale }, 'Fill empty fields', { ask: true })}><Sparkles />Fill with instruction…</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => a.run({ action: 'summarize', locale: a.locale }, 'Write a summary')}><FileText />Write summary</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => a.run({ action: 'seo', locale: a.locale }, 'SEO title & description')}><Search />SEO title & description</DropdownMenuItem>
            {(localized || docI18n) && others.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger><Languages />Translate document to…</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {others.map((l) => <DropdownMenuItem key={l.id} onSelect={() => a.run({ action: 'translate', from: a.locale, to: [l.id] }, `Translate to ${l.title}`)}>{l.title}<span className="ml-auto font-mono text-xs text-muted-foreground">{l.id}</span></DropdownMenuItem>)}
                    {others.length > 1 && <DropdownMenuItem onSelect={() => a.run({ action: 'translate', from: a.locale, to: others.map((l) => l.id) }, 'Translate to all locales')}><Globe />All locales</DropdownMenuItem>}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </>
            )}
          </>
        )}
        {a.enabled && <SavedActions items={a.actions.filter((i) => i.path === '')} onRun={a.runAction} onManage={() => a.manageActions('')} header />}
        {assist && plugins.map(({ action, target: t }, i) => (
          <PluginBoundary key={`${action.plugin}.${action.name}`} plugin={action.plugin} where="the AI assist menu" compact>
            <PluginAssistSection action={action} target={t} onRun={a.runItem} header={a.enabled || i > 0} />
          </PluginBoundary>
        ))}
        {/* 0.37 (TES-374): a quiet note where the AI actions would have been (the menu is here for its panels). */}
        {(actionsNote || (!assist && a.aiOff && a.canWrite)) && (
          <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground" data-testid="editor-ai-off">{AI_OFF_TEXT[a.aiOff ?? ""] ?? 'AI is not available to you here'}</DropdownMenuLabel>
        )}
        {panels.length > 0 && onTogglePanel && (
          <>
            {(assist || actionsNote || (a.aiOff && a.canWrite)) && <DropdownMenuSeparator />}
            <PluginPanelMenuItems panels={panels} open={openPanel} onToggle={onTogglePanel} label="AI panels" />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export const AI_OFF_TEXT: Record<string, string> = {
  ai_disabled: 'AI assist is off for this project.',
  ai_forbidden: 'Your role cannot use AI assist in this project.',
  ai_budget_exceeded: 'AI assist is paused: the project\'s AI budget is spent until the period resets.',
  actions_agent_disabled: 'AI actions are off for this project. A project admin turns them on in Settings › AI › Agents.',
}

/** 0.20: for plugin UI inside the editor (panels): run an assist item with the Studio's review dialog. */
export function useAssistRunner(): { run(item: AssistItem): void } | null {
  const a = useAgentAssist()
  if (!a?.canWrite) return null
  return { run: (item: AssistItem) => a.runItem(item) }
}
