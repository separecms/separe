// What a release does, document by document: the documents on the left (by what happens to them), the changes of the
// chosen one beside them. The first one that would not publish is open, else the first. The changes are field by field,
// as in a document's history (components/app/FieldDiff.tsx): against the published document, or for a release that went
// live against what was live before it.
import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, FilePen, FilePlus2, Plus, Trash2, TriangleAlert, UserRoundSearch } from 'lucide-react'
import { toast } from 'sonner'
import { useSearchParams } from '@/lib/search-params'
import { fieldDiff } from '@/lib/diff'
import { useDiffRefs } from '@/lib/diff-refs'
import { typeIcon } from '@/lib/icons'
import { peekAttrs } from '@/lib/peek' // TES-788
import { useProject } from '@/lib/project'
import { fieldTitle, typeLabel } from '@/lib/schema'
import { releaseKeys, releasesApi, usePerspective, type ReleaseDetails, type ReleaseDoc, type ReleaseReport, type Version } from '@/lib/releases'
import type { Project, ValidationIssue } from '@/lib/types'
import type { DiffField } from '@/lib/value-diff'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { FieldChangeList, FieldValue } from '@/components/app/FieldDiff'
import { Notice } from '@/components/app/Notice'
import { PeekButton } from '@/components/app/PeekHost'
import { TimeAgo } from '@/components/app/TimeAgo'
import { TONE_TEXT } from '@/components/app/ToneBadge'
import { PtDiffView } from '@/screens/editor/PtDiffView'
import { cn } from '@/lib/utils'

const GROUPS: { status: ReleaseDoc['status']; label: string; done: string }[] = [
  { status: 'new', label: 'New', done: 'New' },
  { status: 'changed', label: 'Changed', done: 'Changed' },
  { status: 'unpublish', label: 'Goes offline', done: 'Taken offline' },
]
/** The settings of a document that are no field of its type. */
const SYSTEM_LABEL: Record<string, string> = { _sites: 'Websites', _lang: 'Language', _visibility: 'Who can see it', _translationOf: 'Translation of', _template: 'Page template' }

export function ReleaseDocuments({ release: r, report, reviews, open, canWrite, onAdd, onChanged }: {
  release: ReleaseDetails; report: ReleaseReport | undefined
  /** Ids of the documents that only miss a review. */ reviews: string[]
  /** Active or scheduled. */ open: boolean
  canWrite: boolean
  /** Add documents (an active release, for people who may edit). */ onAdd?: () => void
  onChanged: () => void
}) {
  const p = useProject()
  const [sp, setSp] = useSearchParams()
  const errorsOf = useMemo(() => new Map((report?.documents ?? []).filter((d) => !d.valid && !reviews.includes(d.id)).map((d) => [d.id, d.errors])), [report, reviews])
  const groups = GROUPS.map((g) => ({ ...g, docs: r.documents.filter((d) => d.status === g.status) })).filter((g) => g.docs.length)
  const ordered = groups.flatMap((g) => g.docs)
  const doc = ordered.find((d) => d.id === sp.get('doc')) ?? ordered.find((d) => errorsOf.has(d.id)) ?? ordered[0]
  const pick = (id: string | null) => setSp((cur) => { const n = new URLSearchParams(cur); if (id) n.set('doc', id); else n.delete('doc'); return n }, { replace: true })

  return (
    <section aria-labelledby="rel-docs" className="space-y-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h2 id="rel-docs" className="text-sm font-medium">Documents <span className="font-normal text-muted-foreground tabular-nums">{r.documents.length}</span></h2>
        {onAdd && r.documents.length > 0 && <Button size="sm" variant="outline" onClick={onAdd} data-testid="add-documents"><Plus />Add documents</Button>}
      </div>
      {!doc ? (
        <EmptyState icon={FilePlus2} title={open ? 'No documents yet' : 'No documents'} variant="card"
          action={onAdd && <Button onClick={onAdd} data-testid="add-documents"><Plus />Add documents</Button>}>
          {/* TES-827: the one hint of how documents get into a release */}
          {onAdd ? <>Add documents, or add one from its editor with <strong>Add to release</strong>.</>
            : r.state === 'scheduled' ? 'Unschedule the release to add documents.'
            : r.state === 'active' ? 'You need permission to edit content to add documents.'
            : 'It was archived before any document was added.'}
        </EmptyState>
      ) : (
        <div className="overflow-clip rounded-xl border bg-card lg:grid lg:grid-cols-[17rem_minmax(0,1fr)] 2xl:grid-cols-[22rem_minmax(0,1fr)]">
          <div className="border-b lg:border-r lg:border-b-0">
            <div className="space-y-3 p-2 max-lg:max-h-80 max-lg:overflow-y-auto lg:sticky lg:top-0 lg:max-h-[calc(100dvh-4rem)] lg:overflow-y-auto" data-testid="release-documents" data-peek-list="">
              {groups.map((g) => (
                <div key={g.status}>
                  <h3 className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{open ? g.label : g.done} <span className="font-normal tabular-nums">{g.docs.length}</span></h3>
                  <ul className="space-y-0.5">
                    {g.docs.map((d) => (
                      <li key={d.id} className="group/peek" {...peekAttrs({ id: d.id, type: d.type, title: d.title })}>{/* TES-788: Space or the eye peeks at the document */}
                        <DocRow d={d} open={open} selected={d.id === doc.id} errors={errorsOf.get(d.id)?.length ?? 0} review={reviews.includes(d.id)} onPick={() => pick(d.id)} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
          <VersionPanel key={doc.id} release={r} doc={doc} open={open} canWrite={canWrite && r.state === 'active'} errors={errorsOf.get(doc.id) ?? []} review={reviews.includes(doc.id)}
            typeTitle={typeLabel(p.schema, doc.type)} onRemoved={() => { pick(null); onChanged() }} />
        </div>
      )}
    </section>
  )
}

function DocRow({ d, open, selected, errors, review, onPick }: { d: ReleaseDoc; open: boolean; selected: boolean; errors: number; review: boolean; onPick: () => void }) {
  const p = useProject()
  const Icon = typeIcon(p.schema.types.find((t) => t.name === d.type))
  return (
    <div className={cn('flex items-center rounded-lg pr-1', selected ? 'bg-accent' : 'hover:bg-accent/50')}>
      <button type="button" onClick={onPick} aria-current={selected || undefined} data-peek-key="" className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{d.title || <span className="text-muted-foreground italic">Untitled</span>}</span>
          {errors > 0 ? <span className={cn('block truncate text-xs', TONE_TEXT.bad)}>{errors} error{errors === 1 ? '' : 's'}</span>
            : review ? <span className={cn('block truncate text-xs', TONE_TEXT.violet)} data-testid="release-needs-review">Needs a review</span>
            : d.outdated && open ? <span className={cn('block truncate text-xs', TONE_TEXT.warn)}>Outdated</span>
            : <span className="block truncate text-xs text-muted-foreground">{typeLabel(p.schema, d.type)}</span>}{/* TES-820: the type's title, no document id */}
        </span>
      </button>
      <PeekButton target={{ id: d.id, type: d.type, title: d.title }} reveal="hover" />
    </div>
  )
}

/** Websites and languages by name, not by id. */
function settingValue({ settings }: Project, key: string, value: unknown): unknown {
  const name = (list: { id: string; name?: string; title?: string }[] | undefined, id: unknown) => { const x = list?.find((i) => i.id === id); return x?.name ?? x?.title ?? id }
  if (key === '_lang') return name(settings.i18n?.languages, value)
  return key === '_sites' && Array.isArray(value) ? value.map((id) => name(settings.sites, id)).join(', ') : value
}

/** The chosen document: what stands in the way of publishing it, what the release changes in it, and its actions. */
function VersionPanel({ release: r, doc, open, canWrite, errors, review, typeTitle, onRemoved }: {
  release: ReleaseDetails; doc: ReleaseDoc; open: boolean; canWrite: boolean; errors: ValidationIssue[]; review: boolean; typeTitle: string; onRemoved: () => void
}) {
  const p = useProject()
  const navigate = useNavigate()
  const [, setPersp] = usePerspective(p.pid, p.ds)
  const v = useQuery({ queryKey: releaseKeys.version(p.pid, p.ds, r.id, doc.id), queryFn: () => releasesApi(p.pid, p.ds).version(r.id, doc.id) })
  const fields = useMemo(() => new Map((p.schema.types.find((t) => t.name === doc.type)?.fields ?? []).map((f) => [f.name, f])), [p.schema, doc.type])
  const fieldName = (path: string) => { const top = path.split(/[.[]/)[0]; return top ? SYSTEM_LABEL[top] ?? fieldTitle(fields.get(top) ?? { name: top }) : 'The document' }
  const edit = () => { if (open) setPersp(r.id); navigate(p.to('content', doc.type, doc.id)) }
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Remove from the release?', description: 'The changes made in this release are dropped. The draft and the published document stay as they are.', confirmLabel: 'Remove', destructive: true }))) return
    try { await releasesApi(p.pid, p.ds).removeVersion(r.id, doc.id); toast.success('Removed from the release'); onRemoved() } catch (e) { toastError(e) }
  }
  return (
    <div className="min-w-0 space-y-4 p-4 sm:p-5" data-testid="version-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{doc.title || 'Untitled'}</h3>
          <p className="text-sm text-muted-foreground">{typeTitle} · edited <TimeAgo date={doc.updatedAt} /></p>
        </div>
        <div className="flex shrink-0 gap-2">
          {canWrite && <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={remove}><Trash2 />Remove from release</Button>}
          <Button size="sm" variant="outline" onClick={edit}><FilePen />{canWrite ? 'Edit in the editor' : 'Open in the editor'}</Button>
        </div>
      </div>
      {errors.length > 0 && (
        <Notice tone="bad" role="status" icon={AlertCircle} title="It would not publish" data-testid="version-errors">
          <ul className="space-y-1">{errors.slice(0, 8).map((e, i) => <li key={i}>{e.path ? <><span className="font-medium text-foreground">{fieldName(e.path)}</span>: </> : null}{e.message}</li>)}</ul>
          {errors.length > 8 && <p>and {errors.length - 8} more</p>}
        </Notice>
      )}
      {review && <Notice tone="violet" size="sm" icon={UserRoundSearch}>An approver has to approve exactly this content before the release can go live.</Notice>}
      {doc.outdated && open && <Notice tone="warn" size="sm" icon={TriangleAlert} title="Outdated" data-testid="version-outdated">The published document changed after it was added to this release. Publishing overwrites that change.</Notice>}
      {v.error ? <ErrorState error={v.error} onRetry={() => v.refetch()} />
        : !v.data ? <div className="space-y-3" aria-busy="true" aria-label="Loading the changes">{[0, 1].map((i) => <Skeleton key={i} className="h-24 rounded-lg" />)}</div>
        : doc.action === 'unpublish' ? <p className="text-sm text-muted-foreground">{open ? 'The release takes this document offline. Its content moves back to a draft.' : 'The release took this document offline. Its content moved back to a draft.'}</p>
        : <Changes version={v.data} isNew={doc.status === 'new'} live={!!r.publishedAt} fields={fields} />}
    </div>
  )
}

function Changes({ version: v, isNew, live, fields }: { version: Version; isNew: boolean; live: boolean; fields: ReadonlyMap<string, { name: string; title?: string }> }) {
  const p = useProject()
  const rows = useMemo(() => fieldDiff(v.base ?? {}, v.document ?? {}, [...fields.keys()]).filter((c) => c.changed), [v, fields])
  // Settings such as the websites are no fields, so the list above leaves them out.
  const settings = useMemo(() => [...new Set(v.diff.map((c) => c.path.split(/[.[]/)[0]))].filter((k) => k in SYSTEM_LABEL && (!isNew || v.document?.[k] !== undefined))
    .map((k) => ({ key: k, before: settingValue(p.project, k, v.base?.[k]), after: settingValue(p.project, k, v.document?.[k]) })), [v, isNew, p.project])
  const all = [...rows, ...settings]
  const refs = useDiffRefs(all)
  if (!all.length) return <p className="text-sm text-muted-foreground">{live ? 'The release published it as it already was.' : 'No changes against the published version.'}</p>
  const n = `${all.length} field${all.length === 1 ? '' : 's'}`
  const sides = live ? { before: 'Before the release', after: 'After it' } : { before: 'Published', after: 'In this release' }
  return (
    <div className="space-y-3">
      <p className="text-sm" data-testid="version-summary">
        <span className="font-medium">{isNew ? `${n} filled in` : `${n} changed`}</span>
        <span className="text-muted-foreground">{isNew ? (live ? '. The release published it for the first time.' : '. It is not published yet.') : live ? ', compared with what was live before the release.' : ', compared with the published version.'}</span>
      </p>
      {isNew ? (
        // Nothing to compare with: its content as it is, one line per field, not a wall of additions.
        <dl className="divide-y rounded-lg border" data-testid="version-content">
          {all.map((c) => (
            <div key={c.key} className="grid gap-x-4 gap-y-1 px-4 py-2.5 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <dt className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{SYSTEM_LABEL[c.key] ?? fieldTitle(fields.get(c.key) ?? { name: c.key })}</dt>
              <dd className="min-w-0 **:text-foreground"><FieldValue value={c.after} field={fields.get(c.key) as DiffField | undefined} refs={refs} /></dd>
            </div>
          ))}
        </dl>
      ) : <FieldChangeList layout="cards" idPrefix="release" max={Infinity} refs={refs} sides={sides} changes={all.map((c) => {
        const field = fields.get(c.key) as DiffField | undefined
        return {
          key: c.key, label: SYSTEM_LABEL[c.key] ?? fieldTitle(fields.get(c.key) ?? { name: c.key }), before: c.before, after: c.after, field,
          richText: (part) => <PtDiffView before={part.before} after={part.after} field={part.field} refs={refs} sides={sides} />,
        }
      })} />}
    </div>
  )
}
