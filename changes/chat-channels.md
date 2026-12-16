Module: chat

Summary:
- Chat channels (the new `chat` module, needs AI): connect a project to Google Chat, ask the AI assistant in a direct message with your own access, and approve or reject what waits for you with buttons.
- People link their chat account with a one-time code (Account › Chat accounts) and choose which notifications come as direct messages; notification rules can post to a space as the chat app.

### Added
- **Chat channels module** (`chat`, off by default, needs `ai`). Settings › AI › Chat channels: a project's Google Chat app connections. A connection is created first, with the events URL the Chat app's configuration needs; the Cloud project number and the service account key (stored encrypted, never returned) come after. States `setup`, `active`, `failing` and `off`, a test (credentials, and a test message to a space), a dataset, and **Answer in shared spaces** (off by default).
- **Linked chat accounts.** Account › Chat accounts gets a one-time code (10 minutes, once) that the person sends to the app in a direct message (`link <code>`). People are never matched by name or email. `unlink` and `help` work in the chat too. Linked accounts stay visible and removable while the module is off.
- **The assistant in the chat.** A message from a linked person is one assistant turn with that person's access in the connection's dataset, streamed into the thread (a post, then edits about once a second), with its sources. Each thread is one conversation. Unknown people get instructions and nothing else. Runs have the trigger `chat` ("Team chat") and writes carry `via: "chat:google_chat"`.
- **Decisions from chat.** In direct messages: Needs you items (Approve, or Reject with a reason), the assistant's held calls (Run, Cancel; Run continues the turn) and its proposed changes (Apply, Discard). Decided with the person's own access; a card in a shared space decides nothing.
- **Direct messages for notifications.** `GET`/`PATCH /v1/auth/notifications` have `chat: { <kind>: bool }`: approvals waiting, their reminders and escalated agent calls are on by default, review requests, agent runs, standing goals and failed automations off.
- **Notification channel kind `chat`.** A project's channel posts the Google Chat card as the connected app to a space (`connectionId`, `space`, `threads`), in the Studio as the kind **Chat app**.
- **Routes**: `GET`, `POST /v1/projects/:projectId/chat-connections`, `PATCH`, `DELETE …/:id`, `POST …/:id/test`, `POST /p/:projectId/v1/chat/:id/events`, `POST /v1/auth/chat-link-codes`, `GET /v1/auth/chat-links`, `DELETE /v1/auth/chat-links/:id`.
- **MCP**: `upsert_chat_connection` (the key is a sensitive argument; dry run) and `test_chat_connection` in the toolset `ai`; `upsert_notification_channel` takes `connectionId` and `space`. The connections are in the policy group `admin.integrations`.
- **Error codes**: `chat_signature_invalid`, `invalid_chat_connection`, `chat_connection_incomplete`, `chat_connection_off`, `chat_platform_error`.
- **Activity**: `chat.connection_created`, `chat.connection_updated`, `chat.connection_deleted`, `chat.connection_tested`, `chat.account_linked`, `chat.account_unlinked`.
- **Database**: migrations `087_chat` (connections, linked accounts, link codes, threads, the event queue) and `088_chat_kinds` (`chat` in `ai_runs.trigger` and `notification_channels.kind`).
- **Demo**: a Google Chat connection in its setup state and the demo admin's sample linked account.
- **Docs**: the guide Chat channels (`docs/guides/chat-channels.md`), the module, the routes, the tools and the error codes; the admin skill's `chat-channels` reference. `THIRD-PARTY-NOTICES.md` lists the parts adapted from the Chat SDK's Google Chat adapter (MIT, Vercel, Inc.).

### Security
- The events route accepts only requests signed by Google for the connection's Cloud project number (signature against Google's published certificates, audience, expiry), takes no Separe credential, caps the body at 256 KB, deduplicates by message id and rate limits per connection (60 a minute, 600 an hour) and per sender (20 a minute).
