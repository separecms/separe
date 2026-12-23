---
updated: 2026-12-23
---

# Share images

Give every page a branded share image (`og:image`): a 1200 × 630 card with the page's title, its image and your logo, generated from a template.

In the Studio: [Titles, descriptions and share images](../manual/seo.md).

**Share images** is a part of the built-in [SEO plugin](seo.md) (`seo.images` in code and over the API). You configure it in two places:

- **In code**, next to your document types and deployed with the schema: which types get cards, the template, and the fields that fill it.
- **In the Studio**, for what editors may change: colours, fonts, logo, fallback image and the template per type.

Code wins where both set a value, and the Studio shows those values as locked. Page metadata and the Next.js helpers use the card when a page has no share image of its own.

Every key, binding, route, tool and error is in the [Share images reference](../reference/share-images.md).

**On this page**

- [Turn it on](#turn-it-on)
- [Which types get cards](#which-types-get-cards)
- [Which image a page shares](#which-image-a-page-shares)
- [Templates](#templates)
- [Cards in code](#cards-in-code)
- [Your own template](#your-own-template)
- [Cards in the Studio](#cards-in-the-studio)
- [Settings](#settings)
- [On the website](#on-the-website)
- [Agents](#agents)
- [Caching and updates](#caching-and-updates)
- [Install the renderer](#install-the-renderer)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)

## Turn it on

Share images is **off in every project** until a project admin turns it on. SEO itself must be on too.

1. Open **Settings › Modules & plugins** and switch **Share images** on under SEO. Or over the API, with an admin token:

   ```bash
   curl -X PATCH "$SEPARE_URL/v1/projects/$PROJECT/plugins" \
     -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{ "plugins": { "seo.images": true } }'
   ```

2. Open **SEO** in the project sidebar (**Insights** section) and choose the **Share images** tab. The page shows a preview of a real document's card.
3. Check the **Logo**: it is the one of the project's [Brand](branding.md) until you choose another. Pick the **Accent** colour and choose **Save changes**.

With nothing else set, every public document type with a URL (a permalink in **Settings › Languages & URLs**) gets cards from the `standard` template. The title, the description and the featured image fill it.

The demo project (`npm run demo`) has it on. Posts and pages use a template defined in its schema.

## Which types get cards

One list says which document types get a generated card and the **Share image** tab in the editor. It is decided in this order:

1. **Private types never get cards.** That covers the editorial handbook, every form's submissions and any type with `visibility: 'private'`. Nothing turns it on ([private types](access-control/private-content.md#private-types)). A type with `perDocumentVisibility` gets cards for its public documents; a [private document](access-control/private-content.md#private-documents) has no card URL (404).
2. **Code**: `options.og` on the type. `false` turns cards off; `true` or an object turns them on ([Cards in code](#cards-in-code)). The Studio shows it as **Set in code**.
3. **The Studio's list**: the `cardTypes` option, switched under **Types and templates** on the Share images page. It groups the types like **Content** ([the SEO guide](seo.md#change-the-list-in-the-studio) has the details). It holds only the types that differ from the default.
4. **The default**: on for types with a URL. Off for the rest, such as the site settings singleton.

A type that is off has no **Share image** tab. Its card URL answers `404 seo_no_card`, and the info route says `covered: false` with the `reason`. Its pages share their own image or the site's. A private type gets no preview either (`422 seo_private_type`).

SEO keeps [its own list](seo.md#which-types-get-seo) with the same rules, because a type can need search metadata without a generated card.

## Which image a page shares

The page's metadata takes the share image in this order:

1. the document's own `seo.ogImage` (an editor chose it);
2. **the generated card**, when the type gets cards;
3. the featured image, then other images, the type's image and the site's image ([The share image](seo.md#the-share-image)).

The card wins over the featured image because it contains it. To use a document's own image when it has one, and the card only when it has none, set `prefer: 'image'` on the type ([Cards in code](#cards-in-code)).

## Templates

A template is the layout of the card. Four ship with Separe:

- **Standard** (`standard`, the default): text on the left, the page's image down the right edge. Fits most sites.
- **Split** (`split`): the image on the left half, the text on a panel in your accent colour.
- **Banner** (`banner`): the image fills the card, with the title in white on a dark fade. For photo-led sites.
- **Minimal** (`minimal`): type only, a large title and an accent rule. For sites without photos.

Pick one on the Share images page:

- **Types and templates** sets this project's **Default template**, and a template per document type. For example, Banner for blog posts and Minimal for docs pages.
- **Templates** lists the built-in templates and those your schema defines. **Preview** tries one on the current document without saving.

Which template a page gets, first match wins:

1. the type's `options.og.template` in the schema ([Cards in code](#cards-in-code)), shown as **Set in code**;
2. the template for its type in the project's settings;
3. the project's default template;
4. the server's default template.

A template of your own is written in code: [Your own template](#your-own-template).

## Cards in code

Configure cards on a document type with `options.og` and deploy with the schema:

```ts
// separe.config.ts (or your schema file)
import { defineType } from 'separe/schema'

export const post = defineType({
  name: 'post',
  type: 'document',
  featuredImage: 'mainImage',
  options: {
    og: {
      // standard, split, banner, minimal, or your own
      template: 'split',
      // GROQ-lite, evaluated on the document
      eyebrow: 'categories[0]->title',
      subtitle: 'coalesce(excerpt, seo.metaDescription)',
      // fixed for this type
      theme: { accent: '#2b3fd8', headingFont: 'Funnel Display' },
    },
  },
  fields: [/* … */],
})
```

```bash
npx separe schema deploy
```

The keys, all optional:

- **`template`**: a built-in template name, or your own [`defineOgTemplate()`](#your-own-template).
- **`title`, `subtitle`, `eyebrow`, `image`, `alt`**: GROQ-lite expressions. Left out, they follow conventions: the preview title, the meta description or excerpt, the type's title, the featured image, and "title – site name" ([the defaults in full](../reference/share-images.md#type-options)).
- **`theme`**: colours, fonts and images fixed for this type. Editors cannot change them.
- **`prefer`**: `'card'` (default) or `'image'` ([Which image a page shares](#which-image-a-page-shares)).

Turn cards off for a type with `og: false`, and on with the defaults with `og: true`. A private type cannot take `options.og` other than `false`.

The server checks `options.og` when you deploy. A mistake fails with `422 invalid_schema` and a path, for example `types[0].options.og.eyebrow: Invalid expression: …`.

## Your own template

A template is data: a tree of elements with bindings. Write it with JSX or with `h()` from `separe/og`:

```tsx
/** @jsxImportSource separe/og */
import { defineOgTemplate, fit } from 'separe/og'

export const article = defineOgTemplate({
  name: 'article',
  title: 'Article',
  theme: { accent: '#2b3fd8' }, // fixed: editors cannot change the accent
  root: (
    <div
      style={{
        display: 'flex', width: 1200, height: 630,
        backgroundColor: '{{theme.background}}', fontFamily: '{{theme.bodyFont}}',
      }}
    >
      <div
        style={{
          display: 'flex', flexDirection: 'column', justifyContent: 'center',
          width: 640, padding: 64,
        }}
      >
        <div $if="eyebrow" style={{ color: '{{theme.accent}}', fontSize: 22, fontWeight: 700 }}>
          {'{{eyebrow}}'}
        </div>
        <div
          style={{
            display: 'block', width: '100%', lineClamp: 3,
            fontFamily: '{{theme.headingFont}}', fontWeight: 700,
            fontSize: fit('title', [[0, 64], [40, 52], [80, 42]]),
          }}
        >
          {'{{title}}'}
        </div>
      </div>
      <img
        $if="image" src="{{image}}" width={560} height={630}
        style={{ width: 560, height: 630, objectFit: 'cover' }}
      />
    </div>
  ),
})
```

Then name it on a type:

```ts
options: { og: { template: article } }
```

How it works:

- **Elements** are `div`, `span`, `p` and `img`.
- **Bindings** in any string: `{{title}}`, `{{subtitle}}`, `{{eyebrow}}`, `{{date}}`, `{{site.name}}`, `{{site.host}}`, `{{type.title}}`, and the theme tokens such as `{{theme.accent}}`. For text on the accent colour use `{{theme.onAccent}}`: it is always a colour people can read there.
- **`$if` and `$unless`** render an element only when a value is set, or only when it is empty.
- **`fit(value, steps)`** picks a font size by the value's length.
- **Images** come only from bindings: `{{image}}` (the document's, or the fallback image) and `{{logo}}`. A template cannot load a URL.
- **Private files are never drawn.** A card is public, so a private image (`private-image-…`, such as a form upload or a file of a private document) is left out. The card is then drawn as for a document without an image. A private logo or fallback image is left out the same way.
- **Crop and hotspot** of an image decide what the card shows of it. Give the image a width and a height in pixels and `objectFit: 'cover'`, as above: the server then cuts it to that box around the hotspot.
- **Layout** is Satori's: flexbox, grid and a large part of CSS ([Satori's CSS support](https://github.com/vercel/satori#css)). Every element is a flex container that does not shrink; set `display: 'block'` for a text with `lineClamp`.
- **Long words** break at the end of the line. Set `overflowWrap` or `wordBreak` for another rule.

Components run on your machine when the template is defined, so the deployed schema holds plain data. The server never runs template code. `defineOgTemplate()` checks the template at once and throws with every problem and its path.

The Share images page and `seo_card_templates` also list warnings: a style property the renderer does not know, a font that is not loaded, a name that is no colour. Cards are drawn without that style, and the schema deploys.

## Cards in the Studio

Open **SEO › Share images** in the project sidebar. Every setting of the look is on this page, next to a preview of a real page.

- **How share images work** at the top says which pages get a card, when websites use it, and what wins. **Hide** folds it away, and **How it works** brings it back.
- **The preview** shows a real document's card with your unsaved changes. Pick another document or try another template without saving.
- **The save bar** at the bottom: **Save changes** makes your changes live, and **Discard** drops them.
- **The ↺ button** next to a value puts the default back. For one site, it puts back the value for all sites.

The settings, by section:

- **Brand**
  - **Site name**: next to the logo, and part of the alt text. Empty: the website's name (**Settings › Websites**), else the display name of the project's [Brand](branding.md), else the project name.
  - **Logo**: top left, next to the site name. Empty: the logo of the project's [Brand](branding.md#share-cards) (**Settings › General**), or its mark. Where the logo stands on a dark colour, the card takes the logo for dark backgrounds. Choose an image here only when the cards need another one; a PNG or SVG with a transparent background works best.
- **Colours** (any CSS colour)
  - **Background**: behind the text. In Split it colours the text on the accent panel when people can read it there, else the **Text** colour, black or white does; in Banner, it is the logo chip.
  - **Text**: the title and the site name.
  - **Secondary text**: the subtitle and the site address.
  - **Accent**: the eyebrow above the title and the short rule. In Split, the whole text panel.
- **Fonts**
  - **Heading font**: the title and the site name, in bold.
  - **Body font**: the eyebrow (bold), the subtitle and the site address.
- **When a document has no image**
  - **Fallback image**: takes the image's place.
  - **Fallback background**: fills the image area of Split and Banner when there is no image at all.
- **Types and templates**
  - **Default template**: for every type without a template of its own.
  - **Each type**, grouped like **Content**. Each group says how many of its types get cards and can collapse. Groups of private types only, such as **Other types** when it holds only form types, start collapsed with the lock.
  - **Each row**: the type's title and name, whether it gets cards and why, and its template. Private types show the lock and stay off.
- **Templates**: the built-in ones and those your schema defines.

With several sites, pick a site at the top to set values for it alone. Empty values use the settings for all sites.

Values the code sets show **Set in code** and are read-only here. The note under the setting says which template or type sets it. Change them in the schema and deploy.

In the editor, the **Share image** tab of a document has two parts:

- **What networks show**: the page as Facebook, LinkedIn and X show it once the draft is published, and where its picture comes from. The **SEO analysis** tab shows the same picture.
- **The generated card**: the card with the unpublished changes, its template, and where each value comes from. A note says what the card leaves out, such as emoji.

### Fonts

Three fonts ship with Separe: **Inter**, **Funnel Display** and **Source Serif 4** (SIL Open Font License).

- **Inter** and **Source Serif 4** have Latin, Greek, Cyrillic and Vietnamese letters.
- **Funnel Display** has Latin letters. Other letters in a title come from Inter.
- **Hebrew** and **Thai** are drawn with Noto Sans, whatever font you choose.
- **Arabic, Chinese, Japanese, Korean and Indic scripts** need a Google font that has them, such as `Noto Sans Arabic` or `Noto Sans JP`.

Use any family from [Google Fonts](https://fonts.google.com):

1. Click **Google font** next to the heading or body font.
2. Pick a suggested family, or type any family name as Google writes it (`Playfair Display`).
3. Click **Download and use**, then **Save changes**.

What happens:

- The server downloads the regular (400) and bold (700) TTF files once, from `fonts.googleapis.com` and `fonts.gstatic.com`. Only the family name is sent.
- The files go to the media library. Cards render from them without contacting Google again.
- A family without a bold weight uses its regular weight for bold text (the message says so).
- Google Fonts are under the SIL Open Font License or the Apache License 2.0, so they are fine for share images.
- A family is installed per dataset. Install it again in each dataset that renders cards.

Without outbound network access, download the TTF files from fonts.google.com yourself and **Upload** them. An uploaded TTF, OTF or WOFF file (not WOFF2) serves both weights.

## Settings

The options are two settings pages. The Share images page edits both; **Settings › Modules & plugins › SEO › Configure** links there.

- **Templates** (`templates`): which document types get cards, the project's default template and a template per type.
- **Brand** (`brand`): the site name, the logo, the colours, the fonts and the fallback image. With several websites, each can have its own.

Agents change them with `update_plugin_settings` ([Agents](#agents)).

Share images has no server-wide settings. To give every project of a server the same starting look, set it in the plugin's entry of the server's `separe.config.*` and restart:

```js
// separe.config.mjs (server)
export default {
  plugins: [
    {
      use: 'builtin:seo',
      options: { template: 'split', accent: '#2b3fd8', headingFont: 'Funnel Display' },
    },
  ],
}
```

A project that leaves a value alone uses that one. Logos and fallback images live in each project's media library, so each project sets its own.

## On the website

With Next.js and `separe/next/seo`, there is nothing to do. `generateMetadata` gets the card in `openGraph.images`, with `width`, `height`, `type` and `alt`, and Next renders the tags:

```html
<meta property="og:image" content="https://cms.example.com/plugins/seo/a1b2c3d4/card/production/hello-world.jpg?v=4f1c2a9e0b7d3e65">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:alt" content="Hello world – Acme">
```

Other frameworks read the same values from the [meta route](seo/nextjs.md#the-meta-route), or ask for the card alone.

The request:

```bash
curl "$SEPARE_URL/plugins/seo/$PROJECT/cards/info?id=hello-world"
```

The response:

```json
{
  "id": "hello-world",
  "type": "post",
  "covered": true,
  "reason": "on_in_code",
  "prefer": "card",
  "template": "demo-brand",
  "url": "https://cms.example.com/plugins/seo/a1b2c3d4/card/production/hello-world.jpg?v=4f1c2a9e0b7d3e65",
  "width": 1200,
  "height": 630,
  "mimeType": "image/jpeg",
  "alt": "Hello world – Acme",
  "v": "4f1c2a9e0b7d3e65"
}
```

The `v` value is a hash of the template, the theme and the card's data. A changed card gets a new URL, so social networks fetch it again.

Link preview crawlers may always fetch the cards: the server's `robots.txt` allows `/plugins/`. Search engines may index them like the images, unless **Hide media from search engines** is on ([Security: Search engines](../self-hosting/security.md#search-engines)).

## Agents

Load the tools with `…/mcp?toolsets=core,seo`:

- **`seo_card_templates`**: the renderer state, the templates, each type with whether it gets cards and why, the expressions that fill it, and the tokens the code locks.
- **`seo_card_preview`**: render a document's card (draft or published), optionally with another template, theme or `siteName`, without saving; `includeImage` returns the image.
- **`seo_card_regenerate`**: drop cached cards and render them again (`dryRun` first).
- **`seo_card_types`**: which types get cards (admin, `dryRun` first). `types` switches types on or off; `null` puts one back to its default:

  ```json
  { "types": { "tag": false, "author": true }, "dryRun": true }
  ```

  A private type is refused with `seo_private_type`, a type the schema decides with `seo_type_locked`.
- **`seo_card_font`**: download a Google font for the cards (admin). Add `use: "heading"`, `"body"` or `"both"` to save it as that font at once:

  ```json
  { "family": "Playfair Display", "use": "heading" }
  ```

Templates and the brand are the settings pages `templates` and `brand`, changed with `update_plugin_settings`. Send it with `dryRun: true` first, then with `confirm: true` instead. This gives blog posts the Banner template:

```json
{
  "name": "update_plugin_settings",
  "arguments": {
    "plugin": "seo",
    "section": "templates",
    "values": { "typeTemplates": [{ "type": "post", "template": "banner" }] },
    "dryRun": true
  }
}
```

To try a template before you switch, render a page's card with it. Nothing is saved:

```json
{
  "name": "seo_card_preview",
  "arguments": { "id": "hello-world", "template": "minimal", "includeImage": true }
}
```

The topic `share-images` of the plugin's agent skill `seo` walks through the tools.

## Caching and updates

- A card renders on its first request and is kept on disk under `<data dir>/cache/plugins/seo/<project>/`.
- Publishing a document renders its new card in the background.
- A change to the document, the template or the settings changes the hash, so the next request renders the new card. A project keeps up to 5,000 cards on the disk, and all projects of a server together 2 GB. Beyond that the cards nobody asked for the longest go first.
- After replacing an image or font file in place, run **Render all again** on the Share images page, or `seo_card_regenerate`.
- With the current `?v=`, the card is served with `Cache-Control: public, max-age=31536000, immutable`, so a CDN keeps it.
- A card drawn while one of its images could not be read is served with `Cache-Control: no-store` and `X-Separe-Card: incomplete`. It is not kept on disk. After a minute the next request draws it again.
- Two cards render at once. Up to 64 wait, previews in the Studio first, and the projects of a server take turns.
- A request that would wait longer than 8 seconds gets `503 seo_card_busy` with `Retry-After`. A card that rendered once comes from the cache.

Cards of **private datasets** are not public: their URLs answer `401`, like the rest of the website API. The page's metadata therefore names no picture, and the Studio says so above the preview.

## Install the renderer

Cards are drawn with [Satori](https://github.com/vercel/satori) and encoded as JPEG with sharp. Satori is a dependency of the plugin, not of the server, and loads only when a card renders.

- **Docker image**: included.
- **npm install of `@separecms/server`**: add it next to the server:

  ```bash
  npm install satori@0.67.1
  ```

- **A Separe checkout** (`scripts/gates.sh` does it for you):

  ```bash
  npm --prefix plugins/seo install
  ```

Without it, card routes answer `503 seo_renderer_missing`, and the Share images page shows the command.

## Limits

- Cards are for documents. Archives, app routes and language roots keep the site's share image.
- **No emoji.** The card leaves them out and closes the gap. A title of emoji only becomes the name of the website.
- **Letters no font has** are left out too, and the preview names them. Install a Google font that has them ([Fonts](#fonts)).
- **Right-to-left text** (Hebrew, Arabic) starts at the right, and the layout of the template stays as it is.
- **No external images or fonts**, and no `url()` in a style.

## Troubleshooting

**The card shows the name of the website instead of a title.** The document has no title, or its title has only emoji or letters no font has. Write a title, or name the field that has it with `options.og.title`.

**Letters are missing on the card.** The fonts of the card do not have them. The **Share image** tab names the letters and a font to install.

**A shared link shows no card.** Check the page with `seo_meta { id, explain: true }`. When `sources.ogImage` is not `Share images › …`, run `seo_card_templates` and look at the type's `reason`:

- `no_url`: the type has no permalink;
- `off_in_code`: `options.og: false` in the schema;
- `turned_off`: the Studio's list switches it off;
- `private_type`: private types never get cards.

A page of such a type also has no **Share image** tab. **Types and templates** on the Share images page says why for each type.

**A shared link still shows the old card.** Social networks keep the card they fetched. The card's URL changes when the card changes, so ask the network to read the page again: Facebook's Sharing Debugger or LinkedIn's Post Inspector.

**The template of one type cannot be changed.** Its schema sets it (`options.og.template`), so it shows **Set in code**. Change it in the schema and deploy.

**The renderer is missing.** See [Install the renderer](#install-the-renderer).

**A Google font does not download.** `seo_font_unreachable` means the server cannot reach `fonts.googleapis.com` or `fonts.gstatic.com`; upload the TTF files instead. `seo_font_unknown` means the name is misspelled: copy it from fonts.google.com, capitals included.

**The card uses Inter instead of my font.** The font is not installed in this dataset. The Share images page lists it under **Problems in the settings**.

**A template fails with `seo_card_render_failed`.** It uses CSS that Satori does not support. Preview it with `seo_card_preview` and simplify the style named in the message.
