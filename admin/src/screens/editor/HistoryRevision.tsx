// TES-950: one revision of a document's History: what happened and when, who did it, and its changes field by field.
// By default against the version before it ("What changed": this edit alone, or the edits of a group together), or
// against the current version. The changes are the shared list of the reviews (components/app/FieldDiff.tsx): the parts
// of an object or a list that changed, words marked in texts, rich text block by block (PtDiffView). Restore brings
// back the whole version; Restore field and Restore block take the value this revision holds, in both comparisons.
import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Braces, FileX2, Hash, HistoryIcon, Loader2, MoreHorizontal, RotateCcw, SearchX } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { fieldDiff } from '@/lib/diff'
import { useDiffRefs } from '@/lib/diff-refs'
import { isCreation, kindOfRevision, type HistoryEntry } from '@/lib/history'
import { useProject } from '@/lib/project'
import { fieldTitle } from '@/lib/schema'
import { ago, fullDate, timeOnly } from '@/lib/time'
import type { Doc, TypeDef } from '@/lib/types'
import { sameValue, type DiffField } from '@/lib/value-diff'
import { BackButton } from '@/components/app/BackButton'
import { ClipText } from '@/components/app/ClipTip'
import { confirmDialog } from '@/components/app/confirm'
import { EmptyState, ErrorState, copy } from '@/components/app/common'
import { FieldChangeList, FieldValue, type DiffSides } from '@/components/app/FieldDiff'
import { TONE_TEXT } from '@/components/app/ToneBadge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { WRITER_ICON, WRITER_WORD } from './HistoryTimeline'
import type { RestorePart, WhoOf } from './HistoryView'
import { PtDiffView } from './PtDiffView'

export type Against = 'before' | 'current'
const gone = (e: unknown) => e instanceof ApiError && e.status === 404
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export function HistoryRevision({ id, typeDef, rev, entry, listed, timeOf, currentRev, current, canWrite, who, against, onAgainst, onOpen, onRestore, onRestorePart, onBack }: {
  id: string; typeDef: TypeDef; rev: string
  /** The revision in the timeline (a group of edits: all of them); null for one the timeline does not list. */ entry: HistoryEntry | null
  /** The timeline is loaded. */ listed: boolean
  /** When each listed revision was written. */ timeOf: ReadonlyMap<string, string>
  currentRev?: string; current: Doc; canWrite: boolean; who: WhoOf; against: Against; onAgainst: (v: Against) => void
  onOpen: (rev: string) => void; onRestore: (rev: string) => void; onRestorePart: (rev: string, part: RestorePart) => Promise<void>; onBack: () => void
}) {
  const p = useProject()
  const head = entry?.head ?? null
  const removed = !!head?.deleted
  const previous = entry?.previous ?? null
  const read = (r: string | null, enabled: boolean) => ({ queryKey: ['revision', p.pid, p.ds, id, r], enabled: enabled && !!r, staleTime: 5 * 60_000, retry: (n: number, e: unknown) => !gone(e) && n < 2, queryFn: () => p.papi.revision(p.ds, id, r!) })
  const snap = useQuery(read(rev, listed && !removed))
  const base = useQuery(read(previous, listed && !removed))

  const back = <BackButton className="-ml-2 @2xl/history:hidden" onClick={onBack}>All revisions</BackButton>
  const state = (name: string, body: ReactNode) => <div className="flex h-full flex-col gap-3 overflow-y-auto p-4" data-testid="history-compare" data-state={name}>{back}{body}</div>

  if (removed && head) {
    const kind = kindOfRevision(head.kind)
    return state('removed', (
      <EmptyState icon={FileX2} title={kind.label} action={previous && timeOf.has(previous) ? <Button variant="outline" size="sm" onClick={() => onOpen(previous)} data-testid="history-open-previous">Open the version before</Button> : undefined}>
        {(kind.removed ?? 'This version was removed.').replace(/\.$/, '')} by {who(head).name}, {fullDate(head.createdAt)}. This step holds no content of its own.
      </EmptyState>
    ))
  }
  if (snap.error) {
    return gone(snap.error)
      ? state('not-found', <EmptyState icon={SearchX} title="Revision not found">This document has no revision <span className="font-mono [overflow-wrap:anywhere]">{rev}</span>. Old revisions are removed after a while (Settings › Data retention).</EmptyState>)
      : state('error', <ErrorState size="compact" error={snap.error} onRetry={() => snap.refetch()} />)
  }
  if (!snap.data) return state('loading', <div className="flex justify-center p-10"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading the revision" /></div>)
  return <Loaded {...{ id, typeDef, rev, entry, timeOf, currentRev, current, canWrite, who, against, onAgainst, onRestore, onRestorePart, back, previous }} doc={snap.data}
    before={base.data ?? null} beforeState={previous ? (base.data ? 'ready' : gone(base.error) ? 'missing' : base.error ? 'error' : 'loading') : 'none'} beforeError={base.error} onRetry={() => base.refetch()} />
}

function Loaded({ typeDef, rev, doc, entry, before, beforeState, beforeError, onRetry, previous, timeOf, currentRev, current, canWrite, who, against, onAgainst, onRestore, onRestorePart, back }: {
  typeDef: TypeDef; rev: string; doc: Doc; entry: HistoryEntry | null; before: Doc | null; beforeState: 'ready' | 'loading' | 'missing' | 'error' | 'none'; beforeError: unknown; onRetry: () => void
  previous: string | null; timeOf: ReadonlyMap<string, string>; currentRev?: string; current: Doc; canWrite: boolean; who: WhoOf; against: Against; onAgainst: (v: Against) => void
  onRestore: (rev: string) => void; onRestorePart: (rev: string, part: RestorePart) => Promise<void>; back: ReactNode
}) {
  const [onlyChanged, setOnlyChanged] = useState(true)
  const [restoring, setRestoring] = useState<string | null>(null)
  const head = entry?.head ?? null
  const kind = kindOfRevision(head?.kind ?? 'edit')
  const at = head?.createdAt ?? (doc._updatedAt as string | undefined)
  const when = at ? fullDate(at) : 'an earlier time'
  const count = (entry?.rest.length ?? 0) + 1
  const order = useMemo(() => typeDef.fields.map((f) => f.name), [typeDef])
  const defs = useMemo(() => new Map(typeDef.fields.map((f) => [f.name, f])), [typeDef])
  const nameOf = (key: string) => fieldTitle(defs.get(key) ?? { name: key })

  // What restoring would change: this version against the current one, whatever is compared below.
  const toCurrent = useMemo(() => fieldDiff(doc, current, order), [doc, current, order])
  const restorable = useMemo(() => new Set(toCurrent.filter((r) => r.changed).map((r) => r.key)), [toCurrent])
  const isCurrent = rev === currentRev

  // Nothing before it: a new document shows everything it was created with, a publish everything that went live.
  const created = beforeState === 'none' && !!entry && isCreation(entry, doc._createdAt)
  const fromNothing = beforeState === 'none' && !!entry && (created || head?.kind === 'publish')
  const comparable = against === 'current' || beforeState === 'ready' || fromNothing
  const rows = useMemo(() => (against === 'current' ? toCurrent : before || fromNothing ? fieldDiff(before ?? {}, doc, order) : []), [against, toCurrent, before, fromNothing, doc, order])
  const changed = rows.filter((r) => r.changed).length
  const visible = useMemo(() => rows.filter((r) => !onlyChanged || r.changed), [rows, onlyChanged])
  const refs = useDiffRefs(visible)
  const sides: DiffSides = against === 'current' ? { before: 'This version', after: 'Current' } : { before: 'Before', after: 'After' }

  const restore = async () => {
    const names = [...restorable].map(nameOf)
    const ok = await confirmDialog({
      title: 'Restore this version?', confirmLabel: 'Restore',
      description: <>The draft becomes the whole version from {when}. {plural(names.length, 'field')} {names.length === 1 ? 'changes' : 'change'}: <span className="text-foreground [overflow-wrap:anywhere]">{names.slice(0, 8).join(', ')}{names.length > 8 ? ` and ${names.length - 8} more` : ''}</span>. Edits made since then leave the draft and stay in the history. Nothing is published.</>,
    })
    if (ok) onRestore(rev)
  }
  const restoreField = async (key: string) => {
    const name = nameOf(key)
    const empty = doc[key] === undefined || doc[key] === null || doc[key] === ''
    if (!(await confirmDialog({ title: <>Restore “{name}”?</>, confirmLabel: 'Restore field',
      description: <>{empty ? <>This field was empty in the version from {when}, so it is emptied in the draft.</> : <>The draft gets the value this field has in the version from {when}.</>} The other fields stay as they are, and nothing is published.</> }))) return
    setRestoring(key)
    try { await onRestorePart(rev, { fields: [key] }) } finally { setRestoring(null) }
  }

  const w = head && who(head)
  const Icon = w && WRITER_ICON[w.kind]
  const facts = [
    ...(w?.facts ?? []),
    ...(count > 1 && entry ? [{ label: 'Edits', value: `${count}, from ${timeOnly(entry.from)} to ${timeOnly(entry.to)}` }] : []),
  ]
  const since = previous && timeOf.get(previous)
  return (
    <section className="@container/revision flex h-full min-h-0 flex-col" data-testid="history-compare" data-state="ready" data-against={against} aria-labelledby="history-compare-h">
      <header className="shrink-0 border-b px-4 py-3" data-testid="history-header">
        {back}
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 pt-1">
            <h3 id="history-compare-h" className="text-base leading-6 font-semibold"><span className={cn(kind.tone && TONE_TEXT[kind.tone])}>{created ? 'Created' : head ? kind.label : 'Version'}</span>{at && <> <time dateTime={at} className="inline-block">{fullDate(at)}</time></>}</h3>
            {at && <span className="text-sm text-muted-foreground">{ago(at)}</span>}
            {isCurrent && <Badge variant="secondary" className="self-center">Current</Badge>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {canWrite && !isCurrent && <Button size="sm" onClick={restore} disabled={!restorable.size} aria-label="Restore this version" title={restorable.size ? undefined : 'The current version is the same'} data-testid="history-restore"><RotateCcw /><span>Restore<span className="@max-xl/revision:hidden"> this version</span></span></Button>}
            {/* TES-748: for developers, out of the way */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="icon-sm" variant="outline" aria-label="More revision actions" title="More revision actions" data-testid="history-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onSelect={() => copy(JSON.stringify(doc, null, 2), 'JSON copied')} data-testid="history-copy-json"><Braces />Copy JSON</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => copy(rev, 'Revision id copied')}><Hash />Copy revision id<span className="ml-auto max-w-20 truncate font-mono text-xs text-muted-foreground">{rev.slice(0, 8)}</span></DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {w && Icon && <p className="mt-1 flex min-w-0 items-center gap-1.5 text-sm" data-testid="history-writer"><Icon className="size-4 shrink-0 text-muted-foreground" aria-label={WRITER_WORD[w.kind]} /><ClipText>{w.name}</ClipText></p>}
        {facts.length > 0 && (
          <dl className="mt-1.5 flex min-w-0 flex-wrap gap-x-5 gap-y-0.5 text-xs" data-testid="history-facts">
            {facts.map((f) => <div key={f.label} className="flex max-w-full min-w-0 gap-1.5"><dt className="shrink-0 text-muted-foreground">{f.label}</dt><dd className="min-w-0"><ClipText>{f.value}</ClipText></dd></div>)}
          </dl>
        )}
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" tabIndex={-1}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <ToggleGroup type="single" variant="outline" size="sm" value={against} onValueChange={(v) => { if (v) onAgainst(v as Against) }} aria-label="Compare with">
            <ToggleGroupItem value="before" className="px-3" data-testid="history-against-before">{count > 1 ? 'What these edits changed' : 'What this changed'}</ToggleGroupItem>
            <ToggleGroupItem value="current" className="px-3" data-testid="history-against-current">Against current</ToggleGroupItem>
          </ToggleGroup>
          {comparable && <Label className="flex items-center gap-2 text-xs font-normal"><Switch checked={onlyChanged} onCheckedChange={setOnlyChanged} />Only changed fields</Label>}
        </div>
        {comparable && (
          <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground" data-testid="history-summary">
            {against === 'current' ? (changed ? `${plural(changed, 'field')} ${changed === 1 ? 'differs' : 'differ'} from the current version` : 'Identical to the current version')
              : changed ? `${plural(changed, 'field')} ${fromNothing ? (created ? 'filled in' : 'published') : 'changed'}` : kind.note ?? 'No field changed'}
          </span>{against === 'before' && (created ? '. The document was created here.' : fromNothing ? '. No earlier published version is kept.' : since ? `, compared with ${head?.version === 'published' ? 'the published version' : 'the version'} from ${fullDate(since)}` : '')}</p>
        )}
        {!comparable && (beforeState === 'loading' ? <div className="flex justify-center p-10" data-testid="history-before-loading"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading the version before" /></div>
          : beforeState === 'error' ? <ErrorState size="compact" error={beforeError} onRetry={onRetry} />
          : <EmptyState variant="card" icon={HistoryIcon} title={entry ? 'The version before is no longer kept' : 'This version is older than the list'} data-testid="history-before-missing"
              action={<Button variant="outline" size="sm" onClick={() => onAgainst('current')}>Compare with the current version</Button>}>What changed here cannot be shown. You can still compare this version with the current one and restore it.</EmptyState>)}
        {comparable && visible.length > 0 && (
          <FieldChangeList layout="cards" idPrefix="history" max={Infinity} refs={refs} sides={sides} changes={visible.map((d) => {
            const field = defs.get(d.key) as DiffField | undefined
            return {
              key: d.key, label: nameOf(d.key), before: d.before, after: d.after, field,
              badge: d.changed ? undefined : <span className="shrink-0 text-xs font-normal text-muted-foreground">Unchanged</span>,
              content: d.changed ? undefined : <FieldValue value={d.after} field={field} refs={refs} />,
              // Restoring always takes this revision's value: offered where the current one is another.
              action: canWrite && d.changed && restorable.has(d.key) ? (
                <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" disabled={restoring !== null} onClick={() => restoreField(d.key)} title={`Put the value from ${when} into the draft`} aria-label={`Restore field ${nameOf(d.key)}`} data-testid="history-restore-field">
                  {restoring === d.key ? <Loader2 className="animate-spin" /> : <RotateCcw />}Restore field
                </Button>
              ) : undefined,
              // A block comes back by its key in this revision, which is the left side only against the current version.
              richText: (part) => <PtDiffView before={part.before} after={part.after} field={part.field} refs={refs} sides={sides}
                onRestoreBlock={canWrite && against === 'current' && !part.path.length && !sameValue(part.before, part.after) ? (key) => onRestorePart(rev, { block: { field: d.key, key } }) : undefined} />,
            }
          })} />
        )}
      </div>
    </section>
  )
}
