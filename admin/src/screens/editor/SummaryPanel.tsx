// The first part of the editor's sidebar (the article layout, or a form with sidebar panels): the document at a glance,
// like Gutenberg's post panel: the status, the length of the body, the last edit and who made it, the publish date or
// the scheduled publish, the URL on the website, a line per plugin view that has a score (the SEO analysis) with a
// button into its tab, then the article's image (the `image` field, by default the featured image) with its own input. Nothing here is a second copy of a field input: the dates are set in the footer, the text in the canvas.
import { useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import type { DocInfo, FieldDef, TypeDef } from '@/lib/types'
import { useProject } from '@/lib/project'
import { useProjectMembers } from '@/lib/queries'
import { ago, fullDate } from '@/lib/time'
import { formatInZone } from '@/lib/releases'
import { previewApi } from '@/lib/presentation'
import { isPrivateDocument } from '@/lib/forms'
import { StatusBadge } from '@/components/app/common'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { Button } from '@/components/ui/button'
import { PluginBoundary } from '@/components/plugins/PluginBoundary'
import { pluginIcon } from '@/components/plugins/PluginsProvider'
import type { DocumentBadgeDescription, DocumentBadgeProps, DocumentView } from '@/components/plugins/types'
import { FieldGrid } from '@/fields/Field'
import { publishDatesOf, publishedInstant } from './PublishDates'
import { useBodyText, wordsLabel } from './PageText'

export function SummaryPanel({ typeDef, id, doc, info, image, body, scheduledAt, views, onOpenView, onField, locale }: {
  typeDef: TypeDef; id: string; doc: Record<string, any>; info: DocInfo
  /** The article's image field (null: none). */
  image: FieldDef | null
  /** The article's body (null: none): its length. */
  body: FieldDef | null
  /** A pending scheduled publish. */
  scheduledAt: string | null
  /** Plugin views with a score: a line each, opening its tab. */
  views: (DocumentView & { plugin: string })[]
  onOpenView: (key: string) => void
  onField: (name: string, v: unknown) => void
  locale: string
}) {
  const p = useProject()
  const text = useBodyText(body, doc, onField)
  const versions = [info.draft, info.published].filter((d): d is NonNullable<typeof d> => !!d)
  const edited = versions.map((d) => d._updatedAt).filter(Boolean).sort().at(-1)
  const rev = info.draft?._rev ?? info.published?._rev ?? null
  // Who made the last change: the newest revision's author (the history list's names).
  const hist = useQuery({ queryKey: ['last-editor', p.pid, p.ds, id, rev], staleTime: 30_000, retry: false, queryFn: () => p.papi.history(p.ds, id) })
  const members = useProjectMembers(p.pid)
  const last = hist.data?.[0]
  const who = last ? (members.data?.find((m) => m.id === last.author)?.name || last.agent?.label || null) : null
  const dates = publishDatesOf(typeDef)
  const pubAt = dates.published ? publishedInstant(dates.published, doc[dates.published.name]) : null
  const future = !!pubAt && Date.parse(pubAt) > Date.now()
  const slugKey = useMemo(() => JSON.stringify(typeDef.fields.filter((f) => f.type === 'slug').map((f) => doc[f.name])), [typeDef, doc])
  const lang = String(doc._lang ?? locale)
  const url = useQuery({ queryKey: ['preview', p.pid, p.ds, 'summary-url', id, lang, slugKey], staleTime: 30_000, retry: false, enabled: !isPrivateDocument(typeDef, doc),
    queryFn: () => previewApi(p.pid, p.ds).doc(id, { lang }).then((r) => r.targets.find((t) => t.path) ?? null) })
  // The image field's own input (upload, library, focal point, alt text), in its compact layout for the narrow column.
  const imageDef = useMemo<FieldDef | null>(() => (image ? { ...image, group: undefined, fieldset: undefined, width: undefined } : null), [image])
  const badgeProps: DocumentBadgeProps = { id, type: typeDef.name, typeDef, document: doc, locale }
  return (
    <section aria-label="Summary" data-testid="editor-summary" className="space-y-4 border-b px-4 pt-4 pb-5">
      <dl className="space-y-2.5 text-sm">
        <Row label="Status" testId="summary-status"><StatusBadge status={info.status} /></Row>
        {body && <Row label="Length" testId="summary-words"><span className="tabular-nums">{wordsLabel(text.stats)}</span></Row>}
        <Row label="Last edited" testId="summary-edited">
          {edited ? <span title={fullDate(edited)}>{ago(edited)}{who && <span className="text-muted-foreground"> by {who}</span>}</span> : <Muted>Not saved yet</Muted>}
        </Row>
        {(dates.published || scheduledAt) && (
          <Row label={scheduledAt ? 'Scheduled' : future ? 'Publishes' : 'Published'} testId="summary-publish">
            {scheduledAt ? <span className="text-violet-700 dark:text-violet-300">{formatInZone(scheduledAt)}</span>
              : pubAt ? <span title={fullDate(pubAt)}>{fullDate(pubAt)}</span>
              : <Muted>{info.published ? 'Not set' : 'When you publish'}</Muted>}
          </Row>
        )}
        {url.data?.path && (
          <Row label="URL" testId="summary-url">
            {url.data.pageUrl && info.published
              ? <a href={url.data.pageUrl} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-0.5 truncate font-mono text-xs text-primary underline-offset-2 hover:underline" title={url.data.pageUrl}><span className="truncate">{url.data.path}</span><ArrowUpRight className="size-3 shrink-0" aria-hidden /></a>
              : <span className="block truncate font-mono text-xs" title={url.data.path}>{url.data.path}</span>}
          </Row>
        )}
        {views.map((v) => (
          <PluginBoundary key={`${v.plugin}.${v.name}`} plugin={v.plugin} where={`the “${v.title}” summary`} silent>
            <ViewLine view={v} props={badgeProps} onOpen={() => onOpenView(`${v.plugin}.${v.name}`)} />
          </PluginBoundary>
        ))}
      </dl>
      {imageDef && <div data-testid="editor-summary-image" className="pt-1"><FieldGrid fields={[imageDef]} value={doc} path="" top onFieldChange={onField} /></div>}
    </section>
  )
}

const Muted = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>

function Row({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-2" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}

const TONE: Record<NonNullable<DocumentBadgeDescription['tone']>, Tone> = { default: 'plain', success: 'ok', warning: 'warn', danger: 'bad' }

/** A plugin view's score (its own `useBadge`) and a button into its tab. */
function ViewLine({ view, props, onOpen }: { view: DocumentView & { plugin: string }; props: DocumentBadgeProps; onOpen: () => void }) {
  const d = view.useBadge!(props)
  const Icon = pluginIcon(view.icon)
  return (
    <Row label={view.title} testId={`summary-view-${view.plugin}.${view.name}`}>
      <span className="flex min-w-0 items-center gap-1.5">
        {d?.label ? <ToneBadge tone={TONE[d.tone ?? 'default'] ?? 'plain'} className="font-medium tabular-nums" title={d.title}>{d.label}</ToneBadge> : <Muted>Not checked</Muted>}
        <Button type="button" variant="ghost" size="xs" className="ml-auto text-muted-foreground" onClick={onOpen} aria-label={`Open ${view.title}`}><Icon />Open<ChevronRight /></Button>
      </span>
    </Row>
  )
}
