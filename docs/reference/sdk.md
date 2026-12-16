---
updated: 2026-12-16
---

# SDK reference

The `separe` package is the JavaScript SDK for websites and scripts that read or write Separe content. This reference lists its entry points, options and functions. For a walkthrough, start with the [Next.js guide](../guides/frameworks/nextjs.md) instead.

The SDK has an HTTP client shaped like `@sanity/client`, an image URL builder, Portable Text helpers and Next.js App Router helpers shaped like `next-sanity`. Signatures in this reference come from the `.d.ts` files in [`sdk/`](../../sdk).

**On this page**

- [Pages](#pages)
- [Installation](#installation)
- [Entry points](#entry-points)
- [Errors](#errors)

## Pages

- [SDK: client](sdk/client.md): `createClient`, its configuration and methods, feeds, profiles, request tags, dictionary keys, releases, forms and the management API.
- [SDK: images, media and rich text](sdk/media-and-rich-text.md): the image URL builder, video, audio, Portable Text, social embeds and countries.
- [SDK: draft mode, live content, webhooks and Next.js](sdk/frameworks.md): webhooks, the website firewall, draft mode, live content, the visual-editing overlay, the Next.js helpers and revalidation.

## Installation

```bash
npm install separe
```

`separe` is the client package: the SDK below and the [`separe` CLI](cli.md#the-separe-command).

- It has no runtime dependencies. It ships JavaScript with TypeScript declarations, so frameworks need no `transpilePackages` or other compile step.
- It uses only `fetch` and Web Crypto, so it runs in current Node versions, browsers and edge runtimes.
- `next` and `react` are optional peer dependencies, used only by the entry points that need them. Plugin routes get Hono's `Context` from the server, which ships `hono`.
- The server is the separate package `@separecms/server` ([Ecosystem: npm packages](../getting-started/ecosystem.md#npm-packages)). Keep both on the same minor version.

The `separe/next*` entry points are for Next.js. Every other entry point imports no framework: [Connect any frontend](../guides/frontend-integration.md).

## Entry points

Each export has one entry point, listed here. The Next.js entries hold only what needs Next. Everything else is imported from the framework-neutral entry, also in a Next.js app.

### Content

- **`separe`** (`sdk/index.js`):
  - `createClient`, `SepareClientError`, `Patch`, `Transaction`, `defineQuery`, `parseServerSentEvents`;
  - UI dictionary and redirect helpers ([details](sdk/client.md#dictionary-and-routes)): `createTranslator`, `formatMessage`, `createMissingKeyReporter`, `compileRedirects`, `matchRedirect`, `redirectLoops`, `checkRedirect`, `redirectKey`, `matchPathname`, `fillPathname`, `placeholdersOf`, `formatResultPath`, `DICTIONARY_KEY_RE`, `PLURAL_CATEGORIES`, `REDIRECT_STATUSES`;
  - `projectApiBase`;
  - visual editing: `stegaClean`, `stegaEncode`, `stegaDecode`, `stegaDecodeAll`, `stegaSplit`, `stegaEncodeResult`, `defaultStegaFilter`, `createDataAttribute`, `encodeDataAttribute`, `decodeDataAttribute`.
- **`separe/search`** (`sdk/search.js`): `highlightParts`, `snippetText`, `readSearchParams`, `searchHref` for a website's search page; the search itself is `client.search` ([details](sdk/client.md#methods)).
- **`separe/forms`** (`sdk/forms.js`): `defineForm`, `validateForm`, `checkFieldSpec`, `checkFieldSpecs`, `fieldFromSpec`, `specFromField`, `formInputFields`, `formPreview`, `referenceTargets`, `screenSize`, `anchored`, `FORM_SETTING_KEYS`, `SPEC_TYPES`, `RESERVED_INPUTS`, `CAPTCHA_INPUTS`, `HONEYPOTS`, `PHONE_REGEX`, `REFERENCE_MAX_DEFAULT`, `REFERENCE_MAX_LIMIT`. Safe in the browser ([details](sdk/client.md#forms)).

### Media and rich text

- **`separe/image`** (`sdk/image.js`): `createImageUrlBuilder`, `separeImageLoader`, `IMAGE_WIDTHS`, `ladderWidth`, `hotspotToObjectPosition`, `getImageDimensions`, `computeRect`, `hotspotFocal`, `imagePoints`.
- **`separe/og`** (`sdk/og.js`): `defineOgTemplate`, `h`, `Fragment`, `slot`, `fit`, `checkOgTemplate`, `checkOgTheme`, `checkOgTypeOptions`, `bindOgTemplate` and the constants `OG_VALUES`, `OG_THEME_KEYS`, `OG_BINDINGS`, `OG_ELEMENTS`, `OG_SIZE`, `OG_LIMITS`: share card templates for the [Share images](share-images.md#templates) plugin. `separe/og/jsx-runtime` and `separe/og/jsx-dev-runtime` are their JSX runtime (`jsx`, `jsxs`, `jsxDEV`, `Fragment`).
- **`separe/video`** (`sdk/video.js`): `resolveVideo`, `videoToHTML`, `videoToMarkdown`, `videoTracks`, `videoEmbedUrl`, `videoProvider`, `fileAssetUrl`, `muxPlaybackId`, `VIDEO_PROVIDERS`, `VIDEO_TRACK_KINDS` ([details](sdk/media-and-rich-text.md#video)).
- **`separe/audio`** (`sdk/audio.js`): `resolveAudio`, `audioToHTML`, `audioToMarkdown`, `formatDuration`, `isoDuration` ([details](sdk/media-and-rich-text.md#audio)).
- **`separe/portable-text`** (`sdk/portable-text.js`): `toPlainText`, `toHTML`, `escapeHTML`; `toMarkdown`, `escapeMarkdown`, `markdownUrl`.
- **`separe/portable-text-blocks`** (`sdk/portable-text-blocks.js`): `markdownSerializers`, `htmlSerializers`, `withOptions`, `galleryToMarkdown`, `codeToMarkdown`, `tableToMarkdown`, `embedToMarkdown`, `galleryToHTML`, `codeToHTML`, `tableToHTML`, `embedToHTML`, `blockImageUrl`; `codeLines`, `codeLanguage`.
- **`separe/embed`** (`sdk/embed.js`): `embedCard`, `embedCardHTML`, `embedThumbnailSrc`, `enableEmbedConsent`, `mountEmbedOriginal`, `embedOriginal`, `embedProvider`, `embedPostId`, `expandProviders`, consent helpers, `EMBED_FIELDS`, `EMBED_PROVIDERS` ([details](sdk/media-and-rich-text.md#social-embeds)).
- **`separe/embed/react`** (`sdk/embed-react.js`): `SocialEmbed` (client component).
- **`separe/countries`** (`sdk/countries.js`): `countryName`, `countryFlag`, `getCountry`, `isCountryCode`, `toCountryCode`, `countryList`, `allowedCountryCodes`, `COUNTRIES`, `COUNTRY_CODES`, `CONTINENTS` and the `CountryCode` type, for `country` fields ([details](sdk/media-and-rich-text.md#countries)).
- **`separe/react`** (`sdk/react.js`): `Code` (a code field or block as React, [details](sdk/media-and-rich-text.md#code-blocks-in-react)) and `Video` (a video field, [details](sdk/media-and-rich-text.md#video)). `Sections`, `blockComponents` and `isVisibleItem`, the registry for custom blocks and sections ([details](sdk/media-and-rich-text.md#blocks-and-sections-in-react)). Needs `react`.

### Any framework

- **`separe/webhooks`** (`sdk/webhooks.js`): `readWebhook`, `verifySepareSignature`, `webhookTags`, `timingSafeEqualString` ([details](sdk/frameworks.md#webhooks-any-framework)).
- **`separe/preview`** (`sdk/preview.js`): `enableDraftMode`, `disableDraftMode`, `readDraftMode`, `safeRedirect`, `normalizePreviewPerspective`, `DRAFT_COOKIE`, `DRAFT_MAX_AGE`, `verifyPreviewSecret`, `verifyPreviewToken`, `PREVIEW_PERSPECTIVE_RE`, `PREVIEW_PERSPECTIVE_COOKIE` ([details](sdk/frameworks.md#draft-mode-any-framework)).
- **`separe/live`** (`sdk/live.js`): `startLive`, `liveTagsFor`, `proofOf`, `createQueryCache` ([details](sdk/frameworks.md#live-content-and-the-query-cache-any-framework)).
- **`separe/visual-editing`** (`sdk/visual-editing.js`): `enableVisualEditing`, `findAnnotations`, `isTrustedMessage`, `fieldLabel`, `studioEditUrl`, `studioBase`, `originOf`, `isSafePath`, `PROTOCOL_VERSION`, `SITE_SOURCE`, `STUDIO_SOURCE` ([details](sdk/frameworks.md#visual-editing-overlay)).
- **`separe/firewall`** (`sdk/firewall.js`): the rule engine the server and the website firewall share.
  - `compileFirewall`, `evaluateFirewall`, `explainFirewall`, `validateRule`, `effectiveRules`, `TokenBuckets`;
  - `parseIp`, `parseCidr`, `formatIp`, `ipKey`, `compileIpSet`, `checkTextPattern`, `compileText`, `checkPathPattern`, `compilePaths`, `uaPatterns`;
  - `PRESETS`, `UA_LISTS`, `LISTS_VERSION`, `CATEGORY_LIST`, `entryCategory`, `catalogueCategory`;
  - `FIREWALL_MODES`, `FIREWALL_ACTIONS`, `FIREWALL_LAYERS`, `PRINCIPAL_KINDS`, `ROUTE_GROUPS`, `RATE_LIMIT_BY`.
- **`separe/retry`** (`sdk/retry.js`): `withRetries(fetch, { maxRetries, retryDelay })`, the wrapper the client uses to send a failed read again ([`maxRetries`](sdk/client.md#clientconfig)), for your own fetches to the CMS. Also `DEFAULT_MAX_RETRIES` and `defaultRetryDelay`.
- **`separe/ai-bots`** (`sdk/ai-bots.js`): the AI bot catalogue (token, vendor, category, docs): `AI_BOTS`, `AI_BOTS_VERSION`, `AI_CATEGORIES`, `AI_GROUPS`, `classifyAiBot`, `groupOf`, `listOf`, `botsOf`, `tokensOf`, `userAgentsOf`.
- **`separe/ai-disclosure`** (`sdk/ai-disclosure.js`): a document's `_ai` stamp as a disclosure: `aiDisclosure(_ai, { when?, locale?, timeZone?, text? })` (a label, a sentence and the schema.org `digitalSourceType`, or `null`), `aiStamp`, `isAiReviewed`, `aiDigitalSourceType`, `aiJsonLd`, `AI_SOURCE_TYPES`. See [AI disclosure and human review](../guides/ai-disclosure.md#show-the-disclosure-on-the-website).
- **`separe/firewall/site`** (`sdk/firewall/site.js`): `createSiteFirewall` (the website firewall for any framework with a Web `Request`, [details](sdk/frameworks.md#website-firewall-any-framework)), `firewallDecision`, `compileSnapshot`, `blockedResponse`, `defaultClientIp`, `defaultCountry`.

### Next.js

`separe/next`, `separe/next/live` and `separe/next/revalidate` are server-only ([Server-only entry points](../guides/frameworks/nextjs.md#server-only-entry-points)).

- The package exports them under the `react-server` condition, which Next.js uses for Server Components, Route Handlers, Server Actions and the proxy.
- Any other import (a client component, plain Node) loads a stand-in. It loads without an error. Each helper throws `SepareServerOnlyError` (`code: 'server_only'`) when it is called or rendered, and names the helper, the entry point and the fix.
- In development, a browser that loads the stand-in logs one console error.
- Types resolve the same everywhere.
- Scripts and tests outside Next.js run with the condition:

  ```bash
  node --conditions=react-server script.mjs
  ```

- **`separe/next`** (`sdk/next/index.js`, server-only):
  - `defineEnableDraftMode`, `defineDisableDraftMode`, `previewPerspective`, `inferTypes`, `isTypedQuery`, `createMissingKeysHandler`;
  - `withSepareFirewall`;
  - routing ([URLs and routing](../guides/urls-and-routing.md#9-nextjs)): `createSepareProxy`, `createRouteHelpers`, `routeRequest`, `detectLanguage`, `localePath`, `htmlLang`, `buildAlternates`.
- **`separe/next/live`** (`sdk/next/live.js`, server-only): `defineLive` (the one entry for `separeFetch`, `getDictionary`, the route helpers and `SepareLive`), `SepareLiveClient` (client component), `revalidateSepareTags` (server action), `verifiedLiveTags` ([Verified revalidation](../guides/live-content.md#verified-revalidation)).
- **`separe/next/visual-editing`** (`sdk/next/visual-editing.js`): `VisualEditing` (client component).
- **`separe/next/menus`** (`plugins/menus/next.js`): `createMenus` (a location's menu of the Menus plugin with resolved URLs), `flattenMenu`, `isActive` ([Menus: On the website](../guides/menus.md#on-the-website)). Its reads carry the cache tags `separe:<projectId>`, `separe:<projectId>:type:menu` and `separe:<projectId>:routes`, and revalidate every 300 seconds unless a call sets `next` or `cache`.
- **`separe/next/seo`** (`plugins/seo/next.js`): `createSeo` (metadata, robots and sitemap helpers of the SEO plugin), `toNextMetadata`, `toNextSiteMetadata`, `toNextVerification`, `jsonLd` ([SEO: Metadata and Next.js](../guides/seo/nextjs.md#metadata-and-nextjs)). Its reads carry the cache tags `separe:<projectId>` and `separe:<projectId>:seo`, and revalidate every 300 seconds unless a call sets `next` or `cache`.
- **`separe/next/geo`** (`plugins/geo/next.js`): `createGeo` (route handlers for the site `llms.txt`, `llms-full.txt` and Markdown pages, `robotsRules`, `jsonLd`, `reportHit`), `geoMarkdownRewrite`, `jsonLdScript`, `classifyUserAgent`, `robotsTxt` ([AI visibility (GEO)](../guides/geo.md#nextjs-setup)). Its reads carry `separe:<projectId>` and `separe:<projectId>:geo`, and revalidate every `revalidate` seconds (default 300).
- **`separe/next/revalidate`** (`sdk/next/revalidate.js`, server-only): `createRevalidateHandler`, `POST`.

### Schema, Studio and migrations

- **`separe/schema`** (`sdk/schema.js`): `defineConfig`, `defineType`, `defineField`, `defineArrayMember`, `defineSchema`, `defineFieldType`, `definePlugin`, `defineStep` ([automation steps](plugin-api/routes-and-tools.md#automation-steps)), `PluginError`, `PLUGIN_API_VERSION`, `SUPPORTED_PLUGIN_API_VERSIONS`. See [Content modeling](../guides/content-modeling/deploying.md#deploying-the-schema) and [Plugins](../extending/plugins.md).
- **`separe/structure`** (`sdk/structure.js`): `S`, `defineStructure`, `StructureBuilderError` ([Structure](../guides/structure.md#structure-in-code-definestructure)).
- **`separe/dashboard`** (`sdk/dashboard.js`): `defineDashboard`, `tab`, `section`, `widget`, `DashboardDefinitionError`, `PROJECT_WIDGETS`, `DASHBOARD_LIMITS`, `GRID_COLUMNS`, `MIN_WIDTH`, with typed settings for the built-in widgets ([Dashboards › Define the dashboard in code](../guides/dashboards.md#define-the-dashboard-in-code)).
- **`separe/migrate`** (`sdk/migrate.js`): `defineMigration` and the operation helpers (`set`, `unset`, `setIfMissing`, `inc`, `dec`, `insert`, `insertBefore`, `insertAfter`, `append`, `prepend`, `patch`, `create`, `createOrReplace`, `createIfNotExists`, `del`, `delete_`, `renameField`, …) ([Content migrations](../self-hosting/backups-and-migration.md)).
- **`separe/studio`** (`sdk/studio.js`): `defineStudioPlugin`, `apiVersion`, and the types for Studio plugin modules. `separe/studio-env` holds only types ([Plugins](../extending/plugins.md)).

## Errors

Every non-2xx response throws `SepareClientError`:

```ts
import { SepareClientError } from 'separe'

try {
  await client.fetch('*[_type == "post"')
} catch (e) {
  if (e instanceof SepareClientError) {
    e.status        // 400
    e.code          // 'query_parse_error'
    e.message       // 'Expected "]" but found "end of query" (at 17)'
    e.details       // { query, pos }
    e.hint          // next step, when the server gave one
    e.responseBody  // the parsed body
  }
}
```
