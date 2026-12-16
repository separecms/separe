# Notifications to channels

Send chosen activity to a team chat, email addresses or phones: the notifications module (`notifications`), at the project, an organization or the server. Guide: [Notifications to channels](../../../docs/guides/notification-channels.md). A person's own notifications (Account › Notifications) are not this; they need no module.

The tools are in the toolset `automations` (connect with `?toolsets=core,automations`, or `call_tool`); each takes `scope` (`project`, `organization`, `instance`) and needs the level's administrators: a project admin, an organization administrator, an instance admin's personal agent token. While the module is off they are hidden and the routes answer `404 module_disabled`: turn it on with `update_settings { section: "modules" }` (instance admins), or ask.

1. **Look first**: `list_notification_channels` and `list_notification_rules`. A channel with `state: "paused"` or `"failing"` has `pausedReason` or `lastError`: report it before you change anything.
2. **Add a channel** with what the user gives you. Never invent a webhook URL or credentials, and never repeat them back: they are secrets, stored encrypted and never returned.
   - A chat: `upsert_notification_channel { kind: "webhook", format: "google_chat" | "slack" | "teams" | "discord", url, name }`. Where the user finds the URL: the guide's setup sections. Google Chat replies in one thread per document, rule or run; `threads: false` posts each message on its own.
   - Any URL: `format: "json"`. The answer's `signingSecret` goes to the user once.
   - Email: `{ kind: "email", addresses: [...] }`, sent through the level's email settings.
   - SMS: `{ kind: "sms", provider: "twilio" | "vonage" | "http", numbers: ["+421…"], sender, dailyCap, shortLinks: true }` with the provider's credentials. SMS costs money: keep `dailyCap` low and say so. `shortLinks` sends a short `/n/<code>` link of the server (valid 30 days) instead of the long Studio link.
   - A project's chat app (the chat module): `{ kind: "chat", connectionId, space: "spaces/<id>" }` posts as the app instead of a webhook ([chat-channels](chat-channels.md)).
   - An instance admin may give a secret as an environment reference (`"url": "env:TEAM_CHAT_WEBHOOK"`); anyone else gets `403 env_reference_forbidden`.
   - `dryRun: true` checks a body without saving. `warnings` (a URL that does not look like the chosen chat) go to the user.
3. **Test** it: `test_notification_channel { id }` sends a message that starts with `Separe test:`. Report `ok`, `status` and, on failure, `error` and `response`.
4. **Write the rule with a preview**: `upsert_notification_rule { name, filters: { action: [...] }, channels: [id], dryRun: true }`.
   - `list_notification_rules { actions: true }` lists the actions by area and, at an organization or the server, the `projects` a rule may name. Patterns: `document.published`, `forms.*`, `auth.2fa.*`, `*`. Narrow with `docType`, `dataset`, `actorKind`, `project` (organization and server rules; an organization's own projects only).
   - Show the user `preview.matched` of `preview.checked` and the message of one channel, then send the same call without `dryRun`.
   - A rule sends only its level's activity, and private types only with `includePrivate: true`: ask before you set it, a chat is outside Separe.
5. **Pace**: `batchSeconds` (one message per burst), `maxPerHour` per channel, `quietHours { from, to, timeZone }`.
6. **Follow up**: `list_notification_deliveries { status: ["failed"] }`; send one again with `call_api` `POST …/notification-deliveries/<id>/retry`. A channel paused after repeated failures resumes with `upsert_notification_channel { id, paused: false }` once the cause is fixed and a test passes.
7. **Remove**: `delete_notification_rule` or `delete_notification_channel` with `confirm: true` after the user agreed. To stop a rule for a while, `enabled: false` instead.
