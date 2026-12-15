Summary:
- A two-factor policy of some roles gives someone who takes a covered role later (made an instance admin, a new organization or project role) the whole grace period, and the days left count the current day.
- The screens that make agent credentials (Account › Connections, Connect an agent, an app's consent screen) say in place when two-factor authentication must come first, with Set up now.
- The members export follows the Two-factor filter; the policy page reminds the people you tick; the 2FA chip is in the Status column.

### Fixed
- **Deadline after a later role.** The grace period of a policy of some roles counted from the account or the membership, so a person made an instance admin, or given a covered organization or project role, after the policy started was overdue at once. It now counts from when the person got the role (TES-846). A policy of everyone still counts from joining. Migration `086_two_factor_role_since` stores when each role started.
- **Days left.** Day one of a 90-day grace period showed 89 days left; the count now includes the current day.
- **Members export.** `GET /v1/projects/:projectId/members/export` and **Settings › Members › Export** follow the Two-factor filter (`twoFactor=on|off`, admins only).
- **Agent credentials.** Account › Connections, the Connect an agent dialog and the consent screen of an app said only through the server's error that a policy requires two-factor authentication first. They now say it in place, with Set up now; **New agent token** waits for the setup.
- **The demo's policy.** The Demo site's 90-day policy started again only with a new seed. It now starts again every 30 days, so the demo always shows 60 to 90 days left; saving the policy makes it an ordinary one.

### Changed
- **Reminders.** The people without two-factor authentication on a policy page have checkboxes and **Remind N people**; one person's reminder is in the row's menu. **Remind everyone** stays.
- **Members lists.** The 2FA chip is in the **Status** column of Server admin › Users, Organization settings › Members and Project settings › Members.
- **Organization settings › Two-factor** no longer repeats the page's description in the policy card.
