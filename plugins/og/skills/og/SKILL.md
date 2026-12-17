---
name: og
description: Set up and check generated share images (og:image cards) with the Share images plugin: which document types get cards, the template and the fields that fill it, the theme (colours, fonts including any Google font, logo, fallback image), previews of a document's card, and regenerating cached cards. Use when a person asks why a shared link shows no image or the wrong one, wants branded social cards, wants to change their colours or template, or after replacing a logo or font.
metadata:
  plugin: og
  audience: server
---

# Generated share images with the Share images plugin

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. Map of skills, packages and agent surfaces: [Ecosystem](../../../../docs/getting-started/ecosystem.md).

The plugin `og` renders a 1200 × 630 card per document from a template, as JPEG. It is built in and off until a project admin turns it on. Load its tools with `…/mcp?toolsets=core,og`. Guide: [Share images](../../../../docs/guides/share-images.md). Reference: [Share images reference](../../../../docs/reference/share-images.md).

## Which image does a page share?

The SEO plugin picks the share image in this order:

1. the document's own `seo.ogImage`;
2. the generated card, when the type gets cards (with `prefer: "image"` on the type, a document's own image wins first);
3. the featured image, other image fields, the type's and the site's image.

Check one page with `seo_meta { id, explain: true }`. `sources.ogImage.plugin` is `og` when the card is used.

## Start here

`og_templates` returns:

- `renderer.available`: when false, the server lacks the renderer. Tell the operator to run `npm install satori` next to the server. The Docker image has it.
- `types[]`: each document type with `covered`, `source` (`private`, `code`, `settings`, `default`), `reason` and its `template`. The `mapping` lists the GROQ-lite expressions that fill title, subtitle, eyebrow, image and alt. `source: "type"` means the schema sets it (`options.og`); `default` means convention. `locked` lists the theme tokens the code owns.
- `templates[]`: built in (`standard`, `split`, `banner`, `minimal`) and the ones the schema defines.
- `issues[]`: problems in the settings.

`reason` values:

- `has_url`, `no_url`: the default: types with a permalink get cards. Cards only make sense for pages.
- `on_in_code`, `off_in_code`: the schema's `options.og` decides; changing it is a schema change.
- `turned_on`, `turned_off`: an admin switched the type in the settings.
- `private_type`: never, by design. Nothing turns it on, and `og_preview` refuses it (`og_private_type`).

Switch a type with `og_configure { types: { "tag": false, "author": true }, dryRun: true }`, then without `dryRun` (admin). The real call [always waits for a person](../../../../docs/reference/permissions.md#always-approval) in Tasks. `null` puts a type back to its default. A private type or one the schema decides is refused.

## Preview and change the look

1. `og_preview { id, includeImage: true }` renders the draft card and returns it as base64 so you can look at it. It also returns `plan.values` and the sources.
2. Try another look without saving: `og_preview { id, template: "banner", theme: { accent: "#2b3fd8", headingFont: "Funnel Display" }, siteName: "Separe Journal" }`.
3. Save it on the settings pages: `update_plugin_settings { plugin: "og", section: "templates", values: { template: "banner" }, dryRun: true }` and `section: "brand"` for the theme (`accent`, fonts, logo; one site in `sites`), then without `dryRun`. This needs `admin`, and the call waits for a person's approval in Tasks.

Settings:

- `template`: the default template.
- `typeTemplates: [{ type, template }]`: a template for one type.
- `appliesTo: { on, off }`: the types that differ from the default. Use `types` in `og_configure` rather than writing it by hand.
- Theme: `background`, `text`, `muted`, `accent`, `fallbackBackground`, `headingFont`, `bodyFont`, `logo`, `fallbackImage`, `siteName`.
- Per site: `sites: [{ site, …theme }]`.

Fonts are `Inter`, `Funnel Display`, `Source Serif 4`, an installed Google font by its family name, or the id of a TTF, OTF or WOFF file in the media library (not WOFF2).

## Use a Google font

1. Check the name on fonts.google.com, capitals included: `Playfair Display`, not `playfair display`.
2. `og_install_font { family: "Playfair Display", dryRun: true }` lists the files it would download.
3. `og_install_font { family: "Playfair Display", use: "heading" }` downloads the regular (400) and bold (700) files into this dataset's media library and saves it as the heading font. `use` is `heading`, `body` or `both`; leave it out to only install. This needs `admin`, and the call waits for a person's approval in Tasks.
4. Check the result with `og_preview { id, includeImage: true }`.

Good to know:

- Only `fonts.googleapis.com` and `fonts.gstatic.com` are contacted, and only once. Only the family name is sent.
- `substituted` in the answer: the family lacks a weight and uses its nearest one (e.g. `Bebas Neue` has no bold).
- `og_templates` returns `googleFonts.installed` (with `inDataset`) and `googleFonts.suggested`.
- A font is installed per dataset. `issues[]` in `og_templates` names a theme font that is not installed here, so cards use Inter.
- Google Fonts are under the SIL Open Font License or Apache 2.0: fine for share cards.

Values the schema sets (a type's `options.og`, a template's `theme`) cannot be changed with settings. Tell the person to change them in the schema code and deploy with `npx separe schema deploy`.

## Cards in code (for the schema owner)

On a document type:

```ts
options: { og: { template: 'split', title: 'title', subtitle: 'coalesce(excerpt, seo.metaDescription)', eyebrow: 'category->title', prefer: 'card' } }
```

A custom template comes from `defineOgTemplate()` in `separe/og`. Mistakes fail the deploy with `422 invalid_schema` and a path under `options.og`.

## Regenerate

Cards refresh by themselves: the card URL carries a hash of the template, the theme and the data, and publishing renders the new card. Use `og_regenerate` only after replacing an image or font file in place:

- `og_regenerate { ids: ["…"], dryRun: true }`, then without `dryRun`;
- `og_regenerate { all: true }` empties the cache.

This needs `content:publish`.

## Errors

- `og_renderer_missing` (503): the renderer is not installed; see the hint.
- `og_no_card` (404): the type gets no card; see `og_templates`.
- `og_unknown_template` (404): use a name from `og_templates`.
- `og_render_failed` (422): the template uses CSS that Satori does not support.
- `og_font_unknown` (404): no such Google family; check the spelling and capitals.
- `og_font_unreachable` (502): the server has no route to Google Fonts. Ask the person to download the TTF files from fonts.google.com and upload them on the Share images page.
- `og_font_unusable` (422 or 502) and `og_font_weight_unavailable` (422): the family's files cannot be used; pick another family.
- `401` on a card URL: the dataset is private. Cards are public for public datasets only.
