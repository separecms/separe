// TES-785: a document at a glance without opening it: the ⌘K palette shows it beside the results on → (from 1024 px
// wide). One request (the document's info, cached with the editor's). The card is the hook for Space peek in lists
// (TES-788): it needs only the document's id and type.
import { AlertCircle, Check, Link2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useDocInfo } from '@/lib/queries'
import { namedType, baseId } from '@/lib/schema'
import { display, mediaRef, TITLE_FIELDS } from '@/lib/preview'
import { typeIcon } from '@/lib/icons'
import { ago, fullDate } from '@/lib/time'
import { describeError } from '@/lib/api'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge } from './common'
import { RefImage } from '@/components/media/RefImage'

const TEXT_FIELDS = ['description', 'excerpt', 'summary', 'subtitle', 'lead', 'intro']

export function DocumentPeekCard({ id, type, title }: { id: string; type: string; title?: string }) {
  const p = useProject()
  const info = useDocInfo(p.papi, p.pid, p.ds, baseId(id))
  const t = namedType(p.schema, type)
  const Icon = typeIcon(t)
  const doc = info.data ? (info.data.draft ?? info.data.published) : null
  const name = (doc && TITLE_FIELDS.map((f) => display(doc[f], p.defaultLocale)).find(Boolean)) || title || 'Untitled'
  const text = doc ? TEXT_FIELDS.map((f) => display(doc[f], p.defaultLocale)).find((s) => s && s.length > 0) : ''
  const slug = doc?.slug && typeof doc.slug === 'object' ? String((doc.slug as { current?: unknown }).current ?? '') : typeof doc?.slug === 'string' ? doc.slug : ''
  const media = doc ? mediaRef(doc.image ?? doc.mainImage ?? doc.coverImage ?? doc.featuredImage) : null
  const updated = doc?._updatedAt as string | undefined
  const errors = info.data?.validation.errors.length ?? 0
  const warnings = info.data?.validation.warnings.length ?? 0
  return (
    <section className="flex h-full min-w-0 flex-col gap-3 p-4 text-sm" aria-label={`Preview of ${name}`} data-testid="palette-peek" data-id={baseId(id)}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="size-3.5" />{t?.title ?? type}</div>
      {info.isLoading ? (
        <div className="space-y-2" aria-busy><Skeleton className="h-5 w-3/4" /><Skeleton className="h-3 w-1/2" /><Skeleton className="h-24 w-full" /></div>
      ) : info.error ? (
        <p className="text-xs text-destructive" role="alert">{describeError(info.error).title}</p>
      ) : (
        <>
          <h3 className="line-clamp-2 text-base font-semibold leading-snug" data-testid="palette-peek-title">{name}</h3>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {info.data && <StatusBadge status={info.data.status} />}
            {updated && <span title={fullDate(updated)}>Edited {ago(updated)}</span>}
          </div>
          {media?.url ? <img src={media.url} alt="" className="aspect-video w-full rounded-md border object-cover" />
            : media?.ref ? <RefImage pid={p.pid} ds={p.ds} assetRef={media.ref} params="w=480&h=270&fit=crop&auto=format" alt="" className="aspect-video w-full rounded-md border object-cover" /> : null}
          {text && <p className="line-clamp-4 text-muted-foreground">{text}</p>}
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
    </section>
  )
}
