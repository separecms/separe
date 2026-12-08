# Blocks kit

Blocks kit adds two ready-made content pieces to Separe:

- **Call to action**: a heading, a short text, one button and a tone (brand, subtle or dark). Editors drop it into rich text, or add it to a page as a section.
- **Pricing table**: up to four plans with a price, features and a button, one of them highlighted. It is a page-builder section with two layouts, *Cards* and *Compact*, and two presets.

Each piece has a preview in the editor that looks like the result, and a React component that renders it on the website.

- **Editors** find the call to action under **Insert** in rich text, and both pieces under **Add section** in a page builder.
- **Project admins** choose which fields offer them, on the plugin's page in **Settings › Modules & plugins**.
- **Developers** render them with the plugin's components and `<Sections>` from `separe/react`.
- **Agents** find them in `get_schema`, add them to a field with `add_field_member` and write them like any content.

It is an example plugin (MIT), the one the guide [Custom blocks and sections](../../../docs/extending/custom-blocks-and-sections.md) builds step by step. Copy it to start your own.

## Contents

- [Turn it on](#turn-it-on)
- [Add the pieces to a field](#add-the-pieces-to-a-field)
- [Render them on the website](#render-them-on-the-website)
- [For agents](#for-agents)
- [Files](#files)
- [Compatibility](#compatibility)

## Turn it on

Blocks kit is in the repository under `examples/plugins/blocks-kit/`. It does not ship with the server. A server loads it from its config file.

1. Copy the folder next to your `separe.config.*` and add it:

   ```js
   plugins: ['./plugins/blocks-kit/index.js']
   ```

2. Restart the server.
3. Turn it on per project in **Settings › Modules & plugins**.

It has no settings and makes no network calls.

## Add the pieces to a field

The plugin adds the types `kitCallToAction` and `kitPricingTable`. A project decides where they appear.

1. Open **Settings › Modules & plugins › Blocks kit**.
2. Under **Blocks and sections**, click **Add to field…** next to a piece.
3. Choose a page builder or a rich-text field, check the change and click **Add to field**.

When the site's repository owns the schema, add the member in `separe.config.ts` instead and deploy:

```ts
defineField({ name: 'sections', type: 'array', of: [/* … */ defineArrayMember({ type: 'kitPricingTable' }), defineArrayMember({ type: 'kitCallToAction' })] })
defineField({ name: 'body', type: 'array', of: [defineArrayMember({ type: 'block' }), defineArrayMember({ type: 'kitCallToAction' })] })
```

## Render them on the website

`next.js` exports `components` for `blockComponents()` and `<Sections>` from `separe/react`, and the components on their own: `CallToAction`, `PricingTable` and `priceLabel`. They work in React Server Components.

```tsx
import { PortableText } from '@portabletext/react'
import { blockComponents, Sections } from 'separe/react'
import { components as blocksKit } from 'separe-plugin-blocks-kit/next'
import 'separe-plugin-blocks-kit/styles.css'

const components = blockComponents(blocksKit, { hero: Hero })

<Sections value={page.sections} components={components} locale="en-US" />
<PortableText value={page.body} components={{ types: components }} />
```

- **Markup:** `<aside class="bk-cta bk-cta--brand">` and `<section class="bk-pricing bk-pricing--cards">`.
- **Styles:** `styles.css` is a starting point with CSS variables (`--bk-brand`, `--bk-radius`, …). Override them, or style the `bk-*` classes yourself.
- **Links:** only `http(s)`, `mailto`, `tel` and site paths reach an `href`.

In this repository the module is a file next to the plugin. Published, the plugin's `package.json` exports it as `./next` ([Packaging the website module](../../../docs/extending/custom-blocks-and-sections.md#packaging-the-website-module)).

## For agents

- `get_schema` shows where each type is used, for example `[plugin blocks-kit; in page.sections]`.
- `add_field_member` adds a type to a field, with a dry run.
- The plugin's skill, `blocks-kit`, gives the fields and a valid example.

## Files

- `index.js`: the server part. The types, with the picker's thumbnails, category, variants and presets.
- `studio/index.js`: the Studio part. `portableTextBlocks` and `arrayItemPreviews`, with `blocks-kit.css`.
- `studio/previews/`: the pictures for the section picker and the insert menu (960×600 SVG).
- `next.js`, `next.d.ts` and `styles.css`: the website part.
- `skills/blocks-kit/SKILL.md`: the agent skill.
- `manifest.json`: identity, extension points and the text of its page in the Studio.

## Compatibility

`compatibility.separe` is `>=0.83.0`. The picker metadata on the types and the section card previews need Separe 0.84. On 0.83 the types work, and the editor shows its built-in cards and plain picker instead.
