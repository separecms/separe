// UI strings. The CMS dictionary (Content › Dictionary) wins, so editors change "Blog" or translate a label without a
// deploy; the server applies the language fallbacks (a key without German text gives the English one). The texts below
// ship with the code: t() uses them for keys the dictionary does not have.
// The demo's dictionary has nav.*, blog.readMore, blog.postCount (plural forms), lang.notTranslated and, waiting for
// review, contact.sent and footer.newsletter (src/cli/seed.ts: DEMO_DICTIONARY, DEMO_NEW_STRINGS).
import { dictionary } from './separe'
import { DE, EN, type CopyKey } from './ui-text'

export { FIELD_LABELS_DE, type CopyKey } from './ui-text'

/** The UI strings of one language: `const c = await getCopy(lang); c('blog.page', { page: 2, pages: 3 })`. */
export async function getCopy(lang: string) {
  const { t } = await dictionary(lang)
  return (key: CopyKey, params: Record<string, string | number> = {}) => t(key, params, (lang === 'de' ? DE[key] : undefined) ?? EN[key])
}
export type Copy = Awaited<ReturnType<typeof getCopy>>

