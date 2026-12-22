// TES-945: the first terms of a taxonomy a schema change made: written through the term import (src/taxonomy/service.ts),
// the one path of upsert_terms and the Studio's importer, once the type is saved.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { FirstTerms } from './schema-build.ts'
import { can } from '../auth/permissions.ts'
import { SepareError, clientError } from '../lib/errors.ts'
import { draftOf } from '../lib/names.ts'
import { taxonomyService } from '../taxonomy/service.ts'

/** What became of the first terms of one taxonomy: their ids, or why none was written. */
export interface WrittenTerms { taxonomy: string; ids: string[]; /** The revision each term was written at: Undo removes only the ones nobody touched since. */ revs: Record<string, string>; published: boolean; error?: { code: string; message: string } }

/**
 * Write the terms as `access`: published when it may publish and no review is needed first, else as drafts. The type is
 * saved by now, so a refusal is an answer (`error`), not a failed change.
 */
export function writeFirstTerms(app: App, access: Access, dataset: string, t: FirstTerms): WrittenTerms {
  const project = app.project(access.projectId)
  const write = (publish?: boolean) => {
    const r = taxonomyService(app).import({ project, ds: app.dataset(project, dataset), access }, t.taxonomy, { rows: t.rows as never, ...(publish === undefined ? {} : { publish }) })
    return r.rows.flatMap((x) => (x.action === 'create' && x.id ? [x.id] : []))
  }
  const done = (ids: string[]): WrittenTerms => {
    const live = app.store.load(app.dataset(project, dataset))
    const at = (id: string) => String((live.get(id) ?? live.get(draftOf(id)))?._rev ?? '')
    return { taxonomy: t.taxonomy, ids, revs: Object.fromEntries(ids.map((id) => [id, at(id)])), published: ids.length > 0 && ids.every((id) => live.has(id)) }
  }
  try {
    if (!can(access, 'content:write', dataset, t.taxonomy)) throw new SepareError(403, 'forbidden', 'Missing permission: content:write')
    try { return done(write()) } catch (e) {
      // AI text that needs a review before it goes live waits as a draft instead.
      if (e instanceof SepareError && (e.code === 'human_review_required' || e.code === 'review_required')) return done(write(false))
      throw e
    }
  } catch (e) {
    const ce = clientError(e, 'the first terms of a taxonomy')
    return { taxonomy: t.taxonomy, ids: [], revs: {}, published: false, error: { code: ce.code, message: ce.message } }
  }
}
