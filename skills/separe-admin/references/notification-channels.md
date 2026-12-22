# Notifications to channels

Send chosen activity to a team chat, email addresses or phones: the notifications module (`notifications`), at the project, an organization or the server. Guide: [Notifications to channels](../../../docs/guides/notification-channels.md). A person's own notifications (Account › Notifications) are not this; they need no module.

The tools are in the toolset `automations` (connect with `?toolsets=core,automations`, or `call_tool`); each takes `scope` (`project`, `organization`, `instance`) and needs the level's administrators: a project admin, an organization administrator, an instance admin's personal agent token. While the module is off they are hidden and the routes answer `404 module_disabled`: turning it on with `update_settings { section: "modules" }` waits for a person's approval.

Channels hold secrets (webhook URLs, SMTP and SMS credentials), so they are [Studio only](../../../docs/reference/permissions.md#agent-boundaries): a person adds, changes, tests and deletes them in Settings › Notifications › Channels (Server admin › Notifications › Channels for the server). Rules are agent work.

1. **Look first**: `list_notification_channels` and `list_notification_rules`. A channel with `state: "paused"` or `"failing"` has `pausedReason` or `lastError`: report it.
2. **A new channel**: tell the user which kind fits (`slack`, `teams`, `discord` or `google_chat` for a chat's incoming webhook; `google_chat` also through a project's chat app; `webhook` for any URL, signed; `email`; `sms`, which costs money) and give them the Studio link (`details.url` of a `403 studio_only` answer). Never ask for a webhook URL or credentials in chat.
3. **Test** is in the Studio too, next to the channel.
4. **Write the rule with a preview**: `upsert_notification_rule { name, filters: { action: [...] }, channels: [id], dryRun: true }`.
   - `list_notification_rules { actions: true }` lists the actions by area and, at an organization or the server, the `projects` a rule may name. Patterns: `document.published`, `forms.*`, `auth.2fa.*`, `*`. Narrow with `docType`, `dataset`, `actorKind`, `project` (organization and server rules; an organization's own projects only).
   - Show the user `preview.matched` of `preview.checked` and the message of one channel, then send the same call without `dryRun`.
   - A rule sends only its level's activity, and private types only with `includePrivate: true`: ask before you set it, a chat is outside Separe.
5. **Pace**: `batchSeconds` (one message per burst), `maxPerHour` per channel, `quietHours { from, to, timeZone }`.
6. **Follow up**: `list_notification_deliveries { status: ["failed"] }`; send one again with `call_api` `POST …/notification-deliveries/<id>/retry`. A channel paused after repeated failures resumes in the Studio once the cause is fixed and a test passes.
7. **Remove**: `delete_notification_rule` with `confirm: true` after the user agreed. To stop a rule for a while, `enabled: false` instead. A person deletes channels in the Studio.
8. **Pause** every rule of a place (an incident, a migration): `update_settings { section: "notificationPauses", value: { part: "rules", paused: true, until? } }`; `get_settings` of the section shows the pauses in force. A pause with `reason: "upgrade"` holds what was off before an upgrade: resuming it waits for a person's approval, so ask first, then send the same value with `call_api` `PUT …/notification-pauses`.
