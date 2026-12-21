// TES-640, TES-725: the project dashboard's Quick links widget. Its links are the placed widget's settings
// (`settings.links`, set in Edit dashboard or with PUT /v1/dashboards/project/<id>/definition); a widget that sets none
// shows the project's earlier links or the defaults (src/dashboards/settings.ts). Everyone who sees the dashboard
// sees them. Agents read them with get_widget_data { widget: "quick-links" }.
import { Link } from 'react-router'
import { ArrowRight, ExternalLink, Link2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { DEFAULT_QUICK_LINKS, QUICK_LINK_URL, type QuickLink } from '@/lib/dashboards'
import { WidgetCard, widgetRowLinkClass } from '@/components/dashboard/WidgetCard'

/**
 * Where a quick link inside the Studio goes: a Studio path as it is; a project screen (`content/post?view=x#y`) as the
 * project's path of its segments, with the query and the hash kept as written (p.to encodes each segment).
 */
export function quickLinkHref(url: string, to: (...segs: string[]) => string): string {
  if (url.startsWith('/')) return url
  const i = url.search(/[?#]/)
  const path = i < 0 ? url : url.slice(0, i)
  return to(...path.split('/').filter(Boolean)) + (i < 0 ? '' : url.slice(i))
}

const valid = (l: unknown): l is QuickLink => !!l && typeof (l as QuickLink).label === 'string' && typeof (l as QuickLink).url === 'string' && QUICK_LINK_URL.test((l as QuickLink).url)

/** The links of this widget: its own, else the project's earlier ones, else the defaults. */
export function quickLinksOf(settings: Record<string, unknown> | undefined, legacy: unknown): QuickLink[] {
  const own = settings?.links
  return (Array.isArray(own) ? own : Array.isArray(legacy) ? legacy : DEFAULT_QUICK_LINKS).filter(valid)
}

/** The project's links: project screens, other Studio pages, web addresses in a new tab. */
export function QuickLinksWidget({ settings }: { settings?: Record<string, unknown> }) {
  const p = useProject()
  const links = quickLinksOf(settings, (p.project.settings.dashboard as { quickLinks?: unknown } | undefined)?.quickLinks)
  const admin = p.can('admin')
  return (
    <WidgetCard id="dashboard-quick-links" title="Quick links" icon={Link2} flush
      empty={!links.length && (admin ? 'No links yet. Add the screens and sites your team opens often in Edit dashboard.' : 'No links yet. A project admin can add the screens and sites you open often.')}>
      <div className="@container">
      <ul className="grid grid-cols-1 divide-y @sm:grid-cols-2 @sm:divide-y-0" data-testid="dashboard-quick-links">
        {links.map((l, i) => {
          const external = /^https?:\/\//.test(l.url)
          const inner = <><span className="min-w-0 flex-1 truncate text-sm font-medium">{l.label}</span>{external ? <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}</>
          return (
            <li key={`${i}-${l.url}`} className="@sm:border-b">
              {external
                ? <a href={l.url} target="_blank" rel="noopener noreferrer" className={widgetRowLinkClass}>{inner}<span className="sr-only"> (opens in a new tab)</span></a>
                : <Link to={quickLinkHref(l.url, p.to)} className={widgetRowLinkClass}>{inner}</Link>}
            </li>
          )
        })}
      </ul>
      </div>
    </WidgetCard>
  )
}
