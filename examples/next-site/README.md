# Separe Next.js example

The website of the Separe demo project: a Next.js App Router app that shows every website feature of Separe on the content `npm run demo` creates. Two sites (*Separe Demo* and the *Separe Journal*), English and German, a page builder and a page tree, a blog, a user guide, seven forms, SEO and AI visibility, draft mode, visual editing and live updates.

It follows the demo: when the demo content changes, this app changes with it. Open `/demo` in the running app for the tour: each feature with a link to where it appears and to its Studio screen.

It looks like [separe.dev](https://separe.dev): the Cobalt Room brand's tokens, Funnel Display, Funnel Sans and DM Mono (self-hosted in `app/fonts`, SIL OFL 1.1, licences next to the files), rails and section rhythm, and light and dark (the switch in the header remembers the choice). Everything is in `app/globals.css`; the app has no dependency on the website. Both demo sites are named after Separe, so the header draws the Separe lockup followed by *Demo* or *Journal*.

Guide: [Next.js](../../docs/guides/frameworks/nextjs.md). The demo project: [The demo project](../../docs/getting-started/demo.md).

## Run it

Against a server with the demo project, one command sets it up and starts it:

```bash
npx separe demo website --url http://localhost:4400 --project <id> --token <admin token>
```

It downloads this folder from the server's release on GitHub, pins `separe` to the server's version, creates the three tokens below in the project, writes `.env.local` (mode 600) and runs `npm install` and `npm run dev` (http://localhost:3000). Where the server is installed, `--token` can go: the command uses this machine's data. `separe demo` prints the command with the project id ([`separe demo website`](../../docs/reference/cli/server.md#demo-website)).

The Journal is the same app on another host: open `http://blog.localhost:3000`, or add `?site=blog` to any URL (remembered in a cookie).

`.env.local` holds:

- `SEPARE_URL`, `SEPARE_PROJECT_ID`, `SEPARE_DATASET`: the server and the demo project.
- `SEPARE_READ_TOKEN`: the *Next.js read token* (draft mode, and the site search: it searches from the server with it, public documents only, limited per visitor in `lib/search-limit.ts`).
- `SEPARE_BROWSER_TOKEN`: the *Live preview (browser)* token.
- `SEPARE_FORMS_TOKEN`: the *Website forms (write-only)* token: creates submissions, reads nothing.
- `SEPARE_PREVIEW_SECRET`: the project's preview secret (`change-me` in the demo).
- `SEPARE_WEBHOOK_SECRET`: `demo-webhook-secret`, the secret of the demo's *Next.js revalidation* webhook.

### In the Separe checkout

Working on the example itself, run it from here against a local demo. In the repository root:

```bash
npm install && npm run build:admin
node scripts/pack.mjs          # builds this checkout's client (dist/separe)
SEPARE_CONFIG=plugins/separe.config.mjs npm run demo   # prints the project id and the tokens
SEPARE_CONFIG=plugins/separe.config.mjs npm start      # the CMS on http://localhost:4400
```

`plugins/separe.config.mjs` is the demo config. It loads the example plugin Blocks kit, whose pricing table and call to action this site renders. Without it, the demo leaves them out.

Here, in `examples/next-site`:

```bash
npm install
cp .env.example .env.local     # fill in the project id and the tokens the demo printed
npm run dev:local              # http://localhost:3000, with this checkout's client
```

The example depends on the published `separe` package. `npm run dev:local` installs the packed `dist/separe` over it first (without saving), so a change to the SDK shows after `node scripts/pack.mjs`; `npm run dev` uses the published one. After a new `npm run demo`, update the project id and the tokens.

## What is where

The app has one route for every CMS URL and a few app routes of its own. Each file says which Separe feature it uses.

- **`app/[site]/[lang]/[[...path]]/page.tsx`:** every CMS URL through the route resolver: pages (page builder, page tree), posts, topics, authors (the public profile of the author's account and their posts), the archives with pages (`/blog/page/2`) and the front page. Metadata and JSON-LD from the SEO plugin. A page with a `ProductGroup` in its structured data (*Field notebook*) lists the variants and the rating.
- **`app/[site]/[lang]/layout.tsx`:** `<html lang dir>`, the site metadata, the draft-mode bar, `<SepareLive />` and `<VisualEditing />`.
- **`app/[site]/[lang]/guide/`:** the user guide, a translatable page tree, as docs pages with a sidebar.
- **`app/[site]/[lang]/events/[slug]/`:** *Content Summit 2026*, the field showcase document, as an event page: video, audio with chapters, embed, code, social posts, a map, a PDF programme, the facts (amenities, audience, sponsors, seats), the organiser, related posts and pages, topics and the registration form. The type has the URL pattern `/events/{slug}` in the CMS, so Preview, Presentation and the sitemap find the page (the document is on the Demo site only, its `_sites`, so the Journal neither routes it nor lists it in its sitemap; the query asks for `$site in _sites`).
- **`app/[site]/[lang]/contact/`:** the contact form; `/de/kontakt` in German (`pathnames` in the CMS).
- **`app/[site]/[lang]/survey/`:** *How did we do?*, the contact form under a third heading, on the Demo site.
- **`app/[site]/[lang]/legal/[slug]/`:** the policies (type `policy`). The type is locked in the schema (`options.locked: true`): the Studio shows the policies read-only, and the website reads them like any content. A slug that is not a policy goes to the CMS route, so the page tree's *Legal › Privacy policy* (`/legal/privacy`) still answers. The URL pattern `/legal/{slug}` in the CMS gives Preview, Presentation and the sitemap the same address. The title and description come from the policy's SEO field, through `pageMetadata()` like every other page.
- **`components/SiteFooter.tsx`:** the newsletter, the menu, the top-level pages the menu leaves out (*Field notebook*), and a Legal column with the *Legal* page and the policies.
- **`components/views/PostView.tsx`:** a post: the byline with every author and credit, the AI disclosure under it, and its corrections and updates under the article (`options.corrections`), labelled in the post's language.
- **`app/[site]/[lang]/demo/`:** what this demo shows.
- **`app/sitemap.ts`, `app/robots.ts`, `app/llms.txt/`, `app/llms-full.txt/`, `app/geo-md/`:** sitemaps, robots, `llms.txt` and Markdown pages (`/blog/hello-world.md`) from the SEO and GEO plugins, one per site.
- **`app/api/feed/`, `lib/feeds.ts`:** the feeds (`/feed.xml`, `/blog/feed.atom`, `/topics/<slug>/feed.json`, …; `next.config.ts` rewrites them here) and their autodiscovery links in the page metadata (the feeds module, Settings › Feeds).
- **`app/api/draft-mode/`, `app/api/revalidate/`:** draft mode for the Studio's Preview and Presentation, and webhook revalidation.
- **`proxy.ts`:** host and language from the URL, managed redirects and the Markdown rewrite, from `separe.routing.json`.
- **`separe.sections.ts`:** the page builder: seventeen section types with previews, variants and presets (the same list as the seed's `src/cli/seed/page-sections.ts`).
- **`components/sections/`:** one component per section type: the hero (centered, split, background image, video background), features, stats, timeline and steps, FAQ (with FAQ structured data), team, location, rich text, media and text, gallery (mosaic or carousel), video, audio, embed, logo strip, testimonials, pricing and call to action. `components/Sections.tsx` picks the component by `_type`.
- **`components/plugin-blocks.ts`:** blocks and sections from a plugin. The example plugin Blocks kit ships React components (`examples/plugins/blocks-kit/next.js`), merged with `blockComponents()` from `separe/react`. `components/Sections.tsx` renders its pricing table with `<Sections>` (Services › Content strategy), and `components/Body.tsx` its call to action in rich text (*Connect an AI agent*). Here `tsconfig.json` maps `separe-plugin-blocks-kit/*` onto the plugin's folder; a site of your own installs the plugin's package instead ([Custom blocks and sections](../../docs/extending/custom-blocks-and-sections.md#5-render-them-on-the-website)).
- **`components/`:** Portable Text with every article block, the header (menu, language and theme switch) and footer (the newsletter on the cobalt field), the brand's lockup and icons (`brand/`), and the views of pages, posts and topics.
- **`components/forms/`:** one form component, rendered from the form definitions, and one server action for all seven forms.
- **`lib/`:** the client and data access (`separe.ts`), the queries (`queries.ts`) and their generated types (`separe.types.ts`), routing (`i18n.ts`), UI strings (`copy.ts`, `ui-text.ts`), forms (`forms.ts`), SEO, GEO and the share card template.

The private types of the demo, the editorial handbook and the form submissions, are never read by this app.

## Forms

The seven forms are defined in code in `lib/forms.ts` with `defineForm()` and deployed with the schema. `PAGE_FORMS` puts each one on the page the seed's submissions name: the quote request on *Services* and its pages, the consultation and the metrology order under *Services*, the job application (with a CV upload) on *Open positions*. The contact form is `/contact` (and `/survey` with the heading *How did we do?*), the event registration is on the event page and the newsletter signup is in every footer.

`components/forms/Form.tsx` renders a form from its definition and checks it with `validateForm()` (the server's rules). `components/forms/actions.ts` submits it with the write-only forms token. Each form has a honeypot, stores the consent text and sends an idempotency key, so a double click creates one submission. Submissions land in the Studio's **Submissions**.

## Scripts

- `npm run typegen`: writes `lib/separe.types.ts` from the project's schema, with the result type of every `defineQuery()` in `lib/` ([TypeScript types](../../docs/guides/typescript.md)).
- `npm run routes:pull`: refreshes `separe.routing.json` after you change languages, sites, URLs, `pathnames` or redirects in the CMS.
- `npm run schema:diff`: compares `separe.schema.ts` with the project.
- `npm run schema:deploy`: deploys `separe.schema.ts` (a dry run first; exit code 2 on breaking changes, `-- --force` deploys anyway).

The schema commands need a token with `schema:write` as `SEPARE_SCHEMA_TOKEN`:

```bash
# in the Separe checkout
npm run separe -- tokens create --project <id> --label "Schema" --permissions schema:write
```

Against a freshly seeded project, `npm run schema:diff` reports no changes ([Content modeling](../../docs/guides/content-modeling/deploying.md#a-working-example)).

## Draft mode, Presentation and live updates

- **Draft mode:** the Studio's **Preview** opens `/api/draft-mode/enable` with a short-lived token signed with the preview secret. The page then shows drafts, or the release the Studio picked, with stega on every text. `/api/draft-mode/enable?secret=change-me&redirect=/` works by hand.
- **Visual editing:** in draft mode, `<VisualEditing />` outlines texts and images; a click opens the field in the Studio.
- **Presentation:** the seed sets the preview URL, so **Presentation** in the Studio shows the site next to the editor.
- **Live updates:** `<SepareLive />` refreshes open pages when content is published, and in draft mode when drafts change. The seed already allows `http://localhost:3000` as a CORS origin.
- **Webhook revalidation:** the demo's *Next.js revalidation* webhook is off. `.env.local` has its secret (`SEPARE_WEBHOOK_SECRET=demo-webhook-secret`); switch it on in **Settings › API › Webhooks**.

## Tests

- `node scripts/check-next-example.mjs` (a gate) typechecks this app against the checkout's client (`sdk/` and `plugins/`), not the published one.
- `e2e/tests/next-example.spec.ts` builds and starts it against a seeded server and checks the key pages, a form submission, the sitemap, `llms.txt`, redirects and draft mode ([CONTRIBUTING § The Next.js example](../../CONTRIBUTING.md#the-nextjs-example)).

## Agents

`npx separe agents skills` (or `npm run separe -- agents skills --dir examples/next-site/.claude/skills` from the checkout) adds the Separe agent skills for Claude Code, including `separe-best-practices` with its `nextjs` reference ([Agent skills](../../docs/getting-started/connect-an-agent.md#4-install-the-skills)).
