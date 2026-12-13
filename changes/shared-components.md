Summary:
- Studio: shared components instead of copies: one "Nothing matches" state with Clear search, one "This link does not work" page, one Connect an agent picker, one date filter, one followers block, one role table and one tab strip for module screens (TES-824).
- Studio: module screens (Analytics, Activity, Translations) put the title above the tabs and Settings as the last tab; the notification bell groups notifications per thread (TES-824).
- Studio: fewer duplicates on Members, Tasks, Discussions and Media: Invitations is its own tab, no "0" counts, no empty filters, "All files" once (TES-825).

### Changed

- **Empty search results** say "Nothing matches" with the search, and offer **Clear search** or **Clear filters**, on every list (documents, media, trash, schema, submissions, redirects, the dictionary, tasks, the activity log and more) (TES-824).
- **Link pages**: the invalid or expired sign-in link, password reset, invitation, email confirmation and step-up link pages are one page, "This link does not work", which says how long such a link works and how to get a new one (TES-824).
- **Pager**: a list that fits on one page has no pager (TES-824).
- **Connect an agent**: one picker by client (Claude Code, Cursor, VS Code, Codex, Other) in the dialog, the new project form and the organization's connections. **Account › Connections** uses the same card and dialog as **Settings › API › Connections** (TES-824).
- **Date filters**: one set of date presets and one single-choice control with a custom range, in the document list, the media library and the media picker. In the Calm look the Content list's filters (language, visibility, date, properties) are on the shared filter bar (TES-824).
- **Dashboard › Tasks for you** groups the tasks per document, as on the organization's home; the widget's data has `kinds` and `count` per row (TES-824).
- **Members**: every people list (project members, organization members, server users, profiles) shows the avatar, the name with one "(you)" marker, and the email. A profile is **Public** or **Team only** everywhere; the profile field "Role or title" is **Job title** (TES-824).
- **Roles**: the organization's roles use the permission table of a project's roles (TES-824).
- **Followers**: discussions and notes share one **Followers** block (a note's subscribers are its followers) (TES-824).
- **Status chips** show only for a state that is not the normal one: "Disabled", "Invited", "Suspended", "Revoked", never "Active" (TES-824).
- **Module screens**: Analytics, Activity, Email log and Translations have their title above one row of tabs. A module with settings of its own has **Settings** last: the Analytics settings and the translation settings (`translations/settings`). The Email log links to **Settings › Email** with **Delivery settings** (TES-824).
- **Notifications**: the bell groups notifications per thread (a comment thread, a discussion, a note, a page), with the earlier ones under "N more in this thread"; opening one marks its thread read (TES-824).
- **Settings › Members**: **Invitations** is a tab of its own next to Members, Roles and Profiles (TES-825).

### Fixed

- **Tasks**: the view tabs no longer show "0" (TES-825).
- **Discussions**: views with no discussions are not offered as filters (TES-825).
- **Media**: "All files" shows once (the folder tree), and an empty library shows only its empty state, without the toolbar (TES-825).
