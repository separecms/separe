# Generated share images

The part **Share images** of the SEO plugin draws a 1200 × 630 card per document from a template, as JPEG. It is off until a project admin turns it on (**Settings › Modules & plugins**, the switch `seo.images`). Guide: [Share images](../../../../../docs/guides/share-images.md). Reference: [Share images reference](../../../../../docs/reference/share-images.md).

## Which image does a page share?

The share image of a page, in this order:

1. the document's own `seo.ogImage`;
2. the generated card, when the type gets cards (with `prefer: "image"` on the type, a document's own image wins first);
3. the featured image, other image fields, the type's and the site's image.

Check one page with `seo_meta { id, explain: true }`. `sources.ogImage.level` is `plugin` when the card is used.

## Start here

`seo_card_templates` returns:

- `renderer.available`: when false, the server lacks the renderer. Tell the operator to run `npm install satori@0.67.1` next to the server. The Docker image has it.
- `types[]`: each document type with `covered`, `source` (`private`, `code`, `settings`, `default`), `reason` and its `template`. The `mapping` lists the GROQ-lite expressions that fill title, subtitle, eyebrow, image and alt. `source: "type"` means the schema sets it (`options.og`); `default` means convention. `locked` lists the theme tokens the code owns.
- `templates[]`: built in (`standard`, `split`, `banner`, `minimal`), from the schema (`source: "code"`) and made in the project (`source: "studio"`, with their `layout` and `revision`). `usedBy` says which types and pages use each.
- `pages[]`: pages without a document (archives, app pages, the start page), and whether each gets a card.
- `issues[]`: problems in the settings, and styles of a schema template that the renderer does not draw.

`reason` values:

- `has_url`, `no_url`: the default: types with a permalink get cards. Cards only make sense for pages.
- `on_in_code`, `off_in_code`: the schema's `options.og` decides; changing it is a schema change.
- `turned_on`, `turned_off`: an admin switched the type in the settings.
- `private_type`: never, by design. Nothing turns it on, and `seo_card_preview` refuses it (`seo_private_type`).

With `type` or `detail: true` a type also has `fields`: what a field block of a template can show. Private fields are not in it.

Switch a type with `seo_card_types { types: { "tag": false, "author": true }, dryRun: true }`, then without `dryRun` (admin). The real call [always waits for a person](../../../../../docs/reference/permissions.md#always-approval) in Tasks. `null` puts a type back to its default. A private type or one the schema decides is refused.

## Preview and change the look

1. `seo_card_preview { id }` draws the draft card and returns the picture, so you can look at it. For a page without a document pass `pageKey` instead: `"archive:post"`, `"app:/contact"` or `"start"`. It also returns `plan.values`, the sources, and `notes`: what the card leaves out or replaces (`emoji_left_out`, `characters_left_out` with the font to install, `no_title`). Tell the person about them. A crop or a hotspot on the image decides what the card shows of it.
2. Try another look without saving: `seo_card_preview { id, template: "banner", theme: { accent: "#2b3fd8", headingFont: "Funnel Display" }, siteName: "Separe Journal" }`.
3. Save it on the settings pages: `update_plugin_settings { plugin: "seo", section: "templates", values: { template: "banner" }, dryRun: true }` and `section: "brand"` for the theme (`accent`, fonts, logo; one site in `sites`), then without `dryRun`. This needs `admin`, and the call waits for a person's approval in Tasks.

Settings:

- `template`: the default template.
- `typeTemplates: [{ type, template }]`: a template for one type. It wins over the template of the type's schema (`template.schema` in `seo_card_templates`); without a row the type goes back to that one.
- `cardPages: [{ page, template? }]`: the pages without a document that get a card. None by default. Send the whole list.
- `cardTypes: { on, off }`: the types that differ from the default. Use `types` in `seo_card_types` rather than writing it by hand.
- Theme: `background`, `text`, `muted`, `accent`, `fallbackBackground`, `headingFont`, `bodyFont`, `logo`, `fallbackImage`, `cardSiteName`. An empty `logo` is the logo of the project's own Brand (source `brand`), which a person sets in Settings › General; do not set `logo` only to repeat it.
- Per site: `sites: [{ site, …theme }]`.

Fonts are `Inter`, `Funnel Display`, `Source Serif 4`, an installed Google font by its family name, or the id of a TTF, OTF or WOFF file in the media library (not WOFF2).

## Make a template of blocks

No code and no deploy. For "show the price on the card" this is the way.

1. `seo_card_templates { type: "product" }`: `fields` has the names a field block can show.
2. Try the blocks on a real page and look at the picture:

   ```json
   {
     "id": "oak-chair",
     "layout": {
       "image": { "place": "right", "size": "half" },
       "ground": "background",
       "top": [{ "block": "logo" }, { "block": "siteName" }],
       "middle": [
         { "block": "eyebrow" },
         { "block": "title", "size": "l", "lines": 3 },
         { "block": "field", "field": "price", "before": "€ " }
       ],
       "bottom": [{ "block": "siteAddress" }]
     }
   }
   ```

3. `seo_card_template { name: "price-tag", title: "Price tag", layout, dryRun: true }`: `warnings` names types that lack the field, `pages` how many live pages change.
4. The same call without `dryRun` needs `admin` and waits for a person's approval in Tasks.
5. Use it: `update_plugin_settings { plugin: "seo", section: "templates", values: { typeTemplates: [{ type: "product", template: "price-tag" }] }, dryRun: true }`. Keep the rows that are there already: the list is saved as a whole.

The layout:

- `image`: `place` `right`, `left`, `behind` or `none`; `size` `third` or `half`. `ground`: `background` or `accent`, the colour behind the text.
- `top` and `bottom`: a row of up to 3 blocks. `middle`: up to 6, one under another.
- Blocks: `logo`, `siteName`, `eyebrow` (the small line above the title), `title` (`size` `s`, `m`, `l`; `lines` 1 to 5), `subtitle` (`lines` 1 to 4), `author`, `date`, `siteAddress`, `line`, `text` (`text`, up to 80 characters) and `field` (`field`, and `before` and `after` of up to 20 characters).
- `title` and `subtitle` stand in `middle`, once each. An empty value leaves its block out, with the words around it.
- Text cannot hold `{{values}}`; a private field is never drawn.

To change a template, pass the `revision` you read, so you do not overwrite somebody's work. `delete: true` removes one, and what used it goes back to the default template.

## Use a Google font

1. Check the name on fonts.google.com, capitals included: `Playfair Display`, not `playfair display`.
2. `seo_card_font { family: "Playfair Display", dryRun: true }` lists the files it would download.
3. `seo_card_font { family: "Playfair Display", use: "heading" }` downloads the regular (400) and bold (700) files into this dataset's media library and saves it as the heading font. `use` is `heading`, `body` or `both`; leave it out to only install. This needs `admin`, and the call waits for a person's approval in Tasks.
4. Check the result with `seo_card_preview { id }`.

Good to know:

- Only `fonts.googleapis.com` and `fonts.gstatic.com` are contacted, and only once. Only the family name is sent.
- `substituted` in the answer: the family lacks a weight and uses its nearest one (e.g. `Bebas Neue` has no bold).
- `seo_card_templates` returns `googleFonts.installed` (with `inDataset`) and `googleFonts.suggested`.
- A font is installed per dataset. `issues[]` in `seo_card_templates` names a theme font that is not installed here, so cards use Inter.
- Google Fonts are under the SIL Open Font License or Apache 2.0: fine for share cards.

Values the schema sets (a type's `options.og`, a template's `theme`) cannot be changed with settings. Tell the person to change them in the schema code and deploy with `npx separe schema deploy`.

## Cards in code (for the schema owner)

On a document type:

```ts
options: { og: { template: 'split', title: 'title', subtitle: 'coalesce(excerpt, seo.metaDescription)', eyebrow: 'category->title', prefer: 'card' } }
```

A template with free elements and CSS comes from `defineOgTemplate()` in `separe/og`. Mistakes fail the deploy with `422 invalid_schema` and a path under `options.og`.

## A new address

Cards follow the document, the template and the settings by themselves: the address carries a hash of all of them. Use `seo_card_regenerate` only when a network keeps showing an old picture. It gives the cards an address they never had.

1. `seo_card_regenerate { ids: ["…"], dryRun: true }`. Or one of `pageKey`, `type`, `site` (every page of a website) and `all: true`. `pages` says how many live pages change; tell the person for more than one page.
2. The same call without `dryRun`.
3. Websites show the new address once they read the metadata again (up to 300 seconds with the Next.js helpers). Then the network has to read the page: Facebook's Sharing Debugger, LinkedIn's Post Inspector.

This needs `content:publish` for every type it touches.

For one page with a picture of its own, set `seo.ogImage` on the document with `edit_document` and publish it.

## Errors

- `seo_renderer_missing` (503): the renderer is not installed; see the hint.
- `seo_no_card` (404): the type gets no card; see `seo_card_templates`.
- `seo_unknown_template` (404): use a name from `seo_card_templates`.
- `seo_invalid_template` (422): `details` lists each problem of the layout with its path.
- `seo_template_changed` (409): somebody else changed it; `details.template` is what is stored now. Make your change on that one.
- `seo_template_exists`, `seo_template_in_code` (409): choose another name.
- `seo_card_render_failed` (422): the template uses CSS that Satori does not support.
- `seo_card_busy` (503): many cards are being drawn. Wait `details.retryAfter` seconds and call again.
- `seo_font_unknown` (404): no such Google family; check the spelling and capitals.
- `seo_font_unreachable` (502): the server has no route to Google Fonts. Ask the person to download the TTF files from fonts.google.com and upload them on the Share images page.
- `seo_font_unusable` (422 or 502) and `seo_font_weight_unavailable` (422): the family's files cannot be used; pick another family.
- `401` on a card URL, or the reason `private_dataset`: the dataset is private. Cards are public for public datasets only.
