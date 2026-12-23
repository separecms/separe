## Automations of people with a narrower role

Summary:
- Security: An automation pauses when the person who enabled it may no longer reach every dataset or document type that it reaches.
- Fixed: **Connect a website** keeps the project's preview secret, so draft previews of a website that is already connected keep working.

### Upgrade notes

After the upgrade, an automation whose enabler has a narrower role than when they enabled it is paused with the reason, and project admins are told. A project admin enables it again, which binds it to that admin.

### Security

- **An automation keeps within its enabler's scope.** The run-as check compared the permissions of the person who enabled an automation, not the datasets and document types their role reaches. After a role was narrowed, the automation could still read and write everything it could before. It now pauses with `run_as_owner_demoted`, as for a lost permission ([Paused automations](docs/guides/automations/runs-and-security.md#paused-automations)).

### Fixed

- **Connect a website** made a new preview secret on every run, which broke the draft previews of the website that used the old one. It makes one only when the project has none.
