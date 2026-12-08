// TES-287 (audit R-21): the Studio CSP of a page under /admin/p/<project>/… carries only that project's preview
// origins (frame-src and form-action, for the Presentation tool and the editor's "Open preview"). The server names the
// project in <meta name="separe-csp-project">. After a client-side move into another project, a full navigation loads
// the page again with that project's CSP: only when the project has preview origins (or, TES-385, its own map style
// origins in connect-src), and at most once per page.
import type { ProjectSettings } from './types'

const META = 'separe-csp-project'
const GUARD = 'separe.cspReload'

/** The project whose preview origins this document's CSP carries ('' = none); undefined without a server CSP (Vite dev). */
export function documentCspProject(): string | undefined {
  const el = document.querySelector(`meta[name="${META}"]`)
  return el ? el.getAttribute('content') ?? '' : undefined
}

/** Does the project configure any origin the Studio frames or posts to (mirrors previewOrigins on the server)? */
export function hasPreviewOrigins(s: Pick<ProjectSettings, 'preview' | 'sites'> | null | undefined): boolean {
  if (!s) return false
  return !!(s.preview?.url || s.preview?.origins?.length || s.sites?.some((x) => x.url || x.previewUrl))
}

/** TES-385: does the project load its map style from its own origins (connect-src on its pages; mirrors mapOrigins on the server)? */
export function hasMapOrigins(s: Pick<ProjectSettings, 'map'> | null | undefined): boolean {
  return !!(s?.map?.style || s?.map?.origins?.length)
}

const guardKey =(pid: string) => `${pid}|${window.location.pathname}`

/** True when this page must be loaded again to get `pid`'s preview origins in its CSP. */
export function needsCspReload(pid: string, settings: Pick<ProjectSettings, 'preview' | 'sites' | 'map'> | null | undefined): boolean {
  const current = documentCspProject()
  if (current === undefined) return false
  if (current === pid) {
    try { sessionStorage.removeItem(GUARD) } catch { /* storage blocked */ }
    return false
  }
  if (!hasPreviewOrigins(settings) && !hasMapOrigins(settings)) return false
  // The server may still answer without origins (it never grants a project the user cannot use): never loop.
  try { if (sessionStorage.getItem(GUARD) === guardKey(pid)) return false } catch { return false }
  return true
}

/** Load the current URL again (a full navigation), once. */
export function reloadForCsp(pid: string) {
  try { sessionStorage.setItem(GUARD, guardKey(pid)) } catch { return }
  window.location.replace(window.location.href)
}

/**
 * TES-311: should a move into project `pid` be a full navigation? True when the project needs its preview origins and
 * this document's CSP does not carry them: one page load with the right CSP instead of booting the Studio twice.
 */
export function needsDocumentLoad(pid: string, settings: Pick<ProjectSettings, 'preview' | 'sites' | 'map'> | null | undefined): boolean {
  const current = documentCspProject()
  return current !== undefined && current !== pid && (hasPreviewOrigins(settings) || hasMapOrigins(settings))
}
