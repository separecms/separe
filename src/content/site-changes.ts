// TES-528: the write path of a project's site list. `PUT /v1/projects/:pid/sites` (MCP update_settings section "sites",
// a settings file push) goes through it: the `site_in_use` check, the dry-run listing, the per-site singletons of a
// removed site to the Trash (one transaction per site and dataset), and their restore when the site is added again.
// TES-677: it is the only write of sites (PATCH /v1/projects/:pid refuses settings.sites).
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { ProjectSettings } from '../store/types.ts'
import { SepareError, forbidden } from '../lib/errors.ts'
import { can } from '../auth/permissions.ts'
import { assertContentWritable } from './gate.ts' // review of 0.79: a frozen dataset refuses the change; TES-878
import { siteIds, siteUsage } from './i18n.ts'
import { isPerSite, perSiteId } from '../schema/i18n.ts'
import { restoreOne } from './trash.ts'
import { randomSecret } from '../lib/ids.ts'

/** A per-site singleton moved to the Trash or back. */
export interface SiteDocMove { dataset: string; id: string; ok: boolean; error?: { status?: number; code: string; message: string; hint?: string } }
export interface SiteChangePlan { removed: string[]; added: string[]; trashed: { dataset: string; id: string }[]; restoring: { dataset: string; id: string }[] }
export interface SiteChangeResult<T> { removed: string[]; added: string[]; trashed: SiteDocMove[]; restored: SiteDocMove[]; saved: T }

/** The transaction id of a site removal; adding the site again restores what that transaction put in the Trash. */
const REMOVAL_TX = (site: string) => `site-removed:${site}:`

const perSiteTypes = (app: App, pid: string) => app.schemas.get(pid).documentTypes().filter((t) => isPerSite(t)).map((t) => t.name)

/** The per-site singletons of `site` that exist in each dataset (draft or published). */
function perSiteDocs(app: App, pid: string, site: string): { dataset: string; id: string }[] {
  const types = perSiteTypes(app, pid)
  const out: { dataset: string; id: string }[] = []
  if (!types.length) return out
  for (const ds of app.admin.datasets(pid)) {
    const raw = app.store.load(ds)
    for (const t of types) { const id = perSiteId(t, site); if (raw.has(id) || raw.has(`drafts.${id}`)) out.push({ dataset: ds.name, id }) }
  }
  return out
}

const failure = (e: unknown) => (e instanceof SepareError ? { status: e.status, code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) } : { status: 500, code: 'internal_error', message: 'Internal server error' })

function trashPerSite(app: App, a: Access, pid: string, sites: string[]): SiteDocMove[] {
  const out: SiteDocMove[] = []
  const project = app.project(pid)
  for (const site of sites) {
    const byDs = new Map<string, string[]>()
    for (const d of perSiteDocs(app, pid, site)) byDs.set(d.dataset, [...(byDs.get(d.dataset) ?? []), d.id])
    for (const [name, ids] of byDs) {
      const ds = app.admin.dataset(pid, name)!
      try {
        app.content.actions({ project, ds, access: a }, ids.map((id) => ({ actionType: 'delete', id, force: true }) as never), { transactionId: `${REMOVAL_TX(site)}${randomSecret(8)}` })
        for (const id of ids) out.push({ dataset: name, id, ok: true })
      } catch (e) { for (const id of ids) out.push({ dataset: name, id, ok: false, error: failure(e) }) }
    }
  }
  return out
}

/** The per-site singletons that removing `sites` put in the Trash (they come back when the site is added again). */
function restorable(app: App, pid: string, sites: string[]): { dataset: string; id: string }[] {
  if (!sites.length) return []
  const types = perSiteTypes(app, pid)
  const out: { dataset: string; id: string }[] = []
  if (!types.length) return out
  for (const ds of app.admin.datasets(pid)) {
    const trashed = new Set(app.store.trashIds(ds))
    for (const site of sites) {
      for (const t of types) {
        const id = perSiteId(t, site)
        if (trashed.has(id) && app.store.trashItem(ds, id)?.transactionId.startsWith(REMOVAL_TX(site))) out.push({ dataset: ds.name, id })
      }
    }
  }
  return out
}

function restorePerSite(app: App, a: Access, pid: string, docs: { dataset: string; id: string }[]): SiteDocMove[] {
  const project = app.project(pid)
  const out: SiteDocMove[] = []
  for (const d of docs) {
    const ds = app.admin.dataset(pid, d.dataset)!
    try { restoreOne(app, { project, ds, access: a }, d.id); out.push({ ...d, ok: true }) } catch (e) { out.push({ ...d, ok: false, error: failure(e) }) }
  }
  return out
}

/**
 * What replacing the sites of `pid` with those of `next` does: the removed and added site ids, the per-site singletons
 * that go to the Trash and the ones that come back. Writes nothing. Throws, so a change is refused rather than half done:
 *  - 409 `site_in_use` when a removed site is still listed in documents' `_sites` and `force` is not set;
 *  - 409 `dataset_frozen` when a dataset with singletons to move is frozen (review of 0.79);
 *  - 403 `forbidden` when the caller may not delete or restore them there (a role limited to some datasets or types).
 */
export function planSiteChange(app: App, a: Access | null, pid: string, next: Pick<ProjectSettings, 'sites'>, o: { force?: boolean } = {}): SiteChangePlan {
  const prev = app.project(pid).settings
  const removed = siteIds(prev).filter((s) => !siteIds(next).includes(s))
  const added = siteIds(next).filter((s) => !siteIds(prev).includes(s))
  if (removed.length && !o.force) {
    const usage = siteUsage(app.content, pid, removed)
    const used = Object.entries(usage).filter(([, n]) => n > 0)
    if (used.length) {
      throw new SepareError(409, 'site_in_use', `Site ${used.map(([s, n]) => `"${s}" (${n} documents)`).join(', ')} is still used`, {
        details: { usage }, hint: 'Move the documents to another site first, or resend with force: true (the site\'s own singletons go to the Trash and come back when you add the site again; other documents\' _sites then fail validation)',
      })
    }
  }
  const trashed = removed.flatMap((site) => perSiteDocs(app, pid, site))
  const restoring = restorable(app, pid, added)
  for (const d of [...trashed, ...restoring]) {
    assertContentWritable(app.admin, pid, d.dataset, { datasetOnly: true })
    const raw = app.store.load(app.admin.dataset(pid, d.dataset)!)
    const type = (raw.get(d.id) ?? raw.get(`drafts.${d.id}`))?._type ?? d.id.split('--')[0]
    if (a && !can(a, 'content:publish', d.dataset, type)) {
      const e = forbidden('content:publish')
      throw new SepareError(403, 'forbidden', `Changing the sites moves ${d.dataset}/${d.id} ${trashed.includes(d) ? 'to' : 'out of'} the Trash, which needs content:publish there`, { details: { ...(e.details as object), dataset: d.dataset, id: d.id }, hint: 'Ask a project admin whose role reaches every dataset to change the sites' })
    }
  }
  return { removed, added, trashed, restoring }
}

/**
 * Apply a checked plan: the per-site singletons of removed sites go to the Trash first (while the site still exists,
 * so the delete passes the write pipeline's checks), then `save` stores the settings, then the singletons of added
 * sites come back from the Trash.
 */
export function applySiteChange<T>(app: App, a: Access, pid: string, plan: SiteChangePlan, save: () => T): SiteChangeResult<T> {
  // TES-519: a removed site's per-site singletons cannot be edited without the site.
  const trashed = plan.removed.length ? trashPerSite(app, a, pid, plan.removed) : []
  // Review of 0.79: a move that failed (the plan checked, but something changed since) keeps the sites as they were;
  // the singletons already moved stay in the Trash and are restored from there.
  const failed = trashed.find((x) => !x.ok)
  if (failed) {
    const e = failed.error!
    throw new SepareError(e.status ?? 500, e.code, `The sites were not changed: moving ${failed.dataset}/${failed.id} to the Trash failed: ${e.message}`, {
      details: { trashed }, hint: `${e.hint ? `${e.hint}. ` : ''}Send the change again once that is fixed; singletons already in the Trash (trashed with ok: true) can be restored from there`,
    })
  }
  const saved = save()
  const restored = plan.restoring.length ? restorePerSite(app, a, pid, plan.restoring) : []
  return { removed: plan.removed, added: plan.added, trashed, restored, saved }
}

/** The activity details of a site change (merged into the event of the route). */
export function siteChangeDetails(r: SiteChangeResult<unknown>): Record<string, unknown> {
  return {
    ...(r.removed.length ? { removed: r.removed } : {}),
    ...(r.trashed.length ? { trashed: r.trashed.map((x) => `${x.dataset}/${x.id}`).slice(0, 50) } : {}),
    ...(r.restored.length ? { restored: r.restored.filter((x) => x.ok).map((x) => `${x.dataset}/${x.id}`).slice(0, 50) } : {}),
  }
}
