// WS-K 0.5: change notifications for data that is not a document (the UI dictionary, the redirect manager).
// Websites cache both (`separe:<projectId>:dictionary`, `separe:<projectId>:redirects` tags), so a change:
//   - purges the CDN for public datasets when a purge is configured (WS-M), and
//   - sends a `published` webhook with a synthetic document `{ _id: "separe.dictionary", _type: "separe.dictionary" }`
//     (or `separe.redirects`) to hooks of the dataset, which `separe/next/revalidate` maps to those tags.
import type { App } from '../server/context.ts'
import type { Dataset, Project } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import { purger } from '../cache/index.ts'
import { projectTag, projectScoped } from '../cache/tags.ts'
import { enqueueEvents } from '../webhooks/worker.ts'
import { newTxId, nowIso } from '../lib/ids.ts'

type ChangeKind = 'dictionary' | 'redirects'

export function announceChange(app: App, project: Project, kind: ChangeKind, datasets: Dataset[]): void {
  const tags = [projectTag(project.id), projectScoped(project.id, kind), ...(kind === 'redirects' ? [projectScoped(project.id, 'routes')] : [])]
  const purge = project.settings.cache?.purge
  for (const ds of datasets) {
    if (purge && ds.visibility === 'public') void purger(app).purgeNow(project.id, ds.name, purge, tags).catch(() => undefined)
    const tx = newTxId()
    const doc: Doc = { _id: `separe.${kind}`, _type: `separe.${kind}`, _rev: tx, _updatedAt: nowIso() }
    try { enqueueEvents(app.admin, ds.id, [{ op: 'published', doc, transactionId: tx }], () => undefined) } catch { /* webhooks are best effort here */ }
  }
}
