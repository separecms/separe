---
updated: 2026-12-23
---

# Visual editing

Visual editing lets editors work on the real website: click a piece of text on a page and edit its field in the Studio. This page explains how it works, the Studio's **Presentation** tool and how to fix a preview that does not connect. The site-side code is in [Connect any frontend: visual editing](frontend-integration.md#visual-editing) and in each [framework guide](frameworks/README.md).

In draft mode every piece of text on a page knows which document field it came from. Hovering outlines it with the field's name, and a click opens that field in the Studio. The **Presentation** tool shows the site next to the editor, follows navigation both ways, and refreshes the page as you type. It is built from three parts you can also use on their own:

- **Content source maps**: a query can return, next to its result, where each value came from (`resultSourceMap`).
- **Stega**: the client hides that origin in the strings themselves as invisible characters. A page renders them unchanged, and the overlay can find them in the DOM. Elements without text use a `data-separe` attribute.
- **The overlay** (`separe/visual-editing`, or `<VisualEditing/>` for Next.js): outlines, labels and click to edit. It talks to the Studio over `postMessage`.

**On this page**

- [How it works](#how-it-works)
- [Set up a site](#set-up-a-site)
- [The Presentation tool](#the-presentation-tool)
- [Check the preview connection](#check-the-preview-connection)
- [Stega and stegaClean](#stega-and-stegaclean)
- [data-separe attributes](#data-separe-attributes)
- [Content source maps](#content-source-maps)
- [Messages](#messages)
- [Security](#security)
- [Agents](#agents)
- [Troubleshooting](#troubleshooting)

## How it works

```mermaid
sequenceDiagram
  participant St as Studio (Presentation)
  participant T as Separe
  participant W as Website (draft mode)
  St->>T: POST /preview/production/token
  T-->>St: tsp1… (5 minutes, signed with the preview secret)
  St->>W: POST /api/draft-mode/enable (secret=tsp1…, perspective) into the frame
  W->>W: verify the token, enable draft mode, 303 → page
  W->>T: query (drafts, resultSourceMap) with the read token
  W-->>St: overlay: ready { path, documents }
  St->>St: path → document (route index), open it in the panel
  Note over W: click on a heading
  W-->>St: focus { id, path: "title" }
  St->>T: the editor saves the draft
  T-->>St: live change event
  St-->>W: refresh → the page re-renders
```

Nothing changes for visitors. Stega and the overlay only exist in draft mode, which needs the preview secret or a token.

## Set up a site

Visual editing builds on draft mode, and the website side is the same in every framework.

1. **Add draft mode to the site**: an enable route for `GET` and `POST`, and draft reads with a server-side read token ([draft mode](frontend-integration.md#draft-mode-and-previews)). The Studio POSTs a short-lived token, so the secret never appears in a URL, browser history, referrers or analytics.
2. **Set the preview URL and secret** in **Settings › Websites › Draft preview**. Use the same secret as the site. A site with its own preview URL has it in its entry in **Settings › Websites**. For example:

   ```text
   https://www.example.com/api/draft-mode/enable?redirect={path}
   ```

3. **Turn on stega in the client**, with the CMS URL as `studioUrl`. It applies only outside the `published` perspective.

   ```ts
   import { createClient } from 'separe'

   const client = createClient({
     apiHost: 'https://cms.example.com',
     projectId: process.env.SEPARE_PROJECT_ID,
     dataset: 'production',
     token: process.env.SEPARE_TOKEN,
     stega: { enabled: true, studioUrl: 'https://cms.example.com' },
   })
   ```

4. **Load the overlay**, in draft mode only. In Next.js, render `<VisualEditing/>` from `separe/next/visual-editing`. Elsewhere:

   ```ts
   import { enableVisualEditing } from 'separe/visual-editing'

   enableVisualEditing({ studioUrl: 'https://cms.example.com' })
   ```

   A refresh from the Studio reloads the page by default. The `refresh` and `navigate` options, for client-side routers, are in the [SDK reference](../reference/sdk/frameworks.md#visual-editing-overlay).

Outside the Studio, a click opens the field in a new Studio tab: the Presentation tool with this page and field.

- Hold **Alt** (Option) to use links and buttons on the page normally.
- **Esc** hides the outline.
- **Alt+Enter** opens the focused element's field from the keyboard.

## The Presentation tool

Open **Presentation** from the Studio's sidebar. Or open it from a document's **Preview** menu (**Presentation**, side by side), which starts on that document's page.

Opened from a document, the toolbar starts with **Back to editor**, which returns to that document's editor. The document panel's **Open in the editor** does the same for the document open in the panel.

Its parts:

- **Frame**: the website in draft mode. Its origin must be a [preview origin](#security).
- **Site**: projects with several sites pick one. Each site's preview URL is used.
- **Perspective**: **Drafts**, **Published** or an open release. The frame re-enables draft mode with that perspective. The document panel edits the same thing, a release's version when a release is chosen.
- **Address**: the frame's current path. Type a path and press Enter to go there.
- **Viewport**: desktop, tablet (768 px) and mobile (375 px) change the frame's width inside the page.
- **Overlays**: outlines on or off.
- **Reload, new tab**: reload the frame, or open the page in a new tab in draft mode.
- **Document panel**: the clicked document in the full editor, with the clicked field focused. Or **On this page**: the documents the overlay found.

Navigation syncs both ways through the route index ([URLs and routing](urls-and-routing.md)). Edits, also by other people and agents, refresh the frame through the [live stream](live-content.md).

The state is in the URL, so a Presentation link can be shared:

```text
?site=main&preview=/about&id=about&type=page&path=title&perspective=drafts&viewport=mobile
```

`preview` is the frame's path, and `path` is the focused field.

- At narrow widths the panel stacks under the frame.
- A project without a preview URL shows how to set one up.
- A project without a preview secret previews published content.
- When the site rejects the preview, Presentation explains why above the frame.

## Check the preview connection

The Studio cannot read what the frame shows, because the website is another origin. So Separe checks from the server. It calls each site's draft-mode route the way Presentation does, with a `POST` that has a fresh draft-mode token as `secret` and `redirect=/`. Then it reports what came back.

Run the check in one of these ways:

- **In Presentation**, the check runs by itself when draft mode was requested and no overlay reported within a few seconds. It runs once per site and perspective. A problem appears above the frame. It starts with a sentence for editors (for example "the website at localhost:3000 is not running": ask the person who runs the website), then **Check again** and the preview settings (admins). **Technical details** holds the check's result and, for admins, a link to this section. **Preview not loading? Check the connection** under the frame runs it by hand.
- **In Settings › Websites › Draft preview**, **Test preview URL** checks every site with the saved URL and secret.
- **Over HTTP** ([reference](../reference/http-api/querying.md#preview-and-visual-editing)):

  ```http
  POST /p/:projectId/v1/preview/:dataset/check
  { "site": "…", "path": "…" }
  ```

  Both body fields are optional.
- **Over MCP**: `check_preview`.

Each result carries:

- `status`, `message` and `hint`;
- the called `url`, never the token or the secret;
- the site's `httpStatus`;
- `response`, the first 200 characters of its answer.

In the demo project, the result also has `demoWebsite.command`: the command that sets up and starts the demo's website ([The demo project](../getting-started/demo.md#the-website)). Preview shows it when the website on your computer is not running.

The check needs `content:read`. Roles and tokens limited to some document types get `403 preview_not_allowed`, because a draft-mode token is signed for the call. The check changes nothing in Separe.

### Statuses and fixes

- **`ok`**: the route accepted the token, with a redirect or a `2xx`. Nothing to fix. If the page still has no outlines, see [Troubleshooting](#troubleshooting).
- **`invalid_secret`**: `401` or `403`. The site's secret is not the project's.
  1. Copy the secret from **Settings › Websites › Draft preview**. Admins see it.
  2. Set it on the site as `SEPARE_PREVIEW_SECRET`, for example in `.env.local`, and restart the site.
  3. Make sure the enable route checks that variable. The client must be for this project and the dataset you preview, or pass `projectId` and `dataset`:

     ```ts
     defineEnableDraftMode({ client, secret: process.env.SEPARE_PREVIEW_SECRET })
     ```

  A hosting login wall, such as deployment protection, also answers `401`.
- **`not_found`**: `404`, no route at that URL. Add the enable route ([Set up a site](#set-up-a-site)), or correct the preview URL in **Settings › Websites › Draft preview** or the site's preview URL in **Settings › Websites**.
- **`method_not_allowed`**: `405`, the route exports only `GET`. Export `{ GET, POST }` and update `separe` on the site.
- **`site_error`**: another `4xx` or `5xx`. Check the site's server log.
- **`unreachable`**: no answer (refused, DNS, or a timeout after 8 s). Start the site, or check the address. When a loopback address (`localhost`, `127.0.0.1`) refuses the connection, the result has `notRunning: true` and says the website is not running, as in the demo project before its [example website](../getting-started/demo.md#the-website) is started. The check runs from the Separe server, so a site that only runs on your computer may still work in your browser.
- **`blocked`**: the address is private, and outbound requests follow the [webhook policy](webhooks.md). On a self-hosted server, allow private addresses with `SEPARE_ALLOW_PRIVATE_NETWORK=1`. A CMS on a loopback `SEPARE_PUBLIC_URL` (local development) allows them already.
- **`no_preview_url`**, **`no_secret`**: nothing to call, or no secret to sign a token with. Set them in **Settings › Websites › Draft preview**.

## Stega and stegaClean

With `stega` on, the client asks the query API for a [source map](#content-source-maps). It appends an invisible marker to every prose string of the result. Browsers render nothing for it. The marker is:

```text
U+2063, the field's origin as compact JSON in 2-bit zero-width characters (U+200B, U+200C, U+200D, U+2060), U+2064
```

**What is encoded.** By default, strings with visible text. Never encoded:

- slugs, URLs and paths (`https:`, `/…`, `#…`, `mailto:`);
- dates and colours;
- keys starting with `_`;
- keys such as `slug`, `href`, `url`, `src`, `style`, `layout`, `variant`, `id`, `lang`, `date`, `publishedAt`.

Choose yourself with a filter:

```ts
const client = createClient({
  apiHost, projectId, dataset, token,
  stega: {
    enabled: true,
    studioUrl,
    filter: (ctx) => ctx.sourcePath !== 'seo.title' && ctx.filterDefault(ctx),
  },
})
```

`ctx` is `{ value, resultPath, sourcePath, document: { _id, _type }, filterDefault }`.

Per call, turn stega off, or encode published results too:

```ts
client.fetch(q, params, { stega: false })
client.fetch(q, params, { stega: { published: true } })
```

The Next helpers encode published results in draft mode, so the overlay works in every perspective.

**Strip it wherever a string is not rendered text**: `<title>` and metadata, comparisons and `switch` statements, URLs you build, dates you parse, keys.

```ts
import { stegaClean } from 'separe'

// Objects and arrays are cleaned deeply.
const { route, doc } = stegaClean(await load(params))
if (stegaClean(section.layout) === 'wide') { /* … */ }
```

`stegaClean` removes only complete markers, so emoji sequences and other zero-width characters in your content stay intact. `stegaDecode(text)` returns the first origin in a string, and `stegaDecodeAll(text)` returns all of them.

## data-separe attributes

Images, videos and sections have no text to carry stega. Mark them with an attribute:

```tsx
import { createDataAttribute } from 'separe'

const attr = createDataAttribute({ projectId, dataset, studioUrl, id: post._id, type: 'post' })
<img src={urlFor(post.mainImage).url()} data-separe={attr('mainImage')} />
<section data-separe={attr(`sections[_key=="${s._key}"]`)}>…</section>
```

The value is JSON:

```text
{ origin: "separe", projectId, dataset, id, type, path, studioUrl? }
```

An element with both an attribute and stega text inside opens the innermost one under the pointer.

## Content source maps

Any query can return its source map. Ask for it in one of these ways:

```text
GET  ?resultSourceMap=true
POST { …, "resultSourceMap": true }
MCP  query tool with resultSourceMap: true
SDK  client.fetch(q, params, { resultSourceMap: true, filterResponse: false })
```

The map says, for each value of the result, which document field it came from. It covers projected and renamed fields, references (`author->name`), localized values, array items and Portable Text spans. Computed strings are not mapped. It follows the result's perspective and read rules.

The format, with an example, is in [HTTP API: content source maps](../reference/http-api/querying.md#content-source-maps).

## Messages

The overlay and the Studio talk over `postMessage`. Both sides accept only messages from an allowed origin and the expected window. The site posts only to the Studio's origin, and only when it is framed. The message types and payloads are in the [SDK reference](../reference/sdk/frameworks.md#visual-editing-overlay).

## Security

- **Preview origins.** The Studio frames, and accepts messages from, only the project's preview origins. They are:
  - the origin of the preview URL;
  - every site's URL and preview URL;
  - `settings.preview.origins` (**Settings › Websites › Advanced › Other preview addresses**, one per line, scheme + host + port).

  The Studio's `Content-Security-Policy` adds them to `frame-src` and `form-action` per project. It does so only for signed-in users of that project, capped at 2 KB per project. Reload the Studio after changing the origins. The CMS's own origin is never a preview origin, and a custom `SEPARE_STUDIO_CSP` gets none.
- **The secret stays secret.** Only project admins can read `settings.preview.secret`. Editors and API tokens get it redacted.
  - The Studio and agents ask for a draft-mode token (`content:read`):

    ```http
    POST /p/:projectId/v1/preview/:dataset/token
    ```

  - The token is valid for 5 minutes, signed with the secret and bound to the project and dataset. The site's enable route refuses a token for another project or dataset.
  - Draft mode shows the site as its own read token sees it. Roles and tokens limited to some document types get `403 preview_not_allowed`.
  - The token travels in a POST body. The enable route answers with `Referrer-Policy: no-referrer` and `Cache-Control: no-store`.
- **The frame is sandboxed.** It allows scripts, its own cookies, forms and popups, but no navigation of the Studio.
- **Stega comes only from Separe.** Stored content never contains stega blocks. Every write removes them, so an editor cannot plant a block that names another Studio. Without a `studioUrl` option, the overlay learns the Studio from the stega on the page only when every block names the same Studio. Pass `studioUrl` (as above) when pages also show text from other sources.
- **Read rules hold.** Source maps, preview URLs and tokens need `content:read` on the dataset. Types outside a role's read scope behave as missing. Private types, such as form submissions, have no preview.

## Agents

- **`get_document_urls { preview: true }`**: a document's page and draft-mode URL on every site, or why it has none. `includeToken: true` adds a short-lived token to POST as `secret`.
- **`check_preview`**: each site's draft-mode route checked from the server, with a [status and the fix](#check-the-preview-connection).
- **`decode_stega`**: the document id and field path behind each string of text or HTML copied from a draft-mode page. Then edit it with `edit_document`.
- **`query`** with `resultSourceMap: true`: the source map of any query.

All are read-only.

Reference: [MCP tools: visual editing](../reference/mcp-tools/core-tools.md#visual-editing).

## Troubleshooting

- **No Presentation in the sidebar.** The project and its sites have no preview URL. Set one in **Settings › Websites** ([above](#set-up-a-site)).
- **The frame stays blank or shows a browser error.** Either the site's origin is not a preview origin, or the site forbids framing.
  - Add the origin, then reload the Studio.
  - If the site sends `X-Frame-Options` or `frame-ancestors`, allow the Studio's origin.
- **"No visual-editing overlay on this page".** The overlay is not running (is draft mode off?), or `studioUrl` does not match the Studio's origin. Check the browser console of the frame.
- **No outlines, but the overlay is connected.** The page has no stega. Either `stega.enabled` is off in the client, the strings were filtered (URLs, slugs) or cleaned, or the query does not go through the client. Use `data-separe` for elements without text.
- **Draft mode works in a tab but not in the frame.** The browser blocks the draft-mode cookie in a third-party frame.
  - Serve the Studio and the site from the same site: `cms.example.com` and `www.example.com`, or locally both on `localhost`.
  - Or use https, so the cookie can be `SameSite=None; Secure`.
- **Presentation shows a problem above the frame** (`invalid_secret`, `405`, `preview_not_allowed`, no secret). The server checked the site's draft-mode route. Follow the fix in [Check the preview connection](#check-the-preview-connection).
- **A heading has odd characters in the page title or a URL.** A stega string reached metadata or a URL. Wrap it in `stegaClean()`.
- **Clicks open the wrong field.** The value was found by text and appears in several fields. Project the field directly instead of computing it, or mark the element with `data-separe`.
