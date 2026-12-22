---
updated: 2026-12-22
---

# Dashboards

Separe has three dashboards, each built from widgets.

In the Studio: [Find your way around the Studio](../manual/find-your-way.md).

The dashboards are:

- **The project dashboard**: the first screen of a project.
- **The organization dashboard**: the organization's home.
- **The instance dashboard**: on **Server admin › Health**, for the superadmin.

Every dashboard follows your role: you see only the widgets your permissions, modules and plugins allow. A project admin can arrange the project dashboard: sections, widgets, their widths, headings and settings, several dashboards as tabs for different roles, or start from a template built for what the project is for. A developer can define it in code instead, next to the schema. The organization's administrators arrange the organization dashboard the same way and save dashboards as templates for the organization's projects. The instance dashboard is fixed. Agents read every widget's data over MCP and arrange the dashboards too, and plugins add widgets of their own.

**On this page**

- [Who sees which widget](#who-sees-which-widget)
- [Arrange the project dashboard](#arrange-the-project-dashboard)
- [Tabs for roles](#tabs-for-roles)
- [Start from a template](#start-from-a-template)
- [Templates of the organization](#templates-of-the-organization)
- [Arrange the organization dashboard](#arrange-the-organization-dashboard)
- [Define the dashboard in code](#define-the-dashboard-in-code)
- [Saved view and Text](#saved-view-and-text)
- [Intro](#intro)
- [Quick links](#quick-links)
- [The widgets](#the-widgets)
- [Agents](#agents)
- [Over HTTP](#over-http)
- [Plugin widgets](#plugin-widgets)

## Who sees which widget

A dashboard nobody arranged shows every widget of its scope that you may see: the built-in widgets first, then the plugins' widgets. A project nobody arranged that looks like a website, a workspace, a knowledge base or a lead inbox shows the template for that purpose instead ([Start from a template](#start-from-a-template)), with the plugins' widgets it does not place in a last section, **Plugins**. A project dashboard a project admin arranged shows the widgets they placed, in their sections.

What decides whether a widget shows:

- **Permissions**: Recent activity needs `activity:read`. API traffic needs `analytics:read`. Project health, Backups and Webhook deliveries need a project admin. Every widget of the instance dashboard, and the server's Getting started, is the superadmin's.
- **Modules**: Submissions needs the forms module, API traffic the analytics module.
- **Plugins**: a plugin's widget shows only where the plugin is on.
- **What there is to say**: Getting started shows until the setup is done. The publish blockers show while some documents cannot be published. Needs you shows while something waits for you. Webhook deliveries shows when the project has webhooks. On an arranged dashboard these widgets keep their place and say that all is clear, so the layout does not jump.

So an editor sees the editorial widgets, and a project admin also sees the technical ones. On an arranged dashboard, an editor sees the same sections without the widgets their role does not allow. A widget never shows more than you could read yourself.

A desktop has a grid of 12 columns, and each widget takes its width. A tablet shows widgets of up to half the row side by side. A phone shows one column, in the dashboard's order.

## Arrange the project dashboard

A project admin chooses **Edit dashboard** in the dashboard's header. Other members see no edit control. Everyone in the project sees the result, each with the widgets their role allows. There are no personal layouts.

In edit mode the dashboard looks as it will after you save: every widget draws live, with a slim edit bar in its title row. A bar at the top stays in view while you scroll: it says when there are unsaved changes and holds **Undo**, **Redo**, **Add widget**, **Templates**, **Cancel** and **Save**. Every control has a tooltip that says what it does.

You can:

- **Add a widget**: **Add widget** in the top bar, or the empty **Add widget** tile at the end of a section. The catalogue opens:
  - search it by name, or filter it by Content, Marketing, Technical or the widgets of plugins;
  - each widget says what it shows and who sees it, such as "Seen by owners and admins";
  - a widget that can be placed only once is marked **On the dashboard**;
  - from the top bar, **Add to** picks the section.

  A widget that needs settings, such as a saved view or a text, opens them at once.
- **Move a widget**:
  - drag its handle (the dotted grip left of the title), within a section or into another one; while you drag, every widget shrinks to its title and a dashed outline shows where it lands;
  - focus the handle, press Space, use the arrow keys, and press Space again;
  - or use the widget's **⋯** menu: **Move up**, **Move down** and **Move to section**. Past the first or last widget of a section, a widget moves into the section before or after.
- **Set its width** with the width control in its title row (a small bar and a fraction, such as ½): a quarter, a third, half, two thirds, three quarters or the full row. A Saved view widget of a board, calendar or timeline takes at least two thirds.
- **Change its title and settings**: the settings button next to the width opens a form made from the settings the widget takes. A title left empty shows the widget's own title.
- **Remove it**: in its **⋯** menu. A message confirms it with **Undo**.
- **Name a section**: the **Section title** field above each group of widgets is its heading on the dashboard, such as "Today". Leave it empty for a group without a heading.
- **Add, move and remove sections**: **Add section** at the bottom; the section's **⋯** menu moves or removes it.

**Undo** and **Redo** (⌘Z and ⇧⌘Z, Ctrl on Windows and Linux) step through every change since you started editing. **Save** (⌘S) stores the dashboard for everyone. **Cancel** asks before it drops your changes, and so does leaving the page. **Reset to default** in the top bar's **⋯** menu brings back the built-in dashboard for everyone.

The server checks every save:

- every widget must exist in this project;
- a widget that can be placed only once appears once;
- widths are 3 to 12 columns;
- settings must fit the widget;
- a saved view must exist and be shared.

An error names the widget, and edit mode marks its tile.

A widget a plugin adds later does not appear on an arranged dashboard by itself; it is in the catalogue. A widget whose plugin was turned off stays in the definition and shows again when the plugin is back.

Limits: 12 sections, 24 widgets in a section, 48 widgets in all; with tabs, 8 tabs and these limits in each.

## Tabs for roles

A project can have several dashboards, shown as tabs above the widgets: an Overview for everyone and a Site health tab for developers, for example. Each tab has its own sections and widgets.

To add one, choose **Edit dashboard**, then **Add tab**. A dialog asks for its name and who sees it:

- **Everyone in the project**: every member sees the tab.
- **Only some roles**: tick the roles, the built-in ones and the project's and organization's custom roles.

Owners and admins see every tab. Others see the tabs for everyone and the tabs of their role, each with the widgets their role allows. A member with no tab of their own sees the dashboard nobody arranged.

The tab's **⋯** menu renames it, changes who sees it, moves it and removes it. **Shown to** at the right of the tabs names the roles of the open tab; choose it to change them. With several tabs every tab needs a name.

The open tab is part of the address (`?tab=site-health`), so a link opens it. A dashboard with one tab for everyone shows no tab bar and is stored as plain sections, as before tabs existed. There are still no personal layouts.

## Start from a template

A template is a whole dashboard built for one use case. Separe works out what the project is for from what it has:

- **Website**: websites, public types with a slug, the SEO plugin, feeds or analytics, webhooks.
- **Workspace**: pages, a private dataset, notes, the calendar, board or timeline views, page or database templates.
- **Leads**: forms.

A use case applies from two signals. Nothing is stored: the use cases follow the project as it changes. A project with none of them is general and keeps the built-in dashboard.

To use a template:

1. Choose **Edit dashboard**, then **Start from a template**. On an empty dashboard the button is there too.
2. The gallery shows a card per template: what it is for, a preview of its sections and widgets, and what it leaves out and why (for example "the Analytics module is off"). **Suggested** marks the template of the project's use case. The sections of its other use cases are stacked below it.
3. Choose **Replace** to make the template the dashboard, or **Add below** to add its sections under the current ones. Add below skips the widgets already placed, and a section of the same title, such as Today, takes the new widgets.
4. The confirmation says what changes, such as "Adds 6 widgets, removes 3". Confirm, and everyone in the project sees the new dashboard.

On a dashboard with tabs, a template replaces or extends the open tab only; the other tabs stay as they are.

Each template is built from the project, so it never places a widget that would be empty or refused:

- **Website**: Today (tasks, your recent edits, coming up, publish blockers, setup), Content (Content at a glance and a number per shared view of a type with a slug), Website (the website, API traffic, the SEO, search and AI visibility widgets, webhook deliveries) and Team (activity, health, backups).
- **Workspace**: Today (tasks, the pages you edited, comments for you, coming up), Work (the first shared board, timeline or calendar view, recent edits, a note) and Team.
- **Leads**: submissions, tasks, a chart of the first form view and webhook deliveries.
- **Default**: the built-in dashboard.

A dashboard [managed in code](#managed-in-code) cannot take a template in the Studio: the gallery's **Copy as code** puts the template on the clipboard as `defineDashboard` code for `separe.config.ts`.

## Templates of the organization

An administrator of the organization saves a dashboard as a template, and every project of the organization offers it in **Start from a template**:

1. Arrange the dashboard and save it.
2. Choose **Edit dashboard**, then **⋯ › Save as template**.
3. Give it a name and, if you like, one line on what it is for, then **Save template**.

On a dashboard with tabs, the open tab is saved. A template of the same name is replaced. The organization keeps up to 20 templates.

In the gallery a saved template has the **Saved** badge, after the built-in ones. Like those, it is built for the project it is applied to: a widget the project cannot show, such as a saved view it does not have, is left out and named. The administrators delete a template with the bin on its card; dashboards that started from it stay as they are.

A project admin who does not administer the organization uses the saved templates but does not save or delete them.

## Arrange the organization dashboard

The organization home is the organization dashboard. Its administrators arrange it like a project dashboard: choose **Edit dashboard** on the home, then add sections, widgets, a **Text** note for the whole organization and tabs.

- A tab is for everyone in the organization or for some of its roles: **Developers** or **Members**. Administrators see every tab.
- **Start from a template** offers **Default** (the built-in home) and the organization's own templates saved from its dashboard.
- **Reset to default** brings back the built-in home.

The organization dashboard is never managed in code. Each person still sees only the widgets their role allows, such as **Usage** for administrators.

## Define the dashboard in code

The project dashboard can live in your site's repository, next to the schema. Add `dashboard` to `separe.config.ts`; `separe schema deploy` sends it with the schema.

```ts
// separe.dashboard.ts
import { defineDashboard, section, widget } from 'separe/dashboard'

export default defineDashboard({
  sections: [
    section('Today', [
      widget('recently-edited', { width: 6, settings: { limit: 6 } }),
      widget('tasks', { width: 6 }),
    ]),
    section('Blog', [
      widget('query', { key: 'posts', width: 3, title: 'Posts', settings: { view: 'all-posts' } }),
      widget('view', { width: 9, settings: { view: 'post-calendar' } }),
    ]),
  ],
})
```

```ts
// separe.config.ts
import { defineConfig } from 'separe/schema'
import schema from './separe.schema.ts'
import dashboard from './separe.dashboard.ts'

export default defineConfig({ projectId: '…', schema, dashboard })
```

What the helpers do:

- **`widget(id, options)`** places a widget: `width` (3 to 12 columns), `title`, `settings` and `key`. The settings of the built-in widgets are typed; View, Query and Text need theirs. A plugin's widget is `<plugin>.<name>`, such as `seo.score`.
- **`section(title, widgets)`** groups widgets under a heading; `null` for a section without one.
- **`tab(title, sections, options)`** makes a tab: `key` and `roles` (built-in role names such as `developer`, or custom role ids). Without `roles` everyone sees it.
- **`defineDashboard`** checks the shape and fills in what you left out: each widget's own width, and keys from the widget id and the section or tab title. Give a widget a `key` when you place one kind more than once, so a deploy can tell a moved widget from a changed one.

Several tabs take `tabs` instead of `sections`:

```ts
export default defineDashboard({
  tabs: [
    tab('Overview', [section('Today', [widget('tasks'), widget('recently-edited')])]),
    tab('Site health', [section(null, [widget('api'), widget('health'), widget('backups')])], { roles: ['developer'] }),
  ],
})
```

Preview and deploy:

```sh
npx separe schema diff
npx separe schema deploy --dry-run
npx separe schema deploy
```

The dry run lists the tabs, sections and widgets that a deploy adds, removes, changes or moves. The server checks the dashboard as it checks a save in the Studio, and an error names the widget's path, such as `sections[1].widgets[0].settings.view`, with a hint. An invalid dashboard does not stop the schema: the schema deploys, the dashboard keeps what it had, and the command exits with 1.

A config without `dashboard` leaves the project dashboard as it is. `dashboard: null` deploys the default dashboard, managed in code. `--skip-dashboard` deploys the schema only.

### Managed in code

After the first deploy, code owns the dashboard. The Studio shows it read-only, with a **Managed in code** notice that says where to change it, and there is no **Edit dashboard**. The write routes and `update_settings` answer `409 dashboard_managed_in_code` with the ways to change it.

To arrange it in the Studio again, a project admin hands it to live editing:

- in the Studio, **Edit in the Studio** on the notice; a dialog says what changes hands;
- on the command line, `separe api PUT '/v1/dashboards/project/{project}/owner' --data '{"owner": "live"}'`;
- over HTTP, `PUT /v1/dashboards/project/<id>/owner` with `{ "owner": "live" }`.

The definition stays as it was, and admins arrange it from there. A later deploy over a dashboard arranged in the Studio stops with `dashboard_managed_live` and exit code 2, so it never overwrites someone's work by surprise. To bring the Studio's arrangement into code, pull it and deploy with `--takeover`:

```sh
npx separe schema pull --format dashboard --out separe.dashboard.ts
npx separe schema deploy --takeover
```

The first deploy to a project whose dashboard nobody arranged needs no `--takeover`. `separe api PUT '/v1/dashboards/project/{project}/owner' --data '{"owner": "code"}'` hands the dashboard back to code without a deploy.

## Saved view and Text

Two widgets of the catalogue are only on a dashboard a project admin arranged, and each can be placed more than once:

- **Saved view**: a shared saved view, shown in one of five forms (**Show as**):
  - **Its own layout**: table, board, list, gallery, calendar, timeline, map or chart. **Open** opens the full view;
  - a number: how many match;
  - a list of their titles;
  - a table of the view's first four columns of text, numbers and dates;
  - a bar chart that counts the documents per value of a field: the chart view's own field or the one you choose.
- **Text**: a note in Markdown: headings, lists, emphasis, code and links. Raw HTML is not shown, and only web, mailto and Studio links open.

In code and over the API the Saved view widget is two widget ids: `view` (its own layout) and `query` (the other forms, with `display`). The Studio picks the id from **Show as**.

A saved view is the query: the type, filters and sort a person saved in Content ([Lists and views](studio/lists-and-views.md)). Nobody types GROQ into a widget. Personal views cannot be placed, because the dashboard is shared.

The data runs with the viewer's permissions. A viewer who cannot read the view's type sees **This view is not available**, the same as for a view that was deleted.

## Intro

The **Intro** widget is a banner across the whole row, at the top of a dashboard. It tells everyone who opens the project, or the organization, what it is and where to start. It is not on the built-in dashboards: an admin places it in Edit dashboard (**Add widget**, then **Intro**), or a developer puts it first in the dashboard's code.

Its settings:

- **Eyebrow**: a short line above the title, such as the company's name.
- **Title**: required.
- **Text**: Markdown, as in the Text widget: bold, lists and links. Raw HTML is not shown.
- **Image** (project dashboards): an image of the project's media library. **Choose an image** opens the media picker, where you can upload one too.
- **Layout**: the image right (the default), left, or no image.
- **Tone**: *Default*, or *Brand*, which tints the banner with the brand colour.
- **Buttons**: up to two, each a label and a link. The first is the primary button.

A button's link is one of:

- a screen of this project, such as `content/post`, `media`, `calendar` or `discussions`;
- a Studio page, such as `/organizations` or `/p/<project>/production`;
- an `https://` address. It opens in a new tab.

Any other link, such as `javascript:`, `data:` or `http://`, is refused when you save, with the error `invalid_widget_settings`.

The image follows the viewer's access. Someone who cannot read the image sees the intro without it, and the text takes the whole banner. A private file, such as a form upload, cannot be the image. In a private dataset the image's address is signed for the viewer.

The organization dashboard has no media library, so its intro has no image.

The Intro is placed once per dashboard tab. It is never part of a digest, and a dashboard saved as a template leaves it out: it introduces one project.

In code:

```ts
widget('intro', {
  settings: {
    eyebrow: 'Northwind',
    title: 'The Northwind website',
    body: 'Posts, pages and the media library of our website. **Start with the posts.**',
    image: 'image-08216890711e845b877730eb5509360b30846d4a-1600x1000-jpg',
    ctas: [{ label: 'Open the posts', url: 'content/post' }, { label: 'Our website', url: 'https://example.com' }],
  },
})
```

The image is the asset's id, `image-…`. An agent finds it with `list_assets`. A dashboard arranged in the Studio shows it in `separe schema pull --format dashboard`.

## Quick links

The **Quick links** widget holds the project's shortcuts. Without links of its own, it shows Content and Media.

It is not on the built-in dashboard. A project admin adds it in Edit dashboard: **Add widget**, then **Quick links**. A project that saved its links before dashboards could be arranged keeps the widget on its built-in dashboard.

A project admin sets its links in Edit dashboard, in the widget's **Settings**. Each link is a label and an address. The address is one of:

- a screen of this project, such as `content/post`, `media` or `calendar`;
- another Studio page, such as `/organizations`;
- a web address, such as `https://example.com`. It opens in a new tab.

Other addresses are refused when you save. A widget has at most 12 links. Place the widget more than once for several groups of links.

## The widgets

Each list is in the order the dashboard shows the widgets.

### Project dashboard

The built-in project dashboard puts what an editor needs first. In its order:

- **Needs you**: what waits for you, as the Inbox's **Needs you** lists it, with the same count as the bell: tasks you may decide (agent drafts to review, approvals, failed schedules), comment threads waiting for your answer, and review requests, agents' questions and mentions until you open them ([The count](inbox.md#the-count)).
- **Recently edited**: the newest edits, one row per document, with its status. Its setting **Edited by** set to *me* lists only the documents you edited last.
- **Getting started**: the setup checklist and the next step. It hides itself when everything is done.
- **Documents that cannot be published**: documents with a required field left empty or a value that no longer fits the schema.
- **Submissions**: new form submissions per form.
- **API traffic**: requests, error rate and p95 latency over the last 7 days, without the Studio's own requests, with the requests over the period as a chart and a curve for the error rate and p95.
- **Recent activity**: the newest events of the last 30 days.
- **Project health** (project admins): what needs fixing, such as failing emails, webhooks or backups, or an archived project. Each issue opens the screen that fixes it.
- **Backups** (project admins): the last snapshot, the next scheduled run, and schedules whose last run failed. **Backups** opens Settings › Data › Backups.
- **Webhook deliveries**: what went out, what waits and what failed.

The plugins' widgets follow:

- **SEO score** (the SEO plugin): the average score, how many pages are good, need work or are poor, the common issues and the weakest pages.
- **Search insights** (the SEO insights plugin): clicks and impressions from Google Search Console, the top queries and pages with opportunities.
- **AI visibility** (the SEO plugin): AI crawler visits and how citation-ready the pages are.

More widgets for the templates, which a project admin can also place:

- **Content at a glance**: a tile per document type (up to 6): documents, published, drafts and how many were created in the period, with the change and a curve.
- **Coming up**: scheduled publishes, releases and planned dates of the next 7 days.
- **Comments for you** (comments on): your unread mentions and replies.
- **Website**: the websites, the last publish and, for project admins, the last deploy hook delivery.
- **AI agents** (the agents module): the background runs of the period (done, failed, waiting for you), the last three and, for project admins, the AI spend against the budget.

**Intro**, **Quick links**, **Saved view** and **Text** are not on the built-in dashboard either; a project admin places them ([Intro](#intro), [Quick links](#quick-links), [Saved view and Text](#saved-view-and-text)). A dashboard a project admin arranged keeps its own widgets and order.

The Demo site's dashboard opens with an **Intro**, then three sections:

- **Today**: tasks, recently edited, a team note, submissions, coming up and comments for you, then Getting started and the publish blockers.
- **Blog**: Content at a glance for posts, authors and categories, Saved view widgets on the posts' saved views as numbers, a chart per category, a list and a table, and the publishing calendar in its own layout.
- **Site health**: the technical widgets, the website, the AI agents and the plugin widgets.

### Organization dashboard

- **Intro**: a banner that introduces the organization, without an image ([Intro](#intro)). Not on the built-in home.
- **Text**: a Markdown note an administrator places (not on the built-in home).
- **Projects**: the projects you can open, with setup progress and health. Without projects it offers the first one. While the server's Getting started (on Server admin › Health) asks for it, it only says there are none yet.
- **Needs your attention**: open tasks you may decide and new form submissions.
- **Usage** (administrators of the organization): projects, API requests and storage against the quotas.
- **Recent activity**: events across the projects whose activity you may read.

### Instance dashboard

The instance dashboard is on **Server admin › Health**, below what needs attention, as *Setup, backups, disk and updates*. Only the superadmin sees it. The Health page shows every check itself, so it leaves out the **Server health** card, which agents still read with `get_widget_data`.

The homes stay quiet: the organization home (on a server with one organization) and **All organizations** show one link, **Server needs attention (n)**, while quick checks warn or fail or steps of Getting started are open. It opens Server admin › Health.

- **Getting started with the server**: what is left to set up.
- **Server health**: the server's quick checks (configuration, database, email transport, disk, backups, network exposure) and the ones that warn or fail. Each one opens the screen that fixes it, when there is one. It makes no outbound calls and does not scan the content; **Server admin › Health** runs every check, data integrity included.
- **Backups**: the last server backup, the next run, failures in a row, and how many projects' backups fail or have no schedule.
- **Disk and storage**: free space on the disks that hold the data and the backups, the database (SQLite or Postgres, and whether it answers), and how much media the organizations hold, on disk or in S3. **Storage** opens Server admin › Database & storage › Stored files.
- **Updates**: the running version and the newest release, from the last daily update check. The widget never asks the network itself; until the first check it says **Not checked yet** and when the next one runs. Nothing is installed.

After the setup wizard, the superadmin lands on the organization's home, where **Server needs attention** leads to the checklist. It hides itself once it is done or hidden.

## Agents

Two read-only MCP tools, in the toolset `analytics` ([reference](../reference/mcp-tools/instance.md#dashboards)):

- **`get_dashboard`**: the widgets you see, in order and by section, each with its key, width, heading, settings and description. A project dashboard with tabs lists the `tabs` you see and answers the first; `tab` reads another.
- **`get_widget_data`**: what a widget's card shows, as data.

Each takes `scope`: `project` (the default), `organization` or `instance`. An organization dashboard with tabs lists them too.

`get_widget_data` reads a widget with its default settings. Pass a placed widget's `settings` from `get_dashboard` to read that card, or other settings for another report, such as another period:

```json
{
  "name": "get_widget_data",
  "arguments": { "widget": "activity", "settings": { "period": "7d" } }
}
```

A widget of the instance dashboard:

```json
{
  "name": "get_widget_data",
  "arguments": { "scope": "instance", "widget": "instance-health" }
}
```

`get_dashboard` describes each widget, so an agent can pick the one that answers a question. `get_project_context` names the project's `useCases`. Quick links has no data of its own: `get_widget_data` returns the links.

`call_api GET /v1/dashboards/project/<id>/definition/code` (needs `schema:write`) returns the project dashboard as a `separe.dashboard.ts` module: what a developer agent adds to the site's repository to [define it in code](#define-the-dashboard-in-code).

### Start from a template

A project admin's agent lists the templates built for the project with `list_dashboard_templates`, then applies one with `apply_dashboard_template`. Run it with `dryRun` first and show the user the changes:

```json
{
  "name": "apply_dashboard_template",
  "arguments": { "template": "workspace", "mode": "replace", "dryRun": true }
}
```

Both take `scope`: `project` (the default) or `organization`, the organization of the project; the organization's saved templates are listed with `saved: true`. `mode` is `replace` (the default) or `append`. On a dashboard with tabs, `tab` names the tab it changes (the first by default); a new key adds a tab. The answer lists `changes` and the widgets the template `skipped` with the reason. On a dashboard managed in code it answers `dashboard_managed_in_code`; `call_api GET /v1/dashboards/project/<id>/templates/<template>/code` returns the template as code instead.

### Arrange the project dashboard

A project admin's agent arranges the dashboard with `update_settings`, section `dashboard` ([reference](../reference/mcp-tools/settings.md#settings)). It sends the whole definition; try it with `dryRun` first:

```json
{
  "name": "update_settings",
  "arguments": {
    "section": "dashboard",
    "dryRun": true,
    "value": {
      "sections": [
        {
          "title": "Blog",
          "widgets": [
            { "widget": "query", "width": 3, "title": "Posts", "settings": { "view": "all-posts" } },
            { "widget": "query", "width": 9, "settings": { "view": "posts-by-category", "display": "chart" } },
            { "widget": "view", "width": 12, "settings": { "view": "post-calendar" } }
          ]
        }
      ]
    }
  }
}
```

While the dashboard is [managed in code](#managed-in-code), `update_settings` answers `dashboard_managed_in_code`; an admin's agent hands it to live editing with `{ "section": "dashboard", "value": { "owner": "live" } }`, which keeps the definition.

Several dashboards are `{ "tabs": [{ "key": "overview", "title": "Overview", "sections": [...] }, { "title": "Site health", "roles": ["developer"], "sections": [...] }] }`; every tab needs a `title`, and `roles` takes built-in role names or custom role ids.

An administrator of the organization arranges the organization dashboard the same way, with `{ "scope": "organization", "section": "dashboard" }`; its tabs name the organization roles `developer` and `member`.

To save a dashboard as a template of the organization, `call_api` with `POST /v1/dashboards/project/<id>/templates` and `{ "title": "Client site", "dryRun": true }` ([Over HTTP](#over-http)).

`get_settings { section: "dashboard" }` reads the definition: the stored one, or the default to start from. `{ "sections": null }` resets the dashboard. To change one widget without resending the rest, `call_api` with `PATCH /v1/dashboards/project/<id>/definition` and `{ "widgets": { "<key>": { "width": 6 } } }`. The widgets an agent can place are in the catalogue, `call_api GET /v1/dashboards/project/<id>/catalog`.

## Over HTTP

```http
GET /v1/dashboards/project/:projectId?tab=
GET /v1/dashboards/project/:projectId/widgets/:widget/data
GET /v1/dashboards/project/:projectId/catalog
```

The project dashboard's definition (project admins):

```http
GET    /v1/dashboards/project/:projectId/definition
PUT    /v1/dashboards/project/:projectId/definition
PATCH  /v1/dashboards/project/:projectId/definition
DELETE /v1/dashboards/project/:projectId/definition
```

`PUT` replaces the definition (`sections`, or `tabs`), `PATCH` changes placed widgets by key (`{ "widgets": { "posts": { "width": 6 } } }`) or the sections (of the tab named by `tab` when there are tabs), and `DELETE` resets it. Each takes `dryRun`. The activity log records them as `dashboard.updated` and `dashboard.reset`.

A dashboard defined in code:

```http
GET /v1/dashboards/project/:projectId/definition/code
PUT /v1/dashboards/project/:projectId/owner
POST /v1/projects/:projectId/schema/deploy
```

The first returns the definition as a `separe.dashboard.ts` module (`schema:write`); `…/templates/:template/code` does the same for a template. The second hands it to `code` or `live` (`{ "owner": "live", "dryRun": true }`, project admins; activity `dashboard.owner_changed`). The deploy takes `dashboard` next to `schema` and answers its diff ([Schema and Structure](../reference/http-api/schema-and-structure.md)).

The templates (project admins):

```http
GET  /v1/dashboards/project/:projectId/templates
POST /v1/dashboards/project/:projectId/templates/:template/apply
GET  /v1/dashboards/project/:projectId/templates/:template/code
```

`apply` takes `{ "mode": "replace", "tab": "overview", "dryRun": true }` and records `dashboard.updated`.

Saving and deleting the organization's templates (its administrators):

```http
POST   /v1/dashboards/project/:projectId/templates
DELETE /v1/dashboards/project/:projectId/templates/:template
```

`POST` takes `{ "title": "Client site", "description": "…", "tab": "overview", "dryRun": true }` and saves the dashboard as it is stored (one tab of several). The activity log records `dashboard.template_saved` and `dashboard.template_deleted` on the organization.

The organization dashboard has the same routes under `/v1/dashboards/organization/:organizationId`: the dashboard, widget data and catalogue for its members, and `definition` and `templates` for its administrators (no `owner` or `code`). The instance dashboard has the read routes and the catalogue under `/v1/dashboards/instance/server`.

Details and errors: [HTTP API › Dashboards](../reference/http-api/organizations.md#dashboards).

## Plugin widgets

A plugin adds widgets to any of the three dashboards. The server part defines the widget, its width in grid columns, the settings its data takes and its data; the Studio module draws it. On a dashboard nobody arranged, the widget shows after the built-in ones wherever the plugin is on. On an arranged project dashboard it is in the catalogue. Agents read its data with `get_widget_data`.

A plugin's card can use the Studio's own figures from `@separecms/studio`: `StatTile` and `StatGrid` (a value, its label, the change with its tone, a curve), `Sparkline`, `ChangeBadge` and `BarList`. Then its numbers look like the built-in widgets'.

The built-in plugins add the marketing widgets: SEO adds **SEO score**, SEO insights **Search insights** and AI visibility **AI visibility**. The example plugin `reading-time` adds **Longest reads** to the project dashboard: the documents that take the longest to read. See [Plugin API › Dashboard widgets](../reference/plugin-api/context.md#dashboard-widgets).

In **Server admin › Modules & plugins**, a plugin that adds widgets has the **Dashboard widgets** badge, and searching for "widgets" finds it.
