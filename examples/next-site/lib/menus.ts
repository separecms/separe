// The header and footer menus (the Menus plugin, `separe/next/menus`). Editors build them in Content › Menus and pick
// the location each one shows in; the CMS resolves every URL for the language and site, and leaves out items whose page
// was deleted or unpublished. In draft mode the drafts show (with the server token). When the CMS does not answer, a
// location is empty and the header keeps the app's own links.
import { createMenus, type MenuItem } from 'separe/next/menus'
import { client, isDraftMode } from './separe'

// Cached with the menu's tags (separe:<projectId>, …:type:menu, …:routes), which the revalidation webhook sends.
const menus = createMenus(client, { fallback: { items: [] } })

/** The items of a location (`header`, `footer`) on one site and language; [] when it has no menu. */
export async function menuItems(location: string, site: string, lang: string): Promise<MenuItem[]> {
  const draft = await isDraftMode()
  const r = await menus.location(location, { site, lang, ...(draft ? { draft: true, token: process.env.SEPARE_READ_TOKEN, next: { revalidate: 0 } } : {}) })
  return r.items ?? []
}

export type { MenuItem }
