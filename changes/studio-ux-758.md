## First-run setup, the type builder and the agent token dialog, tidied up

Summary:
- Fixed: **The setup wizard says where this server's setup token really is**: the `.env` file, the environment, or the output of `npx`, systemd or Docker. A wrong token gets the same hint.
- Fixed: **The type builder adds one field per pick and never reuses a name.** A double click on a field kind added it twice, and a new field titled like an existing one took that field's name. The unsaved-change count now matches the save review.
- Changed: **The agent token dialog under Account › Connections chooses projects and permissions like the OAuth consent screen**, with the same layout and wording.

### Changed

- Setup: `GET /v1/auth/status` returns `setup.tokenSource` (`file`, `env` or `log`), `setup.runsIn` (`docker`, `systemd` or `other`) and `setup.hint`. The wizard shows the hint, and `403 invalid_setup_token` carries it.
- Setup: emails that go nowhere are described in plain words ("Emails go to the dev inbox; nobody receives them") on the server's and a project's Getting started, never as "(capture)".
- Organization dashboard: while the server's Getting started asks for the first project, the Projects widget shows a short empty state instead of a second "Set up your first project" card.
- Account › Connections: the token dialog uses the consent screen's choosers. Projects: All my projects, or organizations with all or some of their projects. Permissions: each in words with its scope code, and the risky ones say why. The datasets are chosen in the same bordered style. The API calls and defaults are unchanged.
- Schema: the read view's chips use the builder's wording and case (Required, Deprecated, Computed). A kind of list item is shown by its title, without an "Item:" prefix.
- Schema: the "Edited live" row uses the same neutral style as "Managed in code". It is a state, not a warning.
- New type: Enter in the Title or Name field goes to the next step.

### Fixed

- Type builder: a double click or fast repeated clicks on a field kind in the palette added a field per click.
- Type builder: the name of a new field follows its title only to a name that is free in its list (`Tags` next to a `tags` field becomes `tags2`), so a field never silently takes another one's name.
- Type builder: the unsaved-change count used its own rules (one per field), and the review used the server's (one per change). Both now use the same comparison, so a field with a new title and a new rule counts two in both places.
