---
updated: 2026-12-24
---

# Localization

Read this guide when your site has more than one language. It covers languages and fallbacks, the two ways to translate content, translation status, bulk translation and the UI dictionary.

In the Studio: [Translate content](../manual/translate.md).

For the URLs of each language (prefixes, domains, translated slugs), read [URLs and routing](urls-and-routing.md) instead.

Separe supports two ways to translate content, and you can mix them in one project.

**Field-level** (the default):

- **Schema**: `"localized": true` on fields.
- **Storage**: one document. Each localized field is `{ "en": …, "de": … }`.
- **Publishing**: all languages publish together.
- **Slugs and URLs**: one slug field, which can itself be localized.
- **Best for**: pages built from sections, settings, navigation, short labels, taxonomies.
- **Read with**: `separe::locale(title, $lang)`.

**Document-level**:

- **Schema**: `"i18n": "document"` on the type.
- **Storage**: one document **per language**, with `_lang`. Translations point at the source with `_translationOf`.
- **Publishing**: each language publishes on its own schedule.
- **Slugs and URLs**: each translation has its own slug.
- **Best for**: articles, blog posts and long text written or reviewed separately per market.
- **Read with**: `_lang == $lang` and `separe::translation(_id, $lang)`.

**On this page**

- [Locales and fallbacks](#locales-and-fallbacks)
- [Field-level translation](#field-level-translation)
- [Document-level translation](#document-level-translation)
- [Querying translations](#querying-translations)
- [Translation status](#translation-status)
- [Field translation settings](#field-translation-settings)
- [Translation sync](#translation-sync)
- [Copying between languages](#copying-between-languages)
- [UI dictionary](#ui-dictionary)
- [Auto-register strings from your frontend](#auto-register-strings-from-your-frontend)
- [The Studio](#the-studio)
- [Translation workflow](#translation-workflow)
- [Languages & URLs](#languages--urls)
- [Next.js: `[lang]` routing](#nextjs-lang-routing)
- [Agents and MCP](#agents-and-mcp)
- [See also](#see-also)

## Locales and fallbacks

A **locale** is a language of the project (`en`, `de`). Languages, the default language and the fallback chains are stored in one place, `settings.i18n`. Manage them under **Settings › Languages & URLs**. You can add, remove and reorder locales, pick the default and edit fallback chains. The same page shows a coverage report.

Over the API (needs `admin`):

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/i18n" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{
  "i18n": {
    "languages": [
      { "id": "en", "tag": "en", "title": "English", "enabled": true },
      { "id": "de", "tag": "de", "title": "Deutsch", "enabled": true },
      { "id": "cs", "tag": "cs", "title": "Čeština", "enabled": true }
    ],
    "defaultLanguage": "en",
    "fallbacks": { "cs": ["de"] }
  }
}'
```

- **Fallbacks.** When a value is missing in a language, Separe tries that language's chain and then the default locale. With the settings above, Czech readers see German first, then English. `separe::locale()` and `separe::translation()` both follow the chain.
- **Removing a locale that still has content** returns `409 locale_in_use` with a document count. Send the request again with `"force": true` to remove it anyway. Stored values are kept and reported as `unknown_locale`. Sites (`sites[].i18n`) and fallback chains drop the removed locale automatically.
- **Per-site languages.** A site can serve a subset of the locales (`sites[].i18n.languages`). The translation matrix then only expects those. See [Multisite](multisite.md).

The coverage report:

```http
GET /p/:pid/v1/i18n/coverage/:dataset
```

For each locale it returns:

- the share of localized field values filled in
- per document-i18n type, the translation groups available in that locale
- how many documents use the locale

## Field-level translation

Mark a field `localized` in the schema:

```json
{ "name": "page", "type": "document", "fields": [
  { "name": "title", "type": "string", "localized": true, "validation": { "required": true } }
] }
```

Read it in one language:

```groq
*[_type == "page" && slug.current == "home"][0]{ "title": separe::locale(title, $lang) }
```

- `required` applies to the default locale.
- Each other missing locale raises a `missing_translation` warning. The Studio shows these as translation completeness, not in its warning counts. That is the locale dots and the issues popover's *Translations* section.
- Only the languages the document's sites serve count. A product on sites that serve English and German gets no "Missing sk translation". A document without sites, or on a site without its own language list, expects every project language.
- A localized slug is unique per locale.

See the [schema reference](../reference/schema.md) for the full rules.

An object field can mix both. Its texts are localized and its settings are shared, like the SEO plugin's `seo` field ([SEO in several languages](seo.md#seo-in-several-languages)). Its language badge shows which languages have content.

## Document-level translation

Set `i18n: "document"` on the type:

```json
{ "name": "post", "type": "document", "i18n": "document", "fields": [
  { "name": "title", "type": "string", "validation": { "required": true } },
  { "name": "slug", "type": "slug", "options": { "source": "title" } },
  { "name": "publishedAt", "type": "datetime" },
  { "name": "tags", "type": "array", "of": [{ "type": "string" }], "options": { "translate": "copy" } },
  { "name": "body", "type": "array", "of": [{ "type": "block" }] }
] }
```

System fields:

- **`_lang`**: set by you, or by the server's default. It must be a project locale (`unknown_locale` otherwise). When missing on write, it is filled with the default locale.
- **`_translationOf`**: set by the translate action, or by you. It is the **base id of the source document**. The source has no `_translationOf`.
  - Groups are flat. Point at the source, never at another translation (`translation_chain`).
  - Each language appears once per group (`translation_exists`).

Both fields survive publish, unpublish and restore, and both are queryable.

A document-level document is in one language, so `localized` has no effect inside it. Its fields hold one value each, also inside object types that are localized elsewhere, such as the SEO plugin's `seo`. The Studio shows no language badges there.

Slugs are unique **per language**, so `/en/blog/separe` and `/de/blog/separe` can coexist.

You cannot delete a source document while its translations still exist (`409 translation_integrity`). Delete them in the same request, or pass `force`.

### The translate action

The `separe.action.document.translate` action creates a linked translation **draft**. It runs inside the normal actions pipeline. It is atomic with other actions in the same request, and `dryRun` works.

To create and publish a Czech translation of the demo's `hello-world`:

1. The demo's websites are English and German. Add Czech under **Settings › Languages & URLs** first.
2. Send these actions:

   ```http
   POST /p/:projectId/v1/data/actions/production
   ```

   ```json
   { "actions": [
     { "actionType": "separe.action.document.translate", "publishedId": "hello-world", "lang": "cs",
       "attributes": { "title": "Ahoj světe", "body": "## Vítejte\n\nMarkdown works here too." } },
     { "actionType": "sanity.action.document.publish", "publishedId": "hello-world--cs" }
   ] }
   ```

A language that the group already has fails with `409 translation_exists`.

The action's fields:

- **`publishedId`**: Any document of the group. Translating a translation links the new document to the group's source.
- **`lang`**: The target locale.
- **`attributes`** (default: `{}`): Translated values, merged over the copied fields.
- **`copyTranslatable`** (default: `false`): Also copy the text fields, as a starting point for human translators.
- **`translationId`** (default: `<source id>--<lang>`): The id of the new document. A UUID is used when the default id is taken.

**What gets copied.**

- Fields that do not need translating are copied from the source: references, images, files, numbers, dates, booleans, URLs, colors, countries, and strings with an `options.list`.
- Text-like fields are left empty: `string`, `text`, `slug`, Portable Text, and objects or arrays that contain them.
- Override this per field with `options.translate` ([Field translation settings](#field-translation-settings)).
- The source's `_sites` is copied as well.
- An empty slug is generated from the translated title.

### Translating pages of a tree

A [page tree](knowledge-base.md#translatable-page-trees) type with `i18n: "document"` has **one tree per language**. A page's parent is always a page in its own language (`tree_parent_language` otherwise).

- **The translate action places the translation.** It goes under the translation of its source's parent, with the source's order. A top-level source gives a top-level translation.
- **The parent is not translated yet?** The translation starts at the top level, and the result has the warning `tree_parent_not_translated`. Its `details.parent` names the parent to translate.
- **The Studio asks first.** It offers to translate the parent first (and its own parent, up the tree), or to put the page at the top level.
- The same placement applies everywhere a translation is created: the Studio, the [translation workflow](#translation-workflow), [agents as translators](#agents-as-translators) and the translate action over MCP (`run_document_actions` with `separe.action.document.translate`).
- **Structure stays per language.** Move pages in one language without touching the others. To copy one language's structure onto the translations, use **Sync structure…** in the tree view, `POST …/tree/:dataset/:type/sync-structure` or `sync_page_structure` ([Sync the structure](knowledge-base.md#sync-the-structure-from-a-language)).
- **With `translationSync: true`**, moving a page in the default language moves its translations too (where their parent is translated).

## Querying translations

```groq
// Documents in one language
*[_type == "post" && _lang == $lang]

// One document in $lang, following the fallback chain, else the source language
separe::translation("hello-world", $lang)

// Every language of a group, source first (hreflang, language switchers)
*[_id == $id][0]{ "alternates": separe::translations(_id){ _lang, "slug": slug.current } }

// One entry per post, in the reader's language when it exists
*[_type == "post" && !defined(_translationOf)]{ "doc": separe::translation(_id, $lang) }.doc{ title, _lang }

// The same pattern without the helper
*[_type == "post" && (_id == $id || _translationOf == $id) && _lang == $lang][0]
```

All helpers respect the perspective (`published`, `drafts`, `raw`).

## Translation status

Get the matrix for a type, or one group:

```http
GET /p/:pid/v1/data/translations/:dataset?type=post
GET /p/:pid/v1/data/translations/:dataset/:id
```

For every source document, each locale is in one of these states:

- **`source`**: the original language.
- **`up-to-date`**: the translation was edited after the source last changed.
- **`outdated`**: the source content changed after the translation was last edited. This comes from the revision history, so publishing alone does not count as a change.
- **missing**: no document in that language. Only locales that the document's sites serve are expected.

## Field translation settings

`options.translate` on a field says what translation does with it:

```json
{ "name": "sku", "type": "string", "options": { "translate": "copy" } },
{ "name": "editorNotes", "type": "text", "options": { "translate": "ignore" } }
```

- **`translate`**: a new translation leaves the field empty for the translator (copied with `copyTranslatable`). Translation jobs and agents translate it.
- **`copy`**: a new translation copies the value from the source, and [translation sync](#translation-sync) keeps it equal to the source. Jobs and agents skip it.
- **`ignore`**: never copied, not even with `copyTranslatable`. Jobs and agents skip it.

The default is `translate` for text-like fields (`string`, `text`, `slug`, Portable Text, and objects or arrays that contain them), and `copy` for everything else.

A field option `translatable` is not valid: the schema fails validation with an error at the field's `translatable` path. Use `options.translate`.

The MCP instructions list the modes per type. `GET /v1/projects/:pid/schema` returns them as `translateModes` (type → field → mode) for document-level types.

## Translation sync

Add `"translationSync": true` to a document-level type:

```json
{ "name": "product", "type": "document", "i18n": "document", "translationSync": true, "fields": [
  { "name": "title", "type": "string" },
  { "name": "price", "type": "number" },
  { "name": "image", "type": "image" }
] }
```

Its `copy` fields then stay in sync from the source document. On a [translatable page tree](knowledge-base.md#translatable-page-trees), moves in the default language also move the translations. The tree fields `parent` and `order` are never synced field by field.

The field sync rules:

- Saving the source's **draft** updates the drafts its translations already have. No new drafts are created.
- **Publishing** the source updates the published translations and their drafts.
- Saving a **translation** puts the source's values back into its linked fields, so they cannot drift.
- **Images** keep the source's asset, hotspot and crop, but not the field's own alt text. That override is written in the source's language, so the translation's image inherits the asset's alt text in its own language ([Alt text](images-and-media/images.md#alt-text)). A new translation (translate action) copies images the same way. For a different alt text in one language, set the asset's alt text for that language, or unlink the field.
- A translation keeps its own value for the fields listed in `_syncUnlinked`, for example a price in another currency. Remove a field from the list to link it again. Its value is copied on the next save.
- **Sites** follow too, on a [site-scoped](multisite.md) type: a translation is on the same sites (`_sites`) as its source. They cannot be unlinked; change the source's sites instead.

These sync writes are recorded in history as `sync`, not as edits. So they do not make a translation look up to date in the [translation status](#translation-status). Publishing a source whose sync touches published translations needs `content:publish`, like publishing them yourself.

In the editor, a linked field of a translation shows **Synced** and is read-only. **Unlink** keeps a value for that language, and **Relink** follows the source again. Agents use `set_translation_sync` (`unlink`, `link`), or patch `_syncUnlinked` directly. When `edit_document` changes a linked field of a translation, its result has a `note`: the field follows the source, so the source's value replaced the change.

## Copying between languages

For field-level translation, each localized field has a **Copy from another language** button next to its language badge. It fills the current language with another language's value, as a starting point.

Agents use `copy_locale_values`:

```json
{ "id": "about", "from": "en", "to": "de", "fields": ["title", "intro"], "overwrite": false }
```

Empty target values are filled. `overwrite: true` replaces existing ones. Slugs are copied only when you list them. The result is a draft.

The per-language texts of a top-level object count too. List `seo.metaTitle`, or `seo` for every SEO text.

## UI dictionary

Text that belongs to the website rather than to a document lives in the project's **dictionary**: menu labels, "Read more", "{count} items". Edit it under **Translations › Dictionary** in the Studio, or over the API.

In the Studio, click a key to open its page: the description, the text in every language, plural forms and **Delete key**. **Add key** opens the same page for a new key. A key's address (`…/translations/dictionary/<key>`) can be shared, and the back link returns to the list with your search and filter.

1. Write entries:

   ```bash
   curl -X PUT "$SEPARE/v1/projects/$PROJECT/i18n/dictionary" \
     -H "Authorization: Bearer $TOKEN" \
     -H 'content-type: application/json' \
     -d '{
     "entries": {
       "nav.contact": { "messages": { "en": "Contact", "de": "Kontakt" }, "description": "Main menu" },
       "cart.items": { "messages": { "en": { "one": "{count} item", "other": "{count} items" } } }
     }
   }'
   ```

   The answer:

   ```text
   { "dryRun": false, "created": ["cart.items"], "updated": ["nav.contact"], "deleted": [],
     "issues": [{ "key": "cart.items", "lang": "de", "code": "missing_translation", … }, …] }
   ```

2. Read the messages of one language, as your website does:

   ```bash
   curl "$SEPARE/p/$PROJECT/v1/i18n/dictionary?locale=de"
   ```

   The answer:

   ```text
   { "locale": "de", "chain": ["de", "en"],
     "messages": { "nav.contact": "Kontakt", "cart.items": { "one": "{count} item", … }, … },
     "fallbacks": { "cart.items": "en", … }, "missing": [], "tag": "de-DE", "dir": "ltr" }
   ```

Each key has a message per language:

- a string with `{name}` placeholders, such as `"Hello {name}"`;
- or plural forms picked by `{count}`, with the CLDR categories of each language. `other` is required, and `zero` wins for 0:

  ```json
  { "one": "{count} článok", "few": "{count} články", "other": "{count} článkov" }
  ```

Keys are letters, digits and `_`, grouped with `.` or `-` (`nav.contact`, `cart.items`). A dictionary has at most 5,000 keys. The dictionary reports languages without a text, and placeholders that differ from the default language.

- The delivery endpoint follows the language's [fallback chain](#locales-and-fallbacks). It is public when the default dataset is public, cached and ETagged (`Cache-Tag: separe:<projectId>:dictionary`). A change purges that tag and sends a webhook, so `separe/next/revalidate` refreshes it.
- Changing the dictionary needs `content:publish`, because it is live at once.
- `GET /v1/projects/:pid/i18n/dictionary/types` generates a `DictionaryKey` union and the placeholders per key. **TypeScript** in the Studio does the same.

In Next.js:

```tsx
import { defineLive } from 'separe/next/live'
import type { DictionaryKey } from './separe.dictionary'
const { getDictionary } = defineLive({ client })

const { t } = await getDictionary<DictionaryKey>(lang)
t('nav.contact')               // "Kontakt"
t('cart.items', { count: 3 })  // "3 items" (no German text yet, so the English one)
```

For client components, pass `messages` down and call `createTranslator(messages, { locale })` from `separe`.

A missing key returns its fallback, formatted with the params, or else the key itself.

```ts
t('cart.items', { count: 3 }, '{count} items')   // "3 items"
```

Agents read the dictionary with `get_dictionary` and write it with `set_dictionary_entries` (an entry of `null` deletes a key; that call needs `confirm: true`).

## Auto-register strings from your frontend

You do not have to add every key by hand before you use it. Write the key and the default text in the code, and let the key **register itself**:

```tsx
t('nav.contact', {}, 'Contact')               // the key, params, the fallback text
t('cart.items', { count }, '{count} items')
```

When the dictionary has no `nav.contact` yet, the site shows "Contact", and Separe adds the key with "Contact" as its default-language text. Editors see it under **Translations › Dictionary › New**, translate it and mark it reviewed.

There are two ways in, and you can use both:

- **The runtime reporter** (like i18next's `saveMissing`): registers the keys the pages render, while you click through the site in development or preview. Its keys carry the source mark `auto`.
- **Extraction with `separe deploy`** (like i18next-parser or `lingui extract`): registers every `t('…')` call in the source code, rendered or not, with `i18n.extract` in `separe.config.ts`. It runs with every deploy, or alone in CI. It also lists keys in the dictionary that the code does not use, and never deletes them. Its keys carry the source mark `extract`.

Either way, registration **only creates keys**. An existing key, its texts and its translations are never changed, so registering the same key again does nothing.

### The token

Create a token with the single permission **`dictionary:register`**:

- In the Studio, open **Settings › API › Tokens › New token** and pick **Register strings only (write-only)**. The dialog shows the secret as `SEPARE_DICTIONARY_TOKEN` for `.env.development`.
- With the API:

  ```http
  POST /v1/projects/:projectId/tokens
  Content-Type: application/json

  { "label": "Strings (development)", "permissions": ["dictionary:register"] }
  ```

What it may do:

- It creates missing keys and nothing else. It reads nothing: not the dictionary's management view, not drafts, not private datasets. The answer to a registration lists only key names you sent (`created`, `existing`), never texts.
- Keep it in development settings (`.env.development` or a preview environment), never in production. Even if it leaks, it can only add keys marked "new", within the limits below.
- `content:publish` includes `dictionary:register`, so editors and publishing tokens can register keys too. A plain read token (`content:read`) or a contributor token (`content:write`) gets `403 forbidden`.

Limits per project:

- at most 100 keys per request (1000 through the MCP tool);
- at most 1000 keys may wait in "New" at once (`409 dictionary_new_limit` until someone reviews them);
- 30 requests per minute per token (`429 rate_limited` with `Retry-After`);
- keys follow the dictionary's [key format](#ui-dictionary), default texts are at most 2000 characters, descriptions 500.

Every registration is in the audit log as `dictionary.register`, with the token and the keys it created.

### Runtime reporter: Next.js

Pass a reporter to `defineLive`. It is off unless `enabled` is true, so production never sends anything:

```ts
// lib/separe.ts
import { createClient, createMissingKeyReporter } from 'separe'
import { defineLive } from 'separe/next/live'

export const client = createClient({
  projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: 'production',
  apiHost: process.env.SEPARE_URL!,
})

const missingKeys = createMissingKeyReporter({
  enabled: process.env.NODE_ENV === 'development' && !!process.env.SEPARE_DICTIONARY_TOKEN,
  client,
  token: process.env.SEPARE_DICTIONARY_TOKEN, // dictionary:register only; server-side variable
})

export const { getDictionary } = defineLive({ client, missingKeys })
```

Server components that call `t()` from `getDictionary(lang)` now report missing keys. The reporter:

- collects keys for a second (`delay`);
- sends at most 100 per request;
- sends each key once per server process;
- skips keys that are not valid dictionary keys;
- sends the fallback text and the **names** of the params (`count`, `name`), never their values.

For client components, keep the token on the server.

1. Add a route handler that adds the token:

   ```ts
   // app/api/separe/missing-keys/route.ts
   import { createMissingKeysHandler } from 'separe/next'
   import { client } from '@/lib/separe'

   export const POST = createMissingKeysHandler({
     client,
     token: process.env.SEPARE_DICTIONARY_TOKEN,
     enabled: process.env.NODE_ENV === 'development',
   })
   ```

2. Point the browser reporter at it:

   ```tsx
   'use client'
   import { createTranslator, createMissingKeyReporter } from 'separe'

   const report = createMissingKeyReporter({
     endpoint: '/api/separe/missing-keys',
     enabled: process.env.NODE_ENV === 'development',
   })

   export function useT(messages: Record<string, string>, locale: string) {
     return createTranslator(messages, { locale, report })
   }
   ```

The handler answers `404` unless `enabled`, accepts at most 100 keys per request and passes the server's answer through.

### Runtime reporter: Astro and plain JS

Any code that has the messages can use `createTranslator` with a reporter. In Astro, run it in the frontmatter (server side):

```astro
---
// src/lib/i18n.ts exports `t` built like below
import { createClient, createTranslator, createMissingKeyReporter } from 'separe'

const client = createClient({
  projectId: import.meta.env.SEPARE_PROJECT_ID,
  dataset: 'production',
  apiHost: import.meta.env.SEPARE_URL,
})
const report = createMissingKeyReporter({
  enabled: import.meta.env.DEV,
  client,
  token: import.meta.env.SEPARE_DICTIONARY_TOKEN,
})
const { messages, tag } = await client.dictionary(Astro.currentLocale ?? 'en')
const t = createTranslator(messages, { locale: tag, report })
---
<a href="/contact">{t('nav.contact', {}, 'Contact')}</a>
```

- In a static build, call `await report.flush()` at the end, so the last batch goes out before the process exits.
- In a browser without a server, use `endpoint` with a small proxy of your own, or send the token only from a local development page. Never ship the token in a production bundle.

The reporter's options:

- `enabled`
- `client` + `token`, or `endpoint`
- `lang`: the language of your fallback texts. Default: the project's default language.
- `delay`: in ms, default 1000.
- `maxKeys`: per session, default 500.
- `onRegistered`, `onError`

It stops after a `401`, `403` or `404`, and retries after a `429`. See the [SDK reference](../reference/sdk/client.md#missing-dictionary-keys).

### Extract keys from the code

`separe deploy` scans the source code for translation calls when `separe.config.ts` turns extraction on:

```ts
export default defineConfig({
  // …
  i18n: { extract: true },
})
```

It reads JS, TS, JSX, TSX, Astro, Svelte and Vue files under `src` (the whole repository without one). Comments are skipped, and so are `node_modules`, `.next`, `dist` and other build folders. It finds calls such as:

```ts
t('key')
t('key', params, 'Fallback')
i18n.t('key', 'Fallback')
t('key', { defaultValue: 'Fallback' })
$t('key')
```

1. See what would change. This registers nothing:

   ```bash
   npx separe deploy --only dictionary --dry-run \
     --url https://cms.example.com --project $PROJECT --token $TOKEN
   ```

   The output:

   ```text
   Deploy to https://cms.example.com (project demo): dictionary (dry run)

   Dictionary
     84 files with calls, 112 keys in the code: 9 new, 103 in the dictionary, 4 not used
     + cart.empty  "Your cart is empty"  (src/components/Cart.tsx:14)
     …
     In the dictionary, not found in the code (never deleted; check dynamic keys first):
     - promo.summer
     ! src/components/Nav.tsx:22  a dynamic key cannot be extracted: t(`nav.${item.id}`)

   Dry run: nothing was saved. Next: separe deploy
   ```

2. Register the new keys:

   ```bash
   npx separe deploy --only dictionary \
     --url https://cms.example.com --project $PROJECT --token $TOKEN
   ```

   Without `--only`, `separe deploy` registers them together with the schema, the settings and the automations of the repository.

Options, as an object instead of `true`:

```ts
i18n: {
  extract: {
    paths: ['src', 'app'],           // where to look (default: src, else the repository)
    functions: ['t', 'i18n.t', '$t'], // the translation function names
    ext: ['.ts', '.tsx'],            // the file extensions
    lang: 'de',                      // the language of the fallbacks in your code
    unused: true,                    // list every unused key, not only the first ten
  },
},
```

- `functions` sets the translation function names (`translate`, `useT` for your own). `obj.t()` and function definitions never count.
- `lang` when the fallbacks in your code are German rather than the project's default language.
- `separe deploy --json` prints the result under `parts.dictionary`, for scripts and CI.
- With a token that holds only `dictionary:register`, the deploy still finds new keys. It cannot list unused ones, because that needs `content:read`.
- Keys whose name is not a string literal (`t(key)`, `` t(`a.${b}`) ``) are listed as warnings.
- Unused keys are never deleted. Delete them in the Studio or with `set_dictionary_entries` (`{ "<key>": null }`) once you are sure no dynamic call uses them.

### Review new strings

1. Open **Translations › Dictionary** and pick the **New** filter. It shows the number of keys waiting, and each has a **new** badge.
2. Open a key. Its page says where it came from: your website, or your code.
3. Check the default text and add the translations.
4. Save. **Mark reviewed when saving** is on, so saving clears "new".

**Mark all reviewed** (in the New filter) clears every key at once without changing texts. Missing translations still show under **Missing**.

The demo project (`npm run demo`) starts with four such keys so you can try it: `contact.sent`, `footer.newsletter`, `post.readingTime` and `search.placeholder`.

Over the API, list the new keys and mark one reviewed:

```http
GET /v1/projects/:pid/i18n/dictionary?status=new
```

```http
PUT /v1/projects/:pid/i18n/dictionary
Content-Type: application/json

{ "entries": { "nav.contact": { "status": "reviewed" } } }
```

Agents use `get_dictionary` with `status: "new"` and `set_dictionary_entries` with `status: "reviewed"`.

### Agents

An agent that can read a website's repository registers its strings with the MCP tool **`register_dictionary_keys`**. Pass the source files and the tool finds the calls itself. Or pass the keys you found:

```json
{ "files": [{ "path": "app/[lang]/page.tsx", "content": "…" }], "dryRun": true }
```

- The dry run lists `created` and `existing` keys and the dynamic calls it could not read.
- Run again without `dryRun` to register.
- The tool needs `dictionary:register` (or `content:publish`). It is idempotent and never changes an existing key.

## The Studio

- **Language badge and Translations menu** in the editor header of document-i18n types:
  - the state of each locale (source, up to date, outdated, missing)
  - open an existing translation
  - create one with one click, either empty or starting from the source text
- **Document list** for document-i18n types:
  - a language badge on each row (the source is emphasized)
  - a language filter
  - a button that opens the translation status matrix
- **Translation status matrix** (**Translations › Status**, `/translations/status/<type>`):
  - a progress card per language
  - Missing, Outdated and Complete filters
  - create missing translations straight from the grid
  - when a site is selected in the top bar, only that site's languages and documents
- **Field-level types** keep the locale switcher, with a completeness dot per locale.
- **Settings › Languages & URLs**: languages, default, fallback chains, URL structure, permalinks and the coverage report.
- **Schema**: a *One document per language* badge on document-level types. The model (`i18n`), `translationSync` and each field's `options.translate` are set in the schema code ([Field translation settings](#field-translation-settings)).
- **Editor**: Synced / Unlinked on copy fields of translations; Copy from another language on localized fields.
- **Translations › Dictionary**: the UI strings, with plural forms and placeholder checks.

## Translation workflow

> **Optional module.** Jobs, review and the glossary are the `translation` module. It is off until an instance admin turns it on in **Server admin › Modules & plugins**. Field- and document-level translation with AI or an agent, translation status, sync and the UI dictionary are core and always available. See [Optional modules](../self-hosting/modules.md).

For more than a few documents, translate in bulk and review the results.

1. Open **Translations › Jobs** in the Studio. Translations is in the sidebar when the project has more than one language. Its tabs are Status, Jobs, Review, Glossary and Dictionary.
2. Start a [job](#jobs).
3. [Review](#review) the results: accept them, then publish.

The workflow works for both models: localized fields (the value in the target locale) and document-level types (the translation document). Results are always **drafts**. Nothing goes live until somebody publishes it.

### What gets translated

The workflow cuts each document into segments: string and text values, and each Portable Text block. A block becomes inline Markdown when it has bold, italic, code or links. It skips:

- fields that are not translatable: references, images and files (their `alt` and `caption` sub-fields are translated), numbers, dates, booleans, URLs, slugs and strings with an `options.list`;
- fields with `options.translate` set to `copy` or `ignore` ([Field translation settings](#field-translation-settings));
- for localized fields, values that already exist in the target locale (unless you choose **Everything**).

Slugs of new translations are generated from the translated title, as with the translate action.

### Jobs

A job translates a type, or a list of documents, into one or more languages in the background:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/translation/jobs" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "type": "post", "targetLocales": ["de", "cs"], "scope": "missing", "provider": "agent", "dryRun": true }'
```

The answer of the dry run:

```text
{ "dryRun": true, "provider": "agent", "sourceLocale": "en", "targetLocales": ["de", "cs"],
  "scope": "missing", "items": 2,
  "estimate": { "sampled": 2, "segments": 13, "characters": 440 }, "preview": [ … ], "skipped": [] }
```

Without `provider`, the job uses the project's [default provider](#who-translates). The AI provider (`llm`) returns `mt_not_configured` while it is not ready, with the reason and a hint.

With `llm`, the dry run's `estimate` also has the cost: `model`, `inputTokens`, `outputTokens`, `usd`, `maxUsd` and `priced`. It comes from the translation model's price in **Server admin › AI** and four characters per token; without a price, `usd` is `null`. Automations estimate their AI steps the same way ([Cost estimates](automations/runs-and-security.md#cost-estimates)), and an automation's `translate` step is checked against the glossary like a job ([Translations and the glossary](automations/flows.md#translations-and-the-glossary)).

- **`type`, `ids`**: What to translate. `ids` alone may mix types. Translations in the selection count as their source.
- **`sourceLocale`** (default: default locale): Document-level sources in another language are skipped.
- **`targetLocales`** (default: every other locale): For document-level types, only the languages the document's sites serve.
- **`scope`** (default: `missing`): `missing`, `outdated` (also translations whose source changed) or `all`.
- **`provider`** (default: the project default): `llm` (the server's AI) or `agent`.
- **`dryRun`** (default: `false`): Return the item count and an estimate of segments, characters and, with `llm`, the cost.

Somebody whose [limit on changes](access-control/members.md#limit-a-role-to-some-documents-fields-or-languages) covers only some languages starts jobs for these. The others are in `skipped`, with the reason `out_of_scope` and the `locale`.

A job moves through `queued` → `running` → `review` (or `waiting` with the agent provider) → `done`.

- `cancel` stops it. Untranslated items are cancelled, and results already written stay in review.
- `resume` runs failed and cancelled items again, as the caller.
- A server restart marks running jobs `failed` (interrupted). Resume them.
- AI that is off, not allowed for the caller or over the project's budget stops the whole job.

In the Studio, **Translations › Jobs** (`translations/jobs`) lists the jobs. Each opens on its own page, `translations/jobs/<id>`:

- the job's progress, provider, languages, scope, and who started it when;
- every document and language with its status, segments, characters and [glossary issues](#review);
- **Accept**, **Publish…** and **Reject** for each translation in review;
- **Publish…** for an accepted translation that is still a draft (*Accepted, not published*), and **Publish N accepted…** in the header for all of them;
- **Cancel job**, **Resume** and **Review all** in the header.

### Review

Each translated document is one review item:

```http
GET /v1/projects/:pid/translation/review
```

- **Accept** keeps the translation in the draft and closes its review. Nothing is published. People need `content:write`; a token needs `content:publish`, so an agent cannot accept its own work.
- **Publish…** is a separate step. It needs `content:publish`.
  - A dialog checks the drafts first. It names each one that cannot be published yet, and why; the others can go.
  - The whole draft goes live, with every other unpublished change in it. For localized fields that includes the other languages of the document.
  - A translation accepted earlier can be published here, on the job's page or in the editor.
- **Reject** discards a new translation document, or restores the localized values the job wrote. Other locales and other edits of the draft stay.
- Publishing or discarding the draft in the editor counts as a decision too, and so does **Approve** in the Inbox.

In the Studio they are on **Translations › Review** (`translations/review`), which shows how many wait. Select several to accept, publish or reject them together. They also appear in All tasks (Agent drafts), where **Approve** keeps the translation in the draft and **Publish…** is a separate step.

Each result is checked against the glossary. Issues (`glossary_term_missing`, `glossary_untranslatable_changed`, `incomplete_field`) are listed on the item.

### Who translates

A job has one of two providers:

- **AI (`llm`)**: the server's LLM translates.
  - Setup: an instance admin sets the models in **Server admin › AI**, and allows the project to use the server's models ([Server AI](ai.md)).
  - Model: the chain chosen for **Translation** in Server admin › AI › Use for, else the default chain ([A model per purpose](ai/models.md#a-model-per-purpose)). A project with its own models uses those.
  - Glossary: part of the prompt, then checked.
  - Each call is in the [AI log](ai/projects.md#the-ai-log) as `translate`, and counts toward the project's AI budget.
- **Agent (`agent`)**: an AI agent connected over MCP translates ([Agents as translators](#agents-as-translators)).
  - Setup: nothing. The job waits for the agent.
  - Glossary: passed to the agent, then checked.

**The default provider** is the one a job uses when you do not choose:

- AI, when the project can use it: the server has an LLM, the AI module is on, and the project may use the server's models.
- Otherwise the agent. A caller that may not use the project's AI (a token without `ai:use`) also gets the agent.

A project admin can fix the default on the **Settings** tab of **Translations** (the last tab), or over the API:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/translation/settings" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "defaultProvider": "agent" }'
```

`"defaultProvider": null` goes back to the automatic choice. `GET` on the same path lists the providers, and says whether each is ready (`ready`, `reason`).

### Agents as translators

With `provider: "agent"` the job does not call anything. An agent (Claude Code, Cursor…) does the translation over MCP:

1. `start_translation_job` with `provider: "agent"`. Or a person starts the job in the Studio.
2. `get_translation_work` returns, per document and locale, the segments (`id`, `text`, `format`), the glossary and the project's agent instructions.
3. `submit_translations` with `translations: { "<segment id>": "text" }` writes the draft and puts it in review.

The [`separe-i18n` skill](../getting-started/connect-an-agent.md#4-install-the-skills) teaches agents this loop.

### Glossary

Use the glossary to keep brand names and key terms the same in every language.

1. Open **Translations › Glossary**.
2. Click **Add term**.
3. Enter the term in the source language.
4. Enter its translation per language, or turn on **Do not translate** (brand and product names).

Over the API:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/translation/glossary" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "term": "headless CMS", "translations": { "de": "Headless-CMS" } }'
```

Agents use `call_api` on `/v1/projects/<project>/translation/glossary` (`GET`, `POST`, `PUT …/<id>`, `DELETE …/<id>`).

Terms match whole words, as written. They are case-insensitive unless you mark a term case sensitive.

- **Inflected forms are reported.** The check does not know grammar. A translation that declines the term (Czech *stupni podpory* for the term *stupeň podpory*) does not contain the term as written, so it gets `glossary_term_missing`. Read the issue: its message names the words it looked for. Accept the translation when only the form differs.

**Where the glossary applies** (while the `translation` module is on):

- **AI jobs:** the terms are part of the AI's prompt.
- **Agent jobs:** `get_translation_work` hands the terms to the agent.
- **The translate action:** the ✨ translate action in the editor and `run_agent_action` with `translate` give the AI the terms of each target language.
- **Review:** every job result is checked against the terms ([Review](#review)).

### API and MCP

- HTTP: `/v1/projects/:pid/translation/*`, see the [HTTP API reference](../reference/http-api/sites-and-localization.md#translation-workflow).
- MCP: the translation workflow tools (`get_translation_status` for the overview, `start_translation_job`, `submit_translations`, …), see the [MCP tools reference](../reference/mcp-tools/collaboration.md#translation-workflow).

Permissions:

- **Reading** (overview, jobs, review list, glossary) needs `content:read`.
- **Starting jobs, submitting, rejecting and editing the glossary** need `content:write` on the types involved.
- **Accepting** needs `content:write` for people and `content:publish` for tokens.
- **Publishing** needs `content:publish`.
- **Provider settings** need `admin`.

Jobs only see the documents the caller can read, so private types stay out unless the token is granted them.

## Languages & URLs

Languages are part of `settings.i18n`, which also decides every URL:

- a language prefix for all languages, or all but the default, or a domain per language;
- translated slugs and translated bases (`/blog` ↔ `/artikel`);
- hierarchical `{path}` URLs;
- a front page per language root.

Each language also has a BCP-47 `tag` (for hreflang), a native name, a URL prefix, a text direction and an `enabled` switch. These are the same `settings.i18n` languages as in [Locales and fallbacks](#locales-and-fallbacks): there is no second list.

URLs are unique per site, and old URLs redirect (308). The resolver API answers "what is at this path?" with the document, its hreflang alternates and a language switcher. See **[URLs and routing](urls-and-routing.md)**.

## Next.js: `[lang]` routing

The [Next.js example](../../examples/next-site) resolves every URL through the CMS, with one `app/[site]/[lang]/[[...path]]` route, `createSepareProxy()` and `resolveRoute()`. The CMS returns the document in the right language, its hreflang alternates, and redirects for slugs of another language. See [URLs and routing → Next.js](urls-and-routing.md#9-nextjs).

If you build your own routes instead, the patterns in [Querying translations](#querying-translations) cover the usual needs:

- **Pages** with field-level i18n: `separe::locale(field, $lang)`.
- **A post list** with one entry per post in the reader's language: `separe::translation(_id, $lang)` on the sources. Untranslated posts appear in their fallback language.
- **A post page**, with hreflang alternates from `separe::translations(_id)`:

  ```groq
  *[_type == "post" && $site in _sites && _lang == $lang && slug.current == $slug][0]
  ```

- **A slug from another language** (`/de/blog/hello-world`): look the slug up without the language filter and redirect to `separe::translation(_id, $lang)`.

## Agents and MCP

A typical agent flow:

1. Call `get_translation_status` with `type: "post"` and pick the missing or outdated cells.
2. For each one, call `get_document` with `format: "text"` to read the source.
3. Call `run_document_actions` with `separe.action.document.translate` and `attributes` in the target language, or `edit_document` when the translation already exists.
4. A human reviews and publishes.

The MCP tool descriptions and `llms.txt` flag `[doc-i18n]` and `[sites]` types, and explain `_lang`, `_translationOf` and `_sites`. They list each document-level type's translate, copy and ignore fields. `[sync]` types sync their copy fields. Agents translate only `translate` fields.

These tools cover translations:

- **`get_project_context`**: the sites and the project's languages; **`get_schema`**: which types use which model, the fallback chains and query patterns.
- **`get_translation_status`**: the matrix for a type, or one document's group (`id`). Pass `coverage: true` to include coverage.
- **The translate action** (`run_document_actions` with `separe.action.document.translate`): a linked translation draft. Pass the translated text in `attributes`. It is strict, and `dryRun` works.
- **`copy_locale_values`**: field-level. Copies one language's values into another as a starting point.
- **`set_translation_sync`**: unlinks or relinks synced fields of a translation.
- **`get_dictionary`, `set_dictionary_entries`**: the UI dictionary (`null` deletes a key). `status: "new"` lists auto-registered keys. `status: "reviewed"` marks one reviewed.
- **`register_dictionary_keys`**: registers keys a website uses but the dictionary lacks, from keys or source files ([auto-register](#auto-register-strings-from-your-frontend)).

For bulk work, the translation workflow tools run jobs, hand out work to agents and manage the review queue and the glossary. See [Translation workflow](#translation-workflow).

## See also

- [URLs and routing](urls-and-routing.md)
- [Multisite](multisite.md)
- [Commerce content: markets](commerce-content.md#markets): regional locales, multisite or a country list for content that differs by country
- [AI product enrichment](ai-product-enrichment.md): translation jobs after a review of the source text
- [Schema reference](../reference/schema.md)
- [`examples/next-site`](../../examples/next-site)
