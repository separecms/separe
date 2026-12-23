# Languages, URLs and redirects

Adding languages and fallbacks, per-site languages, URL strategy and permalinks, and managed redirects. These change what every page of the site answers, so every change is a dry run first. Changing languages and URL settings needs `admin`; redirects need `content:publish`. Guides: [Localization](../../../docs/guides/localization.md), [URLs and routing](../../../docs/guides/urls-and-routing.md).

## Languages and URLs

- Add or remove languages and fallbacks: `update_settings` with section `i18n` (`value: { i18n: { languages: [{ id, tag, title, enabled }], defaultLanguage, fallbacks } }`; `languages` is the whole list) and `dryRun: true` first. Removing a language that still has content fails with `locale_in_use` unless `force: true` (values are kept but reported); confirm with the user.
- Per-site languages and URLs: `update_settings` with section `sites` (`dryRun: true` first; the list replaces the old one); each site's `i18n: { languages: [ids], defaultLanguage, routing, frontPage }` narrows the project's languages and overrides its URL settings. A change to a site's `url` or `i18n` returns `urlImpact`; `path_conflict` needs `force: true`. Removing a site that documents use needs `force: true` (confirm with the user): its per-site singletons go to the Trash (`trashed`; the dry run lists them) and come back when the site is added again with the same id (`restored`). Adding a second site: send `assign: { sites: ["<first site id>"] }` with the list, so the existing documents stay on the first site; the dry run returns `unassigned` (their number per type). Ask the user which types belong to both sites (`assign.types`), and tell them that the queries of both websites need `$site in _sites`. If it stops halfway, send the same call again. Project settings have no `locales`, `defaultLocale` or `fallbacks` keys: languages live in `settings.i18n` only.
- App routes with translated paths (`/contact` → de `/kontakt`): `pathnames` in the same settings object. Date URLs: `{yyyy}`, `{mm}`, `{dd}` tokens with `dateField`. `?lang=` URLs: strategy `query`.
- URL strategy, language domains, translated path bases (`/blog/{slug}`, de `/artikel/{slug}`): `update_settings` with section `i18n` and `dryRun: true`. The top-level `i18n` keys you send replace the current ones, so send whole objects (all of `permalinks`, all of `routing`) from `get_settings`. Show `urlImpact` (changed, removed, conflicts); changed URLs keep answering with a 308 redirect. Then apply. `path_conflict` means two documents would share a URL.
- After routing changes, `call_api` `POST /v1/projects/<project>/routes/rebuild` recomputes every URL. Check with `resolve_route` (`path`) and `get_document_urls` (`id`).
- Internal links in content: use `get_document_urls`, or `separe::url(ref, $lang)` in GROQ; never hard-code language prefixes. Guide: [URLs and routing](../../../docs/guides/urls-and-routing.md).

## Redirects

- `list_redirects` shows managed redirects, loops, chains and redirects that hide a published page. `resolve_route` shows what a path does.
- `update_redirects` changes them in one call, `dryRun: true` first:
  - `upsert`: `[{ id?, from, to, status? (301/302/307/308), match? (exact or regex), site?, lang? }]`. Loops fail with `redirect_loop`; point chains at the final URL. A source that is a published page comes back as the warning `redirect_shadows_page`.
  - `delete`: ids from `list_redirects`; needs `confirm: true` with the user's agreement. Their paths answer 404 again.
  - Old sites: `import` with `csv` (`from,to,status`) or `fromType` (documents of a redirect type); `mode: "replace"` deletes manual redirects that are not in the input, so it needs `confirm: true`; ask the user first.
  - Every part is checked before any is written.
- Moved documents already redirect from their old URLs. `update_settings` with section `redirects` and `auto: true` (admin) also records those moves as managed redirects.

