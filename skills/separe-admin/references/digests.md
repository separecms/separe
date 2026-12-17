# Digests

Scheduled emails an administrator defines for a project or an organization: the digests module (`digests`). Each recipient's copy is rendered with their own access, and nobody gets an empty one. Guide: [Digests](../../../docs/guides/digests.md). A person's own daily digest of mentions and replies (Account › Notifications) is not this; it needs no module.

The tools are in the toolset `email` (connect with `?toolsets=core,email`, or `call_tool`); each takes `scope` (`project`, `organization`) and needs a project admin or an organization administrator. While the module is off they are hidden and the routes answer `404 module_disabled`: turning it on with `update_settings { section: "modules" }` (instance admins) waits for a person's approval.

1. **Look first**: `list_digests`, and `list_digest_sources` for the sections the level offers (each with its `settingsSchema`, and `visibleToYou`).
2. **Draft with a dry run**: `upsert_digest { name, sections, recipients, schedule, dryRun: true }`.
   - `sections`: `[{ source: "recently-edited", title?, settings? }, { source: "tasks" }, …]`, at most 12. `text` is a note (Markdown) and never makes a digest worth sending alone.
   - `recipients`: `{ mode: "assigned", roles: ["editor"], people: ["usr_…"] }`, or `{ mode: "subscribe", roles? }` so members opt in. People must be members.
   - `schedule`: `{ preset: "daily" | "weekly" | "monthly", hour, weekday?, monthDay?, timeZone?, quietWeekdays? }` or `{ preset: "custom", cron }` (at most four runs a day).
   - `aiSummary: { enabled: true }` (project digests, off by default): 2 to 4 sentences open each copy, one model call per distinct copy, paid from the project's AI budget. Check `list_digest_sources` → `aiSummary.available` first. Previews never call the model.
   - Read `preview.sections` (each section's `outcome`: `shown`, `empty`, `hidden`) and `nextRuns`; tell the user what the email holds and when it goes out.
3. **Save**: the same call without `dryRun`.
4. **Check**: `send_digest { id, test: true }` mails your own copy to you only. `preview_digest { id, as: "<user id>" }` shows a recipient's copy (it is recorded in the activity log, so say why).
5. **Send now** only when the user asks: `send_digest { id, dryRun: true }` first (who would get it), then `send_digest { id, confirm: true }`.
6. **History**: `list_digests { id, runs: true }`: each run with every recipient's status (`sent`, `skipped_empty`, `opted_out`, `unreachable`, `failed`).

Rules:

- Never re-add a person who unsubscribed: only they can subscribe again (Account › Notifications › Digests, or `PUT /v1/auth/digests/<id>/subscription` with their own connection).
- A digest sends real email to many people: prefer a test and a dry run, and keep `skipWhenEmpty` on.
- To pause a digest, `upsert_digest { id, enabled: false }`; `delete_digest` (with `confirm: true`) also removes its history.
- Channels (`targets`: notification channels and chat spaces, and the `audienceRole` they see it as) are Studio only. Read them in `list_digests`; never send them in `upsert_digest` (`403 studio_only`). When the user wants a digest in a team chat, tell them where: **Settings › Digests**, the digest, **Channels**. Deleting a digest that has channels is Studio only too.
- A copy that could not have its summary carries one plain line instead; the history's `summary` says which (`written` or the line).
- Errors name the fix: `digest_source_unknown` (see `list_digest_sources`), `digest_section_invalid` (the source's `settingsSchema`), `digest_recipient_not_member`, `digest_schedule_invalid`, `digest_limit_reached`.
