Summary:
- Studio: field, type, permission, event and trigger names read as words everywhere, with one sentence-case rule; a read-only editor says so and hides Publish, the release picker and the AI panels.
- Studio: names are no longer cut short in list headers, form lists and the submission pane; wide tables offer a button to the next columns; numbers in tables stay on one line.
- Discussions: "unanswered" means no answer marked and no reply from anyone but the author.

### Fixed

- **Analytics**: the Firing alerts tile names blocked and rate-limited requests apart; Usage and Live offer only the time zone (their periods are fixed); query rows show no hash, request paths show without the project prefix; chart axes fit their numbers. TES-820
- **Editor**: the ⋯ menu, Referenced by and the delete dialog count the same documents; the release picker of a published document says Published, not Draft. TES-820
- **Read-only editor** (a viewer, a type outside a custom role's scope, a locked type): one **Read only** line above the fields, muted read-only inputs, and no Publish, release picker or AI panels. TES-820
- **Discussions**: the Unanswered filter and count leave out discussions someone other than the author replied to. TES-820
- **Email log**: messages written to the server log show **Server log**, not the dev inbox chip. TES-820
- **Maintenance**: a job that took about a second says so, not "about 1 seconds". TES-820
- **Tables**: column headers in the normal sans font, right-aligned numbers on one line, and a button that scrolls to the next or previous columns when a table is wider than the screen. TES-820
- **Raw keys in words**: permissions on API tokens and roles, the types a token creates, webhook events, automation triggers (types, forms, fields and statuses by their titles), release rows (type title instead of the id) and the document picker. The run filter of automations picks a document by title. TES-820
- **Table view** of pages: the status and the row badges show next to the title. TES-820
- **Organization home** of a member: no Usage card with the whole organization's figures (administrators keep it), no empty Health and Members columns in the projects list, and a lone widget takes the full row. TES-820
- **Project dashboard**: a half-width widget next to widgets that render nothing takes the full row. TES-820
- **Welcome**: a viewer and a contributor read a line that matches their role. TES-820
- **Names not cut short**: a Content list's header wraps a long type name and keeps New as an icon in a narrow pane; long form names wrap in Submissions; the submission pane keeps its name and shows Export and Open in editor as icons when narrow; What's new in Help ends each entry at a clause, without an ellipsis. TES-820

### Changed

- **Labels**: one sentence-case rule for names derived from keys (`metaTitle` is "Meta title", `SEO` stays "SEO") across the Studio. TES-820
- **Dashboards**: the organization dashboard's Usage widget is for the organization's administrators. TES-820
