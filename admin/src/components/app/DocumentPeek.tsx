// TES-785: a document at a glance without opening it: the ⌘K palette shows it beside the results on → (from 1024 px
// wide). TES-788: the same card is Peek (Space in lists, Tasks, a release and the calendar; PeekHost.tsx) with the
// document's main fields and the actions of the action registry under it. One request: the document's info, cached
// with the editor's (a hover preloads it, so the card usually opens at once). It needs only the document's id and type.
import type { ReactNode } from 'react'
import { AlertCircle, Check, Link2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useDocInfo } from '@/lib/queries'
import { namedType, baseId } from '@/lib/schema'
import { display, mediaRef, TITLE_FIELDS, titleFieldOf } from '@/lib/preview'
import { typeIcon } from '@/lib/icons'
import { ago, fullDate } from '@/lib/time'
import { describeError } from '@/lib/api'
import { sentenceCase } from '@/lib/labels'
import type { Doc, FieldDef, TypeDef } from '@/lib/types'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState, StatusBadge } from './common'
import { RefImage } from '@/components/media/RefImage'

const TEXT_FIELDS = ['description', 'excerpt', 'summary', 'subtitle', 'lead', 'intro']
/** Field types whose value reads well on one line. */
const SHORT_TYPES = new Set(['string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email', 'slug', 'color'])
const MAX_FIELDS = 6

/** A field's value in a few words ('' when it has none): an option's title, Yes/No, a date. */
function shortValue(f: FieldDef, v: unknown, locale: string): string {
  if (v === undefined || v === null || v === '') return ''
  if (f.type === 'boolean') return v === true ? 'Yes' : v === false ? 'No' : ''
  const list = f.options?.list as ({ title?: string; value?: unknown } | string)[] | undefined
  const opt = Array.isArray(list) ? list.find((o) => (typeof o === 'string' ? o === v : o?.value === v)) : undefined
  if (opt && typeof opt === 'object' && opt.title) return opt.title
  if ((f.type === 'datetime' || f.type === 'date') && typeof v === 'string') return f.type === 'datetime' ? fullDate(v) : v
  const s = display(v, locale)
  return s.length > 140 ? `${s.slice(0, 140)}…` : s
}

/**
 * The fields a peek shows: the preview's own fields first, then the type's other short fields, without the title, the
 * text already shown, images and hidden fields.
 */
export function peekFields(t: TypeDef | undefined, doc: Doc, locale: string, skip: string[]): { name: string; label: string; value: string }[] {
  if (!t) return []
  const preferred = Object.values(t.preview?.select ?? {}).filter((x): x is string => typeof x === 'string' && /^[A-Za-z_]\w*$/.test(x))
  const order = [...preferred.map((n) => t.fields.find((f) => f.name === n)).filter((f): f is FieldDef => !!f), ...t.fields]
  const out: { name: string; label: string; value: string }[] = []
  const seen = new Set(skip)
  for (const f of order) {
    if (out.length >= MAX_FIELDS) break
    if (seen.has(f.name) || f.hidden === true || f.name.startsWith('_') || !SHORT_TYPES.has(f.type)) continue
    seen.add(f.name)
    const value = shortValue(f, doc[f.name], locale)
    if (value) out.push({ name: f.name, label: f.title ?? sentenceCase(f.name), value })
  }
  return out
}

export function DocumentPeekCard({ id, type, title, testId = 'palette-peek', fields = false, actions }: {
  id: string
  type: string
  title?: string
  /** `palette-peek` (the palette's preview) or `document-peek` (Peek). */
  testId?: string
  /** Show the type's main fields (Peek). */
  fields?: boolean
  /** Buttons under the card (Peek: Open, Publish). */
  actions?: ReactNode
}) {
  const p = useProject()
  const info = useDocInfo(p.papi, p.pid, p.ds, baseId(id))
  const t = namedType(p.schema, type)
  const Icon = typeIcon(t)
  const doc = info.data ? (info.data.draft ?? info.data.published) : null
  const titleField = doc ? [titleFieldOf(t)?.name, ...TITLE_FIELDS].find((f) => f && display(doc[f], p.defaultLocale)) : undefined
  const name = (doc && titleField ? display(doc[titleField], p.defaultLocale) : '') || title || 'Untitled'
  const textField = doc ? TEXT_FIELDS.find((f) => display(doc[f], p.defaultLocale).length > 0) : undefined
  const text = doc && textField ? display(doc[textField], p.defaultLocale) : ''
  const slug = doc?.slug && typeof doc.slug === 'object' ? String((doc.slug as { current?: unknown }).current ?? '') : typeof doc?.slug === 'string' ? doc.slug : ''
  const media = doc ? mediaRef(doc.image ?? doc.mainImage ?? doc.coverImage ?? doc.featuredImage) : null
  const updated = doc?._updatedAt as string | undefined
  const errors = info.data?.validation.errors.length ?? 0
  const warnings = info.data?.validation.warnings.length ?? 0
  const main = fields && doc ? peekFields(t, doc, p.defaultLocale, [...TITLE_FIELDS, ...(titleField ? [titleField] : []), ...(textField ? [textField] : []), 'slug']) : []
  return (
    <section className="flex h-full min-w-0 flex-col gap-3 p-4 text-sm" aria-label={`Preview of ${name}`} data-testid={testId} data-id={baseId(id)}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="size-3.5" />{t?.title ?? type}</div>
      {info.isLoading ? (
        <div className="space-y-2" aria-busy><Skeleton className="h-5 w-3/4" /><Skeleton className="h-3 w-1/2" /><Skeleton className="h-24 w-full" /></div>
      ) : info.error ? (
        fields ? <ErrorState size="compact" error={info.error} onRetry={() => info.refetch()} /> : <p className="text-xs text-destructive" role="alert">{describeError(info.error).title}</p>
      ) : (
        <>
          <h3 className="line-clamp-2 text-base font-semibold leading-snug [overflow-wrap:anywhere]" data-testid={`${testId}-title`}>{name}</h3>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {info.data && <StatusBadge status={info.data.status} />}
            {updated && <span title={fullDate(updated)} data-testid={`${testId}-updated`}>Edited {ago(updated)}</span>}
          </div>
          {media?.url ? <img src={media.url} alt="" className="aspect-video w-full rounded-md border object-cover" />
            : media?.ref ? <RefImage pid={p.pid} ds={p.ds} assetRef={media.ref} params="w=480&h=270&fit=crop&auto=format" alt="" className="aspect-video w-full rounded-md border object-cover" /> : null}
          {text && <p className="line-clamp-4 text-muted-foreground">{text}</p>}
          {main.length > 0 && (
            <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs" data-testid={`${testId}-fields`}>
              {main.map((f) => <div key={f.name} className="contents"><dt className="truncate text-muted-foreground">{f.label}</dt><dd className="line-clamp-2 [overflow-wrap:anywhere]">{f.value}</dd></div>)}
            </dl>
          )}
          <dl className="mt-auto grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t pt-3 text-xs">
            {slug && <><dt className="text-muted-foreground">Slug</dt><dd className="truncate font-mono">{slug}</dd></>}
            <dt className="text-muted-foreground">ID</dt><dd className="truncate font-mono">{baseId(id)}</dd>
            <dt className="text-muted-foreground">Validation</dt>
            <dd className="flex items-center gap-1">{errors ? <><AlertCircle className="size-3 text-destructive" />{errors} error{errors === 1 ? '' : 's'}</> : <><Check className="size-3" />{warnings ? `${warnings} warning${warnings === 1 ? '' : 's'}` : 'Valid'}</>}</dd>
            <dt className="text-muted-foreground">Referenced by</dt>
            <dd className="flex items-center gap-1"><Link2 className="size-3" />{info.data?.referencedBy.length ?? 0}</dd>
          </dl>
        </>
      )}
      {actions && !info.error && <div className="flex flex-wrap gap-2 border-t pt-3">{actions}</div>}
    </section>
  )
}
