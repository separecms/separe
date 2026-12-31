---
updated: 2026-12-31
---

# Studio: Settings and your account

The project's **Settings** and their sections, your own **Account**, and seeing the Studio as another user.

In the Studio: [Sign in, two-factor and your account](../../manual/sign-in-and-account.md).

The tour of the other screens, and the list of these pages, is on [Studio](../studio.md).

**On this page**

- [Account](#account)
- [See as another user](#see-as-another-user)
- [Settings](#settings)

## Account

**Account** (`/admin/account/<section>`) is your personal dashboard. Open it from the account menu (**Account**, or **Profile** for that section) or with `⌘K`. It uses the settings layout: the sections are listed on the left from 768 px up, and in an **Account /** picker on phones. `/admin/account` opens the Overview. On a server with one organization there is no Overview: `/admin/account` opens **Profile** ([One organization](../studio.md#one-organization)).

- **Overview** (servers with several organizations): you as others see you, status tiles and your places.
  - The card on top shows your picture, name, pronouns, job title, email, when you joined and your last sign-in. With the profiles module on it adds your bio, your links and who sees your profile, or asks you to complete it. **Edit profile** opens Profile.
  - The tiles show two-factor authentication, active sessions and your agent connections. Each opens its section.
  - **Organizations** lists yours with your role and project count. **Projects** lists the projects you can open with your role.
- **Profile** (`/admin/account/profile`): one form in groups, each with its title on the left and its fields on the right.
  - **Identity**: your picture, your name in parts and your sign-in email. **Name** is what the Studio calls you. **Save** is off until you change it.
  - **About**: your job title, pronouns and bio. **Contact and links**: your phone and links.
  - Only instance admins can change their own address: **Change email** sends a confirmation link to the new one.
  - Everyone else asks an instance admin, who changes it in [Server admin › Users](../access-control/accounts.md#instance-user-administration).
  - **Profile** (while the profiles module is on): the same form goes on with your picture, role, pronouns, bio and links, one audience with **Customise per field**, and **In your projects**. One **Save profile** saves the name and the profile. See [Edit your profile](../profiles.md#edit-your-profile).
- **Security** (`/admin/account/security`): how your account is protected (sign-in, two-factor authentication, recovery codes left and active sessions), your password and two-factor authentication with recovery codes (copy, download as .txt or print them; with 3 or fewer left, **Make new codes**). Changing either signs out your other sessions.
  - **Change password** is off until the new password has 10 characters and both fields match. A password change also revokes your agent tokens and connected apps, unless you untick **Also revoke my agent tokens and connected apps**.
- **Sessions** (`/admin/account/sessions`): active sessions (sign out one, or **Sign out everywhere**, which also revokes your agent tokens and connected apps) and the sign-in history table: result, when, device, location and method.
  - A session where you ticked **Don't ask again** in "Confirm it's you" says **Not asked to confirm changes until** a time. On this session, **Ask me again** ends it now ([Don't ask again](../../self-hosting/security.md#dont-ask-again)).
- **Notifications** (`/admin/account/notifications`): one choice per kind of email about your work, in three groups: **Your work** (assignments, approvals, failed scheduled publishing, expiring tokens), **Mentions and replies**, and **Administration** (webhooks, organizations, server and quota alerts for admins).
  - Each kind is **Right away**, **In the daily digest** (the kinds that can wait) or **Off**. Each group's card counts its choices, and **Set all…** sets every kind in it at once.
  - **Daily digest** comes first: its hour and time zone show once a kind goes to the digest.
  - The **Save** bar stays at the bottom of the screen and is off until you change something; **Discard** drops the changes. Account and security emails always go out ([Emails reference](../../reference/emails.md#notification-settings)).
- **AI** (`/admin/account/ai`): your own preferences that every AI you use follows ("Answer in Slovak"), with an optional limit to some surfaces and an expiry date; the proposals the assistant or an agent made for you, to accept (with changes) or reject; and **Download my AI data** ([Your preferences](../ai-instructions.md#your-preferences)).
- After a sign-in with an organization's provider, **AI**, **Chat accounts**, your digests and the sign-in history are not in the account ([What such a sign-in opens](../single-sign-on.md#what-such-a-sign-in-opens)).
- **Connections** (`/admin/account/connections`): your account-wide agent connections ([Connect an agent](../../getting-started/connect-an-agent.md#manage-your-connections)).
  - **Connect a coding agent** shows `npx separe agents mcp` and the MCP URL for connectors.
  - **Connected apps** lists the OAuth apps you approved. Each shows, per organization, its projects and status: active, revoked by the organization, or turned off by the organization. **Policy** sets which tools wait for your approval; **Disconnect** ends it everywhere.
  - **Personal agent tokens** are for clients without OAuth. **New agent token** chooses organizations and projects, permissions (read and drafts by default), datasets, private data, expiry and an agent policy. The secret is shown once.
  - Each new token and connected app sends you an email notice. A password change, a reset and **Sign out everywhere** revoke them all.

## See as another user

Admins can use the Studio as another person sees it, to test a role or to find out what someone can reach.

- **Start:** **Server admin › Users › (a user) › See as this user** (in the page header), or **⋯ › See as this user** in a project's **Settings › Members** and in an organization's members.
- **The bar:** while it is on, a yellow bar at the top of every screen says "You are seeing Separe as *name* · *role*", with the time left, the **Read-only** switch and **Exit**. It turns orange while changes are allowed.
- **Read-only:** saving is refused until you turn on **Allow changes** and confirm.
- **Exit:** returns you to the page you started from. The time limit and signing out end it too.
- **Account:** the person's **Account** pages do not open in this mode. Their password, two-factor, sessions and tokens stay theirs.
- At 375 px the bar wraps to two lines and keeps **Exit** in view.

The rules, who may see as whom and what the activity log records: [Access control: see as another user](../access-control/members.md#see-as-another-user).

## Settings

**Settings**, at the bottom of the sidebar, has its sections in five groups, by task:

- **Project**: General, Websites, Languages & URLs, Structure.
- **Content and AI**: Media, Feeds, AI.
- **People and access**: Members, Preview links, API.
- **Data and safety**: Data, Data retention, Client details, Firewall.
- **Delivery and extensions**: Email, Notifications, Modules & plugins.

Three things are settings but live elsewhere:

- The activity log's settings are the **Settings** tab of [Activity](../studio.md#activity).
- The email log and the suppression list are **Email log**, under Insights in the sidebar.
- A plugin's settings open with **Configure** in Modules & plugins.

Related pages are tabs of one section (`/settings/<section>/<tab>`). On a computer or tablet, the groups are listed on the left. On phones, a **Settings /** picker at the top lists them. A section or tab of an [optional module](../studio.md#modules) (Feeds, AI, Firewall, **API › MCP servers**) shows only while the module is on.

### Find a setting

A search field sits above the groups:

- It finds sections, tabs and the settings inside them, by name, description and the words people use: *2fa* finds **Two-factor**, *sitemap* the permalinks and the SEO plugin's sitemap page.
- It finds the settings of plugins that are on, too. For admins, a module or plugin that is off leads to its switch.
- A match inside a page opens the page at that setting and marks it for a moment. The address has the setting (`/settings/media#m-alt`), so you can share it.
- An arrow marks up to three matches outside Settings: a tool of the project (**Schema**, **SEO**), a document such as **Site settings**, or a page of your account.
- **Search all** continues in `⌘K` with the same words.
- **Enter** opens the first match, the arrow keys move through them, and **Escape** clears the field.

The search lists only what you may open. `⌘K` finds the same settings, and **Find a page** in Server admin works the same way.

Each person sees the sections they can use. An admin sees them all. Without the admin role, a section or tab is listed only with the permission its work needs:

- **General**, **Websites**, **Languages & URLs** and **Structure**: `schema:write` (developers read them there).
- **Redirects**: `content:publish`, which edits them.
- **API › MCP servers**: `mcp:manage` ([Custom MCP servers](../mcp-servers.md)).
- **Media**, **Feeds**, **Modules & plugins**, the AI settings and personas, API tokens, CORS origins and webhooks, and Data's datasets, backups and promote: admins only.
- **Members**, **AI › Instructions**, **AI › Agents**, **AI › Calls**, **API › Connections** and **Data › Export / Import** stay for everyone who may open them.

An address of a section that is not listed opens your first section.

The sections:

- **General**: the project name, project ID, time zone and default dataset.
  - **Time zone**: the zone the calendar, reminders, digests, forms, formulas and preview pages go by (`settings.timeZone`). UTC until you pick one.
  - **Transfer project** (administrators of the project's organization and the instance admin): **Transfer…** moves the project to another organization, with a preview first ([Transferring a project](../organizations.md#transferring-a-project)).
  - **Archive project** (admins): makes the project read-only and hides it from the project list. A banner on every page of an archived project offers **Unarchive**. See [Archiving a project](../access-control.md#archiving-a-project).
  - **Delete project** (project owners and admins, the organization's administrators and the instance admin): turns off its website and API at once and removes it for everyone. Type the project ID to confirm. It can be restored for 90 days ([Deleted projects](../projects.md#deleted-projects)).
- **Websites**: the one place to connect a website. What visitors see (the website's name, logo and SEO defaults) is content: the page links to the document that holds it, **Site settings** in the templates and the demo.
  - **Connect a website** asks for the address and framework. It allows the address (CORS), sets the draft preview URL, makes a preview secret when the project has none, creates a read token, and shows the values for the site's env file. When the project has a website at another address, it asks whether this is the website's new address or another website.
  - **Draft preview**: the preview URL and the preview secret, with **Test preview URL** ([Visual editing](../visual-editing.md#set-up-a-site)).
  - **Add website** publishes the same content to several websites. It asks for the names and addresses, shows what changes, and gives the existing documents to your first website ([Add a second website](../multisite.md#add-a-second-website)). **Your websites** then lists them. Open one to change its name, address, preview URL and languages. The arrows change the order, and the first website is the one links use when a document is on several.
  - **Documents on no website**: a notice with their number, and **Choose their websites**.
  - **Advanced**: other addresses that Presentation may show ([Preview origins](../visual-editing.md#security)). With several websites, also **Shared preview URL**, for those without their own.
  - One **Save websites** saves the whole page.
- **Languages & URLs**: two tabs.
  - **Languages & URLs**: languages, default language, fallback chains, URL structure, permalinks, app routes and a coverage report ([URLs and routing](../urls-and-routing.md#10-the-studio)).
  - **Redirects**: managed redirects with CSV import and export ([Redirect manager](../urls-and-routing.md#redirect-manager)).
- **Structure**: the navigation of the Content area. See [Structure](../structure.md#editing-the-structure).
  - It shows where the Structure comes from and who deployed it.
  - An interactive preview of the desk has an inspector for the selected item: filter, documents, JSON, builder code and **Open in Content**.
  - The JSON is foldable and searchable, and shows as builder code too.
  - The Structure is defined in code with `defineStructure` and deployed with the schema. The JSON is editable only while the schema is edited live.
  - **Checks** lists validation and coverage. Every problem shows with its path, message and hint.
  - When the stored Structure points at missing document types, admins can **Reset to default Structure**. It runs a dry run first, and works also while the code owns the Structure.
- **Media**: two tabs.
  - **Media**: image optimization (optimized delivery of plain image URLs, resize on upload, sizes made ahead), photo metadata and credit from the file, the alt text policy, AI tags for new images and image presets ([Media settings](../images-and-media.md#media-settings)).
    - **Advanced** has the numbers: sizes, qualities, cropped shapes, limits of AI tags, upload size limits (with the server's limits shown) and PDFs in the browser. It opens by itself when the project uses a value that is not the default.
    - **Presets only**, under the image presets, refuses other sizes of public images ([Presets only](../images-and-media/images.md#presets-only)).
  - **Embeds and maps**: the Meta app token of [social embeds](../social-embeds.md#instagram-and-facebook-the-meta-app-token), and the map style of map fields ([Maps](../maps.md#change-the-map-style)).
    - OpenFreeMap is the default and needs no key.
    - You can pick another OpenFreeMap style, or a custom MapLibre style URL with an API key (MapTiler, Stadia) and an extra attribution line.
    - A live preview shows the result.
- **Feeds**: with the feeds module. In two tabs: Website feeds (RSS, Atom and JSON, and where feeds are served under Advanced) and Custom feeds (XML, JSON and CSV) ([Feeds](../feeds.md)).
- **AI**: whether the project has AI, who may use it, its models, budget, knowledge sources, instructions, agents and AI activity. It has four tabs: **Settings**, **Instructions**, **Agents** and **Activity** ([Server AI › Settings › AI in a project](../ai/projects.md#settings--ai-in-a-project)).
- **Members**: up to six tabs.
  - **Members** has the members. Above the list, admins see whether two-factor is required and who sees the members' emails, each with a link to where it changes; **Member emails** is under the list. The tab also has invitations to a pasted list and bulk role changes ([Inviting people](../access-control/members.md#inviting-people), [Bulk changes](../access-control/members.md#in-a-project)).
  - **Invitations** (admins): the invitations and their status, with **Resend** and **Revoke**.
  - **Roles** has the custom roles with their permissions, scopes and limits on changes, and lists the organization's roles ([Custom roles](../access-control/members.md#custom-roles)). Every role select lists **Built-in**, **Project roles** and **Organization roles**.
  - **Two-factor** (admins): the project's two-factor policy, next to **Roles** as in an organization's settings ([Two-factor authentication required by policy](../access-control/accounts.md#two-factor-authentication-required-by-policy)). The **Members** tab filters who has it on or off.
  - **Approvals**: who must approve what, how many people, which calls of agents wait, and the reminders ([Approval rules](../approvals.md#approval-rules)).
  - **Profiles**, with the profiles module: the members' profiles ([Profiles](../profiles.md)).
- **API**: four tabs.
  - **Tokens**: the **API address** card comes first. It shows where the project API answers, `<site address>/p/<projectId>/v1`, with a copy button. With [project hosts](../../self-hosting/project-hosts.md) on, the **API host** (`https://<projectId>.<base domain>/v1`) comes first, with the JavaScript client options for it. Instance admins get a link to turn project hosts on.
    - **New token** asks for a name and what the token is for:
      - **Website or script**: you pick the role (Viewer, Contributor, Editor, Developer, Admin).
      - **Agent or robot**: an MCP client in CI, a build or a shared bot. It gets the Contributor role and a limit of 120 requests a minute. After creating it you get the `claude mcp add` command and the JSON config.
      - **Form submissions (write-only)** and **Register strings only (write-only)**, for the website's forms and UI strings.
    - **Advanced** holds custom permissions instead of the role, the private types the token may read, and dataset restrictions.
    - **Acts as an AI agent**, with the agents module, for *Agent or robot* (and under **Advanced** for *Website or script*): the token works as one of your custom agents ([Tokens that act as an agent](../custom-agents.md#tokens-that-act-as-an-agent)).
    - The secret is shown once.
    - The list shows each token's role, prefix, last use and who created it: a person or an agent, or *creator unknown* when not recorded. A linked token shows *acts as \<agent\>*.
  - **Connections** (`settings/api/connections`) is for agents that work from outside, such as Claude Code; Separe's own agents are under **AI › Agents**, and each page links to the other. **Connect an agent** opens the one Connect dialog of the Studio. It shows how to connect with your account, per client: the terminal command, Claude Code, the JSON config and the URL for claude.ai. Nothing to copy but a command; no secret.
    - The same dialog opens from the Getting started checklist, Submissions, and Organization settings › API. Account › Connections and the New project page show the same steps inline.
    - A robot gets a token instead: **New agent token** opens the Tokens tab's dialog with **Agent or robot** chosen.
    - The tab lists connected OAuth apps, and per-token limits and agent policies. **Edit** on a token also links it to a custom agent or removes the link.
    - An agent policy sets which tools wait for a person's approval: **Never ask**, a preset, **Ask before every change**, or chosen tool groups.
    - **Public API description** (`exposeSchema`): anyone can read the API's `schema.json` and `llms.txt`, and the [GraphQL](../graphql.md) schema, without a token. Content still needs a public dataset. Admins change it.
    - A project with its own [HTTP caching](../../self-hosting/performance-and-caching.md#configuration) times shows them here. They are set over the API.
    - The tab also holds the MCP URL, the agent guide and schema links, a link to the project's [instructions](../ai-instructions.md#the-instructions-screens) (what MCP agents read when they start) and AI assist, and links to the [Activity](../studio.md#activity) page.
  - **CORS origins**: origins allowed to call the API from browsers, with **Allow credentials**.
  - **Webhooks**: create, edit, enable and disable webhooks, send a test, and inspect deliveries with retry.
- **Email**: with `email:read`. How the project sends email. The **Transport** card shows the transport in use (the project's own provider, or the inherited organization or server transport) with **Send test email** and, for an own provider, **Check connection**. Below: the provider and sender, the log, the look of emails (accent colour and footer; the name and logo are the project's [Brand](../branding.md)), delivery events and the domain check. **Advanced** has the sandbox, debug mode, the hourly limit and the DKIM selector; a banner says when the sandbox is on. See [Email](../../self-hosting/email.md#project-settings).
  - What was sent is not a setting. **Email log** (Insights in the sidebar, `/p/<projectId>/<dataset>/email`) has the **Log** (every email the project sent, and the dev inbox) and **Suppressions** (the addresses the project does not send to). Its **Delivery settings** button opens this page.
- **Modules & plugins**: the modules and plugins on for this project, with the layout of Server admin's page. A project admin turns each one off for this project; what the server or the organization keeps off is greyed ([Modules](../../self-hosting/modules.md#the-modules--plugins-screen)). A plugin's name opens its page ([A plugin's page](../../extending/plugins.md#a-plugins-page)).
- **A plugin's settings**: **Configure** on the plugin's row opens them, at `settings/plugin-settings/<plugin>` ([Plugins › Settings screens](../../extending/plugins.md#settings-screens)).
- **Data**: four tabs. See [Backups and migration](../../self-hosting/backups-and-migration.md).
  - **Datasets**: create, change visibility, copy and delete datasets. Click a name for its [details](../datasets.md#dataset-details): statistics, API endpoints, access and operations.
  - **Backups**: snapshots, backup targets and schedules.
  - **Export / Import**: dataset and project archives.
  - **Promote**: copy a dataset into another one, or push to another Separe server.
- **Data retention**: for project admins. One list of everything the project deletes by age, with how long it is kept: the activity log, the analytics request log, the email log, the AI log and conversations, revision history and the Trash (with trashed comments and discussions), webhook deliveries, automation runs and form submissions.
  - Change the days in the list and press **Save**. Each value is saved where it was, so the limits of the server still apply. The AI log's days belong to instance admins.
  - Fixed values (webhook deliveries) and values set per item (each form, each automation) are listed with where they are set.
  - **Revision history** below the list sets how many of a document's newest revisions always stay. How the History panel groups autosaves is set over the API (`settings.history.groupWindowMinutes`, 10 minutes by default); another value is shown here. **Clean up now** shows what would be deleted before anything is.
  - The screens of the logs (Activity, Analytics settings, Email, Settings › AI) show the days with a link here; this is the only place that changes them. Agents: `get_settings` and `update_settings` with `section: "retention"`.
  - Data never outlives its days while a module is off: the analytics request log, the AI log, form submissions and automation runs are still cleaned up.
- **Client details**: for project admins. How every log of the project keeps IP addresses, and what the project records about the client of submissions, activity and token use, within the server's limits: an area the server records can be turned off here ([Client details](../client-details.md)).
- **Notifications**: for project admins, while the notifications module is on. **Rules** send chosen activity of the project to a team chat, a webhook, email addresses or phones ([Notifications to channels](../notification-channels.md)); **Channels** are where they go; **Digests** are emails on a schedule ([Digests](../digests.md)); **Chat app** connects Google Chat, Slack or Microsoft Teams while the AI module is on ([Chat app](../chat-channels.md)); **Delivery log** lists every message to a channel.
- **Firewall**: the firewall module. You need `firewall:write` to change it, or `analytics:read` to look. It holds rules, presets, bans and the test console for the API and the website ([Firewall](../../self-hosting/firewall.md)). Traffic analytics are the **Analytics** page in the sidebar's **Insights** section.
