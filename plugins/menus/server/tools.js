// MCP tools. Menus are documents: agents create and edit them with the core document tools (the menus skill has the
// shape). These two read what the website gets: one location's menu with resolved URLs, and the overview of locations.
import { overview, resolveLocation } from './service.js'

const S = (description) => ({ type: 'string', description })
const props = (p, required = []) => ({ type: 'object', properties: p, required, additionalProperties: false })

export function mcpTools() {
  return [
    {
      name: 'menus_location',
      title: 'Read a menu location',
      description: 'The menu a location (header, footer, …) shows on a site, as the website gets it: nested `items` with `label`, `href` resolved for the language and site, `newTab`, `external` and the linked document `id`. `issues` lists the items left out (`target_missing`: the page was deleted, or you may not read it, so ask before you remove the item; `target_unpublished`: a draft only; `no_url`: no URL on this site in this language; `no_label`) with their `path` in the menu document, so you can fix them with edit_document. `others`: menus that claim the same location on the same footing. `draft: true` reads the drafts. Unknown locations answer menus_unknown_location with the declared ones; menus_overview lists them.',
      inputSchema: props({
        location: S('The location name, such as header or footer'),
        site: S('Site id (Settings › Websites); default: the first site'),
        lang: S('Language of the labels and URLs; default: the site\'s default language'),
        draft: { type: 'boolean', description: 'Read the drafts instead of the published menus' },
      }, ['location']),
      permission: 'content:read',
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      egress: false,
      run: ({ location, site, lang, draft }, ctx) => resolveLocation(ctx, { location, site, lang, perspective: draft ? 'drafts' : 'published' }),
    },
    {
      name: 'menus_overview',
      title: 'Menu locations and menus',
      description: 'For every site: the menu locations it declares (Settings › Modules & plugins › Menus), the published menu each one shows, a newer draft assignment (`draft`), menus that compete for a location (`others`, `draftOthers`) and the items that need attention (`issues`, as in menus_location). Also the menus assigned nowhere (`unassigned`), locations menus name that no site declares (`undeclared`) and `maxDepth`, the levels a menu may nest. To assign a menu, set its `locations` (and `_sites` for one site) with edit_document.',
      inputSchema: props({ site: S('Only this site') }),
      permission: 'content:read',
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      egress: false,
      run: ({ site }, ctx) => overview(ctx, { site }),
    },
  ]
}
