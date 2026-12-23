// TES-922: which projects of this server `separe demo` made, so a second run keeps them and adds only what is missing.
//
// The seed records each finished project by its id in the instance setting `demo.projects` ({ <projectId>: <key> }).
// A name proves nothing: a person's own "Company website" is never taken for the demo's, and a demo project someone
// renamed is still the demo's. Only the plain demo records its projects; the demo of `--organization` is found by its
// organization (../seed-refresh.ts).
import { existsSync } from 'node:fs'
import type { App } from '../../server/context.ts'
import { analytics } from '../../analytics/index.ts'
import { demoHistoryMark } from '../../analytics/demo.ts'
import { AnalyticsStore } from '../../analytics/store.ts'
import { USE_CASES } from './use-cases/index.ts'

const KEY = 'demo.projects'
/** The key of the Demo site; the others are the keys of USE_CASES. */
export const DEMO_SITE = 'demo-site'

export interface DemoProject { key: string; projectId: string; /** Its name now (a person may have renamed it). */ name: string }

const recorded = (app: App): Record<string, string> => app.admin.settings.get<Record<string, string>>(KEY) ?? {}

/** Called when the seed has finished a project: one a stopped run left half made is not taken for the demo. */
export function recordDemoProject(app: App, projectId: string, key: string): void {
  app.admin.settings.set(KEY, { ...recorded(app), [projectId]: key })
}

/** The projects of the plain demo that exist (one deleted, or in the trash, does not), the oldest first. */
export function demoProjects(app: App): DemoProject[] {
  const keys = { ...unrecorded(app), ...recorded(app) }
  return app.admin.listProjects().filter((p) => keys[p.id]).map((p) => ({ key: keys[p.id], projectId: p.id, name: p.name }))
}

/** Longer than one run of the demo takes, shorter than anyone needs to add projects of these names by hand. */
const ONE_RUN_MS = 15 * 60_000

/**
 * A demo made before the seed recorded its projects. The Demo site: the project whose analytics history the seed wrote
 * (its mark in the analytics database), in the default organization, where the plain demo goes. Its use-case projects:
 * those with the seed's names in the same organization, made in the minutes after it by the same run.
 */
function unrecorded(app: App): Record<string, string> {
  const out: Record<string, string> = {}
  const projects = app.admin.listProjects(), known = recorded(app), home = app.admin.defaultOrganizationId()
  const candidates = projects.filter((p) => !known[p.id] && p.organizationId === home)
  const file = analytics(app).file
  if (!candidates.length || !existsSync(file)) return out
  const store = new AnalyticsStore(file)
  try {
    for (const site of candidates.filter((p) => store.getMeta(demoHistoryMark(p.id)))) {
      out[site.id] = DEMO_SITE
      const from = Date.parse(site.createdAt)
      for (const u of USE_CASES) for (const p of candidates) {
        const after = Date.parse(p.createdAt) - from
        if (p.name === u.name && after >= 0 && after < ONE_RUN_MS) out[p.id] = u.key
      }
    }
  } finally { store.close() }
  return out
}
