// The Intro widget (src/dashboards/widgets/intro.ts): a full-width banner at the top of a project or organization
// dashboard. The text and the buttons come from the placed widget's settings; the image from the widget's data
// provider, which resolves the asset with the viewer's permissions (a viewer who cannot read it gets no image, and the
// banner closes up to one column). The body is the Text widget's Markdown (./TextMarkdown.tsx: never raw HTML).
// A button's link: on a project dashboard a project screen (`content/post`) or a Studio path (`/organizations`); on the
// organization dashboard a Studio path; an https:// address opens in a new tab.
import { lazy, Suspense } from 'react'
import { Link } from 'react-router'
import { ArrowRight, ExternalLink, Megaphone } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useOptionalProject } from '@/lib/project'
import { useWidgetData } from '@/lib/dashboards'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { WidgetCard } from '@/components/dashboard/WidgetCard'
import { quickLinkHref } from './quick-links'

const TextMarkdown = lazy(() => import('./TextMarkdown'))

/** A button's link, as the server checks it (src/dashboards/widgets/intro.ts INTRO_LINK). */
const LINK = /^(https:\/\/[^\s/][^\s]*|\/?[A-Za-z0-9][A-Za-z0-9._~%/?#&=+,;@!*()'-]*)$/
interface Cta { label: string; url: string }
interface IntroImage { id: string; url: string; alt: string; width: number | null; height: number | null }

const str = (v: unknown) => (typeof v === 'string' ? v : '')
/** The image at the width the banner shows it (the media routes resize; a signed address keeps its signature). */
function sized(url: string): string {
  try { const u = new URL(url, window.location.origin); u.searchParams.set('w', '1400'); return u.toString() } catch { return url }
}

export function IntroWidget({ settings }: { settings?: Record<string, unknown> }) {
  const p = useOptionalProject()
  const title = str(settings?.title)
  const eyebrow = str(settings?.eyebrow)
  const body = str(settings?.body)
  const brand = settings?.tone === 'brand'
  const layout = p && settings?.layout !== 'none' && str(settings?.image) ? (settings?.layout === 'image-left' ? 'image-left' : 'image-right') : 'none'
  const ctas = (Array.isArray(settings?.ctas) ? settings.ctas as Cta[] : []).filter((c) => c && str(c.label).trim() && LINK.test(str(c.url))).slice(0, 2)
  const q = useWidgetData<{ image: IntroImage | null }>('project', p?.pid ?? null, 'intro', { dataset: p?.ds, enabled: layout !== 'none', staleTime: 5 * 60_000 })
  const image = layout !== 'none' ? q.data?.image ?? null : null
  // While the image loads its place is kept; an image the viewer may not see closes the banner up to one column.
  const withImage = layout !== 'none' && (q.isLoading || !!image)
  return (
    <WidgetCard id="dashboard-intro" title={title || 'Intro'} icon={Megaphone} headless flush
      empty={!title.trim() ? 'No title yet. Write the intro in Edit dashboard.' : undefined}
      className={cn(brand && 'border-primary/25 bg-gradient-to-br from-primary/[0.09] via-primary/[0.03] to-card dark:from-primary/[0.18] dark:via-primary/[0.06]')}>
      <div className="@container" data-testid="dashboard-intro-body" data-tone={brand ? 'brand' : 'default'} data-layout={withImage ? layout : 'none'}>
        <div className={cn('grid gap-6 p-6 sm:p-8', withImage && '@3xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] @3xl:items-center @3xl:gap-10')}>
          <div className={cn('min-w-0', withImage && layout === 'image-left' && '@3xl:order-2')}>
            {eyebrow && <p className="mb-2 text-xs font-semibold tracking-wider text-primary uppercase" data-testid="dashboard-intro-eyebrow">{eyebrow}</p>}
            {/* The card's heading (for screen readers) is the title; this is its visible form. */}
            <p aria-hidden className="text-2xl leading-tight font-semibold tracking-tight text-balance @3xl:text-[1.75rem]" data-testid="dashboard-intro-title">{title}</p>
            {body.trim() && (
              <div className="mt-3 max-w-prose text-muted-foreground [&_a]:font-medium [&_strong]:text-foreground">
                <Suspense fallback={<Skeleton className="h-12" />}><TextMarkdown text={body} /></Suspense>
              </div>
            )}
            {ctas.length > 0 && (
              <div className="mt-5 flex flex-wrap gap-2" data-testid="dashboard-intro-ctas">
                {ctas.map((c, i) => <CtaButton key={`${i}-${c.url}`} cta={c} primary={i === 0} to={p?.to} />)}
              </div>
            )}
          </div>
          {withImage && (
            <div className={cn('relative min-w-0 overflow-hidden rounded-lg border bg-muted shadow-xs', layout === 'image-left' && '@3xl:order-1')}>
              {image
                ? <img src={sized(image.url)} alt={image.alt} width={image.width ?? undefined} height={image.height ?? undefined} loading="lazy" decoding="async"
                    className="aspect-[16/10] size-full object-cover" data-testid="dashboard-intro-image" />
                : <Skeleton className="aspect-[16/10] w-full rounded-none" />}
            </div>
          )}
        </div>
      </div>
    </WidgetCard>
  )
}

function CtaButton({ cta, primary, to }: { cta: Cta; primary: boolean; to?: (...segs: string[]) => string }) {
  const external = cta.url.startsWith('https://')
  const variant = primary ? 'default' : 'outline'
  if (external) {
    return (
      <Button asChild variant={variant}>
        <a href={cta.url} target="_blank" rel="noopener noreferrer" data-testid="dashboard-intro-cta">{cta.label}<ExternalLink aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>
      </Button>
    )
  }
  return (
    <Button asChild variant={variant}>
      <Link to={to ? quickLinkHref(cta.url, to) : `/${cta.url.replace(/^\//, '')}`} data-testid="dashboard-intro-cta">{cta.label}{primary && <ArrowRight aria-hidden />}</Link>
    </Button>
  )
}
