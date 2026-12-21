// 0.17: the Schema screen is a read-only explorer (types, fields, validation, the code). The schema comes from the site's
// separe.config.ts (`separe schema deploy`), like Sanity. An admin of a project without a repository can take it over
// ("Edit in the Studio"): the owner becomes "live" and a raw JSON editor with a dry-run review appears.
// Schema screen: the list follows the Content structure (TypeList), the type detail shows what the
// type is and its fields as a tree (TypeView), code is highlighted, and "Add document type" opens the wizard
// (wizard/NewTypeWizard.tsx: saves on a live schema, ends with code to paste on a schema managed in code).
// The type builder (?edit=1) takes the whole screen below the app bar with its own compact header.
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, CircleAlert, Code2, Component, DatabaseZap, Layers, ListTree, Loader2, Lock, Pencil, Plus, RotateCcw, Save, Sparkles, Tags, Undo2, Unlock } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { ApiError } from '@/lib/api'
import { clone } from '@/lib/schema'
import type { SchemaDef, SchemaSaveResult } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Draft } from '@separecms/type-editor'
import { ActionError, CodeBlock, EmptyState, ErrorState } from '@/components/app/common'
import { PageCrumbs } from '@/components/app/layout' // TES-880
import { confirmDialog } from '@/components/app/confirm'
import { useStructureState } from '@/components/structure/api'
import { TypeView } from './TypeView'
import { FormCard, isFormTypeDef } from './FormCard'
import { RawJson } from './RawJson'
import { ReviewDialog, needsForce } from './dialogs'
import { TypeList } from './TypeList'
import { orderedNames, schemaSections, typeTitle } from './model'
import { schemaTypeIcon } from './icons'
import { useOwnerChange } from './owner'
import { toastError } from '@/lib/toast'
import { integrityApi, integrityKeys, kindsText, type IntegritySummary } from '@/lib/integrity'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { ToneBadge } from '@/components/app/ToneBadge'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776

// The wizard (and the schema builder it bundles) loads when it is opened.
const NewTypeWizard = lazy(() => import('./wizard/NewTypeWizard').then((m) => ({ default: m.NewTypeWizard })))

// TES-480: the type builder and its dialogs load when they are opened.
const TypeBuilder = lazy(() => import('./builder/TypeBuilder').then((m) => ({ default: m.TypeBuilder })))
const NewTaxonomyDialog = lazy(() => import('./builder/dialogs').then((m) => ({ default: m.NewTaxonomyDialog })))
const AiDialog = lazy(() => import('./builder/dialogs').then((m) => ({ default: m.AiDialog })))

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function SchemaPage() {
  const p = useProject()
  const { type: typeName } = useParams()
  const navigate = useNavigate()
  const live = p.schemaOwner === 'live'
  const canEdit = live && p.can('schema:write')
  const [mode, setMode] = useState<'types' | 'code' | 'json'>('types')
  const [wizard, setWizard] = useState(false)
  const [wizardLoaded, setWizardLoaded] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  // TES-480: the builder: ?edit=1 on a saved type, or a new type that is not saved yet (a field group, an AI proposal).
  const [search, setSearch] = useSearchParams()
  const [newDraft, setNewDraft] = useState<{ draft: Draft; proposal?: { notes: string; skipped: string[] } } | null>(null)
  const [taxonomy, setTaxonomy] = useState(false)
  const [ai, setAi] = useState(false)
  const [extras, setExtras] = useState(false)
  // TES-776: the open type and whether its builder is open (?edit=1).
  useAssistantLocation({ screen: 'schema', label: typeName ? `Schema › ${p.schema.types.find((t) => t.name === typeName)?.title ?? typeName}` : 'Schema', params: { type: typeName, view: mode, owner: p.schemaOwner } })
  const openBuilder = (on: boolean, view?: 'data') => setSearch((sp) => { const n = new URLSearchParams(sp); if (on) n.set('edit', '1'); else n.delete('edit'); if (on && view) n.set('view', view); else n.delete('view'); return n }, { replace: !on })
  // TES-514: stored data the schema does not describe, per type (the whole project; needs schema:write).
  const integrity = useQuery({ queryKey: integrityKeys.summary(p.pid, p.schemaVersion), enabled: p.can('schema:write'), staleTime: 30_000, refetchOnWindowFocus: false, retry: false, queryFn: () => integrityApi(p.pid).summary() })
  const stray = useMemo(() => new Map((integrity.data?.datasets.find((d) => d.dataset === p.ds)?.types ?? []).map((t) => [t.type, t.affected])), [integrity.data, p.ds])
  const newGroup = async () => {
    const m = await import('@separecms/type-editor')
    setNewDraft({ draft: m.openDraft({ name: '', type: 'object', title: '', fields: [] }, { isNew: true }) })
  }
  useEffect(() => { if (mode === 'json' && !canEdit) setMode('types') }, [canEdit, mode])
  const openWizard = () => { setWizardLoaded(true); setWizard(true) }

  // The resolved schema (what the editor renders), with the fields that options add; the stored types tell them apart.
  const types = p.schema.types.filter((t) => !t.name.startsWith('separe.'))
  const stored = new Map(p.storedSchema.types.map((t) => [t.name, t]))
  const byName = useMemo(() => new Map(types.map((t) => [t.name, t])), [p.schema]) // eslint-disable-line react-hooks/exhaustive-deps
  const structure = useStructureState(p)
  const sections = useMemo(() => schemaSections(structure.data?.structure, types), [structure.data, p.schema]) // eslint-disable-line react-hooks/exhaustive-deps
  const ordered = orderedNames(sections)
  const selected = (typeName && byName.get(typeName)) || null
  const ready = !structure.isPending || structure.isError
  const docs = types.filter((t) => t.type === 'document' && !t.taxonomy).length
  const taxes = types.filter((t) => t.taxonomy).length
  // Nothing of the project's own yet (only the object types plugins bring): the first step shows instead of a plugin's type.
  const noOwnTypes = docs + taxes === 0
  useEffect(() => { if (!typeName && ready && ordered[0] && mode === 'types' && !noOwnTypes) navigate(p.to('schema', ordered[0]), { replace: true }) }, [typeName, mode, ready, ordered[0], noOwnTypes]) // eslint-disable-line react-hooks/exhaustive-deps

  const objs = types.filter((t) => t.type === 'object').length
  const forms = types.filter(isFormTypeDef).length
  const SelectedIcon = schemaTypeIcon(selected ?? undefined)
  const hrefOf = (name: string) => p.to('schema', name)
  const editing = mode === 'types' && (newDraft ? true : search.get('edit') === '1' && !!selected)

  // The first step of an empty schema: one action, and what it does for this schema's owner.
  const firstType = (
    <EmptyState icon={Layers} title="No document types yet" variant="card" action={<Button onClick={openWizard}><Plus />Add document type</Button>}>
      <span data-testid="schema-first-type">A document type is one kind of content, such as Page or Blog post, with its fields. {live
        ? 'Add the first one step by step, or ask an agent to model the content.'
        : <>This schema is managed in code: the wizard writes the <code>defineType</code> code for your site's <code>separe.config.ts</code>. Without a repository, choose <strong className="font-medium text-foreground">Edit in the Studio</strong> above and add types here.</>}</span>
    </EmptyState>
  )

  // Phones scroll the whole column (header, banner, type); from md up the list and the type scroll on their own.
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto md:overflow-hidden">
      {!editing && <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background px-4 py-3 sm:px-6">
        <div className="min-w-0 flex-1 basis-full sm:basis-0">
          {/* TES-517 (A9): who owns the schema is said once, by the banner under this header. */}
          <PageCrumbs className="mb-1" />{/* TES-880: the breadcrumb, as above every page's title */}
          <h1 className="text-xl font-semibold tracking-tight">Schema</h1>
          <p className="text-sm text-muted-foreground">The types, fields and forms your content is made of.</p>
          <p className="text-xs text-muted-foreground">Version {p.schemaVersion} · shared by all datasets · {docs} document {docs === 1 ? 'type' : 'types'}{taxes ? `, ${taxes} ${taxes === 1 ? 'taxonomy' : 'taxonomies'}` : ''}, {objs} object {objs === 1 ? 'type' : 'types'}{forms ? ` (${forms} ${forms === 1 ? 'form' : 'forms'})` : ''}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
            <TabsList>
              <TabsTrigger value="types"><Layers />Types</TabsTrigger>
              <TabsTrigger value="code"><Code2 />Code</TabsTrigger>
              {canEdit && <TabsTrigger value="json"><Pencil />Edit JSON</TabsTrigger>}
            </TabsList>
          </Tabs>
          <div className="flex">
            <Button onClick={openWizard} data-testid="add-type" className={canEdit ? 'rounded-r-none' : undefined}><Plus />Add document type</Button>
            {canEdit && (
              <DropdownMenu onOpenChange={(o) => o && setExtras(true)}>
                <DropdownMenuTrigger asChild><Button size="icon" className="rounded-l-none border-l border-l-primary-foreground/25" aria-label="More to add: taxonomy, field group, AI" data-testid="add-more"><ChevronDown /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-72">
                  <DropdownMenuItem className="items-start" onSelect={() => setTaxonomy(true)}><Tags className="mt-0.5" /><span><span className="block">Taxonomy</span><span className="block text-xs text-muted-foreground">Categories, regions, tags: terms that classify content</span></span></DropdownMenuItem>
                  <DropdownMenuItem className="items-start" onSelect={() => void newGroup()}><Component className="mt-0.5" /><span><span className="block">Reusable field group</span><span className="block text-xs text-muted-foreground">Fields shared by several types, such as an address</span></span></DropdownMenuItem>
                  {p.moduleOn('ai') && <DropdownMenuItem className="items-start" onSelect={() => setAi(true)}><Sparkles className="mt-0.5" /><span><span className="block">Describe a type with AI</span><span className="block text-xs text-muted-foreground">Say what the content is; review the proposal in the builder</span></span></DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </header>}

      {/* Who owns the schema and the Data check share one band under the header (one border, not two). */}
      {!editing && (
        <div className="space-y-2 border-b px-4 py-2.5 sm:px-6">
          <OwnerBanner />
          {integrity.data && <DataNotice summary={integrity.data} known={byName} hrefOf={(name) => `${p.to('schema', name)}?edit=1&view=data`} />}
        </div>
      )}

      {editing ? (
        <Suspense fallback={<div className="mx-auto w-full max-w-5xl space-y-3 p-4 sm:p-6" aria-busy="true" aria-label="Loading the builder"><Skeleton className="h-9" /><Skeleton className="h-8 w-64" /><Skeleton className="h-64" /></div>}>
          {newDraft
            ? <TypeBuilder key="new" initial={newDraft.draft} initialProposal={newDraft.proposal} onClose={() => setNewDraft(null)}
                onSaved={(name) => { setNewDraft(null); navigate(`${p.to('schema', name)}?edit=1`) }} />
            : <TypeBuilder key={selected!.name} type={stored.get(selected!.name) ?? selected!} onClose={() => openBuilder(false)} onSaved={() => undefined} initialView={search.get('view') === 'data' ? 'data' : undefined} />}
        </Suspense>
      ) : mode === 'code' ? <SchemaCode />
        : mode === 'json' && canEdit ? <LiveEditor />
        : types.length === 0 ? (
          <div className="p-4 sm:p-6">{firstType}</div>
        ) : (
          <div className="flex flex-col md:min-h-0 md:flex-1 md:flex-row">
            <aside aria-label="Types" className="hidden w-72 shrink-0 flex-col border-r bg-muted/20 md:flex">
              {ready ? <TypeList sections={sections} byName={byName} selected={selected?.name ?? null} hrefOf={hrefOf} stray={stray} className="min-h-0 flex-1" />
                : <div className="space-y-2 p-3" aria-busy="true" aria-label="Loading types">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-7" />)}</div>}
            </aside>
            {/* Phones: the list opens in a sheet from this bar; the type stacks below it. */}
            <div className="flex items-center gap-2 border-b px-4 py-2 md:hidden">
              <Button variant="outline" size="sm" className="min-w-0 flex-1 justify-start" onClick={() => setListOpen(true)} aria-label={`All types (${ordered.length}). Showing ${selected ? typeTitle(selected) : 'none'}`}>
                <ListTree /><span className="truncate">{selected ? <span className="inline-flex items-center gap-1.5"><SelectedIcon className="size-3.5" aria-hidden />{typeTitle(selected)}</span> : 'Select a type'}</span>
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">{ordered.length} types</span>
              </Button>
            </div>
            <Sheet open={listOpen} onOpenChange={setListOpen}>
              <SheetContent side="left" className="flex w-[min(20rem,90vw)] flex-col gap-0 p-0">
                <SheetHeader className="border-b"><SheetTitle>Types</SheetTitle><SheetDescription className="sr-only">Document types, taxonomies and object types</SheetDescription></SheetHeader>
                <TypeList sections={sections} byName={byName} selected={selected?.name ?? null} hrefOf={hrefOf} stray={stray} onNavigate={() => setListOpen(false)} className="min-h-0 flex-1" />
              </SheetContent>
            </Sheet>
            <div className="md:min-h-0 md:flex-1 md:overflow-y-auto">
              <div className="w-full space-y-6 p-4 sm:p-6">{/* 2026-12-21: a type's page: the full width beside the list, from its left edge */}
                {selected && isFormTypeDef(selected) && <FormCard key={`form-${selected.name}`} type={selected} />}
                {selected ? <TypeView key={selected.name} type={selected} stored={stored.get(selected.name)} onEdit={() => openBuilder(true)} canEdit={canEdit && !selected.plugin} onDataCheck={p.can('content:read') ? () => openBuilder(true, 'data') : undefined} stray={stray.get(selected.name)} />
                  : typeName ? <EmptyState icon={Layers} title={`Type “${typeName}” not found`} variant="card" action={<Button variant="outline" asChild><Link to={p.to('schema')}>Show all types</Link></Button>}>It is not part of this schema version.</EmptyState>
                  : noOwnTypes && ready ? firstType
                  : <div className="space-y-3"><Skeleton className="h-12" /><Skeleton className="h-64" /></div>}
              </div>
            </div>
          </div>
        )}
      {wizardLoaded && <Suspense fallback={null}><NewTypeWizard open={wizard} onOpenChange={setWizard} /></Suspense>}
      {extras && (
        <Suspense fallback={null}>
          <NewTaxonomyDialog open={taxonomy} onOpenChange={setTaxonomy} onCreated={(name) => navigate(p.to('schema', name))} />
          <AiDialog open={ai} onOpenChange={setAi} onProposal={async (r) => {
            const m = await import('@separecms/type-editor')
            setNewDraft({ draft: m.markProposed(m.openDraft(r.definition, { isNew: true }), r.added), proposal: { notes: r.notes, skipped: r.skipped } })
          }} />
        </Suspense>
      )}
    </div>
  )
}

/** Who owns the schema, how to change it, and the takeover for admins (dry run first). */
function OwnerBanner() {
  const p = useProject()
  const { busy, allowed: admin, change } = useOwnerChange()
  const live = p.schemaOwner === 'live'
  // One compact row (Schema screen): who owns the schema, how to change it, and the switch for admins.
  return (
    <div>
      {/* TES-758: who owns the schema is a state, not a warning: the Studio's neutral note in both cases (as on the dashboard). */}
      <div role="note" data-testid="schema-owner" data-owner={live ? 'live' : 'code'} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
        {live ? <Unlock className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
        <p className="min-w-0 flex-1 basis-64 text-muted-foreground">
          <span className="font-medium text-foreground">{live ? 'Edited live' : 'Managed in code'}</span>{' · '}
          {live
            ? p.schemaVersion === 0
              // TES-468: a new project starts live; its first deploy from code takes it over (nothing to lose yet).
              ? <>Add types here, or let agents (MCP <code>upsert_type</code>) and the API do it. A website with a repository can run <code>separe schema deploy</code> instead: the first deploy makes the code the owner.</>
              : <>The Studio, agents (MCP <code>upsert_type</code>) and the API change it directly. Move it into a repository with <code>separe schema pull --out schema.ts</code>; a later <code>separe schema deploy --takeover</code> makes the code the owner again.</>
            : <>Change it in your site's <code>separe.config.ts</code> and run <code>separe schema deploy</code> (preview with <code>separe schema diff</code>).</>}
        </p>
        {admin && (live
          ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void change('code')}>{busy ? <Loader2 className="animate-spin" /> : <Undo2 />}Manage in code</Button>
          : <Button variant="outline" size="sm" disabled={busy} onClick={() => void change('live')}>{busy ? <Loader2 className="animate-spin" /> : <Unlock />}Edit in the Studio</Button>)}
      </div>
      <SchemaNotices />
    </div>
  )
}

/**
 * TES-514: stored documents that hold data the schema does not describe, for the whole project: per dataset, the types
 * with their counts (each opens its Data check) and the documents of types the schema no longer has.
 */
function DataNotice({ summary, known, hrefOf }: { summary: IntegritySummary; known: ReadonlyMap<string, { title?: string }>; hrefOf: (name: string) => string }) {
  const p = useProject()
  const affected = summary.datasets.filter((d) => d.affected > 0)
  if (!affected.length) return null
  return (
    <div>
      <div role="note" data-testid="schema-data-notice" className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm">
        <DatabaseZap className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1">
          <p><span className="font-medium">Data check</span> <span className="text-muted-foreground">· Stored documents hold data this schema does not describe. Nothing is removed until you clean it up.</span></p>
          <ul className="space-y-1 text-muted-foreground">
            {affected.map((d) => {
              const gone = d.types.filter((t) => !known.has(t.type))
              const here = d.dataset === p.ds
              return (
                <li key={d.dataset} data-dataset={d.dataset}>
                  <span className="font-medium text-foreground">{d.dataset}</span>: {d.affected} document {d.affected === 1 ? 'version' : 'versions'} ({kindsText(d.kinds)}).{' '}
                  {d.types.filter((t) => known.has(t.type)).map((t, i) => (
                    <span key={t.type}>{i ? ', ' : ''}{here
                      ? <Link className="font-medium text-foreground underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground" to={hrefOf(t.type)}>{known.get(t.type)?.title ?? t.type} {t.affected}</Link>
                      : <span>{known.get(t.type)?.title ?? t.type} {t.affected}</span>}</span>
                  ))}
                  {gone.length > 0 && <span data-testid="schema-removed-types">{d.types.length > gone.length ? '. ' : ''}Of types the schema no longer has: {gone.map((t) => `${t.type} ${t.affected}`).join(', ')} (add the type back, or delete the documents).</span>}
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </div>
  )
}

/** TES-343: Structure items that point at missing document types. */
function SchemaNotices() {
  const p = useProject()
  const { structureProblems } = p.schemaNotices
  if (!structureProblems.length) return null
  const missing = [...new Set(structureProblems.map((x) => x.type))]
  return (
    <div className="mt-3 space-y-3">
      {structureProblems.length > 0 && (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/5" data-testid="structure-problems">
          <CircleAlert />
          <AlertTitle>The Structure points at {missing.length === 1 ? 'a missing document type' : `${missing.length} missing document types`}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{structureProblems.length} item{structureProblems.length === 1 ? '' : 's'} name{structureProblems.length === 1 ? 's' : ''} {missing.map((t, i) => <span key={t}>{i ? ', ' : ''}<code>{t}</code></span>)}, which this schema does not have. Content skips {structureProblems.length === 1 ? 'it' : 'them'}.
              {' '}{p.schemaOwner === 'live' ? 'Fix or reset the Structure in Settings › Structure.' : <>Update <code>structure</code> in your site's <code>separe.config.ts</code> and run <code>separe schema deploy</code>.</>}</p>
            <p><Link className="underline underline-offset-4" to={p.to('settings', 'structure')}>Open Settings › Structure</Link> to see every problem.</p>
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}

/** The whole schema as a separe.config.ts module (GET /schema/code). */
function SchemaCode() {
  const p = useProject()
  const q = useQuery({ queryKey: ['schema-code', p.pid, p.schemaVersion], queryFn: () => p.papi.schemaCode() })
  return (
    // The code fills the screen below the intro: a schema is a long file, read and copied whole.
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-3 p-4 sm:p-6">
        <p className="text-sm text-muted-foreground">The schema as code: put it in your site's <code>separe.config.ts</code> (<code>schema</code>) and deploy it with <code>separe schema deploy</code>. <code>separe schema pull --out schema.ts</code> writes the same file.</p>
        {q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data ? <CodeBlock code={q.data} lang="ts" lineNumbers fill label="separe.config.ts (schema)" className="min-h-80 flex-1" testId="schema-code" /> : <Skeleton className="min-h-80 flex-1" />}
      </div>
    </div>
  )
}

/** Live owner only: the stored schema as JSON, saved through a dry-run review (the same rules as PUT /schema). */
function LiveEditor() {
  const p = useProject()
  const qc = useQueryClient()
  const [work, setWork] = useState<SchemaDef>(() => clone(p.storedSchema))
  const [key, setKey] = useState(0)
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([])
  const [rejected, setRejected] = useState<ApiError | null>(null) // TES-809: the answer behind `issues`, for its Details
  const [review, setReview] = useState<SchemaSaveResult | null>(null)
  const [busy, setBusy] = useState<'review' | 'save' | null>(null)
  const dirty = useMemo(() => !sameJson(work, p.storedSchema), [work, p.storedSchema])
  useUnsavedChangesGuard(dirty) // TES-674
  const handleError = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'invalid_schema' && Array.isArray(e.details)) { setIssues(e.details); setRejected(e); return }
    if (e instanceof ApiError && e.code === 'schema_breaking_change' && e.details?.changes) { setReview(e.details); return }
    toastError(e)
  }
  const startReview = async () => {
    setBusy('review'); setIssues([])
    try {
      const dry = await p.papi.putSchema(work, { dryRun: true })
      if (!dry.changes.length) toast('No changes to save')
      else setReview(dry)
    } catch (e) { handleError(e) } finally { setBusy(null) }
  }
  const save = async () => {
    setBusy('save')
    try {
      const r = await p.papi.putSchema(work, { force: needsForce(review) })
      setReview(null)
      toast.success(`Schema saved · version ${r.version}`, r.warnings?.length ? { description: r.warnings.map((w) => w.message).join(' ') } : undefined)
      await qc.invalidateQueries({ queryKey: qk.schema(p.pid) })
      for (const k of ['docs', 'issues', 'overview']) qc.invalidateQueries({ queryKey: [k, p.pid] })
    } catch (e) { setReview(null); handleError(e) } finally { setBusy(null) }
  }
  const reset = async () => {
    if (!(await confirmDialog({ title: 'Discard your changes?', description: 'The editor goes back to the saved schema.', confirmLabel: 'Discard', destructive: true }))) return
    setWork(clone(p.storedSchema)); setIssues([]); setKey((k) => k + 1)
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 sm:px-6">
      {issues.length > 0 && (
        <ActionError title={`The server rejected the schema (${issues.length} problem${issues.length === 1 ? '' : 's'})`} error={rejected} listIssues={false}>
          <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto">{issues.map((i, n) => <li key={n}><code className="font-mono text-xs">{i.path}</code> — {i.message}</li>)}</ul>
        </ActionError>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {dirty && <ToneBadge tone="warn" className="mr-auto">Unsaved changes</ToneBadge>}
        <Button variant="outline" disabled={!dirty} onClick={reset}><RotateCcw />Reset</Button>
        <Button disabled={!dirty || !!busy} onClick={startReview}>{busy === 'review' ? <Loader2 className="animate-spin" /> : <Save />}Review & save</Button>
      </div>
      <div className="min-h-0 flex-1"><RawJson key={key} value={work} onChange={setWork} readOnly={false} /></div>
      <ReviewDialog result={review} onOpenChange={(o) => !o && setReview(null)} onConfirm={save} saving={busy === 'save'} />
    </div>
  )
}
