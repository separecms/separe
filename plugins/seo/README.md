# SEO

Everything a published page needs to be found, cited and shared: meta fields and content analysis, the sitemap and robots.txt, `llms.txt` and Markdown pages for AI assistants, and generated share images. Built in and on for every project by default.

- Guides: [SEO](../../docs/guides/seo.md), [AI visibility](../../docs/guides/geo.md), [Share images](../../docs/guides/share-images.md)
- Reference: [Share images reference](../../docs/reference/share-images.md)
- Plugin API: [Plugins](../../docs/extending/plugins.md)

## Three parts

Each part has its own switch for the server, an organization and a project. While a part is off, its routes, tools, fields, settings pages and tabs are not there.

- **Search** (`seo.search`, on): the `seo` field and the site defaults (`seoSite`), the analysis with scores and previews, metadata and JSON-LD, the sitemap, audits for agents.
- **AI visibility** (`seo.ai`, on): `llms.txt` and `llms-full.txt` with an editor, a Markdown twin of every page, robots rules for AI crawlers, FAQ, how-to and author markup (`geoFaq`, `geoHowTo`, `geoEntity`), citation readiness and crawler hits.
- **Share images** (`seo.images`, off): `og:image` cards of 1200 × 630 for documents, lists and app pages. The templates are built in, made of blocks in the Studio, or written in code (`defineOgTemplate()` in `separe/og`).

One robots.txt serves Search and AI visibility: `server/robots.js` builds it from the parts that are on. The AI crawler list is `sdk/ai-bots.js`, the same list the firewall uses.

## The renderer

Share cards are drawn with [Satori](https://github.com/vercel/satori), this plugin's only dependency. It loads on the first card, never while Share images is off. The Docker image includes it. Next to an npm install of `@separecms/server`:

```bash
npm install satori@0.67.1
```

In a Separe checkout:

```bash
npm --prefix plugins/seo install
```

The version is exact: a newer one can move the layout of every card. To raise it, change `SATORI_VERSION` in `cards/render.js`, `package.json` and the `Dockerfile` together, run the picture tests, and bump `RENDER_VERSION` in `cards/config.js`.

## Website

`next.js` ships as `separe/next/seo` in the client package:

```ts
import { createSeo } from 'separe/next/seo'
export const seo = createSeo(client)
```

It gives metadata, JSON-LD, robots, the sitemaps, `llms.txt`, Markdown pages and crawler hits. The setup is in [SEO with Next.js](../../docs/guides/seo/nextjs.md).

## Files

- `manifest.json`: identity, the parts, options, settings pages, tools and permissions. `index.js` reads it, `package.json` mirrors the version.
- `index.js`: the definition; what each part adds is under `parts`.
- `server/`: Search, the robots builder and the errors every part uses.
- `ai/`: AI visibility on the server. `cards/`: Share images on the server, the built-in templates and the fonts.
- `studio/`: the Studio module (plain ES modules, no build), with `ai/` and `cards/` for the two parts. `studio/lib/` and `studio/ai/lib/` hold the pure code the server, the Studio and the tests share.
- `skills/seo/`: the agent skill, one topic file per part.
- `scripts/build-previews.mjs`: draws the previews of the settings page. `scripts/build-references.mjs`: draws the references of the picture tests.

## License

AGPL-3.0-only, like the Separe server ([LICENSING.md](../../LICENSING.md)); `next.js` and `next.d.ts` are MIT. The analysis engine contains no Yoast code. The bundled fonts (Inter, Funnel Display, Source Serif 4, Noto Sans Hebrew, Noto Sans Thai) are under the SIL Open Font License, see `cards/fonts/`. Google Fonts an admin installs are under the SIL Open Font License or Apache 2.0.
