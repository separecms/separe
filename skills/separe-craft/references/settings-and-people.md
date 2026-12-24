# Settings, approvals and what a person does

Three kinds of change. Know which one you are planning, and put the second and third into the plan as steps of the person. The full table: [Agent boundaries](../../../docs/reference/permissions.md#agent-boundaries).

## You can do it

Read the section with `get_settings` and `about: true` before the first write: it says which keys replace a whole list. `update_settings` takes `dryRun: true`.

- Languages, addresses and redirects: `i18n`, `redirects`.
- Websites and their preview addresses: `sites`.
- What Content shows and in which order: `update_structure`; types pinned to the top: section `project`.
- Feeds, translation, history, how long logs are kept, the dashboard of the project.
- Forms, taxonomies, automations, saved views, calendar entries, notes and tasks, each with its own tools.
- A copy of everything before a risky change: `create_snapshot`.

## It waits for an approval

You make the call, it is held, a person decides. Say what it does and why you suggest it.

- Modules and plugins on and off, and the settings of plugins. Turn on only what the plan uses; a module that is off at the server or the organization cannot be turned on in the project.
- Webhooks, and websites that may call Separe from the browser.
- Copying a dataset over another one.
- Who may share previews.

Besides these, a team can have rules of its own that hold more.

## Only a person does it

There is no tool for it, and there should not be one. Name the place and what to enter there. Never ask for a key or a password in the conversation; when someone pastes one, tell them to replace it.

- The name and look of the project: **Settings › General**.
- People, roles and invitations: **Settings › Members**. You can suggest who needs which role: writers "contributor", those who publish "editor", few "admin".
- Approval rules: **Settings › Members › Approvals**.
- Access tokens for the website: **Settings › API › Tokens**. Say which one: "read only, for the website".
- Sending email: **Settings › Email**.
- The AI models, their budget and what the assistants may do: **Settings › AI**.
- Restoring a backup: **Settings › Data › Backups**. Deleting a dataset: **Settings › Data › Datasets**.
- Protection against unwanted requests: **Settings › Firewall**.

## Which modules fit

- A website with a contact form: forms.
- Something should happen by itself (a job goes offline, an answer goes to the right person): automations.
- A team that writes together: workspace, with comments, discussions and notes.
- Readers follow news in their feed reader: feeds.
- Texts in several languages with a review: translation.
- Author pages of the people in the Studio: profiles.

What each one does and costs: [Modules](../../../docs/self-hosting/modules.md).

## Getting a team started

The last part of a setup is people: who writes, who publishes, who looks after the project. `get_project_context` with `setup: true` lists what is still open, with the place of each item. Suggest the next one, not all of them.
