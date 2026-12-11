Summary:
- The Studio names things the way people do: field titles in Tasks and on the organization home, permission labels and plain policy sentences for agent tokens, organization and project names in approval requests.
- A new project reads *Not set up* instead of *Healthy*, the organization home shows one row per document, and Server admin › Users has a Role column.

### Changed

- **Project health:** a project without a content model or without anything published is *Not set up* (`status.health.status: "setup"`) until both are done; failures and warnings still come first. The organization overview counts these projects in `projects.health.setup`.
- **Needs your attention** on the organization home shows one row per document: an agent's draft and an approval step of the same document are one row that names what each needs.
- **Tasks:** an agent's draft lists the changed fields by their titles (at most four, then "and N more"). `draft_review` tasks have `details.changedFieldTitles` next to `changedFields`, and the summary uses the titles.
- **Agent tokens:** the permissions of a personal token and of a connected app show as labelled chips, risky ones marked. `policySummary` is a sentence: "Asks a person before publishing", "before changes to members, tokens, the server and organizations".
- **Approval requests** show "Organization: Acme" and "Project: Website" instead of their ids, for the request's own organization only. The arguments keep the ids.
- **Server admin › Health:** a fix of several commands, such as an upgrade, is a short sentence and a numbered list of steps, each with its copy button. The npm upgrade hint has its commands as code. The Backups advice names the screen its button opens: the project's Settings › Data › Backups for one project, Server admin › Backups › Projects for several.
- **Server admin › Users:** a Role column shows the highest role (Server admin, Organization administrator, a project role or No role); its tooltip lists every role. `GET /v1/instance/users` has `projectRoles` per user.
- **Releases:** the summary's buttons are **Draft with AI** (and **Draft again with AI**) and **Write summary**. A planned release's page says "not scheduled yet" once.
- **Private content:** inside a link or menu item, the crossed-out eye adds "(private)" to the item's accessible name, and its tooltip starts with "hidden from the website".

### Fixed

- Media showed two error boxes when the library could not load; the folder pane now shows a quiet line, and the page's **Try again** reloads the folders too.
