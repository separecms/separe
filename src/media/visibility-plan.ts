// TES-982: what a change does to the visibility of files, in the numbers a confirmation needs. Shared by the changes of
// files (src/media/library.ts) and of folders (src/media/folders.ts), for dry runs and real runs alike, so the question
// the Studio asks and what happens come from one place.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import { baseOf } from '../lib/names.ts'
import { documentTitle } from '../schema/title.ts'
import { isPrivateDoc, isPrivateLibraryFile, ownVisibility, privacyOf } from '../content/visibility.ts'
import { mayOpen, opensFile } from './visibility.ts'
import { publicCopies } from './private.ts'
import { withoutPrivateFields } from '../content/private-fields.ts'

/** Documents listed by name; `documentCount` has the full number. */
const MAX_DOCUMENTS = 50

export interface VisibilityEffect {
  /** Files that become private, and files that become public. */
  toPrivate: string[]
  toPublic: string[]
  /** Files that already are what was asked for (only when a visibility was asked for). */
  already: number
  /** Asked to be public, but private all the same: a folder above keeps them private, or (a folder made public) they are private themselves. */
  stayPrivate: { byFolder: number; own: number }
  /** Published documents that lose a file on the website, because it becomes private. */
  documents: { id: string; type: string; title: string | null }[]
  documentCount: number
  /** Of the files that become private: those with a public copy (the same bytes) in another dataset, whose address stays open. */
  publicCopies: { id: string; datasets: string[] }[]
  /** What the change needs beyond assets:write, and whether the caller has it. */
  required: 'content:publish' | null
  allowed: boolean
}

/**
 * The effect of replacing each `before` by its `after`. `asked`: the visibility the caller asked for, for the counts of
 * files that already have it or keep their own.
 */
export function visibilityEffect(app: App, ctx: Ctx, changes: { before: Doc; after: Doc }[], asked?: 'public' | 'private'): VisibilityEffect {
  const toPrivate: string[] = [], toPublic: string[] = []
  const stayPrivate = { byFolder: 0, own: 0 }
  let already = 0
  for (const { before, after } of changes) {
    const was = isPrivateLibraryFile(before), is = isPrivateLibraryFile(after)
    if (opensFile(before, after)) toPublic.push(after._id)
    else if (!was && is) toPrivate.push(after._id)
    else if (asked === 'public' && is) stayPrivate[ownVisibility(after) === 'private' ? 'own' : 'byFolder']++
    else if (asked && is === (asked === 'private')) already++
  }
  const raw = app.store.load(ctx.ds)
  const schema = app.schemas.get(ctx.project.id)
  const privacy = privacyOf(schema)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const users = new Map<string, Doc>()
  let count = 0
  const seen = new Set<string>()
  for (const id of toPrivate) {
    for (const src of app.content.referrers(ctx.ds, id)) {
      const d = raw.get(src)
      if (!d || src !== baseOf(src) || seen.has(src) || src === id || isPrivateDoc(d, privacy)) continue // drafts and private pages are not on the website
      const shown = withoutPrivateFields(d, schema)
      if (shown !== d && !JSON.stringify(shown).includes(JSON.stringify(id))) continue // used only in a private field: the website never had it
      seen.add(src)
      count++
      if (users.size < MAX_DOCUMENTS && app.content.canRead(ctx, d)) users.set(src, d)
    }
  }
  const copies = toPrivate.slice(0, 500).flatMap((id) => {
    const datasets = publicCopies(app, ctx.project.id, String(raw.get(id)?.assetId ?? '')).filter((n) => n !== ctx.ds.name)
    return datasets.length ? [{ id, datasets }] : []
  })
  return {
    toPrivate, toPublic, already, stayPrivate, documentCount: count,
    documents: [...users.values()].map((d) => ({ id: d._id, type: d._type, title: documentTitle(schema.get(d._type), d, locale, { max: 200 }) })),
    publicCopies: copies, required: toPublic.length ? 'content:publish' : null, allowed: !toPublic.length || mayOpen(ctx),
  }
}
