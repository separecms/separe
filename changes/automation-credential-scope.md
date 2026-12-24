## An automation with a chosen credential keeps within its enabler's scope

Module: automations

Summary:
- Breaking: an automation that runs as a chosen token is paused when the person who enabled it may no longer reach the datasets or document types the token reaches.

### Security
- **A chosen `runAs.credential` is checked after enabling too.** Its datasets and document types were compared with the enabler's only when the automation was enabled. When the enabler's role was narrowed later, the automation kept writing what the person no longer may. The check before each run and every minute pauses it now (`run_as_owner_demoted`), as it does for a credential Separe created.
- The type scope an access reports, and the scope a credential created on enable gets, count the limits of the AI agent a token acts as and of whoever started a run. They were left out, so the reported scope could be wider than the enforced one.

### Upgrade notes
- After the upgrade, an automation with a chosen `runAs.credential` whose enabler reaches less than the token is paused, and project admins are told. A project admin enables it again, or limits the token under **Settings › API › Connections** first.
