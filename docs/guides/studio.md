---
updated: 2026-12-23
---

# Studio

The Studio is Separe's editing interface, served at `/admin/`. This guide tours each screen. For agents and scripts, read [Agent policies, AI actions and Tasks](ai-agents.md) and the [HTTP API](../reference/http-api.md).

In the Studio: [Find your way around the Studio](../manual/find-your-way.md), [Find something](../manual/find-something.md).

The Studio is a React app (shadcn/ui, Tailwind, TanStack Query, `@portabletext/editor`). It talks to the same HTTP API as every other client. Everything it does can also be done by scripts and agents.

**On this page**

- [Pages](#pages)
- [Signing in](#signing-in)
- [Projects and navigation](#projects-and-navigation)
- [Organizations](#organizations)
- [Help](#help)
- [Your first minutes](#your-first-minutes)
- [Dashboard](#dashboard)
- [Media library](#media-library)
- [Schema](#schema)
- [Taxonomies](#taxonomies)
- [Translations](#translations)
- [Activity](#activity)
- [Automations](#automations)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Developing the Studio](#developing-the-studio)

## Pages

- [Studio: lists and views](studio/lists-and-views.md): Content: the document lists, views, Notion-style types, panes and how private types show; exporting and importing documents; paged lists and tables.
- [Studio: the editor](studio/editor.md): the document editor and every field, Inspect and How to get this content, writing mode, publishing from the editor, preview and history.
- [Studio: Settings and your account](studio/settings.md): Settings and its sections, your Account, and seeing the Studio as another user.
- [Studio: Server admin](studio/server-admin.md): Server admin, the instance admin's area: users, organizations, modules and plugins, sessions, AI, email, backups and the other server-wide screens.

## Signing in

These pages share one frame: the Separe logo and the theme menu at the top, one card in the middle, and the way back (**Back to sign in**) under the card.

- **Setup**: A fresh instance. Paste the setup token from the server log and create the first admin, and optionally a project.
- **Sign in**: Email and password, and **Remember me**. The eye button in a password field (**Show password**) shows what you typed; it is on every password field of these pages. Tab skips it: from the password, Tab goes to **Forgot password?**. Ten failed attempts in 15 minutes lock the email for that client for a while. After a wrong password the address stays and the password field is emptied for the next try. With [sign-in links](sign-in-methods.md) on, **Email me a sign-in link** is under the form.
- **Two-factor authentication**: After the password, when the account has it on. Enter the code from your authenticator app, or choose **Lost your device? Use a recovery code**. After a wrong code the field is emptied for the next one.
- **Forgot password** and **Reset password**: A reset link by email, then a new password.
- **Accept invite**: Opened from an invite link. You set your name and password, and **Remember me**.
- **OAuth consent**: Opened by an MCP client such as claude.ai. The app and where it returns are on the left; what it may do (**Read only**, **Drafts, reviewed by a person**, **Drafts and publishing** or **Custom**) and where (projects and datasets, behind **Change**) are on the right ([Connect an agent](../getting-started/connect-an-agent.md#3-choose-what-the-agent-may-do)). **Not you? Sign out** signs you out and opens the same request again after you sign in.

### Staying signed in

- **Remember me** off (the default): you are signed out when you close the browser, or after 12 hours without activity.
- **Remember me** on: you stay signed in on this device for 30 days without activity.
- Either way, a session ends 90 days after you signed in. An instance admin can change all three in **Server admin › Sign-in methods › Sessions**.

When a session is about to end:
- Two minutes before an idle timeout, a dialog asks **Are you still there?** with a countdown. Choose **Stay signed in**.
- Each open tab checks the session when you come back to it, so a tab left open overnight goes to the sign-in page on its own.
- The sign-in page says why you were signed out: inactivity, the 90-day limit, or a sign-out elsewhere. After signing in you are back on the same page.
- Edits that were not saved are kept on this device. Open the document again: a bar offers **Restore** or **Discard**.
- **Log out** in one tab signs out all tabs of the browser.

Details and the API: [Sessions: Remember me and timeouts](access-control/accounts.md#sessions-remember-me-and-timeouts).

## Projects and navigation

After you sign in, the Studio opens the project you last worked in, on its **Dashboard**. A link to a project (`/admin/p/<project>`) opens its Dashboard too. **Content**, which Sanity calls Structure, is first in the sidebar.

- With only one project, it opens that one.
- With several, and none opened yet on this browser, it opens **Projects**: the current organization's home with its projects, at `/admin/organizations/<id>` ([The organization home](#organizations)). `/admin/projects` opens it too.
- A project without document types yet opens on its **Dashboard**. There, **Getting started** guides the setup.
- Until the project has a document type, **Content** says so and links to **Schema** (for people who may change it), and **Schema** shows the first step, **Add document type**, instead of a plugin's object type.

### The project list

The organization home and **All organizations** list your projects one per row: the full name and ID, health, your role, the number of members (for the project's admins), the languages and when it was created. For the project's admins, the row also says whether email, webhooks or backups are failing.

On the organization home each row also has **Setup**: how many Getting started steps are done (*5 of 7*), or *Set up*. It opens the project's dashboard, where **Getting started** names the next step ([Projects home](projects.md#projects-home)).

- Instance admins see all projects.
- Instance admins, and the developers and administrators of an [organization](#organizations), create projects with **New project**. It asks only for a name, and for the organization when there are several ([New projects](projects.md#new-projects)).
- Every level has the same shell: the top bar, a sidebar on the left with the level's tools and **Settings** at the bottom, and the page ([One shell at every level](#one-shell-at-every-level)).

### One shell at every level

A project, an organization and Server admin look and work the same way:

- **The top bar**: the logo, where you are as a breadcrumb of switchers, then search and your account ([The top bar](#the-top-bar)).
- **The sidebar** on the left: the level's tools, and **Settings** at the bottom. It collapses to icons and remembers it.
- **The page**: the breadcrumb, the title, then the tabs ([Page header and width](#page-header-and-width)).

The three levels:

- **A project**: its tools, pins and **More**; **Settings** opens the project's settings ([The sidebar](#the-sidebar)).
- **An organization** (its home and its pages): **Dashboard** (the organization home), **Projects**, **Usage** and, for administrators, **Activity**. **Settings** opens the other sections (General, Members, Roles, API, Two-factor, Modules & plugins, Email, AI…), listed beside the page as in a project's Settings. Every member has **Settings**; it shows the sections their role opens, read-only where they cannot change them ([Organizations › In the Studio](organizations.md#in-the-studio)).
- **Server admin** (instance admins): a level of its own, the administration of the whole server. The top bar says **Server admin** instead of the organization, and its sidebar lists every Server admin page ([Server admin](studio/server-admin.md#server-admin)).

The same thing has the same name and place at every level:

- **API**: a project's **Settings › API**, an organization's **Settings › API** and **Server admin › API** hold the tokens of that level.
- **Two-factor**: next to **Roles**, in a project's **Settings › Members › Two-factor** and an organization's **Settings › Two-factor**. The server's policy is part of **Server admin › Sign-in methods**.

### The top bar

The top bar has two halves on every page, so it does not change when you open a project.

**Left, where you are:**

- **Logo**: one level up.
  - With several organizations: **All organizations**.
  - With one organization: its home.
  - On the page it leads to, it scrolls back to the top.
- **Organization switcher**: shows when you have several organizations to choose from. The instance admin sees it when the server has several ([Organizations](#organizations)). Its menu has three parts:
  - your organizations, with your role in each;
  - the current organization's **Organization settings**, and **Members** for those who manage them;
  - **All organizations**, and for the superadmin **Manage in Server admin**.
- **Outside a project**: after the organization, **Projects** opens one of the organization's projects (or **All projects**, the organization's home). It searches when there are many.
- **Inside a project**: the switchers read like a breadcrumb, *organization / project / dataset*.
  - The **project** switcher lists the projects of the current organization.
  - The **dataset** switcher shows when the project has more than one dataset (production, staging, …).
  - The **site switcher** shows when the project has several sites. It filters the Content lists and pre-fills new documents.
- **In Server admin**: **Server admin**, the level itself, instead of the organization.

**Right, the tools and your account:**

- **Search or jump to…** (`⌘K`): opens the [command palette](#command-palette). Before you type, it lists places to go, your recent documents, Create, common actions and Help. Typing searches every document on the server, every tool and settings page, and the docs. From 1440 px it is a search box; below, an icon whose tooltip names the shortcut. It is the same at every level.
- **Ask** (with the AI module on): opens the assistant.
- **Inbox** (the bell, inside a project): opens the [Inbox](inbox.md). Its number is **Needs you**: the tasks you may decide, the comment threads that wait for your answer, and the direct asks you have not opened ([The count](inbox.md#the-count)). When nothing needs you and you have unread updates, it shows a dot.
- **Account menu**: your avatar and name, or your email when no name is set. It opens **My profile** (your name, email and what others see), Account settings, **Server admin** (instance admins), **Help**, What's new, **Appearance** (the theme and the look: [Classic or Calm](#appearance-classic-or-calm)) and Log out.
  - **Help** opens [Help](#help). Inside a project it opens the page about the tool you are on. The command palette and the shortcuts sheet (`?`) open it too.
  - **Server admin** (instance admins only) opens [Server admin](studio/server-admin.md#server-admin), the administration of the whole server rather than of one organization.

**Below 1024 px**, the links move into the navigation sheet (the menu button at the left):

- **This organization**: the organization's tools and Settings; inside a project, the organization switcher.
- Inside a project, the project's sidebar; in Server admin, its pages (instead of the organization's links).
- **Server**: Server admin (instance admins) and Help.

### The sidebar

The **sidebar** shows the tools of your role, your pins and **More**:

```text
Dashboard
Content · Media · Inbox          the tools of your role
★ your pins                      up to 7
More                             every other tool
Settings
```

- **Dashboard**: always shown, at the top.
- **The tools of your role**, fixed by permissions:
  - **Editors, contributors and viewers**: Content, Media, Inbox.
  - **Developers** (`schema:write`): Content, Media, Inbox, Schema, Query.
  - **Admins**: Content, Media, Releases, Inbox, Activity.
- **Your pins**: places you keep at hand ([Pins](#pins)).
- **More**: every other tool your role opens ([More](#more)).
- **Settings**: always shown, at the bottom.

The usual rules still apply: a tool you may not open, or one of a module that is off, is not shown. Every tool is also in the command palette.

The tools, by section (the sections of **More**):

- **Content**:
  - **Content**: always shown. It holds the lists and documents ([Content](studio/lists-and-views.md#content)).
  - **Media**: always shown ([Media library](#media-library)).
  - **Releases**: always shown, with `content:read` ([Releases](releases.md#in-the-studio)).
  - **Calendar**: for everyone with `content:read`. What is scheduled, planned and published, by day ([Publishing calendar](calendar.md)).
  - **Presentation**: shown when the project or a site has a draft preview URL ([Visual editing](visual-editing.md#the-presentation-tool)).
  - **Translations**: shown when the project has more than one language ([Translations](#translations)).
  - **Trash**: always shown with `content:read`. It holds deleted documents and media files, to restore or delete permanently ([Trash](drafts-and-publishing/trash.md)), and, on their own tabs, the deleted comments, notes and discussions while those are on ([Comments, notes and discussions](drafts-and-publishing/trash.md#comments-notes-and-discussions)). Each item opens on its own page with the deletion facts and a read-only view of the deleted version ([The item page](drafts-and-publishing/trash.md#the-item-page)).
- **Work**:
  - **Inbox**: always shown. What needs you, your updates, your work in flight and **All tasks** ([Inbox](inbox.md)). It has no number: the bell carries the count.
  - **Submissions**: shown when the schema has a [form](forms/submissions.md#submissions) type you may read. It shows the number of unread submissions.
  - **Notes**: when [notes](../self-hosting/modules.md#workspace-workspace-on-by-default) are on, with `content:read`. Notes in notebooks and the pages you work with, in one list ([Notes](notes.md)).
  - **Discussions**: when [discussions](../self-hosting/modules.md#workspace-workspace-on-by-default) are on, with `discussions:read`. The project's forum, with the number of unread discussions ([Discussions](discussions.md)).
  - [Automations](#automations): when the automations module is on, with `automations:read`.
- **Insights**:
  - **Analytics**: when the analytics module is on, with `analytics:read`. It has five tabs: **Overview**, **Requests** (the log, grouped by endpoint, source, caller or another dimension, or live), **Queries**, **Media** (which files are asked for) and **Usage**. Alert rules are in its **Settings** ([Analytics](../self-hosting/analytics.md#the-studio)).
  - [Activity](#activity): with `activity:read`.
  - **Email log**: with `email:read`. Every email the project sent, and the addresses it does not send to ([Email](../self-hosting/email.md#project-settings)).
  - **SEO**: one page with tabs from four plugins, while they are on: **Audit** ([SEO](seo.md#the-seo-page)), **Search insights** ([SEO insights](seo-insights.md)), **AI visibility** ([GEO](geo.md)) and **Share images** ([Share images](share-images.md)). Each tab has its own address. A plugin tool can be a tab of another tool this way ([Plugin API: tabs of another tool](../reference/plugin-api/studio.md#tabs-of-another-tool)).
- **Developer**:
  - **Schema**, with `schema:write`.
  - **Query**, with `content:read`: the [query playground](querying.md#the-query-playground), like Sanity's Vision, with a [visual query builder](querying.md#build-a-query-without-writing-groq).

Pages added by other [plugins](../extending/plugins.md) sit in the section the plugin names, or in Developer ([Plugin API: tools](../reference/plugin-api/studio.md#tools)).

Tools of a [module](#modules) appear only while the module is on for the project.

**Collapse the sidebar** to icons with the button next to **Settings** at its bottom, or with the handle on its right edge. Names show on hover. The Studio remembers the choice in your browser. The command palette has it too: **Collapse the sidebar** or **Expand the sidebar**.

#### More

**More**, below the pins, opens a list of the tools your sidebar leaves out:

- grouped by section (Content, Work, Insights, Developer), plugin tools included;
- a search field at the top (the arrow keys move into the list);
- a count after a tool, such as *Submissions 16 new*;
- a pin button on each tool.

A tool you open from **More** gets a row of its own above **More** while you are in it, highlighted as the open tool. Its pin button (on hover) keeps it in the sidebar. The row goes away when you open another tool.

#### Pins

Pin up to 7 places to keep them in your sidebar, below the role's tools. A pin is per person and project, and is stored on the server, so it follows you to other browsers.

What you can pin, and where:

- **A tool**: the pin button in **More**.
- **A Structure place** (a folder or a list of Content): **Pin to the sidebar** in the item's ⋯ menu (on hover), or **Pin this place** in the command palette while it is open.
- **A view of a type**: **Pin this view** in the view's ⋯ menu or the command palette.
- **A document**: **Pin to the sidebar** in the editor's document menu (**⋯** in the header) or the command palette.

The same entries say **Unpin** when the target is pinned. A pinned row has its own ⋯ menu: **Move up**, **Move down** and **Unpin**. A pin whose target is gone (deleted, or no longer open to you) leaves the sidebar and is listed in **More** under **Unavailable pins**, with **Remove**.

Agents pin and unpin over MCP and HTTP with the saved view kind `pin` ([Saved views](../reference/http-api/datasets.md#saved-views)).

### Appearance: Classic or Calm

The Studio has two looks. They work the same way and differ only in style: **Classic** (the default) has borders, icons and count pills; **Calm** is quieter.

To switch:

1. Open the **Account menu** (your avatar).
2. Choose **Appearance**.
3. Pick **Classic** or **Calm**.

**Appearance** also has the theme (**Light**, **Dark**, **System**) and **High contrast**, a setting of the Calm look. The choice is per person and kept in this browser, like the theme. The command palette has **Switch to the Calm look** and **Switch to the Classic look** too.

What Calm changes, in style only:

- **Surfaces instead of borders** around cards, lists and the sidebar, with fewer icons (no icon before a page title).
- **Counts**: only the bell is a pill. The other counts are quiet numbers, with no dot on the collapsed sidebar.
- **Unread markers**: new submissions are bold, without the dot.

### Page header and width

Every page starts the same way:

1. **The breadcrumb**: where the page sits, such as *Demo site › Settings › API*. Each step is a link up. The page of one item (a release, a deleted document) has the way back to its list instead, such as *← Releases*.
2. **The title**, one sentence on what the page is for, and the page's actions on the right, with the main one last.
3. **The tabs**, when the page has several.

Pages have one of two widths, by what they show:

- **Wide**: a tool's lists, tables, grids, calendars, logs, charts and dashboards (Content, Media, Inbox, Releases, Activity, Analytics; an organization's Dashboard, Projects, Usage and Activity).
- **Narrow**: forms, settings and the page of one item (every section of a project's or an organization's Settings, Server admin and Account; a release, a discussion). A log or chart in a settings area (Server admin › Activity, AI › Usage) is wide.

### Small screens

- Below 1024 px, the sidebar moves into the menu button at the left of the top bar, with the same tools, pins and **More**. On phones, the dataset and site switchers move there too, and Help and Server admin sit under **Server** below the tools.
- On narrow screens, the layout shows one pane at a time.
- On phones, tab strips hide their icons and fade at the edge when more tabs follow. The active tab is scrolled into view.
- Tables that are wider than the screen fade at the edge when more columns follow. Swipe sideways to see them.
- On touch screens, the tree toggles, drag handles and row menus (taxonomies, Structure) get larger tap targets and stay visible.

**Skip to content** is the first stop of the Tab key. It jumps past the top bar and the sidebar.

### Command palette

Press `⌘K` (`Ctrl+K` on Windows and Linux), or click **Search or jump to…** in the top bar, to open the command palette.

Before you type, it lists places and actions, never the documents of the dataset:

- **The screen's actions** come first, under the open document's title or under "3 selected" (see [Actions on the open document or the selection](#actions-on-the-open-document-or-the-selection)).
- **Recent**: the documents you opened last in this project and dataset, up to 8.
  - The list is kept only in your browser (`localStorage`, per user, project and dataset).
  - It is empty in a private window or after you clear site data.
  - It drops documents of types you can no longer read.
- **Go to**: in the sidebar's order, the Dashboard, Content, Media, Releases, Calendar, Relations, Presentation and Translations (when the project uses them), Trash, Submissions (when the project has forms), and **Server admin** for instance admins.
- **Create**: a new document of every type you may create. Singletons are opened from Content.
- **Actions**:
  - **Ask <name>**: the [AI assistant](ai-assistant.md), when you may use it.
  - Invite a member, connect a website and create an API token (project admins).
  - Upload media (with `assets:write`).
- **Settings**: the settings sections you may open.
- **Help**: the documentation, this guide, connecting an AI agent, the [keyboard shortcuts](#keyboard-shortcuts) sheet and what's new.

Typing searches as you go, after a short pause, and groups the results:

- **Pages & settings**: every tool you may open, plugin pages included, with its sidebar section on the right (**Insights**, **Developer**, …). A tab of another tool reads "SEO › AI visibility". It also lists:
  - places in a custom [Structure](structure.md);
  - every settings page and tab (`tokens`, `backups`, `webhooks`, …);
  - Submissions of each form;
  - for instance admins, every [Server admin](studio/server-admin.md#server-admin) page (`Server admin › Firewall`).
- **Types**: the document types you may read.
- **Documents**: every document on the server that you may read, drafts included, found by [search](search.md).
  - It matches the text of every field the schema weights for search, Portable Text included. The last word matches as a prefix (`hello wor` finds *Hello world*), accents are folded, and a typo is corrected when nothing else matches.
  - It shows up to 50, the best match first, with the matched words of the text under the title (from 640 px). A document id typed as it is opens that document. Form submissions are found by title, slug and id.
  - While the search index is being updated (after a large import or a schema change), it says that some documents may be missing for a moment.
  - A document with a [featured image](content-modeling/fields.md#featured-image), or a preview image, shows it as a thumbnail instead of the type icon.
- **Submissions**: form submissions, only when you may read them. Selecting one opens it in [Submissions](forms/submissions.md#submissions). Documents of other [private types](access-control/private-content.md#private-types), such as the demo's handbook pages, are under **Documents** when you may read them.
- **Actions**:
  - **Ask <name>: "…"** sends the typed text as a question to the [AI assistant](ai-assistant.md).
  - Create a document, and the common actions above.
  - Add a webhook or a CORS origin, or start a new release.
  - Switch the theme, the dataset or the project.
  - **Run "…"**: a manual [automation](automations/studio.md#run-one-by-hand) that runs without a document. Type `run` or its name. A dialog asks for its inputs and follows the run. Only with `automations:run`.
- **Help docs**: the best matches in the documentation, with the same search as [Help](#help).

The matched words are highlighted. The first result is selected as the results arrive. `↑` and `↓` move, `↵` opens and `Esc` closes. On phones the palette takes the full width and the type column narrows. An action with a shortcut shows its keys on the right.

From 1024 px wide, `→` on a document (a search result or a recent one) shows a preview beside the list: its type, status, last edit, image, description, slug, ID, validation and how many documents reference it. `↑` and `↓` move the preview with the selection, and `←` closes it. The preview loads only the document you point at. On narrower screens there is no preview.

#### Actions on the open document or the selection

With a document open in the editor, the palette lists what you can do with it first, under its title:

- Publish (or Schedule, when its published date is in the future), Schedule…, Add to release…;
- Copy link (the document's address in the Studio) and Copy document ID;
- **Run AI action: …**: each saved [AI action](ai-instructions.md#saved-ai-actions) of its type, the same run as the ✨ menu;
- **Delegate to …**: each [custom agent](ai.md#custom-agents) that is on (the AI agents module). The Run dialog opens with a task that names the document;
- Unpublish, Discard changes, Duplicate, History, Validation, Referenced by, Inspect, Comments, Save as template…, Share…, Export…, the visibility actions and Delete.

With documents selected in a list or a database, it lists the selection bar's actions under "N selected": Publish, Unpublish, Add to release…, Set a field…, Run AI action…, Export JSON and Move to Trash…. Each opens the same dialog as the bar, with its dry run.

The palette offers an action only when you can run it now, with the same checks as the menu: a viewer sees no Publish, and a document with nothing to publish has none either. Before you type it shows the first eight; type to find the others. The document menu and the selection bar are built from the same list of actions, so the three never differ.

Agents reach the same actions over [MCP](../reference/mcp-tools.md): `publish`, `unpublish`, `discard_draft`, `schedule_document`, `add_to_release`, `run_document_actions` (duplicate, visibility), `delete_document`, `run_ai_action`, `start_ai_run` and `run_bulk_action` for a selection. Export, Share (a preview link) and Save as template have tools of their own (`export_dataset`, `create_preview_link`, `create_template`). Copy link, Copy document ID and opening a panel (History, Inspect, Comments) are Studio-only.

The Studio has one palette. Outside a project (an organization's pages, Server admin, Help, Account) `⌘K` or the search button in the top bar opens the same palette, without the things that need a project: documents, types, the project's tools and settings. Before you type, it lists:

- **Organization**: Projects, All organizations (when you have several) and Organization settings.
- **Go to**: Account settings, Connections and Help.
- **Server admin**: Server admin itself and every Server admin page, for instance admins.
- **Projects**: open any of your projects.
- The theme switch.

Typing searches these places and the Help docs. Inside a project the same places are a search away: type "server admin", "account" or a project's name.

Private types never appear before you type. These are form submissions and other types with `visibility: "private"`. They are not in Recent, not in Create and not shown as links. The document search runs on the server with your access, like every other read. A [custom role](access-control.md) sees only the types in its read scope, and private documents reach only people who may read them.

### Peek

A peek shows a document without leaving the list you are in. It works in:

- the Inbox's **All tasks** (agent drafts and failed schedules);
- a release's documents;
- the Calendar.

Content has no peek: a document opens in the editor beside its list.

To open it:

- Focus a row (`J`, `K`, `Tab` or the arrow keys) and press `Space`.
- Or point at a row and click the eye button on its right.

The card shows the title, the type, the status, when it was last edited, up to six short fields, its validation and how many documents reference it. It has two actions:

- **Open** opens the document in the editor.
- **Publish** publishes the draft. It shows only when you may publish the type, and it is greyed out, with the reason, when there is nothing to publish or the draft has validation errors. Publishing runs the same checks as the editor.

Keys while it is open:

- `Space` on the same row closes it; on another row it shows that row.
- `J` and `K` move to the next and previous row, and the peek follows.
- `Esc` closes it.

The peek sits on the right of the screen, and the list stays usable while it is open.

The peek reads the document with your access, like the editor. A type you may not read has no eye button, and `Space` does nothing on its rows.

### Undo and instant changes

Small changes show at once, before the server answers:

- a submission's status and assignee;
- moving a card on a board, a page in the page tree or an entry on the Calendar;
- renaming a page;
- switching a webhook on or off.

The server checks each change as usual. When it refuses one, the screen goes back to how it was and a message says what failed and why.

After a change that can be reversed, the message offers **Undo** for about eight seconds. `⌘Z` runs the same Undo while the message shows, except in a text field, the editor's form or a dialog. Undo works for:

- moving a document, page, note, discussion, comment or files to the Trash (they come back from the Trash);
- a submission's status and assignee;
- a board move, a page tree move, a page rename and a Calendar move;
- resolving or reopening a comment thread;
- a webhook switch;
- deleting a step in the automation builder.

Some actions have no Undo, because they cannot be taken back:

- **Publishing.** Webhooks, deploy hooks and the website may already have used the published version. Unpublish or restore a revision from History instead.
- **Deleting forever**, in the Trash or for submissions.
- **Sending an email** and **AI runs**.

### Preloading

When you point at a row, or move the focus to it, the Studio reads what opens next after a short pause:

- a document in a list, in All tasks, in a release or on the Calendar;
- a type's views in Content;
- a release in the release list.

Opening it then shows the content at once. Only what you may read is preloaded.

### Modules

[Modules](../self-hosting/modules.md) are parts of Separe's core that you switch on or off. Plugins are extensions with their own versions and settings. Both are switched on one page with the same layout at every level: **Server admin › Modules & plugins** for the server, **Modules & plugins** in an organization's settings, and **Settings › Modules & plugins** in a project.

- **On by default**: AI (Server admin › AI, Settings › AI, the assistant and the ✨ AI assist menus), forms and Submissions, and discussions.
- **Off by default**: AI agents, automations, notifications (rules, digests and the chat app), the firewall, the translation workflow, analytics, user profiles, comments, notes and feeds.
- **Not modules**: email providers, Presentation, server backups, the publishing calendar, type locks and preview links are core. The magic link, answering other servers' reachability checks and client details are switched on their own pages ([Not modules](../self-hosting/modules.md#not-modules)).

An instance admin turns them on or off in **Server admin › Modules & plugins**. Each module's **Details** there says what keeps working while it is off, and turning one off asks first. An organization's administrator or a project admin can turn one off for their projects.

While a module is off, the Studio shows no sidebar entry, settings section or tab for it, in the project or in Server admin. A page of the module opened by its URL says the module is off, with **Turn on** for those who can.

A module's screen has one layout: its title, then a row of tabs. A module with settings of its own has them as the last tab, **Settings**, for the people who may change them: Analytics, Activity and Translations. Settings that have their home in project Settings stay there, and the screen links to them: **Email log** has **Delivery settings**, which opens **Settings › Email**. A tab's count shows only when it is above 0.

To see a project's modules, read the project. Its `modules` list has `enabled` and `source` for each module:

```http
GET /v1/projects/:projectId
```

### The same controls everywhere

A control that does the same job looks and works the same on every screen:

- **The way back**: a detail page (a run, a job, a backup, a plugin) has **← and the screen above** over its title. It keeps the list's search and filters.
- **Copy**: a copy button turns into a check and says **Copied**; one without text names what it copies when you point at it.
- **Search**: every search box has the magnifier at its start. In the main list of a screen, <kbd>/</kbd> jumps to it.
- **Languages**: a language is its code, then its name (**DE** Deutsch), in every language list and menu. The editor and the page tree share one language picker.
- **Times**: a relative time (*5 minutes ago*) shows the full date and time when you point at it.
- **States**: a state has one colour everywhere: green for done or live, amber for something to look at, red for a failure, blue for in progress, violet for waiting on someone.

### When something goes wrong

Every error and state screen has the same layout: a small icon, a title, one sentence that says what happened and what to do, and the next step as a button. Red is only the icon of something that broke.

**The whole Studio.** When the project cannot open, the Studio shows one card in the frame of the sign-in pages:

- **Cannot reach the server** or **The server ran into a problem**: the server is down, restarting or answered with an error. **Try again** loads the project again without reloading the page. While the page is visible, the Studio also tries again by itself after 5, 10, 20 and 40 seconds and then every minute, so it recovers when the server is back.
- **You are offline**: the browser has no connection. The Studio goes on as soon as it is back.
- **Project not found**: no project with that id, or one you are not a member of (the server answers both the same way). **All projects** lists the ones you can open.

**Details** under the buttons shows the error code, the HTTP status, the server's request id, the address, the time and the Studio version. **Copy details** puts them on the clipboard for your administrator or a support request. The request id matches the `X-Request-Id` header and the server log.

**A screen.** A screen whose list or panel cannot load shows the same state in its place, with **Try again** and **Details**. The rest of the Studio keeps working. Other states have their own words and next step:

- **Page not found**: no screen at this address. **Go to the dashboard** or **Help**. An unknown section of Settings, Server admin or organization settings shows it inside that page, with the way back to it (for example **Go to Settings**).
- **This screen stopped working**: the Studio itself broke while drawing a screen. **Reload the screen** tries once more; going to another screen works as usual.
- **The Studio was updated**: a part of the Studio could not download, usually because a newer version is on the server. **Reload the page**.
- **Your role cannot open …**: names the permission it needs; ask a project owner or admin ([Permissions](../reference/permissions.md)).
- **… is off**: the screen of a [module](#modules) that is off, with **Turn on** for those who can.
- **Document not found** and **Release not found**: it was deleted, or the link is outdated.
- **Nothing matches**: a search or filter found nothing. It names the search, and **Clear search** (or **Clear filters**) shows the whole list again.
- **This link does not work**: a sign-in link, a password reset, an invitation, an email confirmation or a confirmation of a risky action that is invalid, expired or used. It says how long such a link works and how to get a new one.

**A failed action.** When a save, a check or a run fails, a compact note appears where you acted. It shows:

- the server's message;
- the error code, in grey;
- the hint, which says what to do next;
- **Details** with **Copy details**, as above;
- **Try again** where trying again makes sense.

What you typed stays in the form. Red is only on the note's icon.

**A plugin.** When a plugin's part of a screen breaks, only that part shows **The "…" plugin stopped working**, with where it broke, **Try again** and **Details** for the plugin's author. The rest of the screen keeps working. Plugins that failed to load on the server are listed in Server admin and Settings › Modules & plugins, each with its code, message, hint and **Details**.

**Offline.** When the connection drops, a quiet bar at the top of the content area says **You are offline. Changes wait until the connection is back.** Lists and placeholders say that they are waiting. The bar also shows **Cannot reach the server** when requests get no answer while the browser is online. When the connection is back, the bar goes away and the screen refreshes its data. Screen readers announce the bar as a status.

While the Studio loads, it shows the Separe mark, faded, and **Loading**.

## Organizations

An **organization** groups projects and the people who work on them. Every project belongs to exactly one. Your organization role (**Administrator**, **Developer** or **Member**) is separate from your role in each project ([Permissions: organization roles](../reference/permissions.md#organization-roles)).

<a id="one-organization"></a><a id="several-organizations"></a><a id="organization-settings"></a>The Studio's organization screens: the organization home, the switcher and **All organizations** when the server has several, **Organization settings**, and the simpler Studio of a server with one organization. They are in [Organizations › In the Studio](organizations.md#in-the-studio).

## Help

Open **Help** from the account menu, from the command palette, from the shortcuts sheet (`?`), or at `/admin/help`. It shows this documentation inside the Studio. The server reads it from its own `docs/` folder at request time, so it always matches the version you are running.

- The left column has two parts. **Using the Studio** is the user manual: one short page per task, for the people who write and publish. **Developers and self-hosting** has every other section, plus the changelog and the releases.
- The Help home shows a few pages of each part to begin with. Every other page is in the left column.
- **What's new** on the Help home lists the latest release's highlights, with links to its detailed notes and to the changelog. The [changelog](../../CHANGELOG.md) has a few lines per release; [Releases](../releases/README.md) has the detailed notes of each one, with every migration step.
- **Search the docs** (or press `/`) searches every page by heading and text, and jumps to the matching section.
- On a wide window each page lists its sections in a rail on the right. A page's own **On this page** list shows only when the rail does not.
- Each page shows above it when it was last updated. That is the date of its last content change, which every page carries in its front matter.
- Pages render tables, highlighted code with a copy button, Mermaid diagrams and callouts.
- Links between pages stay inside the Studio. Links to source files show the repository path.
- Inside a project, **Help** opens the page about the current screen: the manual's page where there is one, otherwise the guide. A post opens [Create and edit content](../manual/create-and-edit.md), the Calendar opens [Schedule a post](../manual/schedule.md), Schema opens [Content modeling](content-modeling.md).
- Inside a project, **Welcome and tour** on the Help home opens the welcome again, takes the tour, or starts over ([Your first minutes](#your-first-minutes)).

## Your first minutes

The first time you open a project, the Studio welcomes you. It shows once per person, on any device. Someone invited to a project sees it after accepting the invitation.

The welcome is one step: what you do in this project and two or three places to start. The Studio picks it from your permissions; it asks nothing:

- **Editor**, who writes content: Content, Media and the editing guide.
- **Developer**, who may change the schema: Schema, Query and Settings › API.
- **Admin**, who administers the project: Members, the Getting started checklist and Settings.

Developers and admins also get **Connect your agent**. It opens the Connect an agent dialog with a choice of client: pick Claude, Cursor, Codex, ChatGPT or another MCP client, copy its snippet and run it ([Connect an agent](../getting-started/connect-an-agent.md)). The agent signs in as you, with your role, and writes drafts; people publish.

**Get started** or a place to start closes the welcome. **Esc** skips it.

The tour is in Help. **Help › Welcome and tour › Take the tour** shows five stops on the real screen, one sentence each:

1. The project switcher.
2. **Content**.
3. **Ask**, the assistant.
4. **Inbox**: what needs your decision, your notifications and your work in flight. When the sidebar is not on screen, the tour shows Search, which opens the Inbox.
5. **Help**: the Account menu, where Help is.

Use **Next** and **Back** or the arrow keys. **Esc** or **Skip tour** ends it. A stop whose control is not on screen is left out: the Ask button with the AI module off, or the sidebar on a narrow window.

To see the welcome again:

- **Help › Welcome and tour**: **Show the welcome**, **Take the tour**, or **Start over** (the welcome shows again at your next visit, on every device).
- A project admin: **Settings › Members**, the member's **⋯** menu, **Show the welcome again**.

What you have seen is stored on the server, per person:

```text
GET    /v1/auth/onboarding
PATCH  /v1/auth/onboarding
DELETE /v1/auth/onboarding
DELETE /v1/projects/:projectId/members/:userId/onboarding
```

Details: [Accounts › Welcome and tour](../reference/http-api/accounts.md#welcome-and-tour).

## Dashboard

**Dashboard**, at the top of the sidebar, is built from widgets. It follows your role: you see the widgets your permissions and the project's modules and plugins allow ([Dashboards](dashboards.md)). Each one is a card with a link to its full screen. A project admin can arrange it with **Edit dashboard**: sections, widgets, widths and settings, and the Saved view and Text widgets ([Arrange the project dashboard](dashboards.md#arrange-the-project-dashboard)). The built-in dashboard puts what an editor needs first. In order:

1. **Needs you**, when something waits for you: the Inbox's count and its first items.
2. **Recently edited**: the last eight documents with their status. **Open content** opens Content.
3. **Getting started**: the next setup step, with one button that does it. A new project lists every open step below it. Once half of the steps are done the card is compact: the other steps are behind **Show all steps** ([Getting started checklist](projects.md#getting-started-checklist)).
4. A banner when documents cannot be published yet: a required field is empty, or a value no longer fits after a schema change. Each row names the document type and the field, and opens the document.
5. **Submissions**, when the project has forms: the number of new submissions and the three forms with the most new ones. **Open Submissions** shows the rest.
6. **API, last 7 days**, with Analytics on and `analytics:read`: requests, error rate and p95 latency. **Open analytics** opens Analytics.
7. **Recent activity**, with `activity:read`: the project's last five events. Each opens its detail on the [Activity](#activity) page.
8. **Project health**, for project admins: what needs fixing, such as failing emails, webhooks or backups. Each issue opens the screen that fixes it.
9. **Backups**, for project admins: the last snapshot, the next run and failing schedules. **Backups** opens Settings › Data › Backups.
10. **Webhook deliveries**, for admins of a project with webhooks: the last deliveries of every webhook, such as a deploy hook. A delivery that waits for more changes says when it goes out; a failed one shows the receiver's status. **Webhooks** opens Settings › API › Webhooks ([Webhooks: see what was sent](webhooks.md#see-what-was-sent)).
11. The widgets of plugins.

**Quick links**, the project's shortcuts to its screens, other Studio pages and websites, is not on the built-in dashboard: project admins add it in **Edit dashboard** ([Quick links](dashboards.md#quick-links)).

On a desktop the built-in widgets fill two columns; **Getting started** and the banner take the full width. An arranged dashboard uses a grid of 12 columns, and each widget takes its width. On a phone the widgets are one column, in the dashboard's order.

The header has no shortcut buttons: Content, Media and the other screens are in the sidebar. The document counts per type are in **Content**.

## Media library

**Media** shows every file in the dataset: images, SVGs, PDFs, documents, video, audio and archives. See [Media library](images-and-media/library.md#the-library) for details.

It has three views:

- **Grid** and **list**: each file with name, kind, size, dimensions, upload date and usage (the number of documents that use it).
- **Storage**: what takes space ([Storage overview](images-and-media/library.md#storage-overview)). It shows the storage used, unused files and images without alt text, each with **Show**. It also shows storage by kind, growth over the last 12 months, the largest files and storage per dataset. With `files:manage`, **Storage by source** adds the files outside the library.

From 1024 px the **Media** pane sits next to the app navigation, like the Content pane: the library's folders, with **New folder** and the collapse button in its header ([Browse folders](images-and-media/library.md#browse-folders)). The library is to its right.

**Library** and **Other files** switch at the top, for people with `files:manage` (project owners and admins, and custom roles that grant it). **Other files** lists the comment attachments, form uploads and files of private documents of the dataset, with filters, previews, a ZIP download, **Copy to library**, **Delete** and the **Orphaned files** report ([Other files](images-and-media/other-files-and-privacy.md#other-files)).

### Work with files

- **Upload**: drag files onto the page, click **Upload**, or use **Import → From a URL…**. PDFs and videos get a preview image made in the browser.
- **Filter**: by kind (chips with counts), **Uploaded** (today, 7 days, 30 days, this year, or a range in the calendar), usage, tags, uploader, file type and **Missing alt text**. You can also search and sort. Filters are kept in the URL.
- **Select**: use a file's checkbox, Ctrl/⌘-click, Space, Shift-click or Shift+arrows. The selection bar can:
  - tag the files;
  - download them as a ZIP;
  - export them as an archive ([Export and import documents](studio/lists-and-views.md#export-and-import-documents));
  - delete them. Files in use are listed first.
- **Pickers**: image and file fields use the same filters. A picker opens a file's quick look with a **Use this file** button.

### A file's page

Click a file to open its page, `/media/<assetId>`. **Back to the library** (or Esc) returns with the filters and scroll position kept. ← and → move between the files of that list.

- **Left:** a zoomable preview by kind, then the tabs **File** (facts and EXIF), **Usage** (the documents, **Replace file**, **Delete**), **URLs and sizes** (a transform builder and snippets), **Versions**, **History**, **Similar** and plugin tabs.
- **Right:** **Details**, in sections: alt text per language, title, description and tags, credit and licence, the default focal point and crop, and **Optimization** for images. One **Save changes** (⌘S) writes them.
- **AI:** the **AI** menu (**Fill missing metadata** and each action) and the ✨ next to the fields propose values for review; accepted values go into the form until you save.

Image fields and pickers open the same view as a **quick look** dialog, with **Open the full page** (and **Use this file** in pickers). Details: [The file page](images-and-media/library.md#the-file-page).

The library and the open file update live when files change elsewhere. Unsaved edits are kept, with a note.

## Schema

**Schema** shows the deployed content model: every type, its fields and its code. The schema itself usually lives in the site's `separe.config.ts`. Deploy it from the site's code ([Content modeling](content-modeling/deploying.md#deploying-the-schema)):

```bash
npx separe schema deploy
```

![The Schema screen: document types grouped like Content on the left, the Blog post type with its chips and its fields as a tree](../images/studio-schema.png)

- **Owner**: one row under the title says who owns the schema.
  - **Edited live** (new projects start here) means the Studio, agents (MCP `upsert_type`) and the API change it directly. Until the first type exists, the row also says that a website with a repository can run `separe schema deploy` instead: the first deploy makes the code the owner.
  - **Managed in code** names the deploy commands.
- **The list of types** (left; on a phone, **All types** opens it):
  - **Document types** are grouped like Content: the folders of the Content structure with their counts, then **Other types** for types no Structure item opens. Folders of private types start folded.
  - **Taxonomies** and **Object types** have their own sections. Object types that plugins add are listed per plugin.
  - **Find a type** filters by title, name and description.
  - Private types show the lock.
  - Keyboard: <kbd>↑</kbd> <kbd>↓</kbd> move between rows, <kbd>←</kbd> <kbd>→</kbd> fold and open a folder.
- **A type** shows its icon, title, name and description.
  - Chips say what the type is: Notion-style page, Page tree (and its depth), One per site or Singleton, Private, Website form, One document per language or Translated per field, Featured image, Publishing dates, No scheduling. Hover or focus a chip for what it means.
  - An object type says which types use it.
  - One primary action: **Edit fields** opens the [type builder](#edit-a-types-fields). On a schema managed in code it is **Open in builder**, read-only.
  - The **⋯** menu has **Open in Content** (its documents) and **Show code**.
  - **Data check** shows as a button only while stored documents hold data the schema does not describe; otherwise it is in the **⋯** menu.
- **Fields** are a tree:
  - Each row has the field kind's icon, the title and the name, and the type in words: "Reference → Page, Blog post", "List of Hero, Features", "Rich text with Image", "Select · 5 options". Click **5 options** to see them.
  - Rules are compact: **required**, `max 160`, `unique`, a pattern. Icons mark localized, conditional, read-only and hidden fields.
  - Objects and the kinds of items a list holds open under their field, with guide lines. Click the arrow to fold or open them, or use **Expand all** and **Collapse all**.
  - Groups (the editor's tabs) are sections. Fieldsets fold like in the editor.
  - Fields that an option adds are marked: **Page tree** (`parent`, `order`), **Notion-style** (`icon`, `cover`), **Featured image** and **Primary item**. A field whose type comes from a plugin shows the plugin.
- **Show code** (in the type's **⋯** menu, and the builder's **Code** tab) shows it as `defineType`, or `defineForm` for a form, highlighted and with line numbers.
- **Code**: the whole schema as a `separe.config.ts` module with `defineType` and `defineForm`. It is the same file that `separe schema pull` writes:

  ```bash
  npx separe schema pull --out schema.ts
  ```

- **Forms**: a form opens as a card. See [Forms](forms.md#who-owns-what-code-and-the-studio).
  - It shows its fields and rules.
  - It shows the endpoint and embed code: server, Next.js, HTML, fetch, and a write-only token.
  - It shows its settings (notifications, allowed websites, retention, captcha, statuses, rate limit, redirects), with **Edit settings**.
  - The settings are editable under either owner. The fields are read-only ("Fields defined in code") unless the schema is edited live.
- **Edit in the Studio** (admins): takes a project without a repository over for live editing. A dry run first says what changes hands.
- **Edit JSON**: while the schema is edited live, admins and members with `schema:write` get this tab. It shows the whole schema as JSON, with live meta-validation and exact error paths. See [Content modeling: evolving a schema](content-modeling/deploying.md#evolving-a-schema).
  - **Save** first shows the change list and the impact on existing documents: how many would fail, with samples.
  - **Save anyway (force)** is asked for only when existing documents would fail validation.
- **Manage in code**: hands the schema back to code.

### Add a document type

**Add document type** on the Schema screen builds a type step by step: name, kind, options, fields, then the generated code and the server's check. On a schema edited live, **Create type** saves it. On a schema managed in code, the first step says that it ends with the code to paste, and offers admins **Edit in the Studio** for a project without a repository. The steps: [Content modeling › Create a type in the Studio](content-modeling/studio.md#create-a-type-in-the-studio).

![The Add document type wizard at the Fields step of a Notion-style type: title, status, owner, tags and body](../images/studio-schema-wizard.png)

### Edit a type's fields

**Edit fields** on a type opens the type builder, full screen, with the tabs **Fields**, **Settings**, **Preview** and **Code**. It adds, reorders, nests and renames fields, sets the type's options, and saves after the server's review. On a schema managed in code, for a plugin's type or without `schema:write`, it reads **Open in builder** and is read-only.

![The type builder: the fields of Blog post grouped by tab, and the settings of one field](../images/studio-type-builder.png)

The arrow next to **Add document type** adds a **Taxonomy**, a **Reusable field group** and, with AI, **Describe a type with AI**. Everything the builder does, step by step: [Content modeling › Build types in the Studio](content-modeling/studio.md#the-type-builder).

### Data check

A schema change never removes content, so documents can keep data the schema no longer describes. The Schema screen shows where.

- A notice under the header counts the affected documents per dataset.
- The list of types shows a count next to each affected type.
- **Data check**, a tab of the type builder, lists the affected documents of a type with their issues and stored values, per dataset.
- **Clean up…** resolves one kind of issue and **Clean up all…** every kind. Both show a dry run first.
- The review before a schema save says what the change would leave behind.

[Data integrity](data-integrity.md#in-the-schema-screen) describes the kinds and how a clean-up writes.

## Taxonomies

Taxonomies appear in their own folder of the Content area, as a tree. See [Taxonomies](taxonomies.md#manage-terms-in-the-studio).

- Drag to reorder and nest terms.
- Rename terms inline.
- See usage counts.
- Merge terms.
- Import or export CSV or JSON.

References to a taxonomy use a searchable tree picker.

## Translations

**Translations** is in the sidebar when the project has more than one language. Its title is above one row of tabs:

- **Status** (`translations/status`): for types with document-level translations, a matrix of source documents × languages. Each cell is *up to date*, *outdated* (the source changed after the translation) or *missing*. Links open or create each translation. See [Localization](localization.md#translation-status).
- **Jobs** (`translations/jobs`): bulk translation jobs. **Translate** starts one. See [Localization](localization.md#jobs).
  - A job opens on a page of its own, `translations/jobs/<id>`: its progress, languages and provider, and every document with its status, segments, memory hits and glossary issues.
  - **Accept**, **Publish…** and **Reject** decide a translation in review right there, like the **Review** tab. Accept keeps it as a draft; an accepted draft can be published here later. **Cancel job**, **Resume** and **Review all** are in the header.
- **Review** (`translations/review`): translations waiting for a person. The tab shows how many wait.
- **Glossary** (`translations/glossary`): terms every translation keeps the same, or never translates.
- **Dictionary** (`translations/dictionary`): the website's UI strings per language. Click a key to open its page and edit its text in every language. See [Localization](localization.md#ui-dictionary).
- **Settings** (`translations/settings`, admins): the default provider of a job, and whether each provider is ready.

Jobs, Review, Glossary and Settings are the translation module. They show only while it is on.

## Activity

**Activity** answers "what happened": who created, changed, published or deleted what, when, and how. It is in the sidebar's **Insights** section, next to Analytics, and needs `activity:read`, which admins have. `/agents` opens it filtered to agents and API tokens.

<a id="event-detail"></a>The timeline, its filters, an event's page, live mode, export, the archive and the settings tab: [Activity log › In the Studio](activity.md#in-the-studio).

## Automations

**Automations** runs steps when something happens: a document is published, a form arrives, a date passes, a schedule fires, someone clicks a button or an agent calls it. It is in the sidebar's **Work** section, with the automations module on and `automations:read`. Every automation is JSON, so agents read and write it with the same rules (`upsert_automation`, `test_automation`).

The list, the builder's canvas, steps, JSON and settings views, testing, versions, runs and alerts: [Automations › In the Studio](automations/studio.md#in-the-studio). **Run automation** in the document editor's `⋯` menu runs a manual automation on the open document ([Run one by hand](automations/studio.md#run-one-by-hand)).

<a id="tasks"></a>

### All tasks

**All tasks**, a tab of the [Inbox](inbox.md#all-tasks), is one queue for everything that waits for a person: every task of the project, open and closed. Open it from the Inbox, from ⌘K ("All tasks"), or with `G` `T`; what waits for *you* is the Inbox's **Needs you**. Details: [AI agents: Tasks](ai-agents.md#tasks) and [Tasks and approvals](automations/studio.md#tasks-and-approvals).

Its views, picked with **View**:

- **All**: every open task in one table.
- **AI proposals**: what AI agents wait for you to decide: proposals with a field diff (apply some fields, edit before you apply), held calls, requests and proposed instructions, grouped by run. `J`, `K`, `A`, `R` and `E` triage it from the keyboard ([AI proposals](ai-agents.md#ai-proposals)).
- **Agent drafts**: what tokens and AI actions changed in drafts. **Approve** keeps the change, **Reject** undoes it, **Publish…** makes the draft live.
- **Requests**: tool calls an agent policy holds for approval. **Approve** runs the call as the agent. **Reject** drops it.
- **Automations**: approval steps, while the automations module is on.
  - It has **For me**, **All open** (with `automations:read`) and **Closed**.
  - **Approve** and **Reject** open a dialog with the task's form and a comment. The waiting run then continues.

The open tasks you may decide count in the Inbox's **Needs you**, the number on the bell. The document editor shows a card with **Approve** and **Reject** for open automation tasks about the open document.

## Keyboard shortcuts

Press `?` anywhere to see every shortcut in a sheet, grouped like the lists below. Its search field filters them by name, key or place. Menus, tooltips and the command palette show the keys of an action next to it.

`⌘` is `Ctrl` on Windows and Linux. Shortcuts with `⌥` (`Alt`) match the key, not the character it types, so they work on every keyboard layout. `AltGr` never triggers them.

Single keys (`J`, `X`, `/`, `G` then a letter) never fire while you type:

- in a text field, a text area, a select or the Portable Text editor;
- anywhere in the document editor's form;
- while a dialog or a menu is open.

`G` then a letter means: press `G`, then the letter within a second and a half.

### General

| Shortcut | Where | Action |
|---|---|---|
| `⌘K` | anywhere | Open the command palette |
| `?` | anywhere | Show the keyboard shortcuts |
| `⌘J` | anywhere | Open or close the [AI assistant](ai-assistant.md) |
| `/`, `⌘F` | the assistant's conversation list | Search the conversations |
| `⌘Z` | anywhere but a text field, the editor's form or a dialog | Undo the last action while its Undo toast shows |

### Go to

| Shortcut | Where | Action |
|---|---|---|
| `G` then `D` | in a project | Go to the Dashboard |
| `G` then `C` | in a project | Go to Content |
| `G` then `M` | in a project | Go to Media |
| `G` then `R` | in a project | Go to Releases |
| `G` then `I` | in a project | Go to the Inbox |
| `G` then `T` | in a project | Go to All tasks (in the Inbox) |
| `G` then `S` | in a project | Go to Settings |

A screen you may not open has no shortcut.

### Lists

| Shortcut | Where | Action |
|---|---|---|
| `/` | lists, Submissions, Help | Focus the search field |
| `J` | lists, database table, Submissions, an analytics request, All tasks › AI proposals | Next item |
| `K` | lists, database table, Submissions, an analytics request, All tasks › AI proposals | Previous item |
| `X` | document list, database table, lists with a selection, Submissions | Select or unselect the item |
| `F` | document list, the other lists, Submissions | Open the filter |
| `Space` | All tasks, a release, Calendar | Peek at the focused document; again to close it |
| `Esc` | an open peek | Close the peek |
| `U`, `Esc` | an analytics request | Back to the list |
| `↑`, `↓`, `Home`, `End` | a focused list or table | Move between rows |
| `A` | All tasks › AI proposals | Approve the focused item (a proposal: its ticked fields, with your edits) |
| `R` | All tasks › AI proposals | Reject the focused item, with a reason |
| `E` | All tasks › AI proposals | Edit the focused proposal or instruction before you approve it |
| `1`–`9` | Submissions | Set the status of the open submission |

In the document list `J` and `K` open the next and previous document. While you select documents they move the focus instead, and `X` selects the focused one.

A database table, such as a list opened full width, has the same keys, but `J` and `K` move the focus between the rows, as `↑` and `↓` do. `↵` opens the focused document and `X` selects it. On a checkbox cell, `Space` ticks the box.

### Command palette

| Shortcut | Where | Action |
|---|---|---|
| `↑`, `↓` | command palette | Move between rows |
| `↵` | command palette | Open the row or run the action |
| `→`, `←` | command palette | Preview the selected document; close the preview (from 1024 px wide) |
| `Esc` | command palette | Close the palette |

### Editor

| Shortcut | Where | Action |
|---|---|---|
| `⌘S` | editor | Save now (flush autosave) |
| `⌘↵` | editor | Publish (in a Portable Text field: open [writing mode](studio/editor.md#writing-mode)) |
| `⌘⌥I` | editor | Open or close [Inspect](studio/editor.md#inspect) |
| `↑`, `↓`, `→`, `←`, `↵` | Inspect › JSON tree | Move, open and close, fold |
| `/` | writing mode, empty line | Insert a heading, list or block |
| `Esc` | writing mode | Close the open menu, then writing mode |
| `⌘C`, `⌘V` | page-builder section card | Copy and paste the section as JSON |
| `⌘D` | page-builder section card | Duplicate the section |
| `↵`, `,` | tag inputs | Add a tag |
| `Backspace` | empty tag input | Remove the last tag |

### Pages and databases

| Shortcut | Where | Action |
|---|---|---|
| `↵` | collapsed desk pane | Expand the pane |
| `←`, `→` | focused pane edge | Resize the pane |
| `⌘\` | Notion-style type | Hide or show the page sidebar |
| `F2` | page sidebar row | Rename the page |
| `→`, `←` | title cell of a table with Sub-pages | Expand or collapse the row |
| `↑`, `↓`, `←`, `→` | database table | Move between cells |
| `↵`, `F2` | database table | Edit the cell; Enter on the title or a read-only cell opens the document |
| `Space` | checkbox cell of a database table, board card | Tick a checkbox cell; pick up or drop a card (arrow keys move it) |

### Media

| Shortcut | Where | Action |
|---|---|---|
| `←`, `→` | file details | Previous and next file |

### Automations

| Shortcut | Where | Action |
|---|---|---|
| `⌘S` | automation builder | Save the draft |
| `$`, `⌃Space` | expression field | Complete `$trigger`, `$steps`, `$vars`, `$item` |
| `↑`, `↓`, `⌥↑`, `⌥↓` | automation steps view | Move between steps; reorder a step |

### Settings

| Shortcut | Where | Action |
|---|---|---|
| `⌘S` | a page with a Save bar | Save the changes |
| `Esc` | type builder | Close the field panel |

## Developing the Studio

The Studio is a separate Vite package in `admin/`:

```bash
npm run dev:admin       # Vite on http://localhost:5173/admin/, API proxied to :4400
npm run build:admin     # type-check and build into admin/dist, served by the server at /admin/
```

See [CONTRIBUTING](../../CONTRIBUTING.md#studio) and [`admin/README.md`](../../admin/README.md).
