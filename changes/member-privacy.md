Summary:
- Breaking: viewers and contributors see members' names, not their emails; admins and roles that may publish still see them, and **Settings › Members › Member emails** shows them to everyone.
- Members of an organization see its administrators by name, even without a shared project; the organization's member emails are for administrators.

### Changed

- **Member emails** (TES-865). The members list, a member's page, the export and the people pickers (mentions in text, comments and discussions) show emails to project admins and to people in the Studio whose role may publish (`content:publish`). Viewers, contributors and other custom roles see names, and their own email. The new project setting `settings.members.showEmails` (**Settings › Members › Member emails**) shows the emails to every member in the Studio. Only a person changes it: agents get `403 studio_only`. Agents never get emails unless they act with `admin`, and in people pickers never. A bad value returns `400 invalid_member_settings`. Settings files carry the section.
- **An organization's members** (TES-865). Members and developers see the organization's administrators by name and role, even without a shared project, so they know whom to ask for access. Emails in the organization's list are for administrators only; a search by an address finds nobody for others.

### Fixed

- **Mention picker** in a document's text: an agent acting for a person got the members' emails. It gets names only, like the comment and discussion pickers.

### Upgrade notes

- Viewers and contributors no longer see other members' emails. To keep the old behaviour in a project, turn on **Settings › Members › Member emails** (`PATCH /v1/projects/<project> { "settings": { "members": { "showEmails": true } } }`, a person in the Studio).
- A custom role that should see emails without the setting needs `content:publish`.
