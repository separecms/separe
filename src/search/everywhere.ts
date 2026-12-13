// TES-664: one search over every project and dataset a caller may read (POST /v1/search, MCP search_everywhere).
//
// The caller's reach decides where it searches: a project token its project, an organization token its
// organization's projects, a personal credential or a Studio session the projects of its user (within the
// credential's organization and project scope), an instance read token the projects in its reach. In each project the
// datasets in the caller's dataset scope are searched with the caller's own access (src/search/service.ts), so hits,
// totals and the datasets that are skipped follow the same rules as a search of one dataset. Scores of different
// indexes do not compare, so the answer is grouped per project and dataset, best group first.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { can, inDatasetScope, reachesProject } from '../auth/permissions.ts'
import { mcpCredential } from '../mcp/credential.ts'
import { projectsForUser } from '../organizations/access.ts'
import type { Project } from '../store/types.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { search, readSearchInput, type SearchAnswer, type SearchHit, type SearchInput } from './service.ts'

/** Datasets one search reaches; a caller with more narrows the search with `projects` or `datasets`. */
export const MAX_TARGETS = 50
/** Hits per project and dataset (default and most). */
export const GROUP_SIZE = 5
export const MAX_GROUP_SIZE = 50

/** Where a caller may search: its projects, and its access in each (null: none there). */
export interface Reach { projects(): Project[]; access(projectId: string): Access | null }

/** The reach of an HTTP caller (a session, a token of any kind). Anonymous callers have none: 401. */
export function reachOf(app: App, p: Principal): Reach {
  if (p.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Searching every project needs a sign-in or a token', { hint: 'Send Authorization: Bearer <token>, or search one public dataset with GET /p/<project>/v1/search/<dataset>' })
  if (p.kind === 'user') {
    const user = p.user
    return {
      projects: () => projectsForUser(app, user).filter((x) => reachesProject(p, x)), // TES-714: and a credential's project limit
      access: (pid) => app.identity.access(p, pid),
    }
  }
  const cred = mcpCredential(app, p)
  if (!cred) return { projects: () => [], access: () => null }
  return { projects: () => cred.projects(), access: (pid) => (cred.denial?.(pid) ? null : cred.access(pid)) }
}

export interface EverywhereInput extends SearchInput {
  /** Only these projects (ids) and these dataset names. */
  projects?: string[]
  datasets?: string[]
  /** Archived projects too (read-only; left out by default). */
  archived?: boolean
}

export interface EverywhereGroup {
  project: { id: string; name: string }
  dataset: string
  total: number
  capped?: boolean
  matched: SearchAnswer['matched']
  hits: SearchHit[]
  indexing?: SearchAnswer['indexing']
}

export interface EverywhereAnswer {
  query: string
  perspective: 'published' | 'drafts'
  groups: EverywhereGroup[]
  /** Matches in all groups (each group's total; a capped group counts what it counted). */
  total: number
  /** Datasets searched, and the ones left out with the reason (no read access there, a filter that does not apply). */
  searched: number
  skipped: { project: string; dataset?: string; reason: string }[]
  /** More datasets than MAX_TARGETS were in reach: the first ones were searched. */
  truncated?: { datasets: number; hint: string }
  ms: number
}

const list = (v: unknown, name: string): string[] | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  const a = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null
  if (!a || a.some((x) => typeof x !== 'string')) throw badRequest(`${name} must be a list of strings`, { [name]: v })
  const out = a.map((x) => x.trim()).filter(Boolean)
  return out.length ? out : undefined
}

/** The request of a search of every project: the fields of one dataset's search (readSearchInput), plus where. */
export function readEverywhereInput(raw: Record<string, unknown>): EverywhereInput {
  for (const k of ['site', 'terms', 'facets', 'projection', 'page']) {
    if (raw[k] !== undefined && raw[k] !== '') throw badRequest(`${k} applies to one dataset's search, not to a search of every project`, { [k]: raw[k] }, k === 'page' ? 'Narrow the search with projects, datasets or types, or search one dataset with search_documents to page through it' : 'Search one project with GET /p/<project>/v1/search/<dataset> for it')
  }
  const input = readSearchInput(raw)
  const size = raw.pageSize === undefined || raw.pageSize === '' ? GROUP_SIZE : Number(raw.pageSize)
  if (!Number.isInteger(size) || size < 1 || size > MAX_GROUP_SIZE) throw badRequest(`pageSize must be a whole number from 1 to ${MAX_GROUP_SIZE} (hits per project and dataset)`, { pageSize: raw.pageSize })
  const archived = raw.archived === true || raw.archived === 'true' || raw.archived === '1'
  return { ...input, pageSize: size, projects: list(raw.projects ?? raw.project, 'projects'), datasets: list(raw.datasets ?? raw.dataset, 'datasets'), archived }
}

/** Search every project and dataset in the caller's reach (see the top of the file). */
export function searchEverywhere(app: App, reach: Reach, input: EverywhereInput): EverywhereAnswer {
  const t0 = performance.now()
  const perspective = input.perspective ?? 'published'
  const svc = search(app)
  const wanted = input.projects ? new Set(input.projects) : null
  const projects = reach.projects().filter((p) => (!wanted || wanted.has(p.id)) && (input.archived || !p.archivedAt))
  if (wanted) {
    const known = new Set(projects.map((p) => p.id))
    const missing = [...wanted].filter((id) => !known.has(id))
    // The same answer for a project that does not exist and one out of reach: the search tells nobody what exists.
    if (missing.length) throw new SepareError(404, 'not_found', `Not in your reach: ${missing.join(', ')}`, { details: { projects: missing }, hint: 'list_projects (GET /v1/projects) lists the projects you may search' })
  }
  const skipped: EverywhereAnswer['skipped'] = []
  const targets: { project: Project; access: Access; dataset: string }[] = []
  for (const project of projects) {
    const access = reach.access(project.id)
    if (!access) { skipped.push({ project: project.id, reason: 'no_access' }); continue }
    const languages = project.settings.i18n.languages.map((l) => l.id)
    if (input.languages?.length && !input.languages.some((l) => languages.includes(l))) { skipped.push({ project: project.id, reason: 'language' }); continue }
    for (const ds of app.admin.datasets(project.id)) {
      if (input.datasets && !input.datasets.includes(ds.name)) continue
      if (!inDatasetScope(access, ds.name)) continue
      // TES-816: a private dataset the caller cannot read is not in its reach (not even its name in `skipped`).
      if (ds.visibility !== 'public' && !can(access, 'content:read', ds.name)) continue
      targets.push({ project, access, dataset: ds.name })
    }
  }
  const truncated = targets.length > MAX_TARGETS
    ? { datasets: targets.length, hint: `Searched the first ${MAX_TARGETS} of ${targets.length} datasets: narrow the search with projects or datasets` } : undefined
  const groups: EverywhereGroup[] = []
  let searched = 0
  for (const t of targets.slice(0, MAX_TARGETS)) {
    const project = app.project(t.project.id)
    const languages = project.settings.i18n.languages.map((l) => l.id)
    const one: SearchInput = { ...input, languages: input.languages?.filter((l) => languages.includes(l)), page: 1 }
    let answer: SearchAnswer
    try {
      answer = svc.search({ project, ds: app.dataset(project, t.dataset), access: t.access }, one)
    } catch (e) {
      // A dataset the caller may not read (private, write-only access, drafts without content:read) is left out, as a
      // search of that dataset alone would refuse it; any other error (a bad filter) is the caller's to fix.
      if (e instanceof SepareError && (e.status === 401 || e.status === 403)) { skipped.push({ project: project.id, dataset: t.dataset, reason: e.code }); continue }
      throw e
    }
    searched++
    if (!answer.hits.length) continue
    groups.push({
      project: { id: project.id, name: project.name }, dataset: t.dataset, total: answer.total, ...(answer.capped ? { capped: true } : {}), matched: answer.matched, hits: answer.hits,
      ...(answer.indexing ? { indexing: answer.indexing } : {}),
    })
  }
  // Best group first: by its best hit's score, or its newest hit when sorted by updatedAt; then by project and dataset.
  const key = (g: EverywhereGroup) => (input.sort === 'updatedAt' ? Date.parse(g.hits[0]?.updatedAt ?? '') || 0 : g.hits[0]?.score ?? 0)
  groups.sort((a, b) => key(b) - key(a) || a.project.name.localeCompare(b.project.name) || a.dataset.localeCompare(b.dataset))
  return {
    query: input.q, perspective, groups, total: groups.reduce((n, g) => n + g.total, 0), searched, skipped, ...(truncated ? { truncated } : {}),
    ms: Math.round((performance.now() - t0) * 100) / 100,
  }
}
