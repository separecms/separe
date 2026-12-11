// TES-640, TES-725: the links of the Quick links widget. A link is a screen of the project, a Studio path or a web
// address; each Quick links widget on a dashboard keeps its own list in its settings (`links`). Without one it shows the
// default links (Content, Media), or the links a project saved before dashboards had definitions
// (`settings.dashboard.quickLinks`).
import type { ProjectSettings } from '../store/types.ts'
import { isObj } from '../lib/json.ts'

export interface QuickLink { label: string; url: string }

/**
 * A quick link: a screen of this project (`content/post`, `media`), a Studio path (`/organizations`) or a web address.
 * No colon outside `http(s)://`, so no `javascript:` or other scheme gets through; `//host` is refused too.
 */
export const QUICK_LINK_URL = /^(https?:\/\/[^\s]+|\/?[A-Za-z0-9][A-Za-z0-9._~%/?#&=+,;@!*()'-]*)$/
/** The links of a widget that sets none. */
export const DEFAULT_QUICK_LINKS: QuickLink[] = [{ label: 'Content', url: 'content' }, { label: 'Media', url: 'media' }]
export const MAX_QUICK_LINKS = 12
export const QUICK_LINK_LIMITS = { label: 60, url: 500 } as const

/** What is wrong with a list of links (null: nothing). The JSON schema checks the shape; this checks each address. */
export function quickLinksProblem(v: unknown): string | null {
  if (!Array.isArray(v)) return null
  for (const [i, l] of v.entries()) {
    if (!isObj(l)) continue
    const label = typeof l.label === 'string' ? l.label.trim() : ''
    if (!label) return `links[${i}].label must not be empty`
    if (typeof l.url !== 'string' || !QUICK_LINK_URL.test(l.url.trim())) return `links[${i}].url must be a project screen (content/post), a Studio path (/organizations) or an http(s) address`
  }
  return null
}

/** The links a Quick links widget shows: its own, else the project's links from before TES-725, else the defaults. */
export function quickLinksOf(settings: Pick<ProjectSettings, 'dashboard'>, own?: unknown): QuickLink[] {
  if (Array.isArray(own)) return own as QuickLink[]
  const legacy = settings.dashboard?.quickLinks
  return Array.isArray(legacy) ? legacy : DEFAULT_QUICK_LINKS
}

/** TES-801: the project saved Quick links before TES-725; its default dashboard keeps the widget. */
export function hasLegacyQuickLinks(settings: Pick<ProjectSettings, 'dashboard'>): boolean {
  const legacy = settings.dashboard?.quickLinks
  return Array.isArray(legacy) && legacy.length > 0
}
