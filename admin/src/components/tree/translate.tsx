// TES-412: creating a translation of a page in a translatable tree. The server puts the new translation under the
// translation of its source's parent; when that parent has no translation in the target language yet, a dry run says so
// (warning tree_parent_not_translated) and the Studio asks: translate the parent first (and so on up the tree), or put
// the page at the top level of that language's tree.
import type { ProjectApi } from '@/lib/api'
import type { TypeDef, WriteResult } from '@/lib/types'
import { choiceDialog } from '@/components/app/confirm'

/** Translate `id` into `lang`. Returns the write result, or null when the person cancelled. */
export async function translatePage(p: { papi: ProjectApi; ds: string; locales: { id: string; title: string }[] }, typeDef: TypeDef | undefined, id: string, lang: string,
  extra: { copyTranslatable?: boolean } = {}, depth = 0): Promise<WriteResult | null> {
  const action = { actionType: 'separe.action.document.translate', publishedId: id, lang, ...extra }
  if (typeDef?.tree && depth < 20) {
    const dry = await p.papi.actions(p.ds, [action], { dryRun: true })
    const w = dry.warnings?.find((x) => x.code === 'tree_parent_not_translated')
    const parent = typeof w?.details?.parent === 'string' ? w.details.parent : undefined
    if (parent) {
      const names = await p.papi.query<{ _id: string; title?: string }[]>(p.ds, '*[_id in $ids]{_id, "title": coalesce(title, name, label, heading)}', { ids: [id, parent] }, 'drafts', 'studio.tree.translate')
      const title = (x: string) => names.find((d) => d._id === x)?.title || x
      const language = p.locales.find((l) => l.id === lang)?.title ?? lang
      const choice = await choiceDialog({
        title: `“${title(parent)}” has no ${language} version yet`,
        description: <>“{title(id)}” sits under “{title(parent)}”. Each language has its own page tree, so its {language} translation needs a {language} parent. Translate “{title(parent)}” first, or start the translation at the top level and move it later.</>,
        choices: [{ value: 'top', label: 'Put it at the top level' }, { value: 'parent', label: `Translate “${title(parent)}” first`, primary: true }],
      })
      if (!choice) return null
      if (choice === 'parent' && !(await translatePage(p, typeDef, parent, lang, extra, depth + 1))) return null
    }
  }
  return p.papi.actions(p.ds, [action], { returnDocuments: true })
}
