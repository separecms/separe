Summary:
- Two-factor authentication can be required by policy at the server, an organization or a project, for everyone or some roles, with a grace period, a prompt and a forced setup after the deadline (TES-835).
- Policy pages show who lacks it and send reminders; members lists filter by two-factor; recovery codes can be printed and renewed when few are left.

### Added

- **Required two-factor authentication** (TES-835). A policy in **Server admin › Sign-in methods** (everyone or instance admins), **Organization settings › Two-factor** (every member or some organization roles) or **Project settings › Members** (every member or some project roles). The strictest policy that covers a person wins.
  - A grace period of 0 to 90 days (7 by default), counted from the policy or from when the person joined. Saving shows who it affects first.
  - During it: after sign-in the prompt **Set up two-factor authentication** (who requires it, the deadline, the steps) with **Set up now** and **Remind me tomorrow** (a day, never past the deadline), and the days left in the top bar.
  - After the deadline the Studio shows only the setup, with **Sign out**. The API refuses the session everything else (`403 two_factor_setup_required`). People who sign in with links only confirm the setup with an emailed link.
  - A person whom a policy covers and who lacks 2FA cannot create personal agent tokens or connect apps (`403 two_factor_required`). Their existing tokens keep working.
  - The compliance view on each policy page: counts, the people without 2FA, **Send a reminder** and **Remind everyone** (an email, at most one a day per person).
  - The members lists (Server admin › Users, Organization settings › Members, Project settings › Members) filter **Two-factor: on / off** (`twoFactor=on|off`) and show **2FA required, N days left** on the people who must set it up.
  - The activity log records `auth.2fa.policy_updated` (with the number of people affected) and `auth.2fa.reminders_sent`.
  - HTTP: `GET` and `PATCH /v1/instance/two-factor`, `/v1/organizations/:oid/two-factor` and `/v1/projects/:pid/two-factor` (with `dryRun`), `POST …/two-factor/reminders`, `GET /v1/auth/two-factor` and `POST /v1/auth/two-factor/remind-later`; `GET /v1/auth/me` has `twoFactorPolicy`.
  - MCP: the `twoFactor` section of `get_settings` and `update_settings` at every scope (dry run; confirmation at the server and organization); reminders through `call_api` on `POST …/two-factor/reminders` (dry run).
  - Emails: the two-factor reminder, and security notices when an admin resets someone's 2FA and when 3 or fewer recovery codes are left.
  - The demo: the Demo site requires it of its admins (Priya and Jonas) with 90 days to set it up.
- Recovery codes: **Print** besides copy and download; with 3 or fewer left, **Account › Security** offers **Make new codes**.

### Changed

- Setting up two-factor authentication is one flow, the same in Account › Security and in the required setup.
