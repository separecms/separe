---
updated: 2026-12-31
---

# The demo project

`separe demo` creates the **Demo site**: a company website and its blog, with sample content for every feature of Separe. Use it to explore the Studio, try the API and run the examples in these docs. Next to it, the demo organization has one smaller project per use case, such as a team wiki, a careers site or a shop ([The use-case projects](demo/what-the-demo-shows.md#the-use-case-projects)).

> **Local demos only.** The demo logins use the password `demo`, and `separe demo` prints its tokens. Change the password before the server is reachable from the internet, or start from scratch ([Reset the demo](#reset-the-demo)).

**On this page**

- [Create it](#create-it)
- [Logins and tokens](#logins-and-tokens)
  - [Change the schema with an agent](#change-the-schema-with-an-agent)
- [What the demo shows](demo/what-the-demo-shows.md)
- [The website](#the-website)
- [Organizations and projects](#organizations-and-projects)
- [Datasets](#datasets)
- [Sites and languages](#sites-and-languages)
- [Document types](#document-types)
- [Structure](#structure)
- [Modules and plugins](#modules-and-plugins)
- [The AI assistant](#the-ai-assistant)
- [Reset the demo](#reset-the-demo)

## Create it

In an npm project (made with `npm create separe`):

```bash
npx separe-server demo
```

In a checkout of this repository, create the demo and start with the demo config, `plugins/separe.config.mjs`:

```bash
export SEPARE_CONFIG=plugins/separe.config.mjs
npm run demo
npm start
```

Then open `http://localhost:4400/admin/`. The demo takes 10 to 20 seconds to create.

- `separe demo` makes the WebP sizes of the demo's images, and the server makes their AVIF sizes in its first minute. The website's pages never wait for an image ([Sizes before the first visitor](../guides/images-and-media/delivery.md#sizes-before-the-first-visitor)).
- The demo config loads the example plugin Blocks kit, which the Demo site uses, and SEO insights. A plain `npm run demo` works too. It leaves out the Blocks kit content ([Modules and plugins](#modules-and-plugins)).

### Real photos and videos

The demo draws its pictures, so it needs no download. For real photos and videos from Pexels, add `--photos`. It fills the demo media cache first.

```bash
npx separe-server demo --photos    # in a checkout: npm run demo -- --photos
```

- **What it downloads:** 28 photos and 7 videos, about 77 MB, into `~/.cache/separe/demo-media`. It checks every file's SHA-256 and makes a PNG with transparency, a WebP, an AVIF and an animated GIF from them.
- **Once:** the next runs use the cache and download nothing, with or without `--photos`. The flag keeps the files that match and fetches only what is missing.
- **Without the cache:** the demo draws every picture. To draw them while the cache is there, move `~/.cache/separe/demo-media` away.

With the cache, the photos take the place of the drawn pictures, and the demo shows more (**Media library › With the demo media** under [What the demo shows](demo/what-the-demo-shows.md)). Details: [Demo media](../guides/images-and-media.md#demo-media).

## Logins and tokens

Login is by email. Every demo login uses the password `demo`.

- **Instance admin:** `demo@example.com`. Created only when the instance has no admin yet. An existing admin keeps their login.
- **The Demo site's team**, two or three people for every role:
  - **Owner:** `henrik@example.com`, Henrik Lindqvist, also an administrator of the Demo organization. The instance admin is the other owner.
  - **Admin:** `priya@example.com` (Priya Raman) and `jonas@example.com` (Jonas Weber). Members, tokens, webhooks and settings.
  - **Developer:** `sam@example.com` (Sam Okafor) and `elif@example.com` (Elif Yılmaz). Content, schema and modules; no settings, members or tokens. Both are developers of the Demo organization too.
  - **Editor:** `mira@example.com` (Mira Novak), `amara@example.com` (Amara Mensah) and `kenji@example.com` (Kenji Watanabe). Write, review and publish.
  - **Contributor:** `leo@example.com` (Leo Park) and `sofia@example.com` (Sofía Herrera). Write drafts, never publish.
  - **Viewer:** `ines@example.com` (Inês Costa) and `rahul@example.com` (Rahul Mehta, shown as Raj). Read what the team reads, change nothing.
  - **Translator** (a custom role): `lena@example.com` (Lena Brandt) and `anna@example.com` (Anna Schmid). German drafts of posts, pages and guide pages; never publish.
  - **Client editor** (an organization role): `nora@example.com` (Nora Fischer). Edits and publishes pages, reads authors and categories; nothing else.
  - **Journal editor** (a role with a limit on changes): `felix@example.com` (Felix Brandt). Writes and publishes what is only on the website Separe Journal; reads the rest.
  - **Search editor** (a role with a limit on changes): `greta@example.com` (Greta Olsen). Changes the fields Excerpt and SEO of any document, nothing else.
  - **German translator** (a role with a limit on changes): `hannah@example.com` (Hannah Vogel). Changes and publishes German only; English is read-only.
- **Broker** in the Real estate project: `amara@example.com` changes only the listings that name her as the broker.
- **Not signed in yet:**
  - `marek@example.com`, Marek Kowalski: a contributor whose account is **disabled**. He is still a member, but he cannot sign in, and he left [things to hand over](demo/what-the-demo-shows.md#team-and-access).
  - Two invitations nobody has accepted: `new.writer@example.com` (contributor) and `jakob@example.com` (Translator).
- **Acme Agency:**
  - **Administrators:** `acme@example.com` (Acme Admin) and `daniel@example.com` (Daniel Okonkwo). Daniel has no project role: he is admin of the Acme website through the organization.
  - **Developers:** `lucas@example.com` (Lucas Silva) and `mei@example.com` (Mei Chen), developers of the Acme website too.
  - **Members:** `freya@example.com` (Freya Nilsson), an editor of the Acme website, and `mateo@example.com` (Mateo Rossi), a contributor.
  - **In both organizations:** Freya is also a contributor in the Demo site. Everyone else sees only their own organization.
- **Agents acting for people:** Mira, Leo and Priya each connected *Claude Code* with a personal access token, and Freya connected *Claude* with OAuth (**Account › Connections**). Each agent may do what its person may, within the [agent boundaries](../reference/permissions.md#agent-boundaries).

`separe demo` prints every login. Sign in as a team member to see what their role allows. Or stay signed in as the admin and use **Server admin › Users › (a user) › See as this user** ([See as another user](../guides/access-control/members.md#see-as-another-user)).

It prints six new tokens of the Demo site:

- **Demo agent:** an agent token with the contributor's permissions. It reads, writes drafts and uploads assets, and reads the private handbook and the form submissions. It neither publishes nor changes the schema. It prints a `claude mcp add` command for it, and next to it the `tokens create` command for an agent that also changes the schema ([Change the schema with an agent](#change-the-schema-with-an-agent)).
- **Next.js read token:** `content:read`, for draft mode on the website. It reads no private type.
- **Live preview (browser):** `content:read`, for draft-mode live preview in the browser (`SEPARE_BROWSER_TOKEN`). It reads no private type.
- **Website forms (write-only):** creates form submissions and reads nothing (`SEPARE_FORMS_TOKEN`).
- **Form export:** `content:read` and `content:private-fields` on `production`, and it may read the seven form types (submissions are personal data, so it needs both). It never reads the handbook. [Export the submissions with it](#export-the-submissions-with-the-form-export-token).

The demo also allows the CORS origin `http://localhost:3000`, where the Next.js example runs.
- **MCP server** (`tsm_…`): opens only the custom MCP server *Website assistant*, which reads published posts, pages and guide pages ([Custom MCP servers](../guides/mcp-servers.md)). It is printed with the server's address.

### Change the schema with an agent

The Demo agent writes drafts only. The demo's schema is managed in code: its owner is `code`, and the source is the Next.js example's `separe.config.ts`. So `upsert_type` from an agent answers `409 schema_managed_in_code`, and its dry run shows the change with a warning.

1. Create a token that may change the schema. `separe demo` prints this command with the project id:

   ```bash
   npx separe-server tokens create --project <project id> --role developer
   ```

2. Choose where the schema lives:
   - **In code:** add the type to `examples/next-site/separe.config.ts`, then run `npx separe schema deploy` there. Without that file, get the deployed types first:

     ```bash
     npx separe schema pull --out schema.ts
     ```

   - **Live, in the Studio and over MCP:** an admin hands the schema over with **Edit in the Studio** on the Schema screen. Then `upsert_type` saves. From the command line, with an admin token (`--role admin`):

     ```bash
     npx separe api PUT schema/owner --data '{"owner": "live", "dryRun": true}' --project <project id>
     npx separe api PUT schema/owner --data '{"owner": "live"}' --project <project id>
     ```

     An agent uses `set_schema_owner { owner: "live", dryRun: true }`, then `confirm: true`.

[Owner: code or live](../guides/content-modeling/deploying.md#owner-code-or-live) explains both.

Sign in over the API:

```bash
curl -c cookies.txt -X POST http://localhost:4400/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{ "email": "demo@example.com", "password": "demo" }'
```

The full output: [CLI: demo](../reference/cli/server.md#demo).

## What the demo shows

The Demo site is the showcase of every feature. The checklist, with where to look in the Studio for each feature, has its own page:

- [What the demo shows](demo/what-the-demo-shows.md): every feature in the Demo site and where to look for it: the content model, editing and publishing, languages, team and access, agents and AI, automations, forms, the website wiring and operations.

## The website

The Next.js example in the repository, [`examples/next-site`](../../examples/next-site), is the website of the Demo site. It shows every website feature of Separe on the demo's content, and it follows the demo: when the demo changes, the website changes with it. It looks like [separe.dev](https://separe.dev): the Cobalt Room brand, the Funnel and DM Mono fonts, light and dark (the switch in the header).

**Preview needs it.** The Studio's **Preview** and **Presentation** show this website at `http://localhost:3000`. Until it runs there, Preview says that the website is not running and shows the command below. The npm packages do not contain the example: it is in the Separe repository.

Set it up and start it with one command. `separe demo` prints it with your project id:

```bash
npx separe-server demo website --project <id>
```

It does five things:

1. Downloads `examples/next-site` of the server's release from GitHub into `./separe-demo-website`.
2. Pins `separe` in its `package.json` to the server's version.
3. Creates the website's three tokens in the project: a read token, a browser token for live preview and a write-only forms token.
4. Writes `.env.local` (mode 600; the tokens are not printed).
5. Runs `npm install` and `npm run dev`.

Run it where the server is installed: it uses this machine's data as the instance admin, because tokens are Studio only for every token and agent ([Agent boundaries](../reference/permissions.md#agent-boundaries)). With `--url` and `--token` it stops with `studio_only` before it downloads anything. On another machine, create the read, browser and forms tokens in the Studio (**Settings › API › Tokens**) and write `.env.local` by hand. To see the plan first, add `--dry-run`. To write the files without installing or starting anything, add `--no-install`. All the flags: [`separe demo website`](../reference/cli/server.md#demo-website).

The website is at `http://localhost:3000`, and the Journal at `http://blog.localhost:3000`.

> **The Studio on https elsewhere.** Preview runs in your browser, so a Studio on another computer can show a website on `localhost:3000` of yours. A Studio on `https://` loads it in a frame: the browser can block the draft-mode cookie of a site that is not on https ([Visual editing: troubleshooting](../guides/visual-editing.md#troubleshooting)). The command checks that the server allows `http://localhost:3000` (CORS) and adds it when it can.

**From a checkout of the repository.** To work on the example itself, run it from `examples/next-site` against a local demo. Build this checkout's client with `node scripts/pack.mjs`, create the demo and start the server with `SEPARE_CONFIG=plugins/separe.config.mjs`, copy `.env.example` to `.env.local` with the demo's project id and tokens, then run `npm install` and `npm run dev:local` ([the example's README](../../examples/next-site/README.md#in-the-separe-checkout)).

Open `http://localhost:3000/demo`. It lists every feature with a link to where it appears on the site and to its Studio screen. In short:

- **Pages:** every section type of the page builder, on *Home*, *About*, *Team*, *Careers*, *Services* and its pages, and the Journal's front page with an audio player and an embed (the hidden and the December section stay off; FAQ sections add FAQ structured data), the page tree with breadcrumbs (`/about/careers/open-positions`), the product page *Field notebook* with its variants and rating, and a 404 page.
- **A plugin's components:** the Blocks kit pricing table on `/services/content-strategy` and its call to action at the end of *Connect an AI agent*, rendered with the plugin's own React components through `blockComponents()` and `<Sections>` from `separe/react` ([Custom blocks and sections](../extending/custom-blocks-and-sections.md#5-render-them-on-the-website)).
- **Authors:** `/authors` and a page per author with the public profile of their account (picture, title, bio, links, tagline and what they write about) and their posts, co-authored ones with the other authors' names. Guest authors show the author document ([User profiles and author pages](../guides/profiles.md#author-pages)).
- **Bylines:** *Scouting the summit venue* shows "By Mira Novak and Lena Brandt", "Photos: Sam Okafor" and an author box for each author ([Authors and bylines](../guides/content-modeling/fields.md#authors-and-bylines)).
- **Blog:** an archive with pages, every article block on *Readable type for long articles* (code with syntax colours, a gallery, a table, a video, an embed), the three media posts (a photo story, a video guide and a podcast episode), the members' briefing (paywalled) and the live blog, the AI disclosure on *How we label AI-assisted writing* (the Journal), authors, the primary category and topic pages. Scheduled posts and the *Winter edition* release are not on the site until they go live; draft mode previews them.
- **Languages and sites:** `/de` with field-level and document-level translations, a language switcher, hreflang and the translated `/de/kontakt`; the Journal on its own host.
- **User guide:** `/guide`, the translatable page tree as docs pages with a sidebar; `/guide/page-layout` has the layout blocks.
- **Forms:** all seven, on the pages the submissions name: contact (`/contact`, and `/survey` under the heading *How did we do?*), consultation and metrology order (under *Services*), the newsletter (every footer), job application with a CV (*Open positions*), event registration (`/events/content-summit-2026`, which sends the event page as its `event` reference) and quote request (*Services* and its pages). Each submission lands in **Submissions**.
- **Policies:** `/legal/privacy-policy`, `/legal/terms-of-use` and `/legal/cookie-policy`, linked from every footer with the *Legal* page. Their type is locked in the Studio.
- **Corrections:** *Hello world* (`/blog/hello-world`, and `/de/blog/hallo-welt` in German) and *Video on a fast website* list their corrections and updates under the article. The SEO plugin puts the correction into the Article's structured data, and the Markdown twin ends with it.
- **Media:** responsive images with the editor's crop and hotspot, video (a video background, a video beside text, a video block), audio (*Hello world* read aloud, the podcast episode and the summit's jingle with chapters), the summit's PDF programme (a file field) and the price list.
- **SEO and AI visibility:** metadata, share images and structured data from the SEO plugin, per language; sitemaps, the Google News sitemap (`/news-sitemap.xml`) and `robots.txt`; `llms.txt` and every page as Markdown (`/blog/hello-world.md`); the managed redirects.
- **Event:** `/events/content-summit-2026` renders every field of the field showcase: the media, the facts, the organiser, related posts and pages, topics and the registration form.
- **Feeds:** RSS, Atom and JSON Feed at `/feed.xml`, `/blog/feed.xml`, `/topics/<slug>/feed.xml` and `/authors/<slug>/feed.xml` (and `.atom`, `.json`), with autodiscovery links in every page's head.
- **Custom feeds:** `/feeds/posts-export.json` and `/feeds/posts-export.csv`, the blog posts as a data export.
- **Editing:** draft mode with stega and the visual-editing overlay, the **Presentation** tool and live updates.

The site never reads the private types. The handbook and the form submissions stay in the Studio; the website's read token cannot read them, and its forms token only creates submissions.

The example's README has the details: [`examples/next-site/README.md`](../../examples/next-site/README.md).

## Organizations and projects

The demo has two organizations:

- **Demo organization** (slug `demo`): the project **Demo site**. The instance admin and Henrik administer it, Sam and Elif are its developers, and the rest of the team are members through the project. Next to it, one project per use case: **Company website**, **News magazine**, **Product docs**, **Team wiki**, **Agent knowledge base**, **Careers site**, **Shop content** and **Real estate** ([The use-case projects](demo/what-the-demo-shows.md#the-use-case-projects)).
- **Acme Agency** (slug `acme`): the project **Acme website**, with one `page` type, two published pages (*Welcome to Acme* and Freya's *Our work*) and Mateo's draft *Careers*. Quotas of 3 projects and 10 members. Two administrators, two developers and two members, who see only Acme ([Logins and tokens](#logins-and-tokens)).

Switch between them with the organization switcher. More: [Organizations](../guides/organizations.md).

## Datasets

The Demo site has two datasets:

- **`production`** (public): the websites' content. Anyone can query its published documents, except those of private types.
- **`staging`** (private): empty, for trying copies and migrations.

Switch datasets with the dataset switcher in the Studio's top bar (*organization / project / dataset*). More: [Datasets](../guides/datasets.md).

### Private types in the demo

`production` is public, but some types in it are private (`visibility: 'private'`):

- **`handbook`**: the editorial handbook, the AI assistant's knowledge source.
- **`backlogItem`**: the handbook's backlog. A reader who may read the handbook but not the backlog sees **Open items** as 0: a rollup counts only what its reader may read.
- **`contact`**, **`consultation`**, **`metrologyOrder`**, **`newsletter`**, **`jobApplication`**, **`eventRegistration`** and **`quoteRequest`**: the form submissions.

Who reads them:

- **The team** reads them in the Studio, like any document. A lock badge marks the types. The custom role *Translator* has a read scope without them, so Lena does not see them.
- **The form submissions** are visitors' personal data: they also need `content:private-fields`. The viewer Inês has no **Submissions** screen and counts no submission, while she reads the handbook.
- **Anonymous readers, the websites and their read tokens** never see them: not in queries, counts, references or `GET /data/doc`.
- **Tokens** read a private type only when granted it. The Demo agent may read the handbook, its backlog, the submissions and private posts. The Form export token may read the submissions.

**A private post.** Posts have per-document visibility (`perDocumentVisibility: true`), so a single post can be private:

- *Internal roadmap* is published but private. Open it under **Content › Blog posts**: the editor header shows the **Private** badge, and the list shows a lock on its row. The list's **Visibility** filter shows only the private posts.
- The Next.js example answers 404 for `/blog/internal-roadmap`, and the blog list, the sitemap and `llms.txt` leave it out.
- **Make public…** in the document menu (**⋯** in the header) puts it on the website at once. **Make private…** takes it off again.
- The Demo agent may read private posts (its `types.read` names `post`); the Next.js read token may not.

**A private section.** The user guide is a page tree with per-document visibility, so a page passes its visibility on to the pages below it:

- *Internal notes* is private: the setting is on that page. *Launch checklist* below it has no setting and inherits.
- Open *Launch checklist* under **Content › User guide**. The document menu (**⋯** in the header) says **Inherited from “Internal notes” (private)**.
- **Make public…** sets it on the page. **Reset to inherited…** takes the setting off again.
- The Next.js example answers 404 for `/guide/internal` and `/guide/launch-checklist`.

Details: [Private types and datasets](../guides/access-control/private-content.md#private-types-and-datasets), [Private documents](../guides/access-control/private-content.md#private-documents), [Inheritance in page trees](../guides/access-control/private-content.md#inheritance-in-page-trees).

### Export the submissions with the Form export token

1. Set the address, the project id and the **Export token** from the output of `separe demo`, and the query: the newsletter signups that want event news.

   ```bash
   export SEPARE=http://localhost:4400
   export PROJECT=<project id>
   export EXPORT_TOKEN=<Export token>
   export QUERY='*[_type == "newsletter" && "Events" in topics]
     | order(_submission.receivedAt desc){ email, topics, "status": _submission.status }'
   ```

2. Send the query with the token:

   ```bash
   curl -s -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
     -H "Authorization: Bearer $EXPORT_TOKEN" \
     --data-urlencode "query=$QUERY"
   ```

   The answer from a fresh demo:

   ```json
   {
     "query": "…",
     "result": [
       { "email": "david.cho@example.com", "topics": ["Events"], "status": "new" },
       { "email": "casino-bonus@spam.test",
         "topics": ["Product news", "Guides and tutorials", "Events", "Case studies"], "status": "spam" },
       { "email": "marta@studio-north.test",
         "topics": ["Product news", "Events", "Case studies"], "status": "resolved" }
     ],
     "ms": 10,
     "cacheTags": ["separe:<project id>:type:newsletter"]
   }
   ```

3. Send the same query without a token, or with the website's **Read token**. For them, submissions do not exist:

   ```bash
   curl -s -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
     --data-urlencode "query=$QUERY"
   ```

   ```json
   { "query": "…", "result": [], "ms": 0.21, "cacheTags": ["separe:<project id>:type:newsletter"] }
   ```

4. Export the resolved signups as CSV, as the Submissions screen's **Export** button does:

   ```bash
   curl -s "$SEPARE/p/$PROJECT/v1/forms/production/newsletter/export?status=resolved" \
     -H "Authorization: Bearer $EXPORT_TOKEN"
   ```

   ```text
   id,receivedAt,status,formTitle,page,email,name,topics,frequency,consent,internalNote
   4ad5b264-…,2026-11-11T13:57:57.329Z,resolved,Get new posts by email,/about,marta@studio-north.test,Marta,"Product news; Events; Case studies",Monthly digest,yes,
   168e8f21-…,2026-11-05T17:57:57.329Z,resolved,Get new posts by email,/blog,jakub.horak@example.com,Jakub,Product news,Every new post,yes,
   177838b8-…,2026-10-22T03:57:57.329Z,resolved,Get new posts by email,/,linda@example.net,,Case studies,Monthly digest,yes,
   ```

   Without a token, the answer is `401 unauthorized`. With the Read token, it is `404 not_found`: the form does not exist for that token.

5. The Form export token cannot read the handbook:

   ```bash
   curl -s -G "$SEPARE/p/$PROJECT/v1/data/query/production" \
     -H "Authorization: Bearer $EXPORT_TOKEN" \
     --data-urlencode 'query=count(*[_type == "handbook"])'
   ```

   ```json
   { "query": "count(*[_type == \"handbook\"])", "result": 0, "ms": 2.15,
     "cacheTags": ["separe:<project id>:type:handbook"] }
   ```

The ids, dates and times depend on when you create the demo.

## Sites and languages

Two websites share the content of `production`:

- **`main`**: *Separe Demo* at `http://localhost:3000`. Front page: the page *Home*.
- **`blog`**: *Separe Journal* at `http://blog.localhost:3000`. Front page: its own page *Journal*.

Two languages:

- **`en`** (English, `en-US`): the default language, without a prefix.
- **`de`** (German, `de-DE`): under `/de` on both websites, with sitemaps, hreflang and the language switcher. Translated so far: the front pages, the menus, the user guide, *About*, *Team*, *Hello world* and some dictionary strings. Everything else falls back to English.

URLs:

- Posts: `/blog/{slug}`, with an archive.
- Pages: `/{path}`, nested by the page tree: `/about/careers/open-positions`.
- Topics: `/topics/{slug}`, with an archive.
- Authors: `/authors/{slug}`, with an archive (`/authors`).
- The event (the field showcase): `/events/{slug}`, on the Demo site only (the document's sites).
- Policies: `/legal/{slug}`.
- German: the same paths under `/de`, with each post's own German slug (`/de/blog/hallo-welt`). The contact page is `/de/kontakt`.

More: [Multisite](../guides/multisite.md), [Localization](../guides/localization.md), [URLs and routing](../guides/urls-and-routing.md).

## Document types

Each type shows one part of the content model.

- **`siteSettings`** (Site settings): a singleton per site. Name, tagline, social links and the SEO plugin's site defaults.
- **`menu`** (Menu, from the Menus plugin): the header and footer menus of both sites, with nested items. [Menus](../guides/menus.md).
- **`page`** (Page): a page tree (`tree: { maxDepth: 4 }`) with a built-in featured image and a page builder. Its editor has the tabs **Content** and **SEO**, like posts. The SEO texts are per language. Fourteen pages, such as Home, About › Careers › Open positions, Services › Web design and the blog's own home page, Journal. [Page builder](../guides/page-builder.md).
- **`post`** (Blog post): one document per language (`i18n: 'document'`), published per site, with translation sync, publishing dates, `mainImage` as the featured image and `ai: { requireHumanReview: true }`. Ten published English posts (three of them media posts, two by the team, one by the Demo agent that Mira reviewed, and the private *Internal roadmap*) and one German translation, plus drafts: an unpublished change to *Connect an AI agent*, one scheduled, three with a planned date, one by the Demo agent, Sofía's sent back from review, two German drafts, and a new post in a release. Categories have a [primary item](../reference/schema/field-types.md#primary-item) (`primaryCategory`).
- **`author`** (Author): Ada Lovelace and the team (Mira Novak, Amara Mensah, Kenji Watanabe, Leo Park, Sofía Herrera, Sam Okafor, Lena Brandt, Anna Schmid, Grace Hopper), each with a drawn portrait. Single-document schedules are off for this type. `profile` (a `user` field) links an author to their account, and authors have URLs (`/authors/{slug}`) with SEO texts.
- **`teamProfile`** (Team profile): the object type with `profile: true`. Its fields are the custom profile fields: tagline (localized, public), what the person writes about (public), working hours (team) and emergency contact (private). The phone number is part of the account, not of this type.
- **`category`** (Category): a hierarchical taxonomy of two levels (`taxonomy: { hierarchical: true, maxDepth: 2 }`): News › Events, Guides › Writing and Guides › Development, and Podcast. Each has a page (`/categories/{slug}`), **Content** and **SEO** tabs, a description and SEO texts in English and German. [Taxonomies](../guides/taxonomies.md).
- **`topic`** (Topic): a hierarchical taxonomy, 19 terms in three levels, such as Technology › Web development › Next.js, each with a description and (all but three) SEO texts in its `seo` field. [Taxonomies](../guides/taxonomies.md).
- **`country`** (Country): a flat code list of 8 countries with ISO codes (`SK`, `CZ`, …) and flags.
- **`fieldShowcase`** (Field showcase): every field type in one document, *Content Summit 2026*.
- **`handbook`** (Handbook page): a private knowledge base, a private type in `production` (`visibility: 'private'`). 32 Notion-style pages in a tree four levels deep (`tree: { maxDepth: 4 }`), with icons, covers, eighteen properties, the computed properties *Related from*, *Backlog*, *Open items*, *Next item due* and *Overdue*, the posts' article blocks in the body and eight saved views. Its covers and images are generated gradients in the media library. [Knowledge base](../guides/knowledge-base.md), [Notion-style pages](../guides/notion-style-pages.md).
- **`backlogItem`** (Backlog item): the handbook's backlog, a private Notion-style type (**Content › Handbook backlog**). Eight items with a status, an assignee, a due date, points and written notes (`notes`, the page's text), each pointing at a handbook page (`page`, with `inverse: { name: 'backlog' }`). Their due dates follow the day the demo was created. Two views: *Board* (by status) and *All items*. [Rollups and formulas](../guides/notion-style-pages/connected-pages.md#rollups-and-formulas).
- **`guide`** (Guide page): a translatable page tree. Nine English pages (two of them private: *Internal notes* and *Launch checklist*) and five German translations. [Translatable page trees](../guides/knowledge-base.md#translatable-page-trees).
- **`policy`** (Policy): published legal texts, locked in the schema (`options.locked: true`): the privacy policy, the terms of use and the cookie policy, each with a version and an *in effect from* date. The demo writes them before it deploys the lock. [Locked types](../guides/content-modeling/deploying.md#locked-types).
- **`pressRelease`** (Press release): announcements with an embargo (`options.embargo: "embargoUntil"`). One published, one under embargo with its publish scheduled for the embargo time. The website does not show them. [Embargoes](../guides/drafts-and-publishing.md#embargoes).
- **`contact`** (Contact requests): a website form, defined in code with `defineForm`. Private, like every form type: eight submissions. [Forms](../guides/forms.md).
- **`consultation`** (Consultation requests): a form with a topic, a date, a file upload and its own statuses. Five submissions.
- **`metrologyOrder`** (Metrology orders): a form for company orders, with a quantity. Four submissions.
- **`newsletter`** (Newsletter signups): an email, a first name, topics (a multi-select) and a frequency. Eight submissions.
- **`jobApplication`** (Job applications): a position, a portfolio URL, a start date, a cover letter and a CV (PDF). Six submissions.
- **`eventRegistration`** (Event registrations): the event (a reference to the `fieldShowcase` page), a ticket, a day, guests and dietary requirements. Eight submissions.
- **`quoteRequest`** (Quote requests): services (a multi-select), a budget range, a deadline and the brief. Six submissions.

Object types: `cta` (a call to action), `seo` (the posts' and pages' SEO fields) and `showcaseSeo` (a named object type in the showcase).

## Structure

The desk's navigation is deployed with the schema ([Structure](../guides/structure.md)):

1. **Site settings**
2. **Pages**
3. **Content collections**: Blog posts, Authors, then the taxonomies Categories, Topics and Countries, then Field showcase
4. **Editorial handbook** (private)
5. **User guide**
6. **Policies** (locked)
7. **Press releases** (one under embargo)
8. **Web**: a link to `http://localhost:3000`

**Blog posts** is also pinned to the top, above the Structure ([Pinned types](../guides/structure.md#pinned-types)).

Form submissions are not in Content: they are read in **Submissions** in the sidebar.

## Modules and plugins

The demo turns on every optional module: AI, AI agents (with the demo's SEO reviewer), Craft, Forms, Automations, Notifications, Firewall, Translation workflow, Analytics, User profiles, Comments, Discussions, Notes, Feeds, GraphQL API and MCP servers. With them it turns on the magic link (**Server admin › Sign-in methods**), both areas of client details (**Server admin › Client details**) and answering other servers' checks from outside (**Server admin › Site address** shows it with **Turn off**). It does so only when nobody chose the modules yet, that is, nothing is saved in **Server admin › Modules & plugins** ([Modules](../self-hosting/modules.md)).

**Server admin › Sign-in methods** shows both ways to sign in on: **Email and password** and **Magic link**. The demo admin keeps its password. On a local server the dev inbox prints each sign-in link to the server console: choose **Email me a sign-in link** on the sign-in page, then open the link from the console in the same browser ([Sign-in methods](../guides/sign-in-methods.md)).

The built-in plugins load as on any instance:

- **SEO**: the site defaults in the site settings, content analysis, sitemaps and robots ([SEO](../guides/seo.md)).
- **GEO**: the sites' `llms.txt` with their summaries, and AI crawler rules ([AI visibility (GEO)](../guides/geo.md)).
- **Share images**: generated share cards ([Share images](../guides/share-images.md)). Off in new projects, but the demo turns it on for the demo project, with the demo logo. Posts and pages use a template defined in their schema (`options.og`).

The demo config, `plugins/separe.config.mjs`, loads two more plugins:

- **Blocks kit**: the example plugin of [Custom blocks and sections](../extending/custom-blocks-and-sections.md), from `examples/plugins/blocks-kit`. Only a checkout of the repository has it: the npm package and the Docker image load the config without it. It is off in new projects. The demo turns it on in the Demo site and uses its pricing table and call to action ([What the demo shows](demo/what-the-demo-shows.md#content-model)).
- **SEO insights**: Search Console data and link suggestions. It is off in new projects; the demo turns it on in the Demo site. The Search Console data needs a Google key. Set it with **Configure** on the SEO insights row in **Server admin › Modules & plugins** ([SEO insights](../guides/seo-insights.md)).

Create the demo and start a checkout with the demo config: [Create it](#create-it).

## The AI assistant

The demo project may use the server's models, for owners, admins and editors. The assistant is called *Demo assistant* (the name of the `assistant` agent), follows the editorial handbook, and has the demo's [instructions](demo/what-the-demo-shows.md#agents-and-ai), its persona included.

- **Knowledge source:** the private type `handbook` in `production` (**Settings › AI**). The assistant reads it as you, so it answers from the handbook for every member who may read it.
- **No model is set up.** Set up a provider in **Server admin › AI** first.
- **A conversation already there:** the demo admin asked *How long can an SEO description be?* a few days ago. It is in the assistant's history and in **Settings › AI › Calls › Conversations**, with its calls and cost. Like the rest of the demo's AI history, it was written by the seed: no model ran ([Agents and AI](demo/what-the-demo-shows.md#agents-and-ai)).
- Try it: ask "How long may a meta description be?". The answer cites *Titles, excerpts and meta descriptions*.
- More questions the handbook answers: "Where do I set the focal point of an image?" (*Images and media*), "What does a reviewer check?" (*Review and approval*) and "What do I do in my first week?" (*Onboarding*).
- Try the rest of Separe: ask "In which notes am I mentioned and waiting for my reply?" or "What is in the launch checklist note?". The assistant loads the notes and notification tools for it ([toolsets](../guides/ai-assistant.md#all-of-separe-toolsets)). Ask it to reply to the checklist's discussion: the reply waits as a card until you click **Run** ([Other changes](../guides/ai-assistant.md#other-changes-run-or-cancel)).
- Try a schema change: ask "Add a Reading time field (a number of minutes) to posts". The demo's schema is managed in code (the Next.js example's `separe.config.ts`), so the card shows the diff, the posts it affects, the updated `defineType` and `npx separe schema deploy` to copy ([Schema changes](../guides/ai-assistant.md#schema-changes)).

More: [AI assistant](../guides/ai-assistant.md), [Knowledge base](../guides/knowledge-base.md#try-it-in-the-demo).

## Reset the demo

Running `separe demo` again keeps the demo projects that are there, with everything you changed in them, and adds the ones that are missing. It prints which projects it kept. The demo knows its projects by their ids: a project of your own with the same name is left alone and does not count.

Tokens are shown only when they are made. For new ones, use **Settings › API › Tokens**.

To start over, stop the server, move the data directory away and create the demo again:

```bash
mv data data.old
npm run demo
```

Docker: [Reset and reseed](../self-hosting/local.md#reset-and-reseed).
