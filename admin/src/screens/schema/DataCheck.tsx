// TES-514: the Data check of a document type (a tab of the type builder). A schema change never changes stored
// content, so documents can keep data the schema no longer describes. This view counts it per dataset and per kind
// (unknown fields, wrong types, invalid list items, missing keys, invalid options, missing references), lists the
// affected documents (each stored version on its own: a draft and a published version are two) with their issues and
// stored values, and offers a clean-up per kind: a dry run first, then the run, in batches, through the normal write
// pipeline (history, webhooks, Activity).
// Data: GET /data/integrity/:dataset?type=… (content:read; a role sees what it may read) and POST …/clean
// (content:write; published versions need content:publish and are skipped with the reason otherwise).
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, CircleCheck, Database, Eraser, Loader2, RefreshCw, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import {
  INTEGRITY_KINDS, KIND_INFO, integrityApi, integrityKeys, kindsText, type CleanUpReport, type CleanedVersion, type IntegrityCounts, type IntegrityDocument, type IntegrityKind, type IntegrityReport,
} from '@/lib/integrity'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, ErrorState, StatusBadge } from '@/components/app/common'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { ago } from '@/lib/time'
import { StoredValue } from '@/screens/editor/DataIntegrity'

const PAGE = 50
const BATCH = 500
const MAX_BATCHES = 40

/** The first page of a type's report in one dataset; the builder's tab shows its count. */
export function useTypeIntegrityCount(type: string | undefined): number | null {
  const p = useProject()
  const q = useInfiniteQuery(reportQuery(p.pid, p.ds, type ?? '', p.schemaVersion, !!type && p.can('content:read')))
  return q.data ? q.data.pages[0].affected : null
}

function reportQuery(pid: string, ds: string, type: string, version: number, enabled = true) {
  return {
    queryKey: integrityKeys.report(pid, ds, type, version), enabled, staleTime: 30_000, refetchOnWindowFocus: false, initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }: { pageParam: string | undefined }) => integrityApi(pid).report(ds, { type, limit: PAGE, cursor: pageParam, values: true }),
    getNextPageParam: (last: IntegrityReport) => last.next ?? undefined,
  }
}

export function DataCheck({ type, staged }: { type: TypeDef; /** The builder holds unsaved changes: the check is of the saved type. */ staged?: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const datasets = p.datasets.map((d) => d.name)
  const [ds, setDs] = useState(p.ds)
  const [cleaning, setCleaning] = useState<IntegrityKind[] | null>(null)
  // Counts of the other datasets, for the dataset tabs (one small request each).
  const others = useQueries({ queries: datasets.filter((d) => d !== ds).map((d) => ({
    queryKey: [...integrityKeys.report(p.pid, d, type.name, p.schemaVersion), 'count'], staleTime: 30_000, refetchOnWindowFocus: false,
    queryFn: () => integrityApi(p.pid).report(d, { type: type.name, limit: 1, details: false }),
  })) })
  const q = useInfiniteQuery(reportQuery(p.pid, ds, type.name, p.schemaVersion))
  const first = q.data?.pages[0]
  const documents = useMemo(() => q.data?.pages.flatMap((x) => x.documents) ?? [], [q.data])
  const countOf = (d: string) => (d === ds ? first?.affected : others.find((o) => o.data?.dataset === d)?.data?.affected)
  const canClean = p.can('content:write')
  const refresh = () => { void qc.invalidateQueries({ queryKey: integrityKeys.all(p.pid) }) }
  const kinds = INTEGRITY_KINDS.filter((k) => first?.kinds[k])
  // Everything a clean-up resolves without being asked by name (references are removed only on their own).
  const together = kinds.filter((k) => KIND_INFO[k].action && k !== 'missing_reference')

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 sm:p-6" data-testid="data-check">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-64 space-y-1">
          <h2 className="text-base font-semibold">Data check</h2>
          <p className="text-sm text-muted-foreground">What stored documents of this type hold that the schema does not describe. A schema change never removes content: stray data stays until you clean it up here.</p>
          {staged && <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="data-check-staged">The check uses the saved type. Your unsaved changes are counted in the review before saving.</p>}
        </div>
        <Button variant="outline" size="sm" onClick={refresh} disabled={q.isFetching}><RefreshCw className={cn(q.isFetching && 'animate-spin')} />Check again</Button>
      </div>

      {datasets.length > 1 && (
        <Tabs value={ds} onValueChange={setDs}>
          <TabsList aria-label="Dataset" className="max-w-full overflow-x-auto" data-testid="data-check-datasets">
            {datasets.map((d) => { const n = countOf(d); return <TabsTrigger key={d} value={d}><Database />{d}{n !== undefined && <span className={cn('tabular-nums', n ? 'font-semibold text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>{n}</span>}</TabsTrigger> })}
          </TabsList>
        </Tabs>
      )}

      {q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !first ? <div className="space-y-3" aria-busy="true" aria-label="Checking the documents"><Skeleton className="h-16" /><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
        : first.affected === 0 ? (
          <EmptyState icon={CircleCheck} title={first.scanned ? 'Everything matches the schema' : 'No documents of this type yet'} variant="card" className="py-10">
            <span data-testid="data-check-clean">{first.scanned
              ? `${first.scanned} stored ${first.scanned === 1 ? 'document version' : 'document versions'} in ${ds} checked: no unknown fields, wrong types or invalid items.`
              : `Nothing to check in ${ds}.`}{!first.referencesChecked && ' References were not checked: your role does not see every document.'}</span>
          </EmptyState>
        ) : (
          <>
            <section aria-label="Summary" className="overflow-hidden rounded-lg border" data-testid="data-check-summary">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-muted/30 px-3 py-2.5 sm:px-4">
                <p className="min-w-0 flex-1 basis-56 text-sm">
                  <span className="font-medium" data-testid="data-check-count">{first.affected} of {first.scanned} stored document {first.scanned === 1 ? 'version' : 'versions'}</span>
                  <span className="text-muted-foreground"> in {ds} {first.affected === 1 ? 'holds' : 'hold'} data the schema does not describe. Drafts and published versions count separately.</span>
                </p>
                {canClean && together.length > 1 && <Button size="sm" onClick={() => setCleaning(together)} data-testid="data-check-clean-all"><Eraser />Clean up all…</Button>}
              </div>
              <ul className="divide-y">
                {kinds.map((k) => (
                  <li key={k} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 sm:px-4" data-testid="data-check-kind" data-kind={k}>
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="text-sm font-medium">{KIND_INFO[k].label} <span className="font-normal text-muted-foreground tabular-nums">{first.kinds[k]}</span></p>
                      <p className="text-xs text-muted-foreground">{KIND_INFO[k].what}</p>
                    </div>
                    {canClean && KIND_INFO[k].action && <Button variant="outline" size="sm" onClick={() => setCleaning([k])} data-testid="data-check-clean-up"><Eraser />Clean up…</Button>}
                  </li>
                ))}
              </ul>
              {!first.referencesChecked && <p className="border-t px-3 py-2 text-xs text-muted-foreground sm:px-4">References were not checked: your role does not see every document, so a hidden one cannot be told from a missing one.</p>}
              {!canClean && <p className="border-t px-3 py-2 text-xs text-muted-foreground sm:px-4">Cleaning up needs the <code className="font-mono">content:write</code> permission.</p>}
            </section>

            <section aria-labelledby="data-check-docs" className="space-y-2">
              <h3 id="data-check-docs" className="text-sm font-semibold">Affected documents <span className="font-normal text-muted-foreground tabular-nums">({first.affected})</span></h3>
              <ul className="divide-y overflow-hidden rounded-lg border" data-testid="data-check-documents">
                {documents.map((d) => <DocumentRow key={d.id} doc={d} ds={ds} />)}
              </ul>
              {q.hasNextPage && <Button variant="outline" size="sm" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>{q.isFetchingNextPage && <Loader2 className="animate-spin" />}Show more ({first.affected - documents.length} left)</Button>}
            </section>
          </>
        )}

      {cleaning && <CleanUpDialog key={`${ds}:${cleaning.join()}`} type={type} ds={ds} kinds={cleaning} onClose={() => setCleaning(null)} onDone={refresh} />}
    </div>
  )
}

function DocumentRow({ doc, ds }: { doc: IntegrityDocument; ds: string }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const href = `/p/${p.pid}/${ds}/content/${doc.type}/${doc.documentId}`
  return (
    <li data-testid="data-check-document" data-id={doc.id}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 sm:px-4">
        <button type="button" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the issues of ${doc.title}`} onClick={() => setOpen((o) => !o)}
          className="-ml-1 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60">
          <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} aria-hidden />
        </button>
        <div className="min-w-0 flex-1 basis-48">
          <Link to={href} className="block truncate rounded text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">{doc.title || doc.documentId}</Link>
          <p className="truncate text-xs text-muted-foreground">{kindsText(doc.counts)}{doc.updatedAt ? ` · edited ${ago(doc.updatedAt)}` : ''}</p>
        </div>
        <StatusBadge status={doc.version} />
      </div>
      {open && (
        <ul className="space-y-2 border-t bg-muted/20 px-3 py-3 sm:px-4">
          {(doc.issues ?? []).map((i) => (
            <li key={`${i.kind}:${i.keyedPath}`} className="space-y-1" data-testid="data-check-issue">
              <p className="text-xs"><code className="font-mono font-medium break-all">{i.path}</code> <span className="text-muted-foreground">· {KIND_INFO[i.kind].label} · {i.message}</span></p>
              <StoredValue issue={i} className="max-h-24" />
            </li>
          ))}
          {doc.truncated && <li className="text-xs text-muted-foreground">More issues than the check lists for one document.</li>}
        </ul>
      )}
    </li>
  )
}

type Versions = 'all' | 'drafts' | 'published'
interface Total { cleaned: number; skipped: number; fixes: number; fixesByKind: IntegrityCounts; documents: CleanedVersion[]; more: boolean }

/** Run the clean-up (or its dry run) batch by batch until the server has no next batch. */
async function runClean(pid: string, ds: string, body: { type: string; kinds: IntegrityKind[]; versions: Versions; dryRun: boolean }): Promise<Total> {
  const total: Total = { cleaned: 0, skipped: 0, fixes: 0, fixesByKind: {}, documents: [], more: false }
  let cursor: string | undefined
  for (let i = 0; i < MAX_BATCHES; i++) {
    const r: CleanUpReport = await integrityApi(pid).clean(ds, { ...body, limit: BATCH, cursor })
    total.cleaned += r.cleaned; total.skipped += r.skipped; total.fixes += r.fixes
    for (const [k, n] of Object.entries(r.fixesByKind)) total.fixesByKind[k as IntegrityKind] = (total.fixesByKind[k as IntegrityKind] ?? 0) + (n ?? 0)
    for (const d of r.documents) if (total.documents.length < 200) total.documents.push(d)
    cursor = r.next ?? undefined
    if (!cursor) return total
  }
  total.more = true
  return total
}

function CleanUpDialog({ type, ds, kinds, onClose, onDone }: { type: TypeDef; ds: string; kinds: IntegrityKind[]; onClose: () => void; onDone: () => void }) {
  const p = useProject()
  const [versions, setVersions] = useState<Versions>('all')
  const [done, setDone] = useState<Total | null>(null)
  const dry = useMutation({ mutationFn: (v: Versions) => runClean(p.pid, ds, { type: type.name, kinds, versions: v, dryRun: true }) })
  const run = useMutation({
    mutationFn: () => runClean(p.pid, ds, { type: type.name, kinds, versions, dryRun: false }),
    onSuccess: (r) => {
      setDone(r); onDone()
      if (r.cleaned) toast.success(`Cleaned ${r.cleaned} document ${r.cleaned === 1 ? 'version' : 'versions'}`, { description: `${kindsText(r.fixesByKind)} resolved. Every change is in the documents' History.` })
    },
    onError: (e) => toastError(e),
  })
  useEffect(() => { dry.mutate(versions) }, [versions]) // eslint-disable-line react-hooks/exhaustive-deps
  const preview = done ?? dry.data
  const skipped = preview?.documents.filter((d) => d.status === 'skipped') ?? []
  const changed = preview?.documents.filter((d) => d.status !== 'skipped') ?? []
  const one = kinds.length === 1 ? KIND_INFO[kinds[0]] : null
  const title = type.title ?? type.name
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !run.isPending) onClose() }}>
      <DialogContent className="flex max-h-[85svh] flex-col sm:max-w-xl" data-testid="clean-up-dialog">
        <DialogHeader>
          <DialogTitle>{done ? 'Clean-up finished' : `Clean up: ${one ? one.label.toLowerCase() : 'everything the schema does not describe'}`}</DialogTitle>
          <DialogDescription>{title} in {ds}. {one ? one.what : `Unknown values are removed, values that do not fit are reset, invalid list items are removed and missing keys are assigned (${kinds.map((k) => KIND_INFO[k].label.toLowerCase()).join(', ')}).`}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {!done && (
            <fieldset className="space-y-2" disabled={run.isPending}>
              <legend className="text-sm font-medium">Which stored versions</legend>
              <RadioGroup value={versions} onValueChange={(v) => setVersions(v as Versions)} className="gap-2">
                {([['all', 'Drafts and published versions', 'Each is changed as it is stored. A published change is live at once.'], ['drafts', 'Drafts only', 'Published versions stay as they are until the drafts are published.'], ['published', 'Published versions only', 'Drafts stay as they are.']] as const).map(([v, label, hint]) => (
                  <div key={v} className="flex items-start gap-2.5">
                    <RadioGroupItem value={v} id={`clean-${v}`} className="mt-0.5" />
                    <Label htmlFor={`clean-${v}`} className="block cursor-pointer font-normal"><span className="block text-sm font-medium">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></Label>
                  </div>
                ))}
              </RadioGroup>
            </fieldset>
          )}

          {dry.isError && !done ? <ErrorState error={dry.error} onRetry={() => dry.mutate(versions)} />
            : !preview || (dry.isPending && !done) ? <div className="space-y-2" aria-busy="true" aria-label="Running the dry run"><Skeleton className="h-14" /><Skeleton className="h-24" /></div>
            : (
              <div className="space-y-3" data-testid={done ? 'clean-up-result' : 'clean-up-preview'}>
                <div className="rounded-lg border bg-muted/30 px-3 py-2.5 text-sm" role="status">
                  <p className="font-medium">{done ? 'Changed' : 'Dry run: would change'} {preview.cleaned} stored document {preview.cleaned === 1 ? 'version' : 'versions'}</p>
                  <p className="text-muted-foreground">{preview.fixes ? `${kindsText(preview.fixesByKind)} ${done ? 'resolved' : 'to resolve'}.` : 'Nothing to do.'}{preview.skipped ? ` ${preview.skipped} skipped (see below).` : ''}{preview.more ? ' More remain: run the clean-up again afterwards.' : ''}</p>
                  {!done && <p className="mt-1 text-xs text-muted-foreground">Nothing was written. Each change becomes a History entry of its document and can be restored there.</p>}
                </div>
                {changed.length > 0 && (
                  <ul className="max-h-48 divide-y overflow-y-auto rounded-lg border text-xs" aria-label={done ? 'Changed documents' : 'Documents that would change'}>
                    {changed.map((d) => (
                      <li key={d.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-3 py-1.5">
                        <code className="font-mono font-medium break-all">{d.id}</code>
                        <span className="min-w-0 flex-1 basis-40 font-mono break-all text-muted-foreground">{d.fixed.map((f) => f.path).join(', ')}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {skipped.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs" data-testid="clean-up-skipped">
                    <p className="flex items-center gap-1.5 text-sm font-medium"><ShieldAlert className="size-4 text-amber-600 dark:text-amber-400" aria-hidden />{preview.skipped} {preview.skipped === 1 ? 'version is' : 'versions are'} skipped</p>
                    <ul className="max-h-32 space-y-1 overflow-y-auto">
                      {skipped.map((d) => <li key={d.id}><code className="font-mono font-medium break-all">{d.id}</code> <span className="text-muted-foreground">{d.reason?.message}{d.reason?.hint ? ` ${d.reason.hint}` : ''}</span></li>)}
                    </ul>
                  </div>
                )}
              </div>
            )}
        </div>
        <DialogFooter>
          {done ? <Button onClick={onClose}>Done</Button> : (
            <>
              <Button variant="outline" onClick={onClose} disabled={run.isPending}>Cancel</Button>
              <Button variant="destructive" disabled={!dry.data?.cleaned || dry.isPending || run.isPending} onClick={() => run.mutate()} data-testid="clean-up-run">
                {run.isPending ? <Loader2 className="animate-spin" /> : <Eraser />}{one?.action ?? 'Clean up'}{dry.data?.cleaned ? ` in ${dry.data.cleaned} ${dry.data.cleaned === 1 ? 'version' : 'versions'}` : ''}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
