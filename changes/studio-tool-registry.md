Summary:
- **Studio navigation in one place:** every project tool is one definition and every hub (Settings, Server admin, an organization, Account) one tree, so the menus, searches, ⌘K and addresses always agree on what a person has.
- **Small fixes:** the tabs of a plugin's page sit under its heading, and with one organization its sidebar no longer leads into Server admin.
- Breaking: the former addresses of moved Server admin pages and of AI › Activity do not redirect.

### Changed

- **One definition per tool.** `defineTool` (`admin/src/lib/tools.ts`) gives a tool its routes, sidebar entry, badge, help page, shortcuts, preloading and permission; plugin tools use the same definition. Screens stay lazily loaded.
- **One tree per hub.** Settings, Server admin, the organization's settings and Account are trees of the same nodes (`admin/src/lib/nav-tree.ts`), each with one rule for permission and module. How to add a tool or a page: CONTRIBUTING § Studio.
- **Tests:** `test/studio-navigation.test.ts` records what every role gets in each module state.
- **Assistant:** the location it is told names Server admin › Live traffic › Sign-ins, not only Live traffic.

### Fixed

- **Plugin pages with tabs** (SEO, AI visibility, Search insights, Share images) show the tabs under the page's heading, like every other page.
- **Server with one organization:** the links of the organization's sidebar, its deleted projects and **Organization settings** in ⌘K stay in the organization for the instance admin. They opened Server admin.
- **Server admin › AI with one organization:** the organization's part does not list the server's instructions a second time.
- **Studio-only refusals** about sign-ins and sessions link to Server admin › Live traffic › Sign-ins, the page's own address.

### Removed

- The redirects of former Studio addresses (see the upgrade notes).

### Upgrade notes

Bookmarks and links of your own to these Studio addresses need the new one:

- `/admin/instance/storage` → `/admin/instance/database/files`
- `/admin/instance/sessions` → `/admin/instance/sign-in#sessions`
- `/admin/instance/sign-ins` → `/admin/instance/traffic/sign-ins`
- `/admin/instance/search-engines` → `/admin/instance/site#search-engines`
- `/admin/instance/geocode` → `/admin/instance/site#address-search`
- `/admin/instance/ai/activity` → `/admin/instance/ai/usage` (the report) or `/admin/instance/ai/calls` (the lists and one call)
- `/admin/p/<project>/<dataset>/settings/ai/activity` → `…/settings/ai/usage` or `…/settings/ai/calls`

A former Server admin address answers "no such page" with a link to Server admin; a former AI › Activity address opens the first AI page.
