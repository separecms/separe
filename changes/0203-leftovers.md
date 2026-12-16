Summary:
- Inbox: **Mark unread** and **Mark read** on every update, comment mentions, replies and note notices included (`POST …/inbox/state { read: false }` worked only for the Inbox's own notifications).
- A role change applies to the two-factor requirement at once; an `ai.agent` step's duration counts the agent run.
- Studio polish: the selected option of a choice control shows in dark mode, the agent run page keeps its header and controls on one row at 1280 px, an enabled notification rule says **On**.

### Fixed
- **Inbox read state.** `POST /v1/projects/:projectId/inbox/state { read: false }` marked only Inbox notifications (`inb_…`) unread. Comment and discussion notifications, text mentions and note notices now go back to unread too. Only the caller's own items change: another person's ids change nothing.
- **Two-factor policy and role changes.** The policy answer was cached for 30 seconds, so making someone an instance admin or giving them an organization or project role a policy covers took up to 30 seconds to apply. A change of a membership, a role or a policy now clears the cached answer at once.
- **Step duration.** A step that waits and checks again (`ai.agent`, `approval`, `waitFor`, `delay`) recorded only its last check as `durationMs` (an `ai.agent` step showed 0 ms while its Started and Finished times spanned the agent run). The duration now runs from the step's start to its end.
- **Choice controls in dark mode.** The selected option of a segmented control (an automation's Versions › Compare with, the Inbox's Show and others) was hardly visible in dark mode. It has a stronger fill there.
- **Notification rules.** An enabled rule had an empty Status cell in Settings › Notifications (server, organization and project). It now shows **On**, next to **Off** and **Failing**.

### Changed
- **Agent run page.** The header keeps one row at 1280 px: **Open agent** and **Turn into an eval case** are in its ⋯ menu for a background run. When the report of an active run has four controls, **Take over** and **Cancel run** are in its ⋯ menu.
- **Inbox rows.** An update's row has **Mark unread** (or **Mark read**) beside Snooze and Done.
