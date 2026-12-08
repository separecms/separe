# Share images

**A branded share image for every page.** Generated `og:image` cards (1200 × 630 JPEG) with the page's title, image and your logo, from templates you define in code next to your document types, restyled by editors in the Studio within what the code leaves open.

- **Name:** `og`
- **Ships:** built in, **off** in every project until a project admin turns it on (Settings › Modules & plugins)
- **Compatibility:** Separe ≥ 0.44, plugin API 2, Node ≥ 24
- **Renderer:** [Satori](https://github.com/vercel/satori) (this plugin's dependency, loaded on the first render) and sharp
- **License:** AGPL-3.0-only, like the Separe server. The bundled fonts (Inter, Funnel Display, Source Serif 4) are under the SIL Open Font License; see `fonts/`. Google Fonts an admin installs are under the SIL Open Font License or Apache 2.0.

Guide: [Share images](../../docs/guides/share-images.md). Reference: [Share images reference](../../docs/reference/share-images.md).

## What it does

- **Cards in code:** `options.og` on a document type names the template and the GROQ-lite expressions that fill it, and can fix theme tokens. It is deployed with the schema and checked at deploy.
- **Templates as data:** `defineOgTemplate()` from `separe/og`, written with JSX or `h()`. Four are built in: `standard`, `split`, `banner` and `minimal`.
- **Studio:** a **Share images** page (theme per site, fonts, logo, fallback image, the template per type, a live preview of a real document; every setting explains what it changes; code-owned values are locked) and a **Share image** tab in the editor.
- **Google Fonts:** any family, downloaded once by the server (from `fonts.googleapis.com` and `fonts.gstatic.com`, the plugin's only outbound hosts) into the media library; cards render offline afterwards.
- **Website:** `GET /plugins/og/:pid/card/:dataset/:id.jpg?v=<hash>` (with `&site=` and `&lang=` for another site or language than the document's own; take the URL from `/info`), cached on disk and immutable per version. The SEO plugin puts it after the document's own `seo.ogImage`, with width, height, type and alt.
- **Agents:** `og_templates`, `og_preview`, `og_regenerate`, `og_configure` and `og_install_font`, and the skill `og`.

## Install the renderer

The Docker image includes Satori. Next to an npm install of `@separecms/server`:

```bash
npm install satori@0.33.5
```

In a Separe checkout:

```bash
npm --prefix plugins/og install
```
