Summary:
- The Inbox no longer sends a waiting reminder for every task that was already open when it started (after the upgrade to 0.202), and reminder emails give the date in the project's time zone instead of ISO text.

### Fixed
- **Reminders for the backlog.** The first hourly pass of the Inbox reminded the deciders of every open task older than the reminder time, so an upgrade to 0.202.0 sent one email per old task. Waiting reminders now count only tasks opened since the Inbox first ran for the project; the reminder before a deadline is unchanged (TES-851).
- **Dates in reminders.** "Waiting since" and "Decide by" read like "3 Dec 2026, 17:24 CET" in the project's time zone, not as ISO text.
