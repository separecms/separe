# Chat app

Connect a project to Google Chat: people ask the AI assistant in a direct message with the project's chat app and decide approvals with buttons there. Part of the notifications module (`notifications`; needs `ai` too), project admins. Guide: [Chat app](../../../docs/guides/chat-channels.md).

Chat connections are [Studio only](../../../docs/reference/permissions.md#agent-boundaries): a person creates them, adds the Google credentials, tests and removes them in Settings › Notifications › Chat app. Agents read them. While either module is off its routes answer `404 module_disabled`: turning it on with `update_settings { section: "modules" }` waits for a person's approval.

1. **Look first**: `call_api GET /v1/projects/<pid>/chat-connections`. Report each connection's `state` (`setup`, `active`, `failing`, `off`), `missing`, `lastError` and `channels` (the notification channels that send through it).
2. **Guide the setup**: the person creates the connection in the Studio and puts its `eventsUrl` into the Chat API's configuration (HTTP endpoint URL, authentication audience **Project number**), then adds the project number and the service account's JSON key there. Never ask for the key in chat. A change you try answers `403 studio_only`: give the user `details.url`.
3. **People link themselves**: each person opens Account › Chat accounts in the Studio, gets a code and sends `link <code>` to the app in a direct message. Never link someone else.
4. **Shared spaces** stay off (`sharedSpaces: false`) unless the user asks: answers in a space are visible to everyone in it. Say so when they consider it.
5. **Post activity to a space**: a project's `google_chat` channel with `connectionId` and `space`, see [notification-channels](notification-channels.md). A connection with such channels cannot be removed (`409 chat_connection_in_use`, `details.channels`): the person deletes or repoints those channels first.
6. **Decisions from chat** are recorded in Activity with `via: "chat"`; filter `list_activity` with it to see what people decided there.

To stop the app for a while: `update_settings { section: "notificationPauses", value: { part: "chat", paused: true, until? } }`.

Errors: `invalid_chat_connection` (`details.field`), `chat_connection_incomplete` (`details.missing`), `chat_connection_in_use` (`details.channels`), `chat_platform_error` (Google refused: the key, the Chat API, or the app not in the space).
