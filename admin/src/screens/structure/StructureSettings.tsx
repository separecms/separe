// Settings › Structure (0.17; inspector 0.33): the Studio's content navigation, like Sanity's Structure Builder, defined in
// code (`structure: defineStructure(...)` in the site's separe.config.ts, deployed with `separe schema deploy`). This page
// explains and inspects what is deployed: where it comes from, an interactive preview of the desk with an inspector for
// the selected item, the JSON (tree, text, builder code) and checks (validation and coverage). While the schema is
// edited live, admins can edit the JSON here.
import { useEffect, useMemo, useState } from 'react'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, CircleAlert, Code2, Eye, Info, ListChecks, Loader2, RotateCcw, Save } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ErrorState } from '@/components/app/common'
import { CodeEditor } from '@/components/app/CodeEditor'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { structureKeys, useStructureProblems, useStructureState, type Structure, type StructureIssue, type StructureSaveResult, type StructureState } from '@/components/structure/api'
import { ApiError } from '@/lib/api'
import { StructureDocsLink, StructureProblems } from '@/components/structure/Problems'
import { StructurePreview, type PreviewSelection } from './Preview'
import { Code, Inspector, inspectTarget } from './Inspector'
import { JsonPanel, type JsonView } from './JsonPanel'
import { StructureChecks } from './Checks'
import { useInspectResolve } from './data'
import { deskPathFor, structureBuilderCode } from './model'

const EXAMPLE = `// separe.config.ts
import { defineConfig } from 'separe/schema'
import { defineStructure } from 'separe/structure'

export default defineConfig({
  projectId: '…',
  schema,
  structure: defineStructure((S) => S.list().title('Content').items([
    S.document().schemaType('siteSettings').title('Settings'),
    S.divider(),
    S.documentTypeListItem('post').title('Posts')
      .defaultOrdering([{ field: 'publishedAt', direction: 'desc' }]),
    S.listItem().title('Drafts to review').child(
      S.documentList().types(['post']).filter('!defined(publishedAt)'),
    ),
    ...S.documentTypeListItems({ exclude: ['siteSettings', 'post'] }),
  ])),
})`

const pretty = (st: StructureState) => JSON.stringify(st.custom ?? st.structure, null, 2)
const parseStructure = (text: string): Structure | null => {
  try {
    const v = JSON.parse(text)
    return Array.isArray(v) ? { items: v } : v && typeof v === 'object' && Array.isArray(v.items) ? v : null
  } catch { return null }
}

export function StructureSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const stateQ = useStructureState(p)
  const st = stateQ.data
  const editable = p.schemaOwner === 'live' && p.can('admin')
  const editableReset = p.can('admin')
  const [tab, setTab] = useState('preview')
  const [jsonView, setJsonView] = useState<JsonView>('tree')
  const [sel, setSel] = useState<PreviewSelection>({ path: [], leaf: null })
  const [jsonFocus, setJsonFocus] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [saveIssues, setSaveIssues] = useState<StructureIssue[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (st) setText(pretty(st)) }, [st?.version, st?.source])

  const parsed = useMemo(() => parseStructure(text), [text])
  const dirty = !!st && text !== pretty(st)
  useUnsavedChangesGuard(dirty) // TES-674
  // The tree being inspected: the edited JSON (live schemas) or the Structure in use.
  const inspected: Structure | null = dirty ? parsed : st?.structure ?? null
  const q = useInspectResolve(p, { path: sel.path, structure: dirty && parsed ? parsed : undefined, enabled: !!st && !!inspected })
  // TES-343: items that only point at missing types are skipped (like Content); other problems block the preview (422).
  const blocking: StructureIssue[] = q.error instanceof ApiError && Array.isArray(q.error.details) ? q.error.details as StructureIssue[] : []
  const issues = blocking.length ? blocking : q.data?.warnings ?? []
  const blocked = dirty && !parsed ? 'Fix the JSON to see the preview.'
    : blocking.length ? `Fix the ${blocking.length === 1 ? 'problem' : `${blocking.length} problems`} listed under Checks to see the preview.`
    : q.error && !q.data ? (q.error as Error).message : null
  const target = inspected ? inspectTarget(q.data, sel, inspected) : null
  const highlightPath = jsonFocus ?? target?.row?.source ?? null
  const builder = useMemo(() => (inspected ? structureBuilderCode(inspected) : ''), [inspected])

  const select = (next: PreviewSelection) => { setSel(next); setJsonFocus(null) }
  const showJson = (path: string) => { setJsonFocus(path); setJsonView('tree'); setTab('json') }
  const inspectFromJson = (path: string) => {
    if (!inspected) return
    const m = deskPathFor(inspected, path)
    if (!m) return
    select({ path: m.path, leaf: m.leaf ?? null })
    setTab('preview')
    if (m.note) toast(m.note)
  }

  const invalidate = () => { qc.invalidateQueries({ queryKey: structureKeys.all(p.pid) }); qc.invalidateQueries({ queryKey: ['schema', p.pid] }) }
  const save = async () => {
    if (!parsed) return
    setSaving(true); setSaveIssues([]); setError(null)
    try {
      const r = await p.papi.send<StructureSaveResult>('/structure', { method: 'PUT', body: { structure: parsed, ifVersion: st?.version } })
      invalidate()
      toast.success(r.saved ? `Structure saved · version ${r.version}` : 'No changes')
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.details)) setSaveIssues(e.details)
      else if (e instanceof ApiError) setError(`${e.message}${e.hint ? ` ${e.hint}` : ''}`)
      else toastError(e)
    } finally { setSaving(false) }
  }
  const reset = async () => {
    if (!(await confirmDialog({ title: 'Reset to the default Structure?', description: 'Content goes back to the list generated from the schema (singletons first, then every document type).', confirmLabel: 'Reset to default', destructive: true }))) return
    try { await p.papi.send<StructureSaveResult>('/structure', { method: 'DELETE' }); invalidate(); toast.success('Structure reset to the default') } catch (e) { toastError(e) }
  }
  // TES-343: a deployed Structure that points at missing document types can be reset by an admin (dry run first),
  // also while the code owns it; the next `separe schema deploy` sets it from code again.
  const problemsQ = useStructureProblems(p, p.can('admin'))
  const stored = problemsQ.data?.problems ?? []
  const [repairing, setRepairing] = useState(false)
  const repair = async () => {
    setRepairing(true)
    try {
      const dry = await p.papi.send<StructureSaveResult>('/structure?repair=true&dryRun=true', { method: 'DELETE' })
      const n = dry.problems?.length ?? stored.length
      const ok = await confirmDialog({
        title: 'Reset to the default Structure?',
        description: `The deployed Structure has ${n} problem${n === 1 ? '' : 's'}. Content goes back to the list generated from the schema (${dry.structure.items.length} top-level item${dry.structure.items.length === 1 ? '' : 's'}). `
          + (p.schemaOwner === 'code' ? 'The next separe schema deploy sets the Structure from your code again, so fix structure in separe.config.ts too.' : 'Earlier versions stay in the history.'),
        confirmLabel: 'Reset to default', destructive: true,
      })
      if (!ok) return
      await p.papi.send<StructureSaveResult>('/structure?repair=true', { method: 'DELETE' })
      invalidate()
      toast.success('Structure reset to the default')
    } catch (e) { toastError(e) } finally { setRepairing(false) }
  }

  if (stateQ.error) return <ErrorState error={stateQ.error} onRetry={() => stateQ.refetch()} />
  if (!st) {
    return <div className="space-y-4"><Skeleton className="h-8 w-56" /><Skeleton className="h-4 w-96 max-w-full" /><Skeleton className="h-24 w-full" /><Skeleton className="h-96 w-full" /></div>
  }

  const code = p.schemaOwner === 'code'
  const editor = editable ? (
    <div className="space-y-3">
      <CodeEditor value={text} onChange={setText} lang="json" label="Structure JSON" invalid={!parsed} minHeight={Math.round(Math.min(720, Math.max(320, window.innerHeight * 0.6)))} />
      {!parsed && <p className="text-xs text-destructive">Expected valid JSON: {'{ "items": [ … ] }'}</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
      <StructureProblems problems={saveIssues} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {dirty && <Button variant="ghost" onClick={() => setText(pretty(st))}>Discard changes</Button>}
        <Button onClick={save} disabled={!dirty || !parsed || saving}>{saving ? <Loader2 className="animate-spin" /> : <Save />}Save</Button>
      </div>
    </div>
  ) : undefined

  return (
    <div className="space-y-6">
      <SettingsHeader title="Structure"
        description={<>The navigation editors see in <Link className="underline underline-offset-4" to={p.to('content')}>Content</Link>: folders, filtered lists, singletons, dynamic per-value lists and live counters. Explore it below as editors see it.</>}
        actions={<>
          <Badge variant="outline" className="font-normal" data-testid="structure-source-badge">{st.source === 'custom' ? `Custom · v${st.version}` : 'Default (from the schema)'}</Badge>
          {editable && st.source === 'custom' && <Button variant="ghost" size="sm" onClick={reset}><RotateCcw />Reset to default</Button>}
        </>} />

      <SourceSummary st={st} code={code} />

      {stored.length > 0 && (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/5" data-testid="structure-stored-problems">
          <CircleAlert />
          <AlertTitle>The {code ? 'deployed' : 'saved'} Structure has {stored.length} problem{stored.length === 1 ? '' : 's'}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>Content skips the items listed under Checks. {code
              ? <>Fix <code>structure</code> in your site's <code>separe.config.ts</code> and run <code>separe schema deploy</code>, or reset to the default Structure.</>
              : <>Fix them in the JSON tab, or reset to the default Structure.</>} <StructureDocsLink>Structure docs</StructureDocsLink></p>
            {editableReset && <Button variant="outline" size="sm" disabled={repairing} onClick={repair}>{repairing ? <Loader2 className="animate-spin" /> : <RotateCcw />}Reset to default Structure</Button>}
          </AlertDescription>
        </Alert>
      )}

      {st.source === 'default' && (
        <Alert data-testid="structure-default-note">
          <Info />
          <AlertTitle>No Structure {code ? 'deployed' : 'saved'}: Content uses the default</AlertTitle>
          <AlertDescription>
            <p>The default lists the singletons first, then every document type (taxonomies in one folder; form submissions are read in Submissions). The preview below is that default, generated from the current schema.</p>
          </AlertDescription>
        </Alert>
      )}

      {code ? <CodeGuide defaultOpen={st.source === 'default'} /> : (
        <p className="text-sm text-muted-foreground">The schema is edited live, so {editable ? 'you can' : 'admins can'} edit the Structure as JSON in the JSON tab (agents use <code>update_structure</code>).</p>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="preview"><Eye className="size-3.5" />Preview</TabsTrigger>
          <TabsTrigger value="json"><Code2 className="size-3.5" />JSON</TabsTrigger>
          <TabsTrigger value="checks" data-testid="structure-tab-checks"><ListChecks className="size-3.5" />Checks
            {issues.length > 0 && <span className="ml-0.5 rounded-full bg-amber-500/15 px-1.5 text-[11px] font-medium text-amber-700 tabular-nums dark:text-amber-400">{issues.length}</span>}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="preview" className="mt-4">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:items-start">
            <StructurePreview data={q.data} loading={q.isLoading} fetching={q.isFetching} blocked={blocked} sel={sel} onSelect={select}
              className="h-[28rem] lg:sticky lg:top-4 lg:h-[min(75dvh,42rem)]" />
            {blocked ? (
              <div className="rounded-lg border p-4 text-sm text-muted-foreground">The inspector needs a preview. {blocking.length > 0 && <button type="button" className="underline underline-offset-4" onClick={() => setTab('checks')}>See the problems</button>}</div>
            ) : <Inspector target={target} structure={inspected ?? { items: [] }} meta={{ source: st.source, version: st.version, updatedAt: st.updatedAt }} onShowJson={showJson} />}
          </div>
          {dirty && parsed && <p className="mt-3 text-xs text-muted-foreground">Previewing your unsaved changes.</p>}
        </TabsContent>
        <TabsContent value="json" className="mt-4">
          <JsonPanel value={parsed} text={text} builder={builder} view={jsonView} onView={setJsonView} highlightPath={highlightPath} onInspect={inspectFromJson} editor={editor} />
        </TabsContent>
        <TabsContent value="checks" className="mt-4">
          <StructureChecks coverage={q.data?.coverage} issues={issues} loading={q.isLoading} onShowJson={showJson} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

const VIA: Record<string, string> = { code: 'with separe schema deploy', live: 'in the Studio or over the API', system: 'by a repair reset', file: 'from separe.structure.json' }

function SourceSummary({ st, code }: { st: StructureState; code: boolean }) {
  const source = st.source === 'default' ? (code ? 'Default: nothing deployed from code yet' : 'Default, generated from the schema')
    : code ? 'Deployed from code' : 'Edited live'
  const when = code ? 'Last deployed' : 'Last changed'
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 rounded-lg border bg-muted/20 px-4 py-3 text-sm sm:grid-cols-2 lg:grid-cols-4" data-testid="structure-source">
      <div className="min-w-0"><dt className="text-xs text-muted-foreground">Source</dt><dd className="font-medium">{source}</dd></div>
      <div className="min-w-0"><dt className="text-xs text-muted-foreground">Version</dt><dd>{st.version ? `v${st.version}` : '—'}{st.source === 'default' && st.version ? ' (reset to the default)' : ''}</dd></div>
      <div className="min-w-0"><dt className="text-xs text-muted-foreground">{when}</dt>
        <dd>{st.updatedAt ? <time dateTime={st.updatedAt} title={st.updatedAt}>{fullDate(st.updatedAt)} <span className="text-muted-foreground">· {ago(st.updatedAt)}</span></time> : <span className="text-muted-foreground">never</span>}</dd>
      </div>
      <div className="min-w-0"><dt className="text-xs text-muted-foreground">By</dt>
        <dd className="break-words">{st.updatedByLabel ?? st.updatedBy ?? <span className="text-muted-foreground">—</span>}{st.updatedVia && <span className="text-muted-foreground"> {VIA[st.updatedVia] ?? ''}</span>}</dd>
      </div>
    </dl>
  )
}

function CodeGuide({ defaultOpen }: { defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border" data-testid="structure-code-guide">
      <CollapsibleTrigger className={cn('flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50', open ? 'rounded-t-lg' : 'rounded-lg')}>
        <Code2 className="size-4 text-muted-foreground" /><span className="flex-1">Defined in code</span>
        <span className="hidden text-xs font-normal text-muted-foreground sm:inline">separe.config.ts → separe schema deploy</span>
        <ChevronRight className={cn('size-4 text-muted-foreground transition-transform', open && 'rotate-90')} />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 border-t px-4 py-3 text-sm">
        <p className="text-muted-foreground">Add <code>structure</code> to your site's <code>separe.config.ts</code> and run <code>separe schema deploy</code> (the same <code>schema:write</code> token as the schema). Without it, Content lists the singletons and then every document type. The JSON tab shows the deployed Structure as builder code to start from. <StructureDocsLink anchor="">Structure guide</StructureDocsLink></p>
        <Code code={EXAMPLE} lang="groq" label="separe.config.ts" maxHeight="max-h-none" />
      </CollapsibleContent>
    </Collapsible>
  )
}
