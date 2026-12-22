// TES-837: AI on a media file's details. One registry of AI actions, core and plugin alike (the plugins'
// `assetAiActions`): each declares the fields it fills, the kinds, the permission and the module it needs. Two places
// use it, like the documents' editor: the details' ✨ menu ("Fill missing metadata" and every action) and a ✨ menu on
// each field an action fills. An action only proposes; the proposal is reviewed as a diff per field in the editor's AI
// review dialog (JobView), and accepted fields go into the form, which Save writes.
import { createContext, useContext, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { Crosshair, ImageIcon, Sparkles, Tag, Type, Wand2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { agentApi, useAgentStatus } from '@/lib/agent'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AI_OFF_TEXT, AI_TINT, JobView, type Job, type Produced } from '@/components/agent/AgentAssist'
import { pluginIcon, usePluginAssetAiActions } from '@/components/plugins/PluginsProvider'
import type { AssetAiProposal, AssetAiTarget, AssetAiValues, AssetMetadataField } from '@separecms/studio'
import type { ModuleName } from '@/lib/types'
import type { AssetKind } from './api'
import { FieldActionsProvider, hotspotText, useAssetMetadata, type AssetMetadataValue, type MetaForm } from './AssetMetadata'

/** One AI action of the registry: a core one (`core.<name>`) or a plugin's (`plugin:<plugin>.<name>`). */
export interface AssetAiEntry {
  id: string
  title: string
  icon: ComponentType<{ className?: string }>
  kinds?: AssetKind[]
  fills: AssetMetadataField[]
  /** The item's name in one field's ✨ menu, where an action that fills several fields fills only that one. */
  fieldTitle?: Partial<Record<AssetMetadataField, string>>
  permission: string
  module: string
  order: number
  plugin?: string
  run(target: AssetAiTarget): Promise<AssetAiProposal>
}

export const FIELD_LABEL: Record<AssetMetadataField, string> = { altText: 'Alt text', title: 'Title', description: 'Description', tags: 'Tags', creditLine: 'Credit', source: 'Source', license: 'Licence', hotspot: 'Focal point' }
/** The fields "Fill missing metadata" looks at (credit, source and licence are facts a model cannot know). */
export const FILLABLE: AssetMetadataField[] = ['altText', 'title', 'description', 'tags', 'hotspot']

/**
 * The core AI actions, from the project's AI on an image asset as dry runs: alt text (the agent action `altText`, one
 * call per language); title and description, tags, and the focal point (`describeImage` with their paths).
 */
function useCoreActions(): AssetAiEntry[] {
  const p = useProject()
  return useMemo(() => {
  const describe = async (t: AssetAiTarget, paths: AssetMetadataField[]): Promise<AssetAiProposal> => {
    const r = await agentApi(p.papi).run(t.dataset, { action: 'describeImage', assetId: t.asset._id, paths, locale: t.locales[0], dryRun: true })
    const { title, description, tags, hotspot } = r.suggestion ?? {}
    return { values: { title, description, tags, hotspot }, model: r.model ?? null }
  }
  return [{
    id: 'core.alt-text', title: 'Generate alt text', icon: ImageIcon, kinds: ['image'], fills: ['altText'], permission: 'ai:use', module: 'ai', order: 10,
    run: async (t: AssetAiTarget) => {
      const a = agentApi(p.papi)
      const altText: Record<string, string> = {}
      let model: string | null = null
      for (const locale of t.altTextLocales) {
        const r = await a.run(t.dataset, { action: 'altText', assetId: t.asset._id, locale, dryRun: true })
        if (r.suggestion?.altText) altText[locale] = r.suggestion.altText
        model = r.model ?? model
      }
      return { values: { altText }, model }
    },
  }, {
    id: 'core.title-description', title: 'Generate title and description', fieldTitle: { title: 'Generate title', description: 'Generate description' }, icon: Type, kinds: ['image'], fills: ['title', 'description'], permission: 'ai:use', module: 'ai', order: 20,
    run: (t: AssetAiTarget) => describe(t, t.fields.filter((f) => f === 'title' || f === 'description')),
  }, {
    id: 'core.tags', title: 'Suggest tags', icon: Tag, kinds: ['image'], fills: ['tags'], permission: 'ai:use', module: 'ai', order: 30,
    run: (t: AssetAiTarget) => describe(t, ['tags']),
  }, {
    id: 'core.focal-point', title: 'Find the focal point', icon: Crosshair, kinds: ['image'], fills: ['hotspot'], permission: 'ai:use', module: 'ai', order: 40,
    run: (t: AssetAiTarget) => describe(t, ['hotspot']),
  }]
  }, [p.papi])
}

/** Why there is no AI here, with where to turn it on; null when AI may run. */
interface AiOff { title: string; hint?: string }

/** The registry for one file: core and plugin actions that apply to its kind, while their module is on and the person may use them. */
export function useAssetAiActions(kind: AssetKind, canWrite: boolean): { actions: AssetAiEntry[]; off: AiOff | null; model: string | null } {
  const p = useProject()
  const aiModule = p.moduleOn('ai')
  const status = useAgentStatus(p.papi, p.pid)
  const core = useCoreActions()
  const plugin = usePluginAssetAiActions(kind)
  const s = status.data
  const canUseAi = !!s?.enabled
  const mediaBlocked = !!s?.mediaBlockedDatasets?.includes(p.ds)
  const off: AiOff | null = !canWrite ? null
    : !aiModule ? { title: 'AI is off in this project.', hint: p.can('admin') ? 'Turn on the AI module in Settings › Modules & plugins.' : 'A project admin turns it on in Settings › Modules & plugins.' }
    : status.isLoading ? null
    : !s ? { title: 'AI could not be checked.', hint: 'Reload the page to try again.' }
    : !s.enabled ? { title: s.reason === 'llm_not_configured' ? 'No AI model is set up.' : (AI_OFF_TEXT[s.reason ?? ''] ?? s.message ?? 'AI is not available to you here.'), hint: s.reason === 'llm_not_configured' ? 'An instance admin sets up a model in Server admin › AI.' : s.hint ?? undefined }
    : mediaBlocked ? { title: 'AI does not send files of this private dataset.', hint: 'A project admin allows it in Settings › AI › Advanced ("AI may send files of private datasets").' }
    : null
  const entries: AssetAiEntry[] = [
    ...core,
    ...plugin.map((x) => ({
      id: `plugin:${x.plugin}.${x.name}`, title: x.title, icon: pluginIcon(x.icon ?? 'Sparkles'), kinds: x.kinds, fills: x.fills.filter((f) => f in FIELD_LABEL),
      permission: x.permission ?? 'ai:use', module: x.module ?? 'ai', order: typeof x.order === 'number' ? x.order : 100, plugin: x.plugin, run: x.run,
    })),
  ]
  const actions = !canWrite || off ? [] : entries.filter((e) => {
    if (e.kinds?.length && !e.kinds.includes(kind)) return false
    if (!p.moduleOn(e.module as ModuleName)) return false
    return e.permission === 'ai:use' ? canUseAi : p.can(e.permission)
  }).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
  return { actions, off, model: s?.model ?? null }
}

// ------------------------------------------------------------------------------------------------ values and diffs

export const valuesOf = (f: MetaForm, def: string): AssetAiValues => ({
  altText: { ...f.altTextI18n, [def]: f.altText }, title: f.title, description: f.description, tags: f.tags,
  creditLine: f.creditLine, source: { name: f.sourceName, url: f.sourceUrl }, license: f.license, hotspot: f.hotspot,
})
const emptyField = (m: AssetMetadataValue, field: AssetMetadataField, locale?: string) => {
  const f = m.form
  switch (field) {
    case 'altText': return !(locale === m.defaultLocale.id ? f.altText : f.altTextI18n[locale ?? '']) // a language without its own text
    case 'tags': return f.tags.length === 0
    case 'hotspot': return !f.hotspot
    case 'source': return !f.sourceName && !f.sourceUrl
    default: return !f[field]
  }
}
const fieldApplies = (m: AssetMetadataValue, field: AssetMetadataField) => (field === 'altText' ? m.visual : field === 'hotspot' ? m.focal : true)

/** Each field from the first action (by order) that fills it, so every action runs once with its fields. */
export function planActions(actions: AssetAiEntry[], fields: AssetMetadataField[]): Map<AssetAiEntry, AssetMetadataField[]> {
  const plan = new Map<AssetAiEntry, AssetMetadataField[]>()
  for (const field of fields) {
    const a = actions.find((x) => x.fills.includes(field))
    if (a) plan.set(a, [...(plan.get(a) ?? []), field])
  }
  return plan
}

/** A proposal as reviewable changes (a path each) and the form values of each path. */
function changesOf(m: AssetMetadataValue, proposal: AssetAiValues, fields: AssetMetadataField[], locales: string[]) {
  const def = m.defaultLocale.id
  const names = new Map([m.defaultLocale, ...m.otherLocales].map((l) => [l.id, l.title]))
  const multi = m.otherLocales.length > 0
  const changes: { path: string; label: string; before: unknown; after: unknown; value: Partial<MetaForm> }[] = []
  const f = m.form
  const add = (path: string, label: string, before: unknown, after: unknown, value: Partial<MetaForm>) => { if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ path, label, before, after, value }) }
  for (const field of fields) {
    if (field === 'altText') {
      for (const l of locales) {
        const text = proposal.altText?.[l]
        if (typeof text !== 'string' || !text.trim()) continue
        const label = multi ? `Alt text · ${names.get(l) ?? l}` : 'Alt text'
        if (l === def) add(`altText.${l}`, label, f.altText, text, { altText: text })
        else add(`altText.${l}`, label, f.altTextI18n[l] ?? '', text, { altTextI18n: { [l]: text } })
      }
    } else if (field === 'tags' && Array.isArray(proposal.tags)) {
      const merged = [...f.tags]
      for (const t of proposal.tags) if (typeof t === 'string' && t.trim() && !merged.some((x) => x.toLowerCase() === t.toLowerCase())) merged.push(t.trim())
      add('tags', 'Tags', f.tags.join(', '), merged.join(', '), { tags: merged })
    } else if (field === 'hotspot' && proposal.hotspot) {
      add('hotspot', 'Focal point', hotspotText(f.hotspot), hotspotText(proposal.hotspot), { hotspot: proposal.hotspot })
    } else if (field === 'source' && proposal.source) {
      add('source', 'Source', [f.sourceName, f.sourceUrl].filter(Boolean).join(' · '), [proposal.source.name, proposal.source.url].filter(Boolean).join(' · '), { sourceName: proposal.source.name ?? f.sourceName, sourceUrl: proposal.source.url ?? f.sourceUrl })
    } else if ((field === 'title' || field === 'description' || field === 'creditLine' || field === 'license') && typeof proposal[field] === 'string') {
      add(field, FIELD_LABEL[field], f[field], proposal[field], { [field]: proposal[field] })
    }
  }
  return changes
}

// ------------------------------------------------------------------------------------------------ the provider

interface Run { title: string; actions: AssetAiEntry[]; fields: AssetMetadataField[]; locales?: string[]; missingOnly?: boolean }
interface AiValue {
  actions: AssetAiEntry[]
  off: AiOff | null
  /** The person may change the file here (there is AI to show at all). */
  enabled: boolean
  run(r: Run): void
  fillMissing(): void
  /** The empty fields "Fill missing metadata" would fill, and the empty ones no action fills. */
  missing(): { fillable: AssetMetadataField[]; unfilled: AssetMetadataField[] }
}
const Ctx = createContext<AiValue | null>(null)

/** Inside AssetMetadataProvider: the AI actions of the file, its review dialog and the fields' ✨ menus. */
export function AssetAiProvider({ kind, canWrite, children }: { kind: AssetKind; canWrite: boolean; children: ReactNode }) {
  const p = useProject()
  const m = useAssetMetadata()!
  const { actions, off, model } = useAssetAiActions(kind, canWrite)
  const [job, setJob] = useState<Job | null>(null)
  const allLocales = [m.defaultLocale.id, ...m.otherLocales.map((l) => l.id)]

  const missing = () => {
    const empty = FILLABLE.filter((f) => fieldApplies(m, f) && (f === 'altText' ? allLocales.some((l) => emptyField(m, 'altText', l)) : emptyField(m, f)))
    const filled = new Set(actions.flatMap((a) => a.fills))
    return { fillable: empty.filter((f) => filled.has(f)), unfilled: empty.filter((f) => !filled.has(f)) }
  }

  const produce = (r: Run) => async (): Promise<Produced> => {
    const locales = r.locales ?? (r.missingOnly ? allLocales.filter((l) => emptyField(m, 'altText', l)) : allLocales)
    const plan = planActions(r.actions, r.fields)
    const target = (fields: AssetMetadataField[]): AssetAiTarget => ({
      projectId: p.pid, dataset: p.ds, asset: { ...m.asset, kind }, kind, locales: allLocales, altTextLocales: locales, fields,
      values: valuesOf(m.form, m.defaultLocale.id), missingOnly: !!r.missingOnly,
    })
    const results = await Promise.allSettled([...plan].map(async ([a, fields]) => ({ a, fields, proposal: await a.run(target(fields)) })))
    const failed = results.flatMap((x, i) => (x.status === 'rejected' ? [{ a: [...plan.keys()][i], error: x.reason }] : []))
    const ok = results.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))
    if (!ok.length && failed.length) throw failed[0].error
    const changes = ok.flatMap(({ fields, proposal }) => changesOf(m, proposal.values ?? {}, fields, locales))
    const unfilled = r.missingOnly ? missing().unfilled : []
    const note = [
      ...ok.map((x) => x.proposal.note).filter(Boolean),
      ...failed.map((x) => `${x.a.title} failed: ${(x.error as { message?: string })?.message ?? 'error'}`),
      unfilled.length ? `No AI action fills ${unfilled.map((f) => FIELD_LABEL[f]).join(', ')}` : '',
    ].filter(Boolean).join(' · ')
    const models = [...new Set(ok.map((x) => x.proposal.model).filter(Boolean))].join(', ')
    const plugins = [...new Set([...plan.keys()].map((a) => a.plugin).filter(Boolean))]
    return {
      view: { changes: changes.map(({ path, label, before, after }) => ({ path, label, before, after })), validationErrors: 0, model: models || null, note: [note, plugins.length ? `plugin ${plugins.join(', ')}` : ''].filter(Boolean).join(' · ') || undefined, canAccept: changes.length > 0, canChoose: changes.length > 1 },
      accept: async (paths) => {
        const keep = changes.filter((c) => !paths || paths.includes(c.path))
        const values: Partial<MetaForm> = {}
        for (const c of keep) Object.assign(values, c.value, c.value.altTextI18n ? { altTextI18n: { ...values.altTextI18n, ...c.value.altTextI18n } } : {})
        m.apply(values)
        toast.success(`${keep.length} field${keep.length === 1 ? '' : 's'} filled in`, { description: 'Review them in the form, then save.' })
      },
    }
  }
  const start = async (j: Job) => {
    setJob({ ...j, phase: 'loading', error: undefined, result: undefined })
    try { setJob({ ...j, phase: 'ready', result: await j.produce() }) } catch (error) { setJob({ ...j, phase: 'error', error }) }
  }
  const run = (r: Run) => void start({ title: r.title, phase: 'loading', produce: produce(r), review: 'Review the suggestion. Accepted fields go into the form; Save writes them to the file.' })
  const fillMissing = () => {
    const { fillable } = missing()
    run({ title: 'Fill missing metadata', actions, fields: fillable, missingOnly: true })
  }
  const accept = async (paths?: string[]) => {
    if (!job?.result?.accept) return
    setJob({ ...job, phase: 'applying' })
    try { await job.result.accept(paths); setJob(null) } catch (error) { setJob({ ...job, phase: 'error', error }) }
  }
  const value: AiValue = { actions, off, enabled: canWrite, run, fillMissing, missing }
  return (
    <Ctx.Provider value={value}>
      <FieldActionsProvider value={(field, locale) => <AiFieldButton field={field} locale={locale} />}>{children}</FieldActionsProvider>
      <Dialog open={!!job} onOpenChange={(o) => { if (!o && job?.phase !== 'applying') setJob(null) }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto shadow-2xl sm:max-w-2xl" data-testid="asset-ai-review"
          onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.focus?.() }}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && job?.phase === 'ready' && job.result?.view.canAccept) { e.preventDefault(); (e.currentTarget.querySelector('[data-testid="ai-assist-accept"]') as HTMLButtonElement | null)?.click() } }}>
          {job && <JobView job={job} model={model} onInstruction={() => {}} onRetry={() => void start(job)} onAccept={accept} onClose={() => setJob(null)} />}
        </DialogContent>
      </Dialog>
    </Ctx.Provider>
  )
}

/** The details' AI menu: "Fill missing metadata", then every action; or why there is no AI here. */
export function AssetAiMenu() {
  const ai = useContext(Ctx)
  const m = useAssetMetadata()
  if (!ai?.enabled || !m) return null
  const { fillable, unfilled } = ai.missing()
  return (
    <DropdownMenu>
      <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className={cn(AI_TINT, 'h-7 gap-1 px-2')} aria-label="AI assist for this file" data-testid="asset-ai-menu"><Sparkles />AI</Button>
      </DropdownMenuTrigger></TooltipTrigger><TooltipContent>AI assist</TooltipContent></Tooltip>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          <span className="text-xs font-medium">AI assist</span>
          <span className="text-xs font-normal text-muted-foreground">Results come back for review; nothing is saved until you save</span>
        </DropdownMenuLabel>
        {ai.off ? (
          <DropdownMenuLabel className="space-y-1 text-xs font-normal" data-testid="asset-ai-off">
            <span className="block text-foreground">{ai.off.title}</span>
            {ai.off.hint && <span className="block text-muted-foreground">{ai.off.hint}</span>}
          </DropdownMenuLabel>
        ) : ai.actions.length === 0 ? (
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground" data-testid="asset-ai-none">No AI action works on this kind of file yet.</DropdownMenuLabel>
        ) : (
          <>
            <DropdownMenuItem disabled={!fillable.length || m.saving} onSelect={ai.fillMissing} data-testid="asset-ai-fill-missing" className="items-start">
              <Wand2 className="mt-0.5" />
              <span className="flex flex-col">
                <span>Fill missing metadata</span>
                <span className="text-xs text-muted-foreground">{fillable.length ? fillable.map((f) => FIELD_LABEL[f]).join(', ') : unfilled.length ? 'Nothing an AI action can fill is empty' : 'Nothing is empty'}</span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {ai.actions.map((a) => {
              const Icon = a.icon
              const fields = a.fills.filter((f) => fieldApplies(m, f))
              return (
                <DropdownMenuItem key={a.id} disabled={m.saving || !fields.length} onSelect={() => ai.run({ title: a.title, actions: [a], fields })} data-testid={`asset-ai-action-${a.id}`}>
                  <Icon /><span className="truncate">{a.title}</span>{a.plugin && <span className="ml-auto pl-2 text-xs text-muted-foreground">{a.plugin}</span>}
                </DropdownMenuItem>
              )
            })}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A field's ✨ menu: the actions that fill it (alt text: for one language). */
function AiFieldButton({ field, locale }: { field: AssetMetadataField; locale?: string }) {
  const ai = useContext(Ctx)
  const m = useAssetMetadata()
  if (!ai?.enabled || !m) return null
  const actions = ai.actions.filter((a) => a.fills.includes(field))
  if (!actions.length) return null
  const lang = field === 'altText' && m.otherLocales.length ? ` · ${locale?.toUpperCase()}` : ''
  const label = `${FIELD_LABEL[field]}${lang}`
  return (
    <DropdownMenu>
      <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`AI assist for ${label}`} data-testid="asset-field-ai" data-field={field} data-locale={locale}
          className={cn(AI_TINT, 'opacity-75 hover:bg-accent hover:opacity-100 focus-visible:opacity-100 data-[state=open]:bg-accent data-[state=open]:opacity-100')}><Sparkles /></Button>
      </DropdownMenuTrigger></TooltipTrigger><TooltipContent>AI assist for {label}</TooltipContent></Tooltip>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel className="text-xs text-muted-foreground">AI assist · {label}</DropdownMenuLabel>
        {actions.map((a) => {
          const Icon = a.icon
          // From one field's menu an action fills only that field, so it is named for it ("Generate title").
          const name = a.fieldTitle?.[field] ?? (a.fills.length > 1 ? `${a.title}: ${FIELD_LABEL[field]} only` : a.title)
          return (
            <DropdownMenuItem key={a.id} disabled={m.saving} onSelect={() => ai.run({ title: field === 'altText' && lang ? `${name} (${locale?.toUpperCase()})` : name, actions: [a], fields: [field], locales: field === 'altText' && locale ? [locale] : undefined })}>
              <Icon /><span className="truncate">{name}</span>{a.plugin && <span className="ml-auto pl-2 text-xs text-muted-foreground">{a.plugin}</span>}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
