# Chat channels

Connect a project to Google Chat: people ask the AI assistant in a direct message with the project's chat app and decide approvals with buttons there. The chat module (`chat`, needs `ai`), project admins. Guide: [Chat channels](../../../docs/guides/chat-channels.md).

The tools are in the toolset `ai` (`?toolsets=core,ai`, or `call_tool`). While the module is off they are hidden and the routes answer `404 module_disabled`: an instance admin turns it on with `update_settings { section: "modules" }`, or ask.

1. **Look first**: `call_api GET /v1/projects/<pid>/chat-connections`. Report each connection's `state` (`setup`, `active`, `failing`, `off`), `missing` and `lastError`.
2. **Create the connection before the credentials**: `upsert_chat_connection { name: "Google Chat", dryRun: true }`, then without `dryRun`. Give the user the answer's `eventsUrl`: it goes into the Chat API's configuration (HTTP endpoint URL, authentication audience **Project number**).
3. **Add the credentials the user gives you**: `upsert_chat_connection { id, projectNumber, serviceAccountKey }`. The key is the service account's whole JSON key file. Never invent one and never repeat it back: it is stored encrypted and never returned.
4. **Test**: `test_chat_connection { id }` checks the key with Google; `space: "spaces/<id>"` also posts a test message (the app must be in the space). Report `ok` and, on failure, `error`.
5. **People link themselves**: each person opens Account › Chat accounts in the Studio, gets a code and sends `link <code>` to the app in a direct message. Never link someone else; an agent acting for a person may get that person's code with `call_api POST /v1/auth/chat-link-codes` and hand it to them.
6. **Shared spaces** stay off (`sharedSpaces: false`) unless the user asks: answers in a space are visible to everyone in it. Say so before you turn it on.
7. **Post activity to a space**: a project's notification channel of kind `chat`, see [notification-channels](notification-channels.md).
8. **Remove**: `call_api DELETE /v1/projects/<pid>/chat-connections/<id>` after the user agreed; `upsert_chat_connection { id, enabled: false }` stops it for a while.

Errors: `invalid_chat_connection` (`details.field`), `chat_connection_incomplete` (`details.missing`), `chat_platform_error` (Google refused: the key, the Chat API, or the app not in the space).
