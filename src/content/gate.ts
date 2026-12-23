// TES-878: the one write gate of content. A write asks `assertContentWritable` before it does anything (dry runs say so
// too), and every commit passes the store guard `installWriteGate` adds (the backstop for imports, form intake,
// uploads, jobs and system writes). What it refuses:
//
//   409 project_archived         the project is archived (./archive.ts)
//   423 organization_suspended   the project's organization is suspended
//   409 dataset_frozen           the dataset is frozen, by an admin or by an operation that is not this one (./freeze.ts)
//   409 freeze_lost              this operation lost its freeze of the dataset
//
// and, at the commit only: documents of a locked type (409 type_locked, ./type-lock.ts) and published versions that
// are still embargoed (./embargo.ts), and what goes live or is taken down under a review rule that did not pass the review gate of
// the write pipeline (409 review_required, src/inbox/document-reviews.ts). The form retention job's erasures (deletes only) pass: private submissions must
// not outlive their retention period because the project is read-only.
import type { App } from '../server/context.ts'
import { assertWritable } from './archive.ts' // WS-G (TES-209)
import { assertDatasetWritable } from './freeze.ts' // TES-536
import { assertTypesUnlocked, projectTypeLocks } from './type-lock.ts' // TES-684
import { assertNotEmbargoed, embargoField } from './embargo.ts' // TES-559

type GateStore = Parameters<typeof assertWritable>[0] & Parameters<typeof assertDatasetWritable>[0]

/**
 * Refuse a write to a project (and, with `dataset`, to that dataset) that may not change now. `datasetOnly`: the
 * dataset's freeze alone, for operations the project's state does not stop (history retention, or a check the caller
 * made earlier before work of its own).
 */
export function assertContentWritable(admin: GateStore, projectId: string, dataset?: string | null, o: { datasetOnly?: boolean } = {}): void {
  if (!o.datasetOnly) assertWritable(admin, projectId)
  if (dataset !== undefined && dataset !== null) assertDatasetWritable(admin, projectId, dataset)
}

/** The store backstop (App constructor): every commit passes the gate, then the type locks and the embargo. */
export function installWriteGate(app: App) {
  app.store.hooks.guards.add('write-gate', (ds, w) => {
    if (w.erasure === 'retention' && !w.upserts.length) return
    assertContentWritable(app.admin, ds.projectId, ds.name)
    // TES-684: a locked document type refuses every commit that touches one of its documents (as it was or as the write
    // leaves it), except a restore of a snapshot or a backup (w.typeLocks).
    if (w.typeLocks !== 'restore' && projectTypeLocks(app, ds.projectId).size) {
      const raw = w.previous ? undefined : app.store.load(ds)
      const was = (id: string) => (w.previous ? w.previous.get(id) : raw!.get(id))?._type
      assertTypesUnlocked(app, ds.projectId, [...w.upserts.flatMap((d) => [d._type, was(d._id)]), ...w.deletes.map(was)])
    }
    // TES-584: the write pipeline checked the reviews (w.reviewed); a commit that did not come through it is checked here.
    if (!w.reviewed) {
      const live = w.upserts.filter((d) => !d._id.startsWith('drafts.') && !String(d._type).startsWith('separe.'))
      const down = w.deletes.filter((id) => !id.startsWith('drafts.'))
      if (live.length || down.length) {
        const raw = app.store.load(ds)
        const was = (id: string) => (w.previous ? w.previous.get(id) : raw.get(id))
        const draftStays = (id: string) => w.upserts.some((d) => d._id === `drafts.${id}`) || (raw.has(`drafts.${id}`) && !w.deletes.includes(`drafts.${id}`))
        app.content.reviews?.assertChecked(ds.projectId, ds.name, live, was, down.flatMap((id) => { const doc = was(id); return doc && !String(doc._type).startsWith('separe.') ? [{ doc, how: draftStays(id) ? 'unpublish' as const : 'delete' as const }] : [] }))
      }
    }
    // TES-559: no commit stores a published version that is still embargoed (the write pipeline checked it already;
    // this catches promotions and system writes). A restore brings the data back as it was (w.embargo).
    const published = w.embargo === 'restore' ? [] : w.upserts.filter((d) => !d._id.startsWith('drafts.'))
    if (published.length) {
      const schema = app.schemas.get(ds.projectId)
      if (published.some((d) => embargoField(schema.get(d._type)))) {
        const raw = w.previous ? undefined : app.store.load(ds)
        assertNotEmbargoed((t) => schema.get(t), published, (id) => (w.previous ? w.previous.get(id) : raw!.get(id)))
      }
    }
  })
}
