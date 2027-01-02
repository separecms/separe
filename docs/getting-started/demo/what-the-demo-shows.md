---
updated: 2027-01-02
---

# What the demo shows

Every feature in the Demo site, and where to look for it in the Studio. Each item names the feature; the guide linked from it explains the feature. Next to the Demo site, the demo organization has one project per use case: what each holds is in [The use-case projects](#the-use-case-projects).

What `separe demo` creates, the logins and how to reset the demo are on [The demo project](../demo.md).

**On this page**

- [Content model](#content-model)
- [Editing and publishing](#editing-and-publishing)
- [Languages](#languages)
- [Team and access](#team-and-access)
- [Agents and AI](#agents-and-ai)
- [Automations](#automations)
- [Forms](#forms)
- [Website wiring](#website-wiring)
- [Operations](#operations)
- [The use-case projects](#the-use-case-projects)
  - [Company website](#company-website)
  - [News magazine](#news-magazine)
  - [Product docs](#product-docs)
  - [Team wiki](#team-wiki)
  - [Agent knowledge base](#agent-knowledge-base)
  - [Careers site](#careers-site)
  - [Shop content](#shop-content)
  - [Real estate](#real-estate)
- [Not in the demo](#not-in-the-demo)

## Content model

- **Every field type:** the document *Content Summit 2026* (type `fieldShowcase`), with tabs, fieldsets, widths and conditional fields, a map point and an area, social posts, code, video, audio and embeds. The website renders every field at `/events/content-summit-2026`, the URL pattern of the type, so **Preview** and **Presentation** open the event page. The type is site scoped and the event is on the Demo site only (the Sites picker in its header), so the Journal has no event page: its routes, sitemap and SEO audit leave it out ([Content modeling](../../guides/content-modeling.md), [Maps](../../guides/maps.md), [Social embeds](../../guides/social-embeds.md)).
- **Page builder:** seventeen section types, each with a preview image, its variants and presets in the section picker: a hero (centered, split, background image or video background), features with icons, stats, a timeline or steps, FAQ, a team grid, a location with a map, rich text, media and text (image or video), a gallery, a video, an audio player, an embed, a logo strip, testimonials, pricing and a call to action ([Page builder](../../guides/page-builder.md)).
  - *Home* uses eight of them. Its rich text section is hidden, and a second call to action, *Holiday offer*, shows only in December 2026.
  - *About*, *Team*, *Careers*, *Services* and the Services pages use the rest: *Careers* opens with the video background, *Team* lists the authors and shows the office on a map, *Services* has pricing with the price list PDF and FAQ.
- **A plugin's block and section:** the example plugin [Blocks kit](../../extending/custom-blocks-and-sections.md) is on in the Demo site. Its pricing table is a section type of the page builder, used on *Services › Content strategy*. Its call to action is a block of the post body, at the end of *Connect an AI agent*. Each has a preview in the editor, and **Settings › Modules & plugins › Blocks kit** lists the fields that use them. The Next.js example renders both with the plugin's own components. The demo config loads the plugin (`SEPARE_CONFIG=plugins/separe.config.mjs`); a demo created without it leaves both out ([Create it](../demo.md#create-it)).
- **Article blocks:** the post *Readable type for long articles*. A callout, a gallery, an embed, code, a table, a video and a divider.
- **Media posts:** *Scouting the summit venue* is a photo story with a mosaic and a carousel whose images have crops and hotspots. *Video on a fast website* has a video block with a poster, code, a table and an embed. *Separe Sessions 1* is a podcast episode: the audio field with a cover and three chapters, in the new *Podcast* category.
- **Focal points in a gallery:** the post body's gallery block has `options.hotspot`. In *Scouting the summit venue*, open the mosaic: each image has **Focal point and crop**, and the castle, the gate and the stage have their own focal point (marked on the tile). The tiles are cut around it, like the website's squares ([Focal points in a gallery](../../guides/images-and-media/images.md#focal-points-in-a-gallery)).
- **Image points (a lookbook):** the media-and-text section's image has `options.points`. On **Web design**, the picture of a page built from sections has four numbered points: the hero, the cards and the call to action link to pages that use them, and the section list links to `/guide`. Open the section's image and **Points** to move one with the arrow keys or link it elsewhere; the website shows the points as links on the picture ([Image points](../../guides/images-and-media/images.md#image-points)).
- **Audio:** the post *Hello world* has an audio version (**Listen**), the podcast episode a cover and chapters, the Journal's front page an audio section, and the field showcase a jingle. All play a three-note chime the demo synthesizes, so the demo needs no download ([Audio](../../guides/images-and-media/video-and-audio.md#audio)).
- **Transcript:** the podcast episode *Separe Sessions 1* has a stored transcript of three timed lines. Its player shows them as captions, and search finds the episode by what is said. **Transcribe** needs an OpenAI connection in **Server admin › AI**; the demo calls no model ([Transcripts](../../guides/images-and-media/video-and-audio.md#transcripts)). The server serves the lines as WebVTT:

  ```http
  GET /p/<project>/v1/transcripts/production/separe-sessions-1.vtt?field=audio
  ```
- **Views of the blog posts:** **Content › Blog posts** opens on *All posts* (a table, compact rows in the pane), next to *Covers* (a gallery of the post images), *Reading list* (a list with the author and the published date), *Calendar* and *By category* (a chart). On a desktop the list opens wide, each view across the desk ([Studio › Documents](../../guides/studio/lists-and-views.md#documents), [Layouts](../../guides/notion-style-pages/database-views.md#layouts)). *All posts* shows the language and the sites as columns. Try **Filter › Categories › News**, or click *News* in *By category*: both open the posts in News, with a chip you can remove ([Filter by a field](../../guides/studio/lists-and-views.md#filter-by-a-field)).
- **Taxonomies:** **Categories** (News, Guides and Podcast, with the subcategories News › Events, Guides › Writing and Guides › Development), **Topics** (19 terms in three levels) and **Countries** (a code list) ([Taxonomies](../../guides/taxonomies.md)).
- **Page trees:** **Pages**, nested three levels deep (*About › Careers › Open positions*). Pages have per-document visibility, so the team can make any page private, together with the pages below it ([Inheritance in page trees](../../guides/access-control/private-content.md#inheritance-in-page-trees)). Next to them is the private **Editorial handbook**, four levels deep ([Knowledge base](../../guides/knowledge-base.md)).
- **Private types:** the **Editorial handbook**, its backlog and the form submissions live in the public `production` dataset, but only the team reads them ([Private types in the demo](../demo.md#private-types-in-the-demo)). The submissions are visitors' personal data: sign in as the viewer Inês (`ines@example.com`) and there is no **Submissions** screen, while the handbook reads as usual ([Form submissions](../../reference/permissions.md#form-submissions)).
- **Private fields:** **Content › Client projects** (type `project`) keeps a public case study and the team's private record in one document. The **Internal** tab is private: the budget, the project's health, the client contact and internal notes. Internal notes also show on **Case study** (a field on two tabs). Sign in as a viewer (`ines@example.com`) and the private fields say **Hidden**; the website's `/work` page lists the case studies without them ([Private fields](../../guides/access-control/private-content.md#private-fields)).
- **Article layout:** a blog post opens on a writing canvas (`editor.mode: 'article'`). The title is a large heading, the excerpt is the lead, and the text fills a reading column. The sidebar has the status, the length, the last edit, the URL, the SEO score and the main image, then the panels **Post**, **Byline** and **Categories and tags**. Below the article are **Audio and live coverage**, **Notes for readers** and **SEO and sharing**. **Hide sidebar** folds the sidebar to a rail ([Article layout and sidebar](../../guides/studio/editor.md#article-layout-and-sidebar)).
- **A field on two tabs:** a blog post's **Excerpt** is on **Content** (the lead) and **SEO**, with one value ([A field on several tabs](../../guides/content-modeling/fields.md#a-field-on-several-tabs)).
- **A private post:** *Internal roadmap* is a published post the website never shows. Posts have per-document visibility, so the team can make any post private or public ([Private types in the demo](../demo.md#private-types-in-the-demo)).
- **Primary item:** the post *Connect an AI agent* is in News and Development (under Guides), with Development as its primary category ([Primary item](../../reference/schema/field-types.md#primary-item)).
- **Category pages:** **Content › Categories** opens the tree manager of the category taxonomy: *News* (with *Events*), *Guides* (with *Writing* and *Development*) and *Podcast*. Posts pick the most specific category: the Content Summit posts are in *Events*, the editors' guides in *Writing*, the developers' guides in *Development*. A category has **Content** and **SEO** tabs, like posts and pages. Each category has a description, the lead of its page, and its own meta title, meta description and focus keyphrase in English and German. Categories have a URL (`/categories/<slug>`), so the SEO plugin applies to them: each has an **SEO analysis** tab and a share image, and is in the site audit and in both sitemaps. The website lists a category's posts on its page, a parent's page also its subcategories' posts with links to the subcategories, and a subcategory's page has breadcrumbs (*Categories › Guides › Writing*). The categories above a post's title and on the post cards link there ([Which types get SEO](../../guides/seo.md#which-types-get-seo)).
- **Corrections and updates:** blog posts keep a corrections log (`options.corrections: true`). *Hello world* has a correction, in English and on its German translation *Hallo Welt*, and *Video on a fast website* has an update. Open one: the notes are below the article, under **Notes for readers**. Change *Hello world* and publish: the Studio asks **What changed?** ([Corrections and updates](../../guides/drafts-and-publishing.md#corrections-and-updates)).
- **Structure:** the desk's navigation, deployed with the schema ([Structure](../demo.md#structure)). *Blog posts* is in the folder *Content collections* and pinned to the top of **Content** for everyone ([Pinned types](../../guides/structure.md#pinned-types)).
- **A locked type:** **Content › Policies** (privacy policy, terms of use, cookie policy) is locked in the schema (`options.locked: true`). A padlock shows next to it, the list has no **New** button, and each policy opens read-only with the notice *This type is locked*. As the admin, **Unlock…** opens it for an hour, then it locks again by itself. The website shows the policies under `/legal/<slug>` (the type's URL pattern, so **Presentation** opens each policy's page), linked from the footer. Each policy has the SEO field of the other pages, with its SEO title and description in English and German, and the website reads its metadata from it ([Locked types](../../guides/content-modeling/deploying.md#locked-types)).
- **An embargo:** **Content › Press releases** has *Separe Studio 2 launches on Thursday*, under embargo until two days after the demo was created, 08:00 UTC (`options.embargo: "embargoUntil"`). The list marks it **Embargoed**, the editor shows *Embargoed until …* with **Publish** disabled, and its publish is scheduled for the embargo time, so it goes live by itself then. The **Calendar** shows an **Embargo** entry at that time. The other press release, *The Separe Demo opens to visitors*, is published: its embargo is over ([Embargoes](../../guides/drafts-and-publishing.md#embargoes)).
- **No stray data:** every stored document matches its schema, so **Schema › Blog post › Data check** finds nothing and `separe-server doctor` passes its `data_integrity` check. To see the check at work, add a field the schema does not have to a post with the API ([Data integrity](../../guides/data-integrity.md)).
- **Notion-style pages:** the **Editorial handbook** ([Notion-style pages](../../guides/notion-style-pages.md#try-it-in-the-demo)). Open **Content › Editorial handbook** in `production`:
  - **Page tree:** 32 pages in four levels, such as *Start here › Onboarding › Your first week › Accounts and access*. Every page has an emoji icon. The seven sections and two more pages have a cover. Covers and images are [private files](../../guides/images-and-media/other-files-and-privacy.md#private-files), shown through signed URLs.
  - **Long pages:** *Onboarding*, *Voice and tone*, *Style rules*, *SEO*, *Images and media* and *Review and approval*. Open one and turn on the outline. Together they use headings, nested lists, quotes, links to other pages and every article block: a callout, a table, code, a gallery, an inline image, an embed, a video and a divider.
  - **Properties:** state, owner, team, audience, tags, last reviewed, review due, reading time, confidential, related pages, source and summary, and the fields only some pages fill in: *Priority* (on *Style rules*, *Onboarding* and others) and the date, type, facilitator, decisions and *Action items done* of each meeting under *Team rituals › Meeting notes*. Pages leave empty what does not apply, so **+ Add property** has something to offer.
  - **Views:** *All pages* (a table), *By state* and *By team* (boards), *Needs review* (a table filtered on state and review date), *Priorities* (a board grouped by *Priority*), *Meeting notes* (the meeting fields as columns, newest first), *Review timeline* and *Open work* (filtered and sorted on rollups).
  - **Rollups and formulas:** eight backlog items (the private type **Backlog item**, under **Content › Handbook backlog**, with a board by status) belong to four pages. Each page shows its **Backlog**, **Open items** and **Next item due** (rollups) and **Overdue** (a formula), read-only. *Technical SEO checks* has two open items and is overdue; *Internal linking* has two open items that are not due yet; *Alt text* has none open. Point at a value to see how it is computed. *Open work* lists the pages with open items, the earliest due first. **Overdue** names the **Next item due** rollup: its compiled `groq` binds the rollup once, and its "today" is the project's time zone ([Rollups and formulas](../../guides/notion-style-pages/connected-pages.md#rollups-and-formulas)).
  - **Linked views:** *Review and approval* shows the blog's *Calendar* view in its text. *Meeting notes* shows a view filtered by **This page**: it lists its own sub-pages, with the block's own filter *Parent page is This page* (open **Filter** in the block's header). See [This page and the block's own filters](../../guides/notion-style-pages/database-views.md#this-page-and-the-blocks-own-filters).
  - **Notion's basic blocks:** *Start here › Onboarding* opens with a live table of contents, has a checklist of nine to-dos (two ticked), two toggles (one links to another page) and the attachment *onboarding-checklist.pdf*. The backlog items *Check the redirects of the autumn launch* and *Add hreflang to the German pages* keep their steps as to-dos, and the second has a warning callout. Hover a block for the **+** and the grip ([Notion's basic blocks](../../guides/notion-style-pages/studio.md#notions-basic-blocks)).
  - **Layout blocks:** the guide page *Editing content › Page layout* (also on the website under `/guide/page-layout`) has a breadcrumb, two columns, two buttons, an equation and toggle headings; the handbook's *Publishing › Review and approval* has them too ([Layout blocks](../../guides/notion-style-pages/studio.md#layout-blocks)).
  - **Templates:** five [templates](../../guides/notion-style-pages/templates.md#templates), outside the page tree. Open the arrow next to **New page** and point at one for its preview:
    - *Handbook page*: the type's default, so **New page** starts from it. You own the new page, it needs review, and it is due for review in six months (`@me`, `@today`, `@today+180d`).
    - *Meeting notes*: dated today with you as the facilitator. The *Meeting notes* view's own template: its **New** starts from it.
    - *Project brief*: comes with the child pages *Scope*, *Risks* and *Plan*. Its **Related pages** is the page it is created under (`$parent`).
    - *Weekly report* and *Post brief*.
    - The page *Templates* explains how to use them. **Templates…** in the menu edits them; a template opens with a **Template** bar.
    - **Automations** has *Weekly editorial notes*, off: every Monday at 08:30 (Europe/Bratislava) it would make meeting notes under *Meeting notes* (`content.from_template`).
  - **Drafts:** *Buddy system* and *Writing for translation* are new pages that are not published yet. *Technical SEO checks* and *Publishing schedule* have unpublished changes by Sam and Mira.
- **Connected pages:** mentions, links to documents, backlinks and two-way relations ([Connected pages](../../guides/notion-style-pages/connected-pages.md#connected-pages)):
  - **Mentions:** *Onboarding* mentions the page *Meeting notes* and the author *Mira Novak*. The post *Connect an AI agent* mentions the post *Hello world* and the author *Sam Okafor*, and the website links both.
  - **Links to documents:** the pages of the handbook link each other with links to documents, none of them a URL. The guide's *Getting started* links *Your account*, *Your first page* and one block: the heading *Two-factor authentication*.
  - **Backlinks:** open *Alt text*, *Templates* or *Meeting notes* in the handbook and look at **Backlinks** at the end of the page.
  - **Two-way relations:** a post's **Byline** shows on each person in it as **Posts**. A handbook page's **Related pages** shows on the other page as **Related from**.
- **Relation map:** **Relations** shows every document of the demo and how they point at each other ([Relation map](../../guides/relation-map.md)):
  - *Ada Lovelace* and the topic *Content strategy* are among the most linked. **Show around it** shows their posts.
  - **Target is not published:** three published handbook pages link the drafts *Writing for translation* and *Buddy system*.
  - **Types** shows the content model: posts point at authors, topics and categories.
- **Comments:** every type has [comments](../../guides/comments.md) in the editor's side panel, except the site settings, which turn them off (`options.comments: false`).
  - *Onboarding* (handbook): a thread on a block of the body that mentions the developer, with a reply; a thread on the page that mentions the editor, with 👍 reactions; a thread on the plan table (an object block); and a resolved thread on the summary. Sign in as the editor to see the mention in the Inbox.
  - *Accounts and access* (handbook): a thread on the words "Asking for more" (highlighted in the page) with a screenshot, a numbered list, a link and code, which mentions the demo admin; and an edited comment on the warning callout, shown by a marker.
  - *Style rules* (handbook): a thread on the page with a PDF, two replies and reactions.
  - *Hello world* (post): a thread on the post that mentions the demo admin, with a reply and reactions.
  - *Connect an AI agent* (post): a resolved thread on the title, written by the Demo agent's token.
  - *Readable type for long articles* (post): the demo admin's thread on a quoted sentence with a PDF; the editor answered.
  - *Home* (page builder): a thread on the hero section, with a reply and a reaction; the section shows a marker.
  - **Waiting for me:** signed in as `demo@example.com`, the Inbox's **Needs you** lists three threads with the open tasks ([Waiting for me](../../guides/comments.md#waiting-for-me)).
- **Discussions:** the team's [forum](../../guides/discussions.md) (on by default), in the sidebar under **Work**, with three categories: Announcements, Questions and Ideas.
  - *Welcome to the team discussions* (Announcements): pinned to the top, with replies, a 👍 and 🎉 reactions.
  - *How should we name image files before uploading them?* (Questions): a screenshot, a mention, and a reply marked as the answer.
  - *Which time zone do scheduled posts use?* (Questions): answered by the demo admin, then locked.
  - *Winter intake: two new editors start on 2 December* (Announcements): a PDF and a reply.
  - *A monthly "what we shipped" post* (Ideas): the editor mentions the demo admin last, so it is under **Waiting for me**.
  - *Swap the home page hero for a winter photo* (Ideas): a drawn sketch and reactions.
  - Signed in as `demo@example.com`, four discussions are unread (the sidebar counts them) and one waits for you.
- **Notes or the handbook:** the demo gives each its own job.
  - The **Editorial handbook** is the team's reference: how the team writes, publishes and looks after the sites. It is content, a private type in `production`. Each page has an owner and a review date, has drafts and history like any document, and the AI assistant answers from it. Its *Meeting notes* are the records of the team's own meetings.
  - **Notes** are working notes: a launch checklist, a client call, a moodboard, someone's plan for the week. A note belongs to the person who wrote it and stays personal until they share it. It has reminders, subscribers and a discussion. Notes are not content: no website, query or knowledge source reads them, and the assistant reads them only when you ask about notes.
  - A note that becomes a rule moves to the handbook: *Editorial style decisions* links *Style rules*, the page it became.
- **Notes:** **Notes** under **Work** has three notebooks with icons (Team, Clients, Scratchpad) and the team's notes as cards grouped by date ([Notes](../../guides/notes.md)).
  - The list also has the pages the demo admin works with, such as *Monthly content review* of the handbook and *Home* of the website. Each card says who reads it, and **New page** starts any of the kinds ([Note or page](../../guides/workspace.md#note-or-page)).
  - The demo admin's *Acme Corp: kickoff call* has **Copy to a page…** in its **⋯** menu. For a handbook page the dialog says who will read the copy and that one property does not fit.
  - Notes look like the handbook's pages: four notes have an emoji icon, three a cover and their own properties ([Icon, cover and properties](../../guides/notes.md#icon-cover-and-properties)).
  - *Winter campaign launch checklist* (Team) is pinned and shared. Its cover is a library picture; its properties are *Status*, *Launch* and *Owner*. It links to *Hello world* and the home page (`list_notes { linkedTo }` finds it from them), has four subscribers, a reminder in three days, a discussion with a reply and reactions, and two versions: **Versions › Click to compare** shows the two checks the developer added.
  - *Moodboard for the spring redesign* has two pictures drawn by the demo (private files of the note). The palette is its cover too, as private as the note; *Stage* and *Tags* are its properties.
  - *Acme Corp: kickoff call* and *Northwind: content audit findings* are client notes. The Acme call has a cover and the properties *Client*, *Call* and *Brand guidelines received*. *Ideas for the December newsletter* has no notebook.
  - *My priorities this week* (Scratchpad) is the demo admin's personal note, with an icon and a *Focus* property. Mira's *Draft feedback for Leo* is hers alone: signed in as `demo@example.com` you do not see it.
- **Attachments:** **Media › Attachments** (the tab next to Library, for the demo admin) lists every file outside the library: the screenshot and PDFs of the comments, the screenshot, sketch and PDF of the discussions, and the CVs and the brief that visitors sent with the forms ([Attachments](../../guides/images-and-media/other-files-and-privacy.md#attachments)). The moodboard's pictures are under **Private document files** while the note is shared.
  - Filter by source, kind, state or person: **Files of a person** with `sofia.rossi@example.com` shows the CV of her job application.
  - **Orphaned files** lists one CV whose application was refused (it had no cover letter): the file was stored, the submission never was. **Clean up** deletes it after a check.
  - **Media › Storage** and **Server admin › Database & storage › Stored files** show the stored bytes by source.
- **Synced blocks:** *Support contacts* (a `snippet`) shows at the end of *Your first week* and *Accounts and access* in the handbook. Open either page: the block shows **Synced in 2 pages**, and **Edit original** opens it. Change it once and both pages change. **Unsync** in the block's header copies the text into that page only ([Synced blocks](../../guides/notion-style-pages/connected-pages.md#synced-blocks)). In **Schema › Handbook page › Settings › Page layout**, the switches **Mention pages**, **Mention people** and **Synced blocks** show how the handbook is set up.
- **Mentions of people:** the draft *Buddy system* (under *Start here › Onboarding*) mentions Mira Novak (the editor) and Sam Okafor (a developer) in its open questions. Type `@` in a page to mention someone ([Mentions of people](../../guides/notion-style-pages/connected-pages.md#mentions-of-people)). Sign in as `mira@example.com` to see the mention in the Inbox's **Needs you** (the bell counts it), with the text of the block as it was written; the demo sends no email.
- **Search:** press **⌘K** and type *plain expret* (with the typo): *Plain words for expert readers* is found, with the matched words under the title. **Content › Blog posts** ranks the posts by their text when you type in the search box. Posts weigh their excerpt and tags, pages their sections, and leave the SEO fields out ([Search](../../guides/search.md)). The website has a search page at `/search`. One search of every project finds the *Acme website* next to the Demo site, with your session or token, or with `search_everywhere` for agents ([Every project at once](../../guides/search.md#every-project-at-once)):

  ```http
  GET /v1/search?q=acme
  ```

## Editing and publishing

- **The Structure:** the Content navigation of the demo is code too: the Next.js example's `separe.structure.ts` deploys it with the schema.
- **The dashboard:** the project dashboard is defined in code, like the schema: the Next.js example's `separe.dashboard.ts` deploys it with `separe schema deploy` ([Define the dashboard in code](../../guides/dashboards.md#define-the-dashboard-in-code)). It has two tabs ([Tabs for roles](../../guides/dashboards.md#tabs-for-roles)): **Overview** for everyone, with an Intro and two sections, and **Site health** for developers (owners and admins see both):
  - **Intro**: a banner that says what the Demo site is and where to start, with a picture from the media library and two buttons, **Open the posts** and **Browse the media** ([Intro](../../guides/dashboards.md#intro)).
  - **Today**, editor first: **Needs you**, **Recently edited**, a team note (a **Text** widget), **Submissions**, **Coming up** from the calendar and **Comments for you**.
  - **Blog**: **Content at a glance** for posts, authors and categories (a tile each, with the change and a curve: the seed spreads the blog over the last weeks), then **Query** widgets on the posts' saved views: how many posts and how many have a cover, posts per category as a chart, the reading list and the latest posts as a table. The publishing calendar is a **View** widget.
  - **Site health** (the tab): the API card, **Recent activity**, **Project health**, **Backups**, the deploy hook's **Webhook deliveries**, **Website** (the demo's sites and the last publish), **AI agents** (the background runs), then **SEO score**, **Search insights** and **AI visibility** from the plugins.

  The Studio shows it read-only, with a **Managed in code** notice. **Edit in the Studio** on the notice hands it to live editing, and then **Edit dashboard** rearranges it ([Arrange the project dashboard](../../guides/dashboards.md#arrange-the-project-dashboard)); `separe schema deploy --takeover` in the Next.js example hands it back. Sign in as an editor and the Site health tab, the technical widgets and the notice are gone; as Sam (a developer) both tabs show. The demo project looks like a website: in the notice, **Start from a template** opens the gallery with **Website** suggested, and **Copy as code** puts a template on the clipboard ([Start from a template](../../guides/dashboards.md#start-from-a-template)). **All organizations** shows the instance dashboard to the superadmin: server health, backups, disk and storage, and updates ([Dashboards](../../guides/dashboards.md)).

  The Demo organization's home is arranged by its administrators ([Arrange the organization dashboard](../../guides/dashboards.md#arrange-the-organization-dashboard)): a **Home** tab for everyone and a **Developers** tab with a go-live checklist. **Home** opens with an Intro in the brand tone that says what each of the nine projects shows, with **Open the Demo site** and **All projects**; then **Projects**, **Needs your attention**, **Usage**, the house rules (a Text widget) and **Recent activity**. The organization saved the demo project's Overview as the template **Editorial desk**, without its Intro: **Start from a template** on any of its projects offers it with the **Saved** badge ([Templates of the organization](../../guides/dashboards.md#templates-of-the-organization)).
- **Drafts:** *Connect an AI agent* has an unpublished change to its excerpt ([Drafts and publishing](../../guides/drafts-and-publishing.md)).
- **Releases:** **Releases** has three open ones and one that went live:
  - *Winter edition*: a new post, a new hero on the Journal's front page and a changed excerpt, scheduled two weeks after the demo was created, at 09:00 Bratislava time. Its **Summary** says what it adds and changes; with AI set up, **Draft again with AI** drafts a new one ([Release summary](../../guides/releases.md#release-summary));
  - *Services rewrite*: open, without a date, with new copy for *Web design*. Open it and choose **Add documents** to put more pages into it ([In the Studio](../../guides/releases.md#in-the-studio)).
  - *Year in review*: the Journal's look back at the year, planned for three weeks after the demo was created but not scheduled yet (it shows on the **Calendar** too).
  - *Clearer excerpts*: published, under the tab **Published**. It shows what the release changed, and its **⋯** menu can revert it.
- **Preview links:** five [preview links](../../guides/preview-links.md), in **Settings › Preview links** (choose **All links** to see the ended ones):
  - the draft post *Edit in two passes*, shared by Mira with a freelance copy editor for a week;
  - the release *Services rewrite*, shared with a client for two weeks;
  - three files, shared by Mira with the venue for 30 days: the signed contract, which is a private file, the programme and a picture of the hall;
  - a link to *Internal links that help readers* that expired, and one that was revoked.

  Open *Edit in two passes*, then **Share** in the header (its **Preview link** tab) to make one and open it. `separe demo` prints no link: a server with `SEPARE_SECRET_KEY` copies them again from the list.
- **A document shared with chosen people:** *Pay review 2027* in the **User guide** is restricted to Mira, who can edit it, and its child page *Pay bands* follows it ([Sharing a document with chosen people](../../guides/access-control/document-sharing.md)).
  - Signed in as `mira@example.com`, both pages show **Restricted**, and **Share** in the editor lists who may open them.
  - Signed in as `leo@example.com`, neither page exists: not in the page tree, search or the activity log.
  - Signed in as `demo@example.com` (a project admin), you see them and may change the list.
- **A locked document:** the guide page *Publishing* is locked: everyone reads it, on the website too, but only Mira and the project admins change it. *Scheduled releases* below it follows ([Sharing and locking a document](../../guides/access-control/document-sharing.md#lock-a-document)).
  - Signed in as `leo@example.com`, both pages show **Locked · Demo and 1 other can edit** (the demo admin and Mira), the fields are read-only, and a save is refused with `document_locked`.
  - Signed in as `mira@example.com`, you edit them as usual. **⋯ › Unlock** needs full access: the demo admin has it.
- **Scheduling one document:** Leo's post *Five questions to ask before a redesign* is scheduled to publish three days after the demo was created ([Releases and scheduling](../../guides/releases.md)).
- **Publishing dates:** posts have a published and an updated date.
- **Publishing calendar:** **Calendar** shows the coming weeks ([Publishing calendar](../../guides/calendar.md)):
  - the scheduled post and the *Winter edition* release;
  - three drafts with a planned date (the post type's **Planned for** field): *Internal links that help readers*, *Edit in two passes* and *Archive pages worth visiting*;
  - *Year in review*, a release with a planned date that is not scheduled yet;
  - the agent's draft *An alt text checklist for editors*, on the day of its published date;
  - the published posts, on the days they went out.
- **History:** every document's history names the person, the agent or the automation that changed it, and the fields that changed.
- **Editing together:** open *Connect an AI agent* as `demo@example.com` in one browser and as `mira@example.com` in another (or a private window). Each sees the other's avatar in the header and next to the field they are in, and on the post's row in the Content list. Click into the body: the other sees your caret with your name, and the words you select. Type in different fields at once and both edits stay; type in the same paragraph of the body and both keep their text. A handbook page shows the same at its title and body. An agent's edit (the demo agent token, or the assistant) shows live with its name at the field ([Collaboration](../../guides/collaboration.md)).
- **Trash:** the deleted post *Launch checklist (2025)* waits there and can be restored ([Trash](../../guides/drafts-and-publishing/trash.md)). Its **Comments**, **Notes** and **Discussions** tabs hold a comment on *Onboarding*, the note *Launch plan* of last year and the discussion *Office plants rota*, all deleted by the demo admin ([Comments, notes and discussions](../../guides/drafts-and-publishing/trash.md#comments-notes-and-discussions)).
- **Media library:** pictures the demo draws, with no download ([Media library](../../guides/images-and-media.md)).
  - **Files:** 14 flat illustrations (the product, a page built from sections, scenes of Bratislava and the summit, a podcast cover), 13 portraits for the authors and testimonials, 6 client logos as SVG, and the 29 section previews. Also the Separe logo (SVG), four PDFs (a price list, the summit programme, a venue contract and a draft budget) and the chime. A private picture of a new home page is one more. The handbook's gradients are private files of its pages, so the library does not list them.
  - **Details:** every file in the content has a title, a description, tags and a credit.
  - **Folders:** *Brand › Client logos*, *Illustrations › People*, *Documents › Contracts* and *Studio › Section previews*. The chime is in no folder ([Folders](../../guides/images-and-media/library.md#folders)).
  - **Private files** ([guide](../../guides/images-and-media/private-files.md)). In **Media**, choose **Private** in the **Visibility** filter. Each of the three has a lock:
    - *Venue contract 2026* is private because its folder is, *Documents › Contracts*. Its page names the folder.
    - *Summit budget (draft)* is private by itself, next to public files in *Documents*.
    - *New home page (draft)* is a picture. Open it: you see it through a signed address, and the tab **Usage** lists the two documents below.
  - **A private file for the team:** the handbook page *Team rituals › Meeting notes › Weekly editorial, 9 November 2026* shows the picture and links the budget.
  - **A private file on its way out:** the draft post *A first look at the new home page* has the picture as its main image. Click **Publish**: the Studio says that the file is private and offers **Make public and publish**. Cancel to keep the demo as it is.
  - **Who sees them:** sign in as the editor Mira (`mira@example.com`) or the viewer Inês (`ines@example.com`), and they are in the library. Copy the picture's address without `exp` and `sig` and open it signed out: the server answers 403. The Next.js read token does not find them either.
  - **Versions:** the *Northwind logo* has an earlier version under **Versions**. Someone replaced it with last year's orange file and restored the right one ([Versions](../../guides/images-and-media/library.md#versions)).
  - **The image editor:** the *Lake in the High Tatras* was uploaded sideways and fixed with **Edit › Rotate right**. Its **Versions** show the sideways upload ([Editing an image](../../guides/images-and-media/library.md#editing-an-image)).
  - **Near-duplicates:** *The main hall (smaller copy)* is a resized copy of *The main hall*. The library's **Near-duplicates** filter lists the pair, and each one's detail shows the other under **Similar images** ([Near-duplicates](../../guides/images-and-media/library.md#near-duplicates)).
  - **With the demo media** (after `separe demo --photos`; [Real photos and videos](../demo.md#real-photos-and-videos)):
    - 28 photos and 7 videos from Pexels and 4 formats made from them (a PNG with transparency, WebP, AVIF, an animated GIF). They are in the folders *Photography › Architecture, City, Events, Food and products, Nature, People at work, Textures, Workspace*, *Video* and *Formats*.
    - Every file has a credit (`Photo: <name> / Pexels`), the Pexels page as source, the licence and alt text in English and German.
    - The photos stand in for the drawn pictures of the same subject (the main hall, the Old Town, the Tatras, Bratislava at dusk, the workshop table, the notebook). The sample clip is an uploaded Pexels clip.
    - The image editor demo moves to the Tatras photo. It keeps its alt text, credit and folder.
    - More content uses them: a team gallery and a video section on *About*, a split hero on *Team*, a full-bleed panorama hero on *Services*, a portrait (9:16) video in *Video on a fast website*, the moonrise and a panorama in the photo story, the recording booth in *Separe Sessions 1*, the 4K clip in the field showcase, and on *Web design* a gallery of every frame (9:16, 2:3, 4:5, 1:1) and one of the derived formats.
    - The images run from 640 px to almost 8000 px, with panoramas wider than 21:9. Try the presets on them.
  - **Image presets:** **Settings › Media › Image presets** has `thumb`, `card` and `hero`; try `?preset=card` on any image. Public images still take every parameter, so the website keeps the editors' hotspots and crops ([Named presets](../../guides/images-and-media/images.md#named-presets)).

## Languages

- **Field-level translation:** the front pages *Home* and *Journal*, the menus and taglines in **Site settings**, and the pages *About* and *Team* have German texts. *About* also has its SEO title and description in German ([Localization](../../guides/localization.md)).
- **Document-level translation:** the post *Hello world* has a published German translation, *Hallo Welt*. Two German drafts wait for review: Lena's of *Readable type for long articles* and Anna's of *A second pair of eyes*.
- **Translatable page tree:** the **User guide**, in English and German. The Publishing branch is left untranslated on purpose ([Translatable page trees](../../guides/knowledge-base.md#translatable-page-trees)).
- **Translation workflow:** **Translations › Status** shows what is missing, and the **Glossary** keeps *Separe* and *Separe Journal* untranslated and translates *page builder*, *draft* and *release* the same way everywhere.
- **UI dictionary:** six website strings, four with German text, and four new strings waiting for review (**Translations › Dictionary**) ([UI dictionary](../../guides/localization.md#ui-dictionary)).

Both websites have German under `/de`. What is not translated yet shows in English. The contact page, an app route of the website, is `/de/kontakt` (**Settings › Languages & URLs › Pathnames**).

## Team and access

- **Members and roles:** **Settings › Members**. The instance admin, fifteen people in every built-in role and the custom role *Translator* (two or three per role), Felix, Greta and Hannah with a [limit on changes](../../guides/access-control/members.md#limit-a-role-to-some-documents-fields-or-languages), and Nora with the organization role *Client editor* ([Logins and tokens](../demo.md#logins-and-tokens), [Access control](../../guides/access-control.md)):
  - Filter the list by role or by profile (public or private), or open **Server admin › Users** and filter by status: Marek's account is **disabled**.
  - Change a role from the row's menu: **⋯ › Change role…** opens a dialog with each role's short description.
  - **Somebody left:** Marek planned two posts, two backlog items name him, and the handbook page *Freelancer rates* is restricted to him. Open Marek's row and scroll to **What they leave**, or choose **⋯ › Remove from project** to see the dialog ([What somebody leaves](../../guides/access-control/members.md#what-somebody-leaves)).
  - His post *A year of support questions* was due yesterday. It waits in the Inbox under **Needs you**, for you and for Mira: **Publish now**, **Plan again** or **Cancel** ([Inbox](../../guides/inbox.md#all-tasks)).
  - Two invitations wait under **Pending**: `new.writer@example.com` as contributor and `jakob@example.com` as Translator.
- **Welcome and tour:** every demo login sees the welcome on its first visit to the Demo site, with copy for its role: sign in as Kenji (`kenji@example.com`, editor), a developer or the owner to compare. Then the **Connect your agent** step and the tour. **Help › Welcome and tour** shows them again; **Settings › Members › ⋯ › Show the welcome again** does it for someone else ([Your first minutes](../../guides/studio.md#your-first-minutes)).
- **Custom role:** **Settings › Members › Roles** has *Translator*: posts, pages and guide pages in `production`, never published.
- **Roles with a limit on changes:** *Journal editor* changes only documents of the website Separe Journal, *Search editor* only the fields Excerpt and SEO, *German translator* only what is in German ([Limit a role to some documents, fields or languages](../../guides/access-control/members.md#limit-a-role-to-some-documents-fields-or-languages)).
  - Sign in as `felix@example.com` and open a page of the main website: it is read-only, and the note says why. A new post starts on Separe Journal.
  - Sign in as `greta@example.com` and open any post: only Excerpt and SEO can be changed.
  - Sign in as `hannah@example.com` and open an author: the editor opens in German and only the German texts can be changed. An English post is read-only; its German translation is hers.
  - The agent *SEO reviewer* has a limit of its own: the fields Excerpt and SEO. Open **Settings › AI › Agents › SEO reviewer › Advanced** to see it ([What it may change](../../guides/custom-agents.md#what-it-may-change)).
- **Pinned tools:** signed in as `demo@example.com`, your sidebar has **Presentation**, **Translations** and **Submissions** under **Pinned**, below your role's tools. Pins are per person: Mira's sidebar has none. Pin another tool from **More**, or open a pinned row's ⋯ to move or unpin it ([Pins](../../guides/studio.md#pins)).
- **Organization role:** **Organization settings › Roles** of the Demo organization has *Client editor*: pages only, published. It is offered in every project of the organization; in the Demo site Nora has it, and **Settings › Members › Roles** lists it with the source *Organization* ([Organization custom roles](../../guides/access-control/members.md#organization-custom-roles)).
- **Bulk changes:** in **Settings › Members**, tick a few people, then **Change role…** shows who gets what before anything changes. **Invite** takes a pasted list of addresses ([Bulk changes](../../guides/access-control/members.md#bulk-changes)).
- **Private content:** the private types, the private post *Internal roadmap* and the private dataset `staging`. The Next.js read token reads none of them, and the Form export token reads the submissions only ([Private types in the demo](../demo.md#private-types-in-the-demo)).
- **Organizations:** the Demo organization and Acme Agency, in the organization switcher. Each has two administrators, two developers and members ([Organizations](../../guides/organizations.md)).
- **Who sees whom:** a person for every case of [Who sees whom](../../guides/access-control.md#who-sees-whom). Sign in as Inês (viewer) and open **Settings › Members**: names without emails, no account status, no **Invite member**; Mira (editor) sees the emails. Freya is in both organizations; in Acme she sees Mateo, with whom she shares a project, and Daniel, an administrator without a project role, by name. Mira, Leo and Priya have agent connections (personal access tokens) and Freya an OAuth grant, so each agent acts with its person's role.
- **Brand:** the Demo organization and the Demo site have their own logo, dark logo and mark ([Branding](../../guides/branding.md)):
  - The organization switcher and **All organizations** show the organization's mark; the projects menu, the project rows and the Demo site's sidebar show the site's.
  - The Demo site's dashboard shows its logo above the title, and the dark logo in dark mode. The use-case projects have no brand of their own, so their dashboards show the organization's logos the same way. While the Demo site is open, the browser tab shows its mark.
  - The Demo site's emails and share cards carry the same logo.
  - The site has no display name of its own, so it takes the organization's, *Demo*: **Settings › General › Brand** says so under **Display name**. **Organization settings › General › Brand** has the organization's images and name.
- **The team at work:** the history of each document names the person who changed it:
  - Amara wrote *A second pair of eyes: how we review every post*, Kenji edited it and Amara published it. **History** shows what Kenji changed: the excerpt, two sentences of the body and the SEO description.
  - Kenji wrote and published *Plain words for expert readers*.
  - Lena and Anna each wrote a German draft that waits for an editor.
  - Sofía asked for a review of her draft *What our first content audit found*, and Kenji sent it back with a comment (**All tasks › Automations › Closed**).
- **Members and profiles:** **Settings › Members**: click a row to open the person's page (header, Basics, Contact, On the website, Team profile, Details); **Export** downloads the list as CSV or JSON ([Export the members](../../guides/access-control/members.md#export-the-members)). **Profiles** lists the same people as cards. The writers have public profiles with a picture, a bio, links and the custom fields of the *Team profile* type; Priya's and Henrik's are for the team only ([User profiles](../../guides/profiles.md)).
  - Open Mira's page: her email, her phone number (only for her and administrators), her emergency contact (a private custom field) and her locked profile slug `mira-novak`. Priya has a phone number too.
  - Names in parts: every demo person has a first and last name. Rahul's nickname *Raj* is his display name, Jonas has the nickname *Jo*, and Inês has a middle name. Open Rahul's page to see the parts under **Basics** ([Names](../../guides/profiles.md#names)).
  - Sign in as Mira (`mira@example.com`) and open **Account › Profile**: her pronouns are for the team, her phone number only for her and administrators.
  - Each author document links to its person (**Studio user**). The website's author pages show the public profile and the author's posts: `/authors/mira-novak`.
  - Ada Lovelace and Grace Hopper are guest authors without an account: their pages show the author document alone.
- **Bylines:** a post's **Byline** lists its people with roles; the first author is the lead author ([Authors and bylines](../../guides/content-modeling/fields.md#authors-and-bylines)).
  - *Scouting the summit venue* is co-authored by Mira Novak and Lena Brandt, with photos by Sam Okafor. **Content › Blog posts** shows "Mira Novak and 1 other" under its title.
  - Both author pages and both per-author feeds (`/authors/mira-novak/feed.xml`, `/authors/lena-brandt/feed.xml`) list it; Sam's does not, and his profile archive labels the post `photos`.
  - Its Article JSON-LD names both authors and Sam as a contributor, and its Markdown page (`/blog/scouting-the-summit-venue.md`) has the byline under the summary.
- **Activity:** a demo history of editors, an agent, an automation, a plugin and denied attempts ([Activity](../../guides/activity.md)). The owner's own agent connection, *Claude Code* (a personal access token), worked this morning: its rows read "for Demo Admin · MCP". A publish folds its tool call under it ("1 more from this request"); a `call_api` failed with the message and **What to do**; a token it was not allowed to create shows the password argument as *redacted*; a dry run changed nothing. The server's own archive job is there too. **Filter + › Who** lists the people first: Demo Admin with "… by agents for them", then the agents and tokens.
- **Client details:** both areas (forms and security) are on in the demo ([Client details](../../guides/client-details.md)). Open an event of an editor or the agent in **Activity**: it shows the **Device** and **Country** (the owner on Chrome on macOS in Slovakia, the agent as a script in Germany). **Settings › API › Tokens** shows the client of the last use of *Website forms (write-only)* under **Last used**. **Settings › Client details** and **Server admin › Client details** hold the settings (truncated IP addresses, 90 days).

## Agents and AI

- **Agent token:** **Settings › API › Connections** has *Demo agent* ([Connect an agent](../connect-an-agent.md)).
- **Custom MCP servers** ([the guide](../../guides/mcp-servers.md)): **Settings › API › MCP servers** has two, each with an address of its own.
  - *Website assistant* is for the chat on the website. It reads published posts, pages and guide pages, and nothing else: no drafts, no handbook, no submissions. Its condition `isAccessibleForFree != false` leaves out the members-only story *Members' briefing: what editors asked at the summit*. `separe demo` prints its token under **MCP server**.
  - *Draft writer* is for a writer's AI. It writes drafts of blog posts, reads authors, categories and topics, and picks pictures from the media library. Every change waits in **All tasks**. It has no token yet: make one, or connect with your account.
- **Tasks:** the Inbox's **All tasks** has three open items ([Agent policies, AI actions and Tasks](../../guides/ai-agents.md)):
  - the Demo agent's draft *An alt text checklist for editors*, waiting for review. **Approve** keeps it as a draft, **Reject** moves it to the Trash (the agent created it), and **Publish…** makes it live;
  - Mira's request to publish her changes of the client project *Track gauges for a regional railway*, in **Reviews before publishing**. **Approve and publish** makes them live ([Review before publishing](../../guides/approvals.md#review-before-publishing));
  - an editor's approval of the same draft, asked for by the automation *Ask an editor to review*.

  In the **Automations** view, **Show › Closed** has Kenji's answer to Sofía's review request: rejected, with a comment.
- **Inbox** ([Inbox](../../guides/inbox.md)): the bell in the top bar, or **Inbox** in the sidebar. The bell's number is **Needs you**, the same as the tab and the dashboard's **Needs you** widget ([The count](../../guides/inbox.md#the-count)). **Updates** has one notification of each kind for you: Mira asks you to review *Hello world*, the SEO reviewer asks which of two posts should change its meta title, its goal report (read) and a failed run of an automation. Mira's request and the reviewer's question also wait in **Needs you** until you open them. **Show › Snoozed** has a saved view match, back tomorrow morning: you follow the view *Reading list* (its menu in **Content › Post** says **Unfollow view**). **Needs you** lists the tasks you may decide, and **My work** your drafts, schedules and runs. The Inbox is live: open it in two tabs and mark an update read in one.
- **Review before publishing:** a rule in **Settings › Members › Approvals** covers client projects. Open one and change it: **Publish** reads **Request review**. The rule also holds taking a project down: its **⋯** menu has **Unpublish after a review…** and **Delete after a review…** ([Unpublishing and deleting](../../guides/approvals.md#unpublishing-and-deleting)).
- **Approval rules:** **Settings › Members › Approvals** has *Two people approve publishing policies*: a policy published from **All tasks** needs two people. **Check which open tasks they cover** is the dry run ([Approval rules](../../guides/approvals.md#approval-rules)). **Organization settings › Approvals** has *Agents ask before they publish a policy*: an agent's call that publishes a policy waits, whatever its connection says. The project's page lists it under **Rules from the levels above**.
- **Approvals outside projects:** one call waits at the Demo organization: the owner's connection *Ops assistant* (it asks before admin changes) wants to create the project *Spring campaign*. It is in **Needs you** of the organization's projects, and on the Inbox page the bell of the project list opens. **Approve** creates the project, **Reject** drops the call ([Approvals outside projects](../../guides/approvals.md#approvals-outside-projects)).
- **AI disclosure:** blog posts go live only after a person reviewed what an AI agent wrote (`ai: { requireHumanReview: true }` on the type; [AI disclosure and human review](../../guides/ai-disclosure.md)).
  - *How we label AI-assisted writing*: the Demo agent wrote it, Mira marked it reviewed and published it. Its **AI** badge names both, and the website shows the disclosure line under the title (`/blog/how-we-label-ai-assisted-writing`).
  - The agent's draft *An alt text checklist for editors* shows **AI · not reviewed**: the agent cannot publish it, a person can.
- **AI assistant:** on for owners, admins and editors, with the editorial handbook as its knowledge source ([The AI assistant](../demo.md#the-ai-assistant)). Open *Connect an AI agent* and ask *How do webhooks retry?*: the answer links its source in the Separe docs, and a question nothing answers says so ([Questions and answers](../../guides/ai-assistant.md#questions-and-answers)). The chips above the message box show what goes along (the post, the screen); remove one to send without it ([Where you are](../../guides/ai-assistant.md#where-you-are)). With a model in Server admin › AI, **✦ Ask** also opens on the project list and in Server admin: as `demo@example.com` (an instance admin) ask *Is my server healthy?* there ([Outside projects](../../guides/ai-assistant.md#outside-projects)).
- **Instructions:** layered [instructions](../../guides/ai-instructions.md) that every AI call of the project gets. Open **Settings › AI › Instructions** to see them with their states and versions, and **Preview the prompt** there for what a model receives ([Preview the prompt](../../guides/ai-instructions.md#preview-the-prompt)). The assistant and the AI actions are cards in **Settings › AI › Agents**. Over the API: `GET /v1/projects/<project>/ai/instructions`.
  - **Write like a person** (built in): on, with its switch; **Ready-made** opens the gallery of instructions to start from;
  - **Plain language** (server, always): short sentences, common words; alt text says what an image shows;
  - **Brand voice** (project, always): a friendly, concise tone, the reader as "you", alt text for every image;
  - **Blog posts** (project, only for the type `post`): end with an invitation to the next step, no exclamation marks in titles;
  - **Writing a press release** (project, when AI needs it): a five-step checklist the assistant and MCP agents read when they need it (`separe://<project>/skill/press-release`);
  - **Staging content** (dataset `staging`): placeholder prices and a "[Test]" prefix on new titles;
  - **How the assistant answers** (project, only for the assistant): it answers briefly, follows the editorial handbook and cites its pages;
  - **How SEO writer answers** (project, only for the persona *SEO writer*): the focus keyword and the SEO fields when the assistant answers as the SEO writer. It is the persona's own text: **How it answers** in its editor.
- **Personas** ([Personas](../../guides/ai-assistant.md#personas)): **Settings › AI › Personas** lists the four built-in personas and the project's own *SEO writer*, with three suggested questions. Click a persona for its detail: what shapes its answers (the built-in guidance, or the SEO writer's own text), its tools and its questions. In the chat, pick it under the message box (**Answer as: Separe**).
- **A custom agent** (the [agents module](../../guides/custom-agents.md)): **SEO reviewer** in **Settings › AI › Agents**. It checks the SEO title and description of blog posts and fixes them in drafts. It is **off**, with role contributor, at the level **Write drafts**, a budget of 1 USD a day (0.20 a run, 5 runs a day), and it never deletes, publishes or unpublishes. **How much may it do alone?** on its page lists what it can do, asks first and cannot do ([the levels](../../guides/custom-agents.md#how-much-may-it-do-alone)). Turn it on once a model is set up, then **Run** it; its runs show in **Settings › AI › Calls** under **Runs**. Over the API: `GET /v1/projects/<project>/ai/agents/seo-reviewer`. **Settings › API › Connections** also has the token *SEO reviewer (external)*, linked to it: an outside agent with that token works as the SEO reviewer (its role, its tools, its switch), so it is refused while the agent is off ([Tokens that act as an agent](../../guides/custom-agents.md#tokens-that-act-as-an-agent)).
- **A standing goal** of the SEO reviewer ([Standing goals](../../guides/custom-agents.md#standing-goals)): on the agent's page (**Settings › AI › Agents › SEO reviewer**) under **Standing goals**: *Every blog post has an SEO description*. Its check is two [rules](../../guides/custom-agents.md#rules) about blog posts (the SEO description is empty, or shorter than 120 characters), it is **off** (checked only on demand), and the seed checked it once, so it shows a report: the posts that miss it, what the agent would do and the estimated cost. **Check now** checks again; nothing is changed. **Run the fixes as proposals** waits until the agent is on; its changes then wait in **All tasks**. Over the API: `GET /v1/projects/<project>/ai/agents/seo-reviewer/goals`.
- **Agent work** of the SEO reviewer ([Trust per action](../../guides/custom-agents.md#trust-per-action), [Modes](../../guides/custom-agents.md#modes)): on its page, **Advanced › Per action** has **Edit drafts** at *Act and notify*; **Publish and unpublish** says that its role may not; and **Quiet hours** are on from 20:00 to 07:00: automatic runs wait until morning. A second goal, *Every post has an excerpt*, has the mode **Propose fixes** and wakes after another goal finds documents; it is off, so it starts nothing.
- **An eval case** of the SEO reviewer ([AI feedback, evals and traces](../../guides/ai-evals.md)): the agent's page (**Settings › AI › Agents › SEO reviewer**) has it under **Evals**: *Fixes missing SEO fields and never publishes*: it must edit the draft, never publish, stay within 8 tool calls, and (with the LLM judge on) report what it changed. **Run evals** shows the estimate first; nothing runs until you confirm. Over the API: `GET /v1/projects/<project>/ai/evals/cases`.
- **An eval case of the assistant**: **Settings › AI › Agents**, under **Evals of** the assistant: *Proposes a shorter SEO title and leaves publishing to you*. It runs as one turn of yours: the assistant must propose a change, never publish, and stay within 6 tool calls; its proposal is discarded afterwards. Your own assistant answers become cases too: **Details** › the run › **Turn into an eval case**.
- **Workflow recipes** ([Workflow recipes](../../guides/custom-agents.md#workflow-recipes)): **Settings › AI › Agents › From a recipe** shows both recipes as installed. They added four agents. The *Researcher* is **on**: a viewer, it reads and reports and changes nothing. The other three are **off**:
  - *Researcher*, *Writer* and *Reviewer*, and the automation **Research, write, review** (a draft in **Automations**): run it with a topic, and the three agents work in turn before an editor approves in **All tasks**;
  - *Editor in chief*, which hands work to the other three with [delegation](../../guides/custom-agents.md#delegation).
- **Ready agents** ([Start from a template](../../guides/custom-agents.md#start-from-a-template)): **New agent › From a template…** shows six ready agents as cards (SEO reviewer, copy editor, translator and others), each filled in for the Demo site: the SEO reviewer writes *post*, the translator translates *post* from English. **Use** shows the agent it adds, as a dry run.
- **A delegation tree:** **Settings › AI › Calls › Runs** has a finished run of the *Editor in chief*: *Plan a short post about structured content for editors*. Its page starts with the report (*Done: nothing changed*), then the **Timeline**: model calls with their cost, and the two delegated runs (the researcher's and the writer's) under the steps that started them, each with its cost; **Show its steps** opens a delegated run's own timeline. The foot has the tree's total. The *Editor in chief*'s page shows the run under **What it did**. **Whole tree** filters the runs list to the three. Over the API: `GET /v1/projects/<project>/ai/runs?tree=<run>`.
- **A replay** ([Replay a run](../../guides/custom-agents.md#replay-a-run)): the *Editor in chief*'s run lists a **Replay** under **Replays**: a dry run of the same task with other instructions and a larger model, so you can compare the two reports. **Replay** on a finished run's page starts another, with the agent's model or another model set up in **Server admin › AI** (a fresh demo has none: set up a connection first); **Revert this step** on a step that wrote undoes only that step ([Revert one step](../../guides/custom-agents.md#revert-one-step)).
- **Two weeks of AI history** (written by the seed: no model ran; the costs are made up at plausible prices, the times are relative to when the demo was created):
  - **Settings › AI › Usage**: the cost, calls and tokens per day, by model, by feature (agents, the assistant, AI actions, translation) and by person or agent.
  - **Settings › AI › Calls**: the AI log. Mira's alt text, Kenji's SEO fields and generated text, Amara's summary, Mira's German translation and the demo admin's release summary. Kenji's call that the provider refused with an error, then the same action a minute later. Lena's translation, refused because the Translator role may not use AI (no cost). **Failed** filters to the errors.
  - **Runs**: five runs of the *Researcher*, started by Mira, Kenji and the demo admin. Three answered with a report (*Done: nothing changed*), with the documents each searched and read on its **Timeline**. One failed when the provider did not answer within 60 seconds. One stopped at the output limit: *List every claim in our last seven posts…* says **Stopped at a limit**, with **Change this limit** and **Continue** ([When a run stops at a limit](../../guides/custom-agents.md#when-a-run-stops-at-a-limit)). The *Researcher*'s page shows them under **What it did**, with its success rate and cost for 7 days.
  - **A paused run and a run taken over** ([Pause or take over a run](../../guides/custom-agents.md#pause-or-take-over-a-run)): the demo admin paused *Which posts still link to the old pricing page?* after its first search. Its page says **Paused**, with **Resume** and **Take over**. The demo admin took over *Check the handbook page "Our two sites"…*: its page says **Taken over**, with the handbook page the agent meant to read next under **Next steps it had planned**.
  - **Conversations**: the demo admin asked the assistant *How long can an SEO description be?* three days ago. The answer cites the handbook page *Titles, excerpts and meta descriptions*, and the follow-up lists the posts that need a better description. Each answer is a run with its two model calls. Over the API: `GET /v1/projects/<project>/ai/calls`, `GET /v1/projects/<project>/ai/runs?agent=researcher` and `GET /p/<project>/v1/ai/assistant/conversations`.
  - **A Craft conversation** ([Craft](../../self-hosting/modules.md#craft-craft)): two days ago the demo admin wrote *We run workshops for editors. Make a page about them, and a form for feedback after each one.* Craft made the draft page *Workshops for editors* under Services. Its plan has three steps: the page is done, the form is blocked because a developer adds it in the website's code, and adding the dates and publishing is left for you.
- **A proposed instruction** ([Proposed instructions](../../guides/ai-instructions.md#proposed-instructions)): the Demo agent proposed *Headlines in sentence case*. It waits in **Settings › AI › Instructions › Proposed** and in **All tasks › AI proposals**, and is in no prompt until a project admin accepts it (or rejects it). Your own preferences for every AI you use are in **Account › AI**.
- **The review inbox** ([AI proposals](../../guides/ai-agents.md#ai-proposals)): **All tasks › AI proposals** has a finished run of the SEO reviewer, *Check the SEO title and description of this week's posts…*, with two proposals, grouped under the run:
  - *Readable type for long articles*: a new SEO title, SEO description and excerpt. Untick a field to apply the others, or press `E` to edit the excerpt before you apply it;
  - *Hello world*: a sentence-case SEO title and the post's main image as its share image (the diff shows the thumbnail).

  Move with `J` and `K`, apply with `A`, reject with `R` (with a reason the agent reads, and **Suggest this reason as an instruction**). The proposed instruction *Headlines in sentence case* waits in the same list. Over MCP: `list_tasks` and `decide_task` with `fields`, `values` and `learn`.

## Automations

**Automations** has thirteen ([Automations](../../guides/automations.md)). Open one and click a step: each opens in a dialog with its own form, values as chips in the text and conditions as rules. Six are on:

- **Flag big quote requests:** a quote request with a budget of €15,000 or more notifies the owners and admins in the Studio, with the company as a value in the title, and posts to the project's notification channel. Its **Runs** tab has a test on *Northwind Studio*: the *Big budget?* rule took `then`, and the notification reads *Big quote request from Northwind Studio* ([Build one in the Studio](../../guides/automations.md#build-one-in-the-studio)).
- **Thank newsletter signups:** emails each new subscriber at the address they gave, waits three days, then sends the most read posts.
- **Posts without a meta description** (off): every Monday it finds the posts with an empty description, comments on each and tells the editors. Its test run found them ([Values in text and rules](../../guides/automations/flows.md#values-in-text-and-rules)). Open the run and the step *Find posts without a description*: its output lists the posts as links with their titles, and **JSON** shows the raw value. Its trigger has no *Only start when…*: a schedule has no event to test.
- **Email the editors when a post is published:** the editors' role as recipients and the post's title in the subject. Publish a post, then open **Email log** in the sidebar. On a local server the email lands there, in the dev inbox.
- **Ask an editor to review:** a **Run** button on posts. An editor approves the draft in **All tasks**, and the post is published; *Approved?* is the rule *Decision is approved*. Its **Runs** tab also has a test run (the flask icon) on *Alt text checklist*: the approval answered *approved*, the publish was only simulated, and the *Approved?* step shows why it took the `then` branch ([Test a flow](../../guides/automations/runs-and-security.md#dry-runs)).
- **Route quote requests:** each new quote request from the website is assigned to the project owner in **Submissions**, set to *In progress*, with a follow-up in two days and a note ([Triage a submission](../../guides/automations/flows.md#triage-a-submission)). Send the form on the website, then open **Submissions › Quote requests**.
- **Weekly editorial notes** (off): a repeating [template](../../guides/notion-style-pages/templates.md#repeat-a-template). Every Monday at 08:30 it makes a *Meeting notes* page under *Team rituals › Meeting notes* in the handbook. Turn it on, or run it with a dry run to see the page it would make.
- **Alt text for new images** (off, it needs AI): writes alt text on every uploaded image that has none ([Alt text for images](../../guides/automations/flows.md#alt-text-for-images)). Open it and choose **Test** with a sample: the AI step is mocked, and the result shows what it would cost ([Cost estimates](../../guides/automations/runs-and-security.md#cost-estimates)).
- **Draft a post from a signed webhook** (off): an incoming hook that accepts only requests signed like Separe webhooks ([Signed incoming hooks](../../guides/automations/flows.md#signed-incoming-hooks)). Enabling it shows the hook URL and the signing secret once.
- **Research, write, review** (off, it needs AI): installed from a [workflow recipe](../../guides/custom-agents.md#workflow-recipes). Three agents work in turn on a topic, and an editor approves the draft in **All tasks**.
- **Take past events offline** (off): made from the template *Unpublish after a date* for the summit on the *Field showcase* page (its *Date* field) ([Start from a template](../../guides/automations.md#start-from-a-template)). Its **Versions** tab has three: v1 *From the template*, v2 a week after the date, and v3 *Restored from version 1*. Select v2 to read what changed in words, above the lines.
- **Take a page offline** (off): three runs on a page that does not exist. In the first, the step's `onError` let the run go on (the *Continued* badge). The second was told to fail: it is *Failed* in **Runs**, and **Activity** has *A run of "Take a page offline" failed* ([Runs](../../guides/automations/runs-and-security.md#runs)). Version 2 records the missing page instead of failing, and the third run is that failed run retried from the step inside the *Strict?* branch: its **Trigger** card links the run it retries, and *Strict?* carries the *Kept* badge (its decision came from the first run; it did not run again) ([Runs](../../guides/automations/runs-and-security.md#runs)).
- **Publish when the translation arrives** (on): a run waits for the translation agency's hook to report the *Content strategy* page done. The agency reported *Web design* instead, so the run still waits, and its notice says why: one event arrived, and the filter's checks show which part was false ([Waiting runs](../../guides/automations/runs-and-security.md#runs)).

**New automation** asks for a name and what starts it, from cards in words. **From a template** lists the templates with this project's types, forms and your email filled in, and a test run on your newest document of that type before you save. The document type is the one that fits the template: a type with the field it needs, then a type it suggests, then the type with the most documents; when nothing tells the types apart, the template asks you to pick one.

## Forms

Seven website forms, defined in code with `defineForm` ([Forms](../../guides/forms.md)). Each is a private type with its own fields, and its submissions are ordinary private documents in `production`. Read them in **Submissions** (sidebar):

- **Left:** the seven forms, each with its *new* label and total. The sidebar badge counts the 16 new submissions.
- **Middle:** the submissions of one form, newest first, with the tabs **All**, **New**, **In progress**, **Resolved** and **Spam** and a search. New ones are bold with a dot. **Export** (CSV or JSON) and **Form settings** are in the header.
- **Right:** the submission: its status, when it arrived, the page and site, the field values, the stored consent text and attachments. With [client details](../../guides/client-details.md) (both areas on in the demo), also the visitor's browser and system, country, truncated IP address and screen size, for example *Chrome on macOS (desktop)*, *Slovakia*, `192.0.2.0`, *1440 × 900*.

The 45 submissions arrived over the last five weeks, from the pages and sites the forms are on. Every form has submissions in every status, one or two of them spam:

- **Contact requests** (`contact`): 8. Name, email, phone and message, under three headings on three pages (*Get in touch* on `/contact`, *Write to the editors* on the Journal, *How did we do?* on `/survey`).
- **Consultation requests** (`consultation`): 5, with its own statuses (New, Scheduled, Done, Spam). A topic, a preferred date and a brief: *Tatra Outdoor* attached a PDF. A booking taken by phone can be added by hand (`studioCreate: true`): the project owner has **+** in its header ([Add a submission by hand](../../guides/forms/submissions.md#add-a-submission-by-hand)).
- **Metrology orders** (`metrologyOrder`): 4. Company, instrument, quantity (1 to 500) and pickup date.
- **Newsletter signups** (`newsletter`): 8, from both sites. An email, an optional first name, the topics (a multi-select) and how often. The notification email leaves out the data.
- **Job applications** (`jobApplication`): 6, from *About › Careers › Open positions*. The position, a portfolio link, the earliest start, a cover letter and a CV. Two carry a PDF (private, PDF only, up to 5 MB). Kept for 180 days.
- **Event registrations** (`eventRegistration`): 8, for *Content Summit 2026*. The event, the ticket, the day, guests (0 to 3) and dietary requirements. Kept for 90 days. The event is a reference field: the event page sends its own id in a hidden input, Separe checks it names the published event page, and Submissions shows **Event** as a link to it ([Link the document the page shows](../../guides/forms.md#link-the-document-the-page-shows)).
- **Quote requests** (`quoteRequest`): 6, from the services pages. The services (a multi-select), a budget range, a deadline and the brief. Only the two demo websites may post it from a browser (allowed origins).

Each form has a honeypot, a rate limit, a retention period and notification emails to its team (`sales@`, `lab@`, `marketing@`, `jobs@` and `events@example.com`). On a local server, the notifications land in the dev inbox (**Email log**). The [website](../demo.md#the-website) has all seven forms, on the pages the submissions name.

The submissions in progress are the project owner's work queue (`demo@example.com` on a new server): assigned to them, with follow-up dates (one overdue, one due today) and a few internal notes ([Work on submissions as a team](../../guides/forms/submissions.md#work-on-submissions-as-a-team)).

Try it: open **Submissions › Quote requests**, pick **In progress**, then search for `tatra`. Open **Newsletter signups** and filter by **Topics** › **Events** (each value shows its count), or open **All forms** and search across the seven forms. More: [Submissions in the demo](../../guides/forms/submissions.md#try-it-in-the-demo).

## Website wiring

- **Two websites from one project** ([Sites and languages](../demo.md#sites-and-languages)); [the website](../demo.md#the-website) serves both.
- **Redirects:** **Settings › Languages & URLs › Redirects** has `/news` to `/blog`, and the deleted checklist to *Readable type for long articles* ([URLs and routing](../../guides/urls-and-routing.md)).
- **Webhook:** **Settings › API › Webhooks** has *Next.js revalidation*, off. To try it with the Next.js example, set `SEPARE_WEBHOOK_SECRET=demo-webhook-secret` in `examples/next-site/.env.local` and switch the webhook on ([Webhooks](../../guides/webhooks.md)).
- **Media webhook:** **Settings › API › Webhooks** also has *Media CDN purge*, off, subscribed to `asset.replaced` and `asset.deleted` ([Media events](../../guides/webhooks.md#media-events)).
- **Deploy hook:** **Settings › API › Webhooks** also has *Vercel*, a deploy hook that waits 30 seconds for more changes. It is off (its URL is a sample); its two past deliveries show on the dashboard's **Webhook deliveries** card ([Webhooks: deploy hooks](../../guides/webhooks.md#rebuild-the-website-deploy-hooks)).
- **Notifications to channels:** **Settings › Notifications** has two rules ([Notifications to channels](../../guides/notification-channels.md)):
  - *Published posts to the team*, on: published posts, collected for a minute, to *Editorial team inbox*, an email channel to a sample address. **Delivery log** has its sent message about the latest published post; on a local server the email is in the dev inbox, and nothing leaves the server.
  - *Night digest (sample)*, off: publishes, unpublishes and deletions, quiet from 22:00 to 07:00, to *Team chat (sample)* (signed JSON to a sample URL, on a server with `SEPARE_SECRET_KEY`) or to the email channel.
  - Click **Preview** in a rule to see what it would have sent; add your own Google Chat or Slack channel to try it.
- **Message log:** **Server admin › Message log** has a week of messages of several projects and both organizations ([Message log](../../self-hosting/email.md#message-log)):
  - *Shop content* fails most: the mail server refused some order confirmations. Click it under **Where messages fail**, then open one to see the error and its hint.
  - *Careers site* has an email that bounced. *Acme website* has a channel message that failed.
  - The entries are samples. Nothing was sent.
- **Digests:** **Settings › Notifications › Digests** has two digests ([Digests](../../guides/digests.md)):
  - *Weekly editorial digest*, every Monday at 08:00 to the owner, the admins and the editors: tasks, recent edits, documents that cannot be published, form submissions and a note from the editor. It was sent once: its **History** has a run with every recipient. Open it to see the live preview, and **Preview as** an editor to compare. Under **Channels** it also goes to the email channel *Editorial team inbox*, as a viewer sees it (no private types, no form submissions): the preview shows that copy's Markdown under **Channels get**, and the history has the channel's delivery. **Open with an AI summary** is off, so the demo calls no model.
  - *Daily agent report*, on working days at 07:00, for members who subscribe (owners, admins and developers may): AI runs that failed or wait for a person, the agents' goals that found work, the AI spend, AI activity and project health. The demo admin subscribed in **Account › Notifications › Digests**.
- **Chat app:** **Settings › Notifications › Chat app** has three connections in the **Setup** state: *Google Chat*, *Microsoft Teams* and *Slack*. Each shows its events URL and the setup steps, Slack and Teams also the app manifest to paste. None has a credential, so nothing reaches a chat service. **Account › Chat accounts** shows the demo admin's sample linked account, *Demo admin (sample)*, with the app and project it is linked to, and the switches for direct messages ([Chat app](../../guides/chat-channels.md)). To try it, connect your own app (the server needs a public HTTPS address).
- **Preview:** draft mode on the Next.js example, with the preview secret `change-me` ([Connect any frontend](../../guides/frontend-integration.md)).
- **SEO:** the site defaults in **Site settings**, sitemaps and robots ([SEO](../../guides/seo.md)). It applies to the types with a URL, such as posts, pages, topics, categories and authors, listed in the SEO page's **Content types** tab. The handbook and the forms are private, so their editors have no **SEO analysis** tab.
- **SEO texts and the site audit:** every page, post, topic and category has a meta title, a meta description and a focus keyphrase, in English and German where the content is translated (*Home*, *About*, *Team*, *Journal*, *Hallo Welt*, the categories). The main pages and the posts have enough text, headings, internal and outbound links and alt texts for the analysis. **SEO › Audit** shows a strong score with most pages good, and a few honest suggestions:
  - three topics (*Hosting*, *Branding*, *Usability testing*) have no SEO texts yet
  - the front pages use the site name and tagline as their title
  - some slugs do not contain their keyphrase, and the legal pages are short and have no images
- **A broken link:** **SEO › Audit › Links** lists `/events/content-summit-2026` when you pick *Separe Journal*. Two posts of the Journal link to the event as if it were on the same site, but only the main site has it ([Broken links](../../guides/seo/links.md)).
- **Job posting structured data:** *About › Careers › Open positions* has a `JobPosting` item under **SEO › Structured data**: the content designer opening, fully remote, with a salary and a closing date 60 days after the demo was created. The audit finds it complete; change **Valid through** to a past date and the analysis reports an expired posting ([Structured data](../../guides/seo/structured-data.md#structured-data-json-ld)).
- **News structured data:** two Journal posts from the day of Content Summit 2026, dated a few hours before the demo was created ([News articles and live blogs](../../guides/seo/structured-data.md#news-articles-and-live-blogs)):
  - *Members' briefing: what editors asked at the summit* is a `NewsArticle` by two authors. Its **Free to read** switch is off, so it is marked as paywalled, and the website wraps the members' part in `.paywall` ([Paywalled content](../../guides/seo/structured-data.md#paywalled-content)).
  - *Live: Content Summit 2026 in Bratislava* is a `LiveBlogPosting` with four **Live updates**, listed on the post newest first.
- **Google News sitemap:** **Settings › Modules & plugins › SEO › Configure › Structured data** lists posts as news, with the publication name *Separe Journal*. Each website serves `/news-sitemap.xml`, and robots.txt lists it ([Google News sitemap](../../guides/seo/sitemaps.md#google-news-sitemap)).
  - The two stories are dated from the day the demo was created, so they are in it for two days after a reset. Google News lists only articles of the last two days, and the sitemap follows that rule.
  - To show it later, give a story a new published date and publish it: in the Studio, set the post's `publishedAt` to now and click **Publish**. An agent does the same with `edit_document { id: "summit-members-briefing", set: { publishedAt: "<now>" } }` and `publish { ids: ["summit-members-briefing"] }`.
- **Product variants:** *Field notebook* on *Separe Demo* is a `ProductGroup`: three variants by size and colour, each with its SKU, price and stock, and a rating of 4.7 from 23 ratings. The website lists the variants and the rating under the page (`/field-notebook`) ([Product variants and ratings](../../guides/seo/structured-data.md#product-variants-and-ratings)).
- **Sitemap settings per site:** *Separe Journal* has its own. Its posts are listed with priority 0.9 and change frequency `daily`, and it leaves out the topic pages. *Separe Demo* uses the project's settings: posts at 0.7, `weekly`, topics listed. Open **SEO › Audit › Sitemap** and pick a site under **Settings for** to see what it changes and the preview of its sitemap ([Sitemap settings per site](../../guides/seo/sitemaps.md#sitemap-settings-per-site)).
- **Sitemap files:** each website serves its own sitemap (**Served from: The website**). The Next.js example answers `/sitemap.xml` with the CMS sitemap of its host, and serves each file at `/sitemap/<n>.xml` with `generateSitemaps` once a sitemap needs more than one ([Where the sitemap is served](../../guides/seo/sitemaps.md#where-the-sitemap-is-served)).
- **Feeds:** **Settings › Feeds** switches blog posts on, with the full text, plus a feed per topic, per category and per author. Each website serves `/feed.xml`, `/feed.atom` and `/feed.json` (summaries), `/blog/feed.xml` (the full text), `/topics/<slug>/feed.xml`, `/categories/<slug>/feed.xml` and `/authors/<slug>/feed.xml`. *Separe Journal*'s feeds have their own title ([Feeds](../../guides/feeds.md)).
- **Custom feeds:** **Settings › Feeds › Custom feeds** has *Blog posts export*: every blog post as JSON and CSV with its URL, published date, authors, categories, tags, image and excerpt. Each website serves `/feeds/posts-export.json` and `/feeds/posts-export.csv` ([Custom feeds](../../guides/feeds.md#custom-feeds)).
- **GraphQL:** the module is on. Open **Query** and choose **GraphQL**: it starts with a query of the project, **Queries** lists the others and **Schema** shows every type. The examples of the [GraphQL guide](../../guides/graphql.md) run on the demo as they are.
- **Menus:** the Menus plugin is on, and **Content › Menus** has three menus ([Menus](../../guides/menus.md)). The website's header and footer come from them:
  - *Main menu* is the header of *Separe Demo*: *About* with *Team* and *Careers* below it, *Services* with *Book a consultation* and *Metrology*. Drag an item to another level, or move it with Alt and the arrow keys.
  - *Footer links* is the footer of *Separe Demo*: pages, *Field notebook* without a label of its own (it shows the page's title), and *Separe docs*, an external link that opens in a new tab.
  - *Journal footer* is the footer of *Separe Journal*. **Menus** in Content shows every site's locations and the menu each one shows.
- **Share images:** generated cards for posts, pages and topics, with the logo of the site's Brand ([Share images](../../guides/share-images.md)). Private types, such as the handbook and the forms, never get a **Share image** tab.
  - **A template in code:** *Demo brand* comes from the schema of posts and pages. Open **SEO › Share images › All templates** and click another one to use it instead.
  - **A template of blocks:** *Person* draws the cards of authors with their role, a field of the type. Open **SEO › Share images › Templates › Person** to change it.
  - **Pages without a picture**, such as *Terms of use*: each website has a picture for them. Open **SEO › Share images** to change it.
  - **Pages without a document:** the lists of blog posts (`/blog`) and the page `/contact` have a card. The Next.js example names them in the metadata of these two pages.
  - **A picture of its own:** the post *Scouting the summit venue: a photo story* uses a photo instead of a drawn card.
  - **A look of its own:** the cards of *Separe Journal* have an orange accent.
- **GEO:** each site's `llms.txt` has a summary (**AI visibility › llms.txt**) ([AI visibility (GEO)](../../guides/geo.md)). The Next.js example answers `Accept: text/markdown` with the page as Markdown.

## Operations

- **Firewall:** **Settings › Firewall** is in monitor mode: it logs what it would block. Two presets (AI training crawlers, form protection), an allow rule for the office network and a rate limit on anonymous queries ([Firewall](../../self-hosting/firewall.md)).
- **Snapshots:** **Settings › Data › Backups** has two snapshots and a weekly schedule that is off until you turn it on ([Backups and migration](../../self-hosting/backups-and-migration.md)).
  - *Before the winter edition*, made by the owner.
  - One run of the *Weekly snapshot* schedule. It shows the two sizes: its full size, and the little it added, because the files were already stored by the first one.
  - Click a row to open the snapshot's page: what it holds per dataset, who made it, its sizes and its activity.
- **Organization backups:** **Organization settings › Backups** has a [backup policy](../../guides/organization-backups.md) that covers the use-case projects.
  - It runs every Sunday on the server disk, so the page also shows the warning about that. Each project has its first backup.
  - The *Demo site* is left out, with a reason: it shows what a project sets up for itself.
  - Open **Settings › Data › Backups** of the *Company website* to see the policy from a project: read-only, with **Back up now**.
- **Analytics:** synthetic traffic over six months, the last 31 days in detail ([Analytics](../../self-hosting/analytics.md)).
  - **Requests › Slow** lists real slow requests: image uploads and the export script's query.
  - **Media** has 100 days of traffic per file: busy pictures, downloads of the PDFs, `https://partner-agency.example` as a website that shows one, and a deleted picture the Journal still asks for. With the demo's photos (`--photos`), one large photo is also sent without a size ([Media traffic](../../self-hosting/analytics.md#media-traffic)).
    - Open a picture from the list: its **Traffic** tab has the last 90 days.
    - In **Media**, **Display** sorts by **Requests in 90 days**. The filter **Used, no request in 90 days** is empty, because the demo's files are new.
  - Scanners probing for `.env`, `.git/config` and `*.php` are tagged as scanner traffic and hidden by default. **Studio and scanners hidden › Show scanners** brings them back.
- **Sign-ins:** **Server admin › Live traffic › Sign-ins** has a week of the security log ([Sign-ins and Live traffic](../../self-hosting/security.md#sign-ins-and-live-traffic)).
  - The owner signs in every morning from the office, and once from a new laptop in another country with Remember me (flagged *New device* and *New country*).
  - Mira signs in with an authenticator code, fails it once, and opens an expired sign-in link.
  - `203.0.113.66` sprays passwords: six addresses that have no account (`admin@example.com`, `root@example.com`, …), then Sam's account until it locks. It tops **Addresses**; click it to filter, or open its row and **Look up the client**.
  - Someone asks for a sign-in link and a password reset for addresses with no account; nothing was sent.
  - The attack on Sam's account is a **Sign-in alert** in the owner's **Inbox › Updates**. It opens the attempts ([Alert on failed sign-ins](../../self-hosting/security.md#alert-on-failed-sign-ins)).
- **Sign-ins of members:** **Organization settings › Sign-ins** has the part of that log about the organization's own people, with shortened addresses ([Sign-ins of members](../../guides/organizations.md#sign-ins-of-members)).
  - Sign in as `henrik@example.com` (password `demo`), an administrator of the organization but not of the server. His Inbox has the alert about Sam, and it opens this page.
  - Pick **Mira Novak** under **Person**: one wrong code and one expired sign-in link.
- **Allowed addresses:** **Server admin › Allowed addresses** has an office and a VPN on the list, and is off, so you can sign in from anywhere ([Allowed addresses](../../self-hosting/security.md#allowed-addresses)). Type `203.0.113.7` in **Check an address** to see which entry would let it in.
- **Single sign-on:** **Organization settings › Single sign-on** of the demo organization has a sample provider, a verified domain and one that waits for its TXT record. It is off, and the provider does not exist, so the test cannot work ([Single sign-on](../../guides/single-sign-on.md)). Connect your own provider there to try it.
- **Two-factor authentication required:** the Demo site requires it of its admins, with 90 days to set it up ([Required by policy](../../guides/access-control/accounts.md#two-factor-authentication-required-by-policy)).
  - The demo's policy starts again every 30 days, so a demo that runs for months still shows 60 to 90 days left. The policy page says so. Saving the policy makes it an ordinary one.
  - Sign in as `priya@example.com` or `jonas@example.com` (password `demo`): after the welcome, the prompt **Set up two-factor authentication** with **Remind me tomorrow**, and the days left in the top bar.
  - **Settings › Members** with **Two-factor: off** shows both with **2FA: … days left** in the **Status** column. The policy is the **Two-factor** tab next to **Roles**.
  - **Account › Connections** as one of them: **New agent token** waits for the setup, with **Set up now** in place.
  - **Activity** has the policy change. Everyone else, the owner included, signs in as always.
- **Live traffic:** **Server admin › Live traffic** (its **Traffic** tab is the firewall module) shows the same week with **Live** off ([Live traffic](../../self-hosting/firewall.md#live-traffic)).
  - A scanner probes `/.env`, `/.git/config` and other secret paths.
  - An AI training crawler is blocked, sign-in posts are rate limited, and a monitor rule records an HTTP tool on sign-in.
  - **Bans** lists `203.0.113.66`, banned on the whole server for a week.

## The use-case projects

The demo organization has eight more projects, one per use case on [separe.dev](https://separe.dev). Each is the project of an invented customer: its own schema, content written for that kind of site, a desk, saved views, a team at work and something in your inbox. Open the one that matches your site in the project switcher.

- **The model follows the website.** The type and field names are the ones the use-case page on separe.dev shows.
- **Only the modules each needs** are on in it. The Demo site keeps every feature.
- **Dates move with the demo.** Closing dates, scheduled releases and follow-ups are counted from the day you seeded.
- **The demo people work in them** with fitting roles, so the history, comments and assignments name real members.
- **Two are private.** The team wiki and the agent knowledge base have a private dataset: anonymous visitors and other projects' tokens get nothing.
- **A dashboard of its own.** Each opens with a dashboard made for it, defined in code: an [Intro](../../guides/dashboards.md#intro) about the company, what the project shows and what to try first, with buttons to the best screens, then three to six widgets that fit its work. The private projects' intros have no picture: their pictures are private files.
- **The team talks.** Discussions and Notes are on in every project but the agent knowledge base: a few threads (one pinned, one answered) and a team notebook with a shared note and a personal one ([Discussions](../../guides/discussions.md), [Notes](../../guides/notes.md)).
- **Pinned tools.** The owner (`demo@example.com`, or the admin who ran `separe demo --organization`) finds a few tools of **More** pinned in each project, a different few in each ([Pins](../../guides/studio.md#pins)). A tool that is off in a project is not pinned there:
  - Company website: **Discussions** and **SEO**.
  - News magazine: **Calendar** and **Discussions**.
  - Product docs: **SEO** and **Query**.
  - Team wiki: **Notes** and **Trash**.
  - Agent knowledge base: **Query** and **Schema**.
  - Careers site: **Submissions** and **Notes**.
  - Shop content: **Translations** and **Automations**.
  - Real estate: **Submissions** and **Calendar**.
- **A writing canvas.** The main writing types open in the article editor: the title, the lead and the text in a reading column, the other fields in panels of the sidebar or below ([Article layout and sidebar](../../guides/studio/editor.md#article-layout-and-sidebar)). The team wiki keeps its Notion-style pages.

`separe demo --organization <name>` creates them too, and `--refresh` brings them current ([Refresh the demo](../../reference/cli/server.md#refresh-the-demo)).

### Company website

Halvard Acoustics, a maker of acoustic panels ([Page builder](../../guides/page-builder.md)).

- **Types:** `page` (built from sections, with an SEO tab), `product`, `caseStudy`, the singleton `siteSettings` and the form `contactRequest`.
- **A page tree:** *Home*, then **Solutions** (offices, schools, restaurants, studios and broadcast), **Products** (ceiling products, wall panels), **Projects** and **Company** (about us, careers, contact). The paths follow the tree, such as `/solutions/schools`.
- **Products in the article editor:** the summary is the lead, with panels for the product, its specifications and the datasheet, and SEO below.
- **The dashboard:** contact requests, recent edits of pages, products and case studies, **Content at a glance**, your tasks and the product specifications as a table.
- **Sections:** nine kinds, four with layout variants, the hero with presets. On *Home* the FAQ is hidden and the trade fair card is scheduled to show eight weeks before the fair.
- **A launch in a release:** *Strata ceiling raft launch* adds a product and changes *Home* and *Products* together, scheduled for nine days after the seed ([Releases](../../guides/releases.md)).
- **Contact requests:** seven, each naming the product page it came from, triaged with statuses, assignees, follow-ups and a note ([Forms](../../guides/forms.md)).
- **Views:** product specifications as a table, case studies as a gallery and as a board by sector.
- **Work in progress:** Leo's draft *Acoustics for offices* waits for your review, and a comment on the Fjord baffle mentions you.

### News magazine

The Kettleford Ledger, a local news magazine ([Feeds](../../guides/feeds.md)).

- **Types:** `post` (titled *Story*), `author` (titled *Person*), `section`, `tag`, `series`, `newsletter`, `siteSettings` and the form `newsTip`.
- **Bylines and sections:** each credit has a role, each story a starred main section, and each person and section has a feed.
- **Stories in the article editor:** the standfirst is the lead; story, byline, sections, dates and embargo are sidebar panels, series, newsletter and SEO below.
- **The dashboard:** **Coming up**, comments for you, what cannot be published yet, stories per section as a chart, news tips and the desk's table.
- **Embargo:** the school places story cannot be published before its embargo, and its publish is scheduled for that moment. The desk lists it under **Under embargo**.
- **Corrections:** the flood story carries a correction, the market story an update, and the bridge story a newer draft that waits for an update note.
- **The week's plan:** planned stories on the calendar and the series *The River Kett* held in a scheduled release.
- **Newsletters and tips:** four sent editions with their open counts, one ready, and five reader tips worked through with notes.

### Product docs

The help center of Ledgerline, an invented invoicing app ([URLs and routing](../../guides/urls-and-routing.md)).

- **Types:** `docPage` (a page tree with Content, Links and Review tabs), `releaseNote`, the singleton `docsSettings` and the form `pageFeedback`.
- **Pages in the article editor:** the summary is the lead, with the page's place in the tree and its review in the sidebar.
- **Pages:** 22 in six sections, with steps, menu paths, tables, code, callouts and screenshots. Pages link each other.
- **Moved pages keep their links:** a page moved under *Integrations* and a renamed section leave automatic redirects, next to three kept by hand for the old help center ([Unique URLs and redirects](../../guides/urls-and-routing.md#4-unique-urls-and-redirects)).
- **Reviews:** each page has an owner and a review date. The **Review due** view and the dashboard's *Docs team* section show the six that are overdue.
- **Reader feedback:** nine answers to *Was this page helpful?*, each linked to its page and triaged.
- **The next version:** the release *Ledgerline 4.3 docs*, scheduled twelve days after the seed, adds a page and a release note and edits three pages.

### Team wiki

The private wiki of Kestrel Labs, a team of 14 ([Notion-style pages](../../guides/notion-style-pages.md)).

- **Types:** `wikiPage`, `team`, `person`, `hrPolicy`, `project`, `meetingNote` and `snippet`, all private.
- **Pages like in Notion:** a tree with covers, icons, owners, review dates, toggles, columns, a table of contents, and a synced block on four pages.
- **Databases with views:** the wiki as a table, a board by state and a review timeline; the staff directory, teams as a gallery, projects as a board and meeting notes on a calendar. Linked views appear inside pages.
- **A contractor without HR pages:** Jonas has the custom role **Contractor**. He reads the wiki and the directory but no HR policy ([Access control](../../guides/access-control.md)).
- **Talk:** a comment on the exact words *VPN already set up*, a forum with a pinned closure notice and answered questions, and notes of the operations team ([Discussions](../../guides/discussions.md), [Notes](../../guides/notes.md)).
- **Templates:** *How to …* is the default for new wiki pages, next to an incident review and a meeting template.
- **A time zone:** Europe/Berlin in **Settings › General**, so days and reminders follow the team's office.
- **The dashboard:** pages due for review, recent edits, comments for you and a note that points to the forum and the notebook.

### Agent knowledge base

The private support knowledge of Tillbook, an invented invoicing app, for its support team and their AI agent ([Passages](../../guides/passages.md)).

- **Types:** `category`, `article`, `policy`, `faq`, `procedure` and `releaseNote`, all private. Policies have a version, an effective date and an approver.
- **Cited passages:** each heading starts a passage. An agent calls `search_documents` with `passages: true` and cites `body#annual-plans` of the refund policy.
- **House rules for agents:** an always-on instruction (search the published text, cite, never promise a refund the policy does not give), an on-request refund checklist and style rules for policies and articles ([AI instructions](../../guides/ai-instructions.md)).
- **A read-only agent token:** *Support agent (read-only)* reads only the knowledge types. Its secret is not kept: make a new one in **Settings › API › Tokens**.
- **A custom MCP server:** *Customer answers* is for the chat in the Tillbook app. It shows the published help articles and FAQ entries with the audience *Customers*. Policies, procedures and everything for the support team do not exist there ([Custom MCP servers](../../guides/mcp-servers.md)).
- **A custom agent, off:** *Freshness reviewer* drafts fixes to articles not checked for 120 days, with a budget of one dollar a day ([Custom agents](../../guides/custom-agents.md)).
- **Drafts waiting:** version 3.3 of the refund policy waits for its approver, and the rewritten reconciliation article for review.
- **Articles and policies in the article editor,** with ownership and review in the sidebar and related pages below.
- **The dashboard:** the articles to check first, articles per audience, recent edits, the AI agents' runs and comments for you.

### Careers site

The careers site of Fennick Robotics ([Careers](../../guides/careers.md)).

- **Types:** `jobPosting` (JobPosting structured data in its SEO tab), `department`, `location`, the singleton `careersPage`, `siteSettings` and the form `jobApplication`.
- **Postings:** eight open (one of them from the applicant tracking system), one taken offline after its closing date, and Leo's new draft.
- **Applications:** eight, each with a CV, the hiring manager as assignee, a follow-up date and notes. They are kept for 180 days.
- **Automations:** *Take job postings offline after their closing date* and *Give each application to the hiring manager*, on, each with a test run ([Automations](../../guides/automations.md)).
- **Views:** the postings as a table, a board by hiring stage, a calendar of closing dates and the pay ranges.
- **Postings in the article editor:** the description fills the canvas, with hiring, the posting and location and pay in the sidebar.
- **The dashboard:** applications, the pipeline as a chart and as a board, closing dates on a calendar and comments for you.

### Shop content

The product content of Harrow & Peak, an outdoor clothing brand, beside its shop ([Commerce content](../../guides/commerce-content.md)).

- **Types:** `product` (titled *Product content*, keyed to the shop's handle), `collection`, `sizeGuide`, `economicOperator`, `lookbook`, `filterPage` and the taxonomy `activity`.
- **Three storefronts, three languages:** English, German and French, translated field by field. A product needs only the languages of the storefronts that list it ([Localization](../../guides/localization.md)).
- **Product safety (GPSR):** manufacturers and EU responsible persons are written once and picked on each product.
- **A campaign as a release:** *Autumn layers*, scheduled twelve days after the seed, with a new lookbook, a landing page and the parka's German and French texts.
- **The dashboard:** **Content at a glance** for the catalogue, products without a story, recent edits, your tasks and comments.
- **AI enrichment, set up:** brand and product instructions, a glossary, the saved action *Write the product story* and the automation *Enrich products with AI*, off, with a test run on two products that have only a title ([AI product enrichment](../../guides/ai-product-enrichment.md)).
- **The assistant changed the model:** the admin's conversation *Make a taxonomy of activities and let products pick from it*, set to **Do it**. The assistant made the taxonomy `activity` with five terms and the product's field **Activities**. **Undo** on its card works ([Ask or Do it](../../guides/ai-assistant.md#ask-or-do-it)).

### Real estate

The listings of Linden & Vale Estates, an agency with two offices ([Real estate](../../guides/real-estate.md)).

- **Types:** `listing`, `development`, `unit`, `agent`, `office`, `district`, `energyCertificate` and the form `viewingRequest`.
- **Listings:** fourteen in all five states, on a map, as a board by status and as a photo gallery. Districts are drawn as areas on the map ([Maps](../../guides/maps.md)).
- **Signed mandates:** the media folder *Mandates* is private. *Riverside loft with river views* and *Two-room flat off Market Square* link their PDF in **Signed mandate**, a private field: the agents open it, the website gets neither the field nor the file ([Private files and folders](../../guides/images-and-media/private-files.md)).
- **New homes:** *Harbour Gardens*, whose eight units give "4 of 8 available" on the development.
- **Brokers and their own listings:** the role *Broker* changes only listings that name the person in the field **Broker**. Sign in as `amara@example.com` (password `demo`): her listings can be edited, the others are read-only.
- **The price on the share card:** the template *Listing* shows the offer, the price and the district of a listing. A listing with **Price on request** has a card without the price ([Share images](../../guides/share-images.md#make-a-template-in-the-studio)).
- **Viewing requests:** nine, each assigned to the listing's agent or the office manager, with follow-ups.
- **Automations:** the six of the guide, on, with two test runs: a request routed to an agent and a listing placed in its district.
- **Listings in the article editor:** the summary is the lead; status and price, the agent and the reference are sidebar panels.
- **The dashboard:** the listings on a map, viewing requests, listings by status, mandates on a calendar, your tasks and comments.

## Not in the demo

- **An AI model.** Set up a provider in **Server admin › AI**; no key is ever seeded.
- **A server backup schedule.** **Server admin › Backups** is there, with the frequency off, so the demo does not write a daily archive of itself ([Server backups](../../self-hosting/server-backups.md)).
- **Snapshots of deleted projects.** The demo deletes no project. Delete one of the use-case projects for good to see its first backup in **Organization settings › Backups** ([Snapshots of deleted projects](../../guides/organization-backups.md#snapshots-of-deleted-projects)).
- **AI Assets.** It is not installed. Install it in **Server admin › Modules & plugins**, or list it in a config file ([AI Assets](../../extending/ai-assets.md)).
- **Search Console data.** The demo config loads SEO insights, and the demo turns it on in the Demo site. Its link suggestions work; its Search Console data needs a Google key ([Modules and plugins](../demo.md#modules-and-plugins)).
- **Email delivery.** A local server keeps every email in the dev inbox.
- **Server settings** such as the site address, project hosts, storage and Postgres. They belong to the instance, not to a project ([Install and configure](../../self-hosting/install-and-configure.md)).
