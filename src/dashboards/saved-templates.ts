// TES-817 (K3): dashboard templates an organization saves. An organization administrator saves a dashboard (or one of
// its tabs) as a template; the organization's projects list it in their gallery next to the built-in templates, and the
// organization dashboard lists the ones saved from an organization dashboard. A template keeps the sections and
// widgets as they were saved; applying it builds it for the place (the widgets the place cannot show are skipped, with
// the reason), the same as a built-in template. Stored in the organization settings (`dashboardTemplates`).
import { SepareError, badRequest } from '../lib/errors.ts'
import type { DashboardSection } from './definition.ts'

/** Saved templates of one organization, at most. */
export const SAVED_TEMPLATE_LIMIT = 20

/** A template an organization saved. */
export interface SavedDashboardTemplate {
  /** From the title: lower case, digits and dashes; saving the same title again for the same kind of dashboard replaces it. */
  id: string
  title: string
  description?: string
  /** The dashboard it was saved from, and the dashboards it applies to. */
  scope: 'project' | 'organization'
  sections: DashboardSection[]
  savedAt: string
  savedBy: string | null
}

/** The organization settings this module reads and writes. */
export interface SavedTemplateSettings { dashboardTemplates?: SavedDashboardTemplate[] }

export const savedTemplatesOf = (settings: SavedTemplateSettings | null | undefined): SavedDashboardTemplate[] =>
  Array.isArray(settings?.dashboardTemplates) ? settings.dashboardTemplates : []

/** The id of a saved template: its title in lower case with dashes, never one of the built-in ids. */
export function savedTemplateId(title: string, builtIn: readonly string[]): string {
  const slug = title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'template'
  return builtIn.includes(slug) ? `${slug}-saved` : slug
}

/** The title and description of a template to save (400 with the field otherwise). */
export function checkTemplateText(input: { title?: unknown; description?: unknown }): { title: string; description?: string } {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title || title.length > 80) {
    throw new SepareError(400, 'invalid_dashboard_template', 'title: a template needs a title of 1 to 80 characters', { details: { path: 'title' }, hint: 'e.g. { "title": "Client site", "description": "What our client projects start from" }' })
  }
  if (input.description !== undefined && input.description !== null && (typeof input.description !== 'string' || input.description.length > 300)) {
    throw new SepareError(400, 'invalid_dashboard_template', 'description: at most 300 characters of text', { details: { path: 'description' } })
  }
  const description = typeof input.description === 'string' && input.description.trim() ? input.description.trim() : undefined
  return { title, ...(description ? { description } : {}) }
}

/** 400 when an organization holds the most templates and a new one would go over. */
export function assertRoom(list: SavedDashboardTemplate[], id: string, scope: SavedDashboardTemplate['scope']) {
  if (list.some((t) => t.id === id && t.scope === scope) || list.length < SAVED_TEMPLATE_LIMIT) return
  throw new SepareError(400, 'dashboard_template_limit', `An organization keeps at most ${SAVED_TEMPLATE_LIMIT} dashboard templates`, {
    details: { limit: SAVED_TEMPLATE_LIMIT }, hint: 'Delete one first (DELETE /v1/dashboards/<scope>/<id>/templates/<template>), or save under the title of one to replace it',
  })
}

/** 404 for a saved template the organization does not have. */
export const unknownSaved = (id: string, ids: string[]) => new SepareError(404, 'unknown_dashboard_template', `This organization has no saved dashboard template "${id.slice(0, 60)}"`, {
  details: { template: id.slice(0, 60), saved: ids }, hint: 'GET …/templates lists the templates (saved: true for the organization\'s own)',
})

export const notSavedHere = (id: string) => badRequest(`"${id.slice(0, 60)}" is a built-in template; only saved templates can be deleted`, { template: id.slice(0, 60) }, 'GET …/templates marks the organization\'s own with saved: true')
