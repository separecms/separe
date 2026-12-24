---
updated: 2026-12-24
---

# Studio: Server admin

**Server admin** is the instance admin's area of the Studio for everything that belongs to the whole server rather than one project.

The tour of the other screens, and the list of these pages, is on [Studio](../studio.md).

## Server admin

<a id="admin"></a>**Server admin** (`/admin/instance`) is where instance admins run the server, away from the editors' navigation and from any one organization. It is a level of its own, with the shell of a project and an organization ([One shell at every level](../studio.md#one-shell-at-every-level)): the top bar says **Server admin**, and a sidebar on the left lists its pages grouped by topic:

- **People**: Users, Organizations
- **Organization**: the organization's own sections (General, Projects, Usage, Members, Roles, Two-factor), while the server has one organization ([One organization](../organizations.md#one-organization))
- **Monitoring**: Activity, Health, Database & storage, Analytics, Message log
- **Platform**: Site address, Updates, Modules & plugins
- **Security**: Live traffic, Firewall, Sign-in methods, [API](../access-control/tokens.md#instance-tokens) (instance tokens), Approvals, Client details
- **Services**: Notifications, Email, AI, Backups

How it behaves:

- **Which pages show**: Organizations shows on servers with organizations. The Organization group shows while the server has exactly one organization. Then a page the server and the organization both have (API, Approvals, Client details, Notifications, Email, AI, Modules & plugins, Activity › Settings) also holds the organization's part, under the server's (`#organization`). Analytics, Firewall and AI show only while their module is on; Live traffic keeps its **Sign-ins** tab while the firewall is off. A group with no page left is hidden.
- **Addresses**: every page has its own address, `/admin/instance/<page>`, for example `/admin/instance/firewall`. A page with sub-pages lists them under its entry while it is open, at `/admin/instance/<page>/<sub-page>`. A page with parts (Site address, Sign-in methods) lists them too, as anchors (`/admin/instance/sign-in#sessions`).
- **Collapse**: at the bottom of the sidebar, it shrinks the sidebar to icons. Hover or focus an icon for its name. The Studio remembers the choice in this browser.
- **Where you are**: the top bar says **Server admin**; the sidebar starts with **Server admin**, *Administration of this server*, and a link back to the current organization (its name with an arrow). The breadcrumb above each page's title starts with **Server admin**.
- **Small screens**: below 1024 px, the sidebar moves into the navigation sheet (the menu button in the top bar), above **Server**.
- **Command palette**: `⌘K` lists every Server admin page too ([Command palette](../studio.md#command-palette)).
- **Find a page**: a search field above the groups. It matches each page and sub-page by its name, description and keywords; *vacuum* finds **Database & storage › Maintenance**. **Enter** opens the first match, **Escape** clears the field.

The pages:

- **Users**: every account on the instance, and the invitations. See [Instance user administration](../access-control/accounts.md#instance-user-administration).
  - Search users, filter them and invite people. The filters: status (**All users**), **Project** and **Organization**.
  - **Project** and **Organization** are searchable and take several values. The list shows members of any selected project; with both filters, members of both.
  - The search, the filters, the sort and the page are in the address, so you can share a filtered list. **Clear** removes every filter.
  - Tick users, then **Add to project with role…**: pick the **Project** and the **Role** (built-in, project and organization roles), read who joins, changes or is skipped, then **Add to project** ([Bulk changes](../access-control/members.md#in-server-admin--users)).
  - The columns: user, status, **Projects**, **Organizations** and last sign-in. Click the **Organizations** number to see the names and the person's role in each. Both counts sort.
  - On a narrow screen, last sign-in hides first, then Organizations, Projects and status. The page does not scroll sideways.
  - Click a user to open their page, `/admin/instance/users/<user-id>`. **Users** at the top goes back to the same list.
  - The header shows the picture, name, email and status, then two-factor, the last sign-in and the number of projects.
  - **See as this user** and the **Actions** menu sit next to it. The menu has the reset link, **Set password…**, **Sign out everywhere**, instance admin rights, disable and delete.
  - The page has tabs. The open tab is in the address (`?tab=access`), so a link opens the same tab. The arrow keys move between tabs.
  - **Overview**: **Name and email**, the account facts (status, two-factor, password, sessions, last sign-in, created) and **Member of** with the role in each organization and project.
  - **Profile**: what the person shares about themselves and who sees each field ([Profiles](../profiles.md#who-edits-what)). Shown while the profiles module is on.
  - **Access**: instance admin rights, then **Projects** and **Organizations** with their roles. Change a role, remove them, or use **Add to project** and **Add to organization**.
  - **Security**: the password (email or create a reset link, or set one) and two-factor authentication (**Reset two-factor**).
  - **Sessions**: **Active sessions** and **Sign-in history**. You can sign out one session or all of them.
  - **Danger zone**: disable or enable, and delete. Each one asks first.
  - Your own account cannot remove its own admin rights, disable itself or delete itself.
  - Every user, admin or not, also has an [Account](settings.md#account) page: overview, profile, security, sessions and agent access.
- **Organizations**: every organization on the server, with its project and member counts and its status. See [Organizations](../studio.md#organizations).
  - **New organization** asks for a name, an optional slug and the email of its first administrator.
  - Each row's menu opens the organization's settings and sets its **Quotas…**.
  - **Suspend…** and **Lift suspension…** are both confirmed first.
  - **Delete…** is available once the organization has no projects. Only the instance admin deletes organizations.
- **Activity**: everything that happened on the server. That is every project and organization, sign-ins, users, modules, plugins and the firewall.
  - It has the same timeline, filters, live mode, export and archive as a project's [Activity](../studio.md#activity) page.
  - The filters add **Project** and **Organization**.
  - Its **Settings** tab holds the retention and archive of instance-level events.
- **Health**: the server's status in one place ([Install and configure](../../self-hosting/install-and-configure.md)).
  - The checks of `separe doctor`, run by the server on itself: what needs attention first, then the passed and skipped checks.
  - **Setup, backups, disk and updates**: the instance dashboard ([Dashboards](../dashboards.md#instance-dashboard)): Getting started with the server, the server and project backups, disk and storage, and updates.
  - The homes do not repeat it: the organization home (one organization) and All organizations show **Server needs attention (n)** while something does.
- **Database & storage**: statistics and maintenance of the server's databases, and its stored files ([Database statistics](../../self-hosting/database.md)).
  - **Overview**: the engine and version, the size of each area (content, history, analytics, …) and of each table, the database files and settings, health facts, the data directory and quick links (Back up now, Health, Maintenance). It has no table browser: rows are read with `sqlite3` or `psql` on the server.
  - **Maintenance**: optimize, integrity check, vacuum and rebuild indexes, one action at a time. Each action says in a few words what it locks and about how long it takes; the full text is in its confirmation. Heavy actions ask "Confirm it's you" ([Maintenance](../../self-hosting/database.md#maintenance)).
  - **Stored files**: where the server keeps its files (local disk or an S3 bucket) and the stored bytes of every project by source: the media library, comment attachments, form uploads and files of private documents. A project opens on its **Media › Attachments** ([Attachments](../images-and-media/other-files-and-privacy.md#attachments)).
- **Updates**: newer Separe releases with their highlights and security fixes.
  - It gives the exact upgrade steps for this installation: npm, git checkout or Docker. A server set up by the install script upgrades by running the script again.
  - **Check now** looks for a new release.
  - A small dot on **Server admin**, and on **Updates** in the sidebar, means a newer release exists.
  - The Studio never upgrades the server itself. The steps run on the host ([Upgrading](../../self-hosting/deployment.md#upgrading)).
- **Modules & plugins**: one page with two tabs. **Modules**: the optional modules, on or off for the whole instance. **Plugins**: each with its server switch and **Configure**. See [Server admin › Modules & plugins](#server-admin--modules--plugins) below and [Modules](../../self-hosting/modules.md).
- **Analytics**: with the analytics module. Every request the server answered, across projects ([Instance analytics](../../self-hosting/analytics.md#instance-analytics)).
- **Message log**: every email and channel message of the server, its organizations and its projects, with statistics, the places where messages fail and the most frequent errors. Filter by project, organization, status and more; a message opens on its own page ([Message log](../../self-hosting/email.md#message-log)).
- **Live traffic**: the security log in two tabs, with one **Live** switch ([Sign-ins and live traffic](../../self-hosting/security.md#sign-ins-and-live-traffic)).
  - **Traffic** (the firewall module): firewall decisions, probes of secret paths, refused requests and bans as they happen; block a client in two clicks, and lift bans under **Bans** ([Live traffic](../../self-hosting/firewall.md#live-traffic)).
  - **Sign-ins** (`/admin/instance/traffic/sign-ins`): every sign-in attempt on the server, also on addresses that have no account: who, from where, with what, and how it ended. Filters, top addresses and accounts, an event's details, and **Block…**. **Settings** has the [alert on failed sign-ins](../../self-hosting/security.md#alert-on-failed-sign-ins).
- **Firewall**: with the firewall module. Rules for every request the server receives ([Firewall](../../self-hosting/firewall.md)).
- **Sign-in methods**: how people sign in, with a password and with sign-in links by email (the magic link). It guards against turning off the last way in ([Sign-in methods](../sign-in-methods.md)).
  - **Two-factor authentication**: require it of everyone on the server or of instance admins, and see who lacks it, with **Send a reminder** ([Required by policy](../access-control/accounts.md#two-factor-authentication-required-by-policy)).
  - **Sessions**: how long people stay signed in. That is the idle timeout without Remember me (in minutes or hours), the Remember-me lifetime and the maximum of every session ([Sessions: Remember me and timeouts](../access-control/accounts.md#sessions-remember-me-and-timeouts)). Under **Confirm it's you**: whether the confirmation dialog offers **Don't ask again**, and for how long ([Don't ask again](../../self-hosting/security.md#dont-ask-again)).
- **Allowed addresses**: the networks people may sign in and work from, for everybody on the server, with a check of one address and the way back in ([Allowed addresses](../../self-hosting/security.md#allowed-addresses)).
- **API**: instance tokens, service credentials that read every project or the server's operations ([What Server admin › Security › API shows](../access-control/tokens.md#what-server-admin--security--api-shows)).
- **Approvals**: the [approval rules](../approvals.md#approval-rules) for every project and organization of the server and for agents' calls on the server itself. **What waits now** opens the Inbox with the calls that wait for you, such as an agent's `create_organization` ([Approvals outside projects](../approvals.md#approvals-outside-projects)).
- **Client details**: what the server records about the client of submissions, activity, sessions and token use: browser, system, device, country and a shortened or hashed IP. Its **IP address** setting is the one IP policy of every log; the activity and analytics settings say *Follows Client details* ([Client details](../client-details.md#the-ip-address)).
- **Notifications**: the notifications module. **Rules** send chosen activity of the whole server to a team chat, a webhook, email addresses or phones ([Notifications to channels](../notification-channels.md)); **Channels** are where they go; **Digests** tell the instance admins about health, backups, disk and updates on a schedule ([Digests](../digests.md)); **Delivery log** lists every message to a channel.
- **Email**: the server's email transport, used for account emails and by every project that keeps the server default. It holds the **Transport** card (the transport in use, its sender, **Send test email** and **Check connection**; the same card as an organization's and a project's), the kind, sender and credentials, whether organizations may use their own transport, and a link to the sent emails in the **Message log**. See [Server admin › Email](#server-admin--email) below.
- **Site address**: the address of this server, read-only first: where it comes from, its status (DNS and the way in), the previous address while it redirects, and the [project hosts](../../self-hosting/project-hosts.md).
  - The change sits collapsed at the bottom, under **Change the site address**: check, review, then change.
  - Changes ask for your password, and your two-factor code when it is on.
  - **Search engines**: what search engines may index ([Search engines](../../self-hosting/security.md#search-engines)).
  - **Address search**: the geocoder map fields use to find an address: the public OpenStreetMap Nominatim, another Nominatim-compatible search, or off ([Maps: address search](../maps.md#address-search)).
  - **Social embeds**: the Meta app token for Instagram and Facebook posts in every project without its own ([Social embeds](../social-embeds.md#instagram-and-facebook-the-meta-app-token)).
  - See [Site address](../../self-hosting/site-address.md).
- **Backups**: backups of the whole server, and the hub for every project's backups ([Server backups](../../self-hosting/server-backups.md)).
  - **Server**: the status, **Back up now**, and the archives with **Verify**, **Download…**, **Restore…** and **Delete…**.
  - **Restore…** opens a review of the archive: whether it is intact and fits this server, what it holds next to what is here now, and what it replaces.
  - Then you type the server's address and your password (and two-factor code). The server backs up the current state, restarts and applies the archive. The dialog waits and shows the result. See [Restore from the Studio](../../self-hosting/server-backups.md#restore-from-the-studio).
  - After a restore the page shows the result until you choose **Keep the restored state**, or **Undo: restore the safety backup…**.
  - **Projects**, **History**, **Space** and **Settings**: every project's backups, one timeline, the space they take, and the schedule, retention, encryption and targets.
  - While a restore runs, every Studio page shows a waiting screen and reloads when the server is back.
- **AI**: with the AI module. AI for the whole server, in seven pages. See [Server admin › AI](#server-admin--ai) below.

### Server admin › Email

Instance admins set how the server sends email: the transport and its sender, a connection test, and whether organizations may use their own transports. The emails the server sent are in the **Message log**. The screen, step by step: [Email › Set it up in the Studio](../../self-hosting/email.md#set-it-up-in-the-studio).

### Server admin › Modules & plugins

One page (`/admin/instance/modules`) for the modules and plugins the server has on, with **Install** for the plugins that ship with Separe. The organization's **Modules & plugins** and a project's **Settings › Modules & plugins** have the same layout.

- The list, its filters and the confirmation before turning something off: [The Modules & plugins screen](../../self-hosting/modules.md#the-modules--plugins-screen).
- A plugin's page, installing and uninstalling: [Plugins › A plugin's page](../../extending/plugins.md#a-plugins-page).
- **Configure** on a row opens a plugin's server-wide keys, providers and limits: [Plugins › Settings screens](../../extending/plugins.md#settings-screens).

### Server admin › AI

Server admin › AI has seven pages:

- **Providers**: the server's LLM. That is the providers, keys, the main model and fallbacks, image support, prices and **Test connection**, and the trace export (a summary; **Set up** or **Change** opens its form).
- **Projects**: **Allowed to use the server's models**, models and budget per project. How long the AI log is kept is set in the project's **Settings › Data retention**.
- **Instructions**: the [instructions](../ai-instructions.md) every project on the server follows.
- **Personas**: how the assistant answers.
- **Agents**: **Pause all agents**, the server's kill switch of custom agents ([Kill switches](../custom-agents.md#kill-switches)).
- **Usage** and **Calls**: the usage of every project, and the AI calls or the assistant's conversations, with a project filter.

While AI is open, the sidebar lists the pages under **AI**. On phones they are a row of links under the title. In ⌘K they read *Server admin › AI › …*. Every page: [Server AI › In the Studio](../ai/projects.md#in-the-studio).
