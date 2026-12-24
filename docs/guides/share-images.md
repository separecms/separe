---
updated: 2026-12-24
---

# Share images

Give every page a branded share image (`og:image`): a 1200 × 630 card with the page's title, its image and your logo, drawn from a template.

In the Studio: [Titles, descriptions and share images](../manual/seo.md).

**Share images** is a part of the built-in [SEO plugin](seo.md) (`seo.images` in code and over the API). You configure it in two places:

- **In code**, next to your document types and deployed with the schema: which types get cards, the template, and the fields that fill it.
- **In the Studio**, for the look (logo, colours, fonts), templates of blocks, and the template of each type.

Code wins where both set a value, and the Studio shows those values as locked. Page metadata and the Next.js helpers use the card when a page has no share image of its own.

Every key, binding, route, tool and error is in the [Share images reference](../reference/share-images.md).

**On this page**

- [Turn it on](#turn-it-on)
- [Which types get cards](#which-types-get-cards)
- [Which image a page shares](#which-image-a-page-shares)
- [Templates](#templates)
- [Make a template in the Studio](#make-a-template-in-the-studio)
- [Lists and app pages](#lists-and-app-pages)
- [A picture of its own](#a-picture-of-its-own)
- [Redraw](#redraw)
- [Cards in code](#cards-in-code)
- [A template in code](#a-template-in-code)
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
3. Check **Look**: the logo is the one of the project's [Brand](branding.md). For another accent colour, click **Change for cards only**, pick it and click **Save**.

With nothing else set, every public document type with a URL (a permalink in **Settings › Languages & URLs**) gets cards from the `standard` template. The title, the description and the featured image fill it.

The demo project (`npm run demo`) has it on. Posts and pages use a template defined in its schema.

## Which types get cards

One list says which document types get a generated card and the **Share image** tab in the editor. It is decided in this order:

1. **Private types never get cards.** That covers the editorial handbook, every form's submissions and any type with `visibility: 'private'`. Nothing turns it on ([private types](access-control/private-content.md#private-types)). A type with `perDocumentVisibility` gets cards for its public documents; a [private document](access-control/private-content.md#private-documents) has no card URL (404).
2. **Code**: `options.og` on the type. `false` turns cards off; `true` or an object turns them on ([Cards in code](#cards-in-code)). The Studio shows it as **Set in code**.
3. **The Studio's list**: the `cardTypes` option, switched under **Where cards are made** on the Share images page. It holds only the types that differ from the default.
4. **The default**: on for types with a URL. Off for the rest, such as the site settings singleton.

A type that is off has no **Share image** tab. Its card URL answers `404 seo_no_card`, and the info route says `covered: false` with the `reason`. Its pages share their own image or the site's. A private type gets no preview either (`422 seo_private_type`).

SEO keeps [its own list](seo.md#which-types-get-seo) with the same rules, because a type can need search metadata without a generated card.

## Which image a page shares

The page's metadata takes the share image in this order:

1. the document's own `seo.ogImage` ([a picture of its own](#a-picture-of-its-own));
2. **the generated card**, when the type gets cards;
3. the featured image, then other images, the type's image and the site's image ([The share image](seo.md#the-share-image)).

The card wins over the featured image because it contains it. To use a document's own image when it has one, and the card only when it has none, set `prefer: 'image'` on the type ([Cards in code](#cards-in-code)).

## Templates

A template says what stands on the card, and where. Four ship with Separe:

- **Standard** (`standard`, the default): text on the left, the page's image down the right edge. Fits most sites.
- **Split** (`split`): the image on the left half, the text on a panel in your accent colour.
- **Banner** (`banner`): the image fills the card, with the title in white on a dark fade. For photo-led sites.
- **Minimal** (`minimal`): type only, a large title and an accent rule. For sites without photos.

You can add your own in two ways:

- **In the Studio**, from blocks, without code: [Make a template in the Studio](#make-a-template-in-the-studio).
- **In code**, with elements and CSS: [A template in code](#a-template-in-code).

Which template a page gets, first match wins:

1. the template an admin chose for its type in the project;
2. the type's `options.og.template` in the schema ([Cards in code](#cards-in-code)), shown as **From the schema**;
3. the project's default template;
4. the server's default template.

A template in code and one of the Studio can have the same name. The one in code wins, and the Studio says so.

## Make a template in the Studio

A template of the Studio is a list of blocks. The preview shows a real page's card while you edit.

1. Open **SEO › Share images**. Under **Where cards are made**, open the template list of a type and choose **New template…**.
2. Choose what to start from: one of the built-in templates or one of yours.
3. Give it a **Name**.
4. Add, move and remove blocks. Drag a block, or select it and press Alt and an arrow key.
5. Click **Save and use for** the type.

To make one that no type uses yet, click **Templates**, then **New template**.

The card has three parts: **Top** and **Bottom** are rows of up to 3 blocks, and **Middle** holds up to 6 blocks under each other. The blocks:

- **Logo**, **Website name** and **Website address**;
- **Small line**: the line above the title, usually the name of the type;
- **Title** and **Description**, with their size and number of lines. They stand in the middle, once each;
- **Author** and **Date**;
- **Field**: a field of the type, such as a price or a place, with a few words before and after it. Only fields everybody can see are offered;
- **Text**: a line that is the same on every card, up to 80 characters;
- **Short line**: a rule in the accent colour.

**Picture** puts the page's image on the right, on the left, behind the text, or leaves it out. **Behind the text** chooses the background or the accent colour.

What a template never shows:

- **An empty value.** A page without a price gets a card without the price, and without the words around it.
- **A private field**, whoever edits the template or writes it over the API. The same holds for a field that its type hides on that page.
- **A remote picture.** Pictures come from the page and the look.

**A type lost the field.** The card leaves the block out. The Share images page lists it under **Problems in the settings**, and the builder names the types.

**Two people edit the same template.** The second save is refused and changes nothing. The builder shows what happened: take their version, or save yours as another template.

**Delete a template** from its menu on **Templates**. The dialog says what uses it. Those types go back to the default template in the same step.

Templates are plugin settings (`cardTemplates`). [Snapshots](../self-hosting/backups-and-migration.md), copies of a project and the [settings file](settings-as-code.md) carry them. A project keeps up to 50.

## Lists and app pages

A page without a document can have a card too: the list of a type (`/blog`), a page of your app (`/contact`), and a start page that is no document. None has one until you turn it on.

1. Open **SEO › Share images**. The pages are under **Lists and app pages** in **Where cards are made**.
2. Turn the page on, and choose a template if the default does not fit.
3. Click **Save**.

The card shows the title and description of the page's metadata: the texts of `seoSite.types[]` and `seoSite.pages[]` in the [site settings](seo.md#site-defaults-and-the-homepage). It has no fields, no author and no date.

An image chosen for a page of your app (`seoSite.pages[].image`) wins over the card. The setting is `cardPages`:

```json
{ "cardPages": [{ "page": "archive:post" }, { "page": "app:/contact", "template": "minimal" }] }
```

## A picture of its own

An editor can give one page its own picture:

1. Open the document and its tab **Share image**.
2. Choose **Own picture**, then **Choose an image**. Pick one or upload it.
3. Click **Publish**.

Networks get the picture as a JPEG of 1200 × 630 pixels, cut around the **focal point** of the image ([Images](images-and-media/images.md)). A smaller image keeps its pixels and gets the same shape. An SVG goes out as it is, and so does every image of a project that serves [named presets only](images-and-media/images.md#presets-only).

The preview shows the picture right away. **Use the drawn card** takes it back. It is the same field as **Social image** on the **SEO** tab (`seo.ogImage`).

A type without the `seo` field has nowhere to keep it, so the tab offers only the drawn card. Somebody who may not change that field sees the picture and cannot change it.

## Redraw

Networks keep a picture by its address. **Redraw** gives a card an address it never had, so a network that reads the page again fetches it again. You do not need it after an edit: a changed card has a new address already.

- **One page:** its **Share image** tab › **Redraw**.
- **A type, a website or everything:** **SEO › Share images › Redraw…**. The dialog says how many published pages change before you click.

Who may: everybody who may publish the pages. For a website, that is every type with cards. Somebody with a [limit on changes](access-control/members.md#limit-a-role-to-some-documents-fields-or-languages) to some documents redraws only those, page by page.

Good to know:

- An address is never used twice.
- A redraw of 5,000 pages writes one mark. The 20 newest cards are drawn at once, the others when somebody asks for them. A restart of the server loses nothing.
- Your website shows the new address when it reads the page's metadata again. The Next.js helpers keep the metadata for 300 seconds, and a page that is built once shows it after the next build. Ask a network to read the page after that.
- Facebook and LinkedIn read a page again on request: the **Share image** tab links to their tools.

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

- **`template`**: a built-in template name, or your own [`defineOgTemplate()`](#a-template-in-code).
- **`title`, `subtitle`, `eyebrow`, `image`, `alt`**: GROQ-lite expressions. Left out, they follow conventions: the preview title, the meta description or excerpt, the type's title, the featured image, and "title – site name" ([the defaults in full](../reference/share-images.md#type-options)).
- **`theme`**: colours, fonts and images fixed for this type. Editors cannot change them.
- **`prefer`**: `'card'` (default) or `'image'` ([Which image a page shares](#which-image-a-page-shares)).

Turn cards off for a type with `og: false`, and on with the defaults with `og: true`. A private type cannot take `options.og` other than `false`.

The server checks `options.og` when you deploy. A mistake fails with `422 invalid_schema` and a path, for example `types[0].options.og.eyebrow: Invalid expression: …`.

## A template in code

A template in code is data: a tree of elements with bindings. Write it with JSX or with `h()` from `separe/og`:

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

Open **SEO › Share images** in the project sidebar. A preview of a real page stands next to the settings and follows every change before you save.

- **Look**: where the name, the logo, the colours and the fonts of the cards come from. **Edit brand** opens the project's [Brand](branding.md#share-cards). **Change for cards only** opens the values for the cards:
  - **Name and logo**: the name next to the logo, and a logo only for cards. Empty: the website's name (**Settings › Websites**) and the logo of the Brand, on a dark colour the one for dark backgrounds. Without a Brand: the project's name.
  - **Colours**: **Background**, **Text**, **Secondary text** (description and address) and **Accent** (the small line and the rule; in Split the whole panel).
  - **Fonts**: the heading font for the title and the name, the body font for the rest.
  - **When a page has no picture**: an image or a colour that takes its place.
- **Where cards are made**: one list of the document types and of the [pages without a document](#lists-and-app-pages).
  - **Default template** counts for every row that names no other.
  - Each row has a switch and a template. A click on its name shows one of its pages in the preview.
  - Types without an address wait behind one line at the end, and a line counts the private types, which never get cards.
- **Preview**: pick any page. **All templates** draws it with each of them; a click on one takes it for the type, and **New template…** starts one for it. The line under the picture says where the template comes from.
- **Templates**: the library and [the builder](#make-a-template-in-the-studio).
- **Redraw…**: [new addresses](#redraw).

One **Save** at the bottom saves everything on the page, and says before that how many published pages get a new picture. When somebody else changed the same setting meanwhile, the page names it and asks whose value counts.

**Several websites:** pick one at the top to give it its own look. Its empty values follow the settings of all websites. The list of types and the templates count for every website.

A type whose schema sets `options.og` shows **Set in code**, and its switch is read-only: change it in the schema and deploy. Its template can still be changed here. **From the schema** in the template list goes back to the one in code.

Who sees what: everybody who may read content sees the page. Admins change it.

In the editor, the **Share image** tab of a document shows:

- **Picture**: the whole share image with your unpublished changes, and whether networks have it already. **Open full size** shows it in a large window, with the original photo one arrow key away. **Download** and **Copy address** are next to it. A note says what the card leaves out, such as emoji.
- **Made from**: the drawn card or [a picture of its own](#a-picture-of-its-own). For a card: its template, the original photo, and each text with the field it comes from.
- **When somebody shares the link**: the page on Facebook and LinkedIn, on X, and in chat apps, which cut a small square out of the middle. The **SEO analysis** tab shows the same picture.
- **A network shows an old picture?** (published pages): links to the tools of Facebook and LinkedIn that read the page again, and [**Redraw**](#redraw).

### Fonts

Three fonts ship with Separe: **Inter**, **Funnel Display** and **Source Serif 4** (SIL Open Font License).

- **Inter** and **Source Serif 4** have Latin, Greek, Cyrillic and Vietnamese letters.
- **Funnel Display** has Latin letters. Other letters in a title come from Inter.
- **Hebrew** and **Thai** are drawn with Noto Sans, whatever font you choose.
- **Arabic, Chinese, Japanese, Korean and Indic scripts** need a Google font that has them, such as `Noto Sans Arabic` or `Noto Sans JP`.

Use any family from [Google Fonts](https://fonts.google.com):

1. In **Look**, click **Change for cards only**. Open the list of the heading or body font and choose **Add a Google font…**.
2. Pick a suggested family, or type any family name as Google writes it (`Playfair Display`).
3. Click **Download and use**, then **Save**.

What happens:

- The server downloads the regular (400) and bold (700) TTF files once, from `fonts.googleapis.com` and `fonts.gstatic.com`. Only the family name is sent.
- The files go to the media library. Cards render from them without contacting Google again.
- A family without a bold weight uses its regular weight for bold text (the message says so).
- Google Fonts are under the SIL Open Font License or the Apache License 2.0, so they are fine for share images.
- A family is installed per dataset. Install it again in each dataset that renders cards.

Without outbound network access, download the TTF files from fonts.google.com yourself and **Upload** them. An uploaded TTF, OTF or WOFF file (not WOFF2) serves both weights.

## Settings

The options are two settings pages. The Share images page edits both; **Settings › Modules & plugins › SEO › Configure** links there.

- **Templates** (`templates`): which document types and which [pages without a document](#lists-and-app-pages) get cards, the project's default template, a template per type, and the templates made in the Studio.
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

- **`seo_card_templates`**: the renderer state, the templates with their blocks and what uses them, each type with whether it gets cards and why, the fields a card of the type can show, and the tokens the code locks.
- **`seo_card_preview`**: draw a page's card (draft or published) and return the picture. `template`, `layout`, `theme` and `siteName` try something without saving. `pageKey` names a page without a document, such as `archive:post`.
- **`seo_card_template`**: save, change or delete a template of blocks (admin). `dryRun` says how many live pages change.
- **`seo_card_regenerate`**: give cards a new address (`dryRun` first, it counts the pages).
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
  "arguments": { "id": "hello-world", "template": "minimal" }
}
```

A template with the price of a product: try the blocks on a page, then save them.

```json
{
  "name": "seo_card_preview",
  "arguments": {
    "id": "oak-chair",
    "layout": {
      "image": { "place": "right", "size": "half" },
      "top": [{ "block": "logo" }],
      "middle": [{ "block": "title" }, { "block": "field", "field": "price", "before": "€ " }],
      "bottom": [{ "block": "siteAddress" }]
    }
  }
}
```

`seo_card_template { name: "price-tag", layout: … , dryRun: true }` checks it, and the call without `dryRun` waits for a person's approval. Every block and key: [Blocks](../reference/share-images.md#blocks).

The topic `share-images` of the plugin's agent skill `seo` walks through the tools.

## Caching and updates

- A card renders on its first request and is kept on disk under `<data dir>/cache/plugins/seo/<project>/`.
- Publishing a document renders its new card in the background.
- A change to the document, the template or the settings changes the hash, so the next request renders the new card. A project keeps up to 5,000 cards on the disk, and all projects of a server together 2 GB. Beyond that the cards nobody asked for the longest go first.
- For a new address without a change, [redraw](#redraw) the card.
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

- Cards of [lists and app pages](#lists-and-app-pages) show the texts of the page's metadata, no fields. Language roots without a front page keep the site's share image.
- A template of the Studio has blocks, not free positions. For another layout, write [a template in code](#a-template-in-code).
- One size, 1200 × 630, for every network.
- **No emoji.** The card leaves them out and closes the gap. A title of emoji only becomes the name of the website.
- **Letters no font has** are left out too, and the preview names them. Install a Google font that has them ([Fonts](#fonts)).
- **Right-to-left text** (Hebrew, Arabic) starts at the right, and the layout of the template stays as it is.
- **No external images or fonts**, and no `url()` in a style.

## Troubleshooting

**The card shows the name of the website instead of a title.** The document has no title, or its letters are only emoji or ones no font has. Write a title, or name the field that has it with `options.og.title`.

**Letters are missing on the card.** The fonts of the card do not have them. The **Share image** tab names the letters and a font to install.

**A shared link shows no card.** Check the page with `seo_meta { id, explain: true }`. When `sources.ogImage` is not `Share images › …`, run `seo_card_templates` and look at the type's `reason`:

- `no_url`: the type has no permalink;
- `off_in_code`: `options.og: false` in the schema;
- `turned_off`: the Studio's list switches it off;
- `private_type`: private types never get cards.

A page of such a type also has no **Share image** tab. **Where cards are made** on the Share images page says why for each type.

**A shared link still shows the old card.** Social networks keep the card they fetched. Ask the network to read the page again: the **Share image** tab links to Facebook's Sharing Debugger and LinkedIn's Post Inspector. When it still shows the old one, [redraw](#redraw) the card and ask again.

**The price is missing on the card.** The page has no price, or its type hides the field on that page. The Share images page lists a field that the type lost or keeps private under **Problems in the settings**.

**A new template in the schema does not show.** An admin chose another template for the type, and that one wins. Under **Where cards are made**, set the type to **From the schema**.

**The renderer is missing.** See [Install the renderer](#install-the-renderer).

**A Google font does not download.** `seo_font_unreachable` means the server cannot reach `fonts.googleapis.com` or `fonts.gstatic.com`; upload the TTF files instead. `seo_font_unknown` means the name is misspelled: copy it from fonts.google.com, capitals included.

**The card uses Inter instead of my font.** The font is not installed in this dataset. The Share images page lists it under **Problems in the settings**.

**A template fails with `seo_card_render_failed`.** It uses CSS that Satori does not support. Preview it with `seo_card_preview` and simplify the style named in the message.
