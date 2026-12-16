Module: digests

Module: digests

Summary:
- Digests: scheduled email digests an administrator defines for a project or an organization, from the dashboard widgets, rendered for each recipient with their own access (an optional module).
- Settings › Digests with a live preview, **Preview as**, a test to yourself, **Send now** and the history; a per-digest unsubscribe only the person can undo.
- Agents: `list_digest_sources`, `list_digests`, `upsert_digest` (`dryRun` preview), `preview_digest`, `send_digest` and `delete_digest`.

### Added
- **The digests module** (`digests`, off by default). It has its own guide: [Digests](../docs/guides/digests.md).
  - A digest has a name, up to 12 sections, its recipients, a schedule and **Skip when there is nothing new**.
  - Recipients are named roles and people (`assigned`), or members who opt in (`subscribe`). They are worked out again at every run.
  - The schedule is daily, weekly or monthly at an hour, or a custom cron with at most four runs a day. It takes a time zone and quiet weekdays.
- **Sections are dashboard widgets.** A widget can now describe a period (`digest()` in the widget definition), so dashboards and digests share one catalogue.
  - Project sections: tasks, recent edits, publish blockers, submissions (counts only), activity (optionally filtered by action), project health, backups, webhook deliveries, API traffic, content stats, upcoming items, comments, knowledge bases, AI agents, views and queries, and a Markdown note.
  - Organization sections: projects, needs attention, usage and activity.
- **Per-recipient rendering.** A section the recipient could not see on their dashboard is left out. A digest with nothing new is not sent, and a note alone does not count as news.
  - Each person's period starts where their last digest ended, at most 31 days back.
- **Delivery.** Project digests use the project's transport and email branding (with the project's or the organization's brand where it has no name or logo). Organization digests use the organization's transport and brand.
  - The `digest-runs` job runs every 5 minutes. There is one run per digest and cut-off, and the idempotency key is `digest:<id>:<user>:<cut-off>`.
  - Emails are logged with the source `digest`. Runs and deliveries are kept for 90 days.
- **Unsubscribing.** Every digest has a one-click unsubscribe link for that digest only (`digest:<id>`) and a switch in Account › Notifications › Digests.
  - Only the person can subscribe again. An administrator who names them again does not undo it.
- **Routes**:
  - project: `/v1/projects/:projectId/digests`, its `preview`, `test`, `send` and `runs`, and `…/digest-sources`
  - organization: the same under `/v1/organizations/:oid`
  - a person's own: `GET /v1/auth/digests` and `PUT /v1/auth/digests/:id/subscription`
- **Activity.** `digest.created`, `digest.updated`, `digest.deleted`, `digest.previewed`, `digest.test_sent`, `digest.sent`, `digest.subscribed` and `digest.unsubscribed`.
- **Error codes.** `digest_not_found`, `digest_source_unknown`, `digest_section_invalid`, `digest_recipient_not_member`, `digest_limit_reached` and `digest_schedule_invalid`.
- **Migration** `090_digests` adds the tables `digests`, `digest_runs`, `digest_deliveries` and `digest_subscriptions`.
- **Demo.** *Weekly editorial digest* has been sent once, so its history has a run. *Daily agent report* is for subscribers, and the demo admin has subscribed.

### Changed
- **The personal daily digest moved to `src/digest/`**, with its schedule and a sectioned email layout that defined digests share. Its emails are unchanged byte for byte.
- **The dashboard's Recent activity widget** can be limited to some actions (`action`, such as `document.*` or `ai.*`).
- **The email toolset** has the six digest tools.
