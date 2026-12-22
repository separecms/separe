# Chat app

Connect a project to Google Chat, Slack or Microsoft Teams: people ask the AI assistant in a direct message with the project's chat app and decide approvals with buttons there. Part of the notifications module (`notifications`; needs `ai` too), project admins. Guides: [Chat app](../../../docs/guides/chat-channels.md), [Slack](../../../docs/guides/chat-channels/slack.md), [Microsoft Teams](../../../docs/guides/chat-channels/teams.md).

Chat connections are [Studio only](../../../docs/reference/permissions.md#agent-boundaries): a person creates them, adds the service's credentials, tests and removes them in Settings › Notifications › Chat app. Agents read them. While either module is off its routes answer `404 module_disabled`: turning it on with `update_settings { section: "modules" }` waits for a person's approval.

1. **Look first**: `call_api GET /v1/projects/<pid>/chat-connections`. Report each connection's `platform`, `state` (`setup`, `active`, `failing`, `off`), `missing`, `lastError` and `channels` (the notification channels that send through it).
2. **Guide the setup**: the person creates the connection in the Studio, creates the app at the service with its `eventsUrl`, then pastes the credentials in the Studio. Never ask for a credential in chat.
   - Google Chat: HTTP endpoint URL = `eventsUrl`, authentication audience **Project number**; then the project number and the service account's JSON key.
   - Slack: **Create New App › From a manifest** with the connection's `manifest` (you may show it: it holds no secret); then the signing secret and the bot token, and **Retry** on the Request URL.
   - Teams: a **Single Tenant** Azure Bot with `eventsUrl` as its messaging endpoint; then the app ID, the tenant ID and a client secret, and an app package made of `manifest` and two icons.
   A change you try answers `403 studio_only`: give the user `details.url`.
3. **People link themselves**: each person opens Account › Chat accounts in the Studio, picks the app, gets a code and sends `link <code>` to the app in a direct message. Never link someone else. In Slack and Teams a link holds for one connection, so each project's app is linked on its own.
4. **Shared spaces** and channels stay off (`sharedSpaces: false`) unless the user asks: answers in a space are visible to everyone in it. Say so when they consider it.
5. **Post activity to a space**: a project's `google_chat` channel with `connectionId` and `space`, see [notification-channels](notification-channels.md). A connection with such channels cannot be removed (`409 chat_connection_in_use`, `details.channels`): the person deletes or repoints those channels first.
6. **Decisions from chat** are recorded in Activity with `via: "chat"`; filter `list_activity` with it to see what people decided there.

To stop the app for a while: `update_settings { section: "notificationPauses", value: { part: "chat", paused: true, until? } }`.

Errors: `invalid_chat_connection` (`details.field`), `chat_connection_incomplete` (`details.missing`), `chat_connection_in_use` (`details.channels`), `chat_workspace_refused` (another Slack workspace or Teams tenant), `chat_platform_error` (the service refused: the credentials, or the app not in the space or channel).
