Summary:
- The chat app works in Slack and Microsoft Teams: people ask the AI assistant in a direct message or a channel and decide what waits for them with buttons, with their own access.

Module: notifications

### Added

- **Slack and Microsoft Teams** as platforms of a chat connection (Settings › Notifications › Chat app), next to Google Chat. The same linked people, permissions, approvals, limits, pauses and AI budget apply. Setup guides: `docs/guides/chat-channels/slack.md` and `docs/guides/chat-channels/teams.md`.
- **The app manifest** to paste is part of a Slack or Teams connection (`manifest`, and in the Studio).
- **A link code for one app:** `POST /v1/auth/chat-link-codes { connectionId }`. `GET /v1/auth/chat-links` also lists the apps a person can link to, and Account › Chat accounts has a picker when there are several.
- Error code `chat_workspace_refused`: a signed request from another Slack workspace or Teams tenant.

### Changed

- A Slack or Teams account is linked for one connection. Replacing the app behind the connection unlinks its people; the Studio asks first.
- `chat-connections` answers and accepts the fields of the connection's own platform; a field of another platform is `400 bad_request`.
- A Google Chat notification channel accepts a Google Chat connection only.

### Security

- A link code sent in a shared space is spent at once, so nobody who reads it there can use it.
- The chat app's events URL reads at most 256 KB of a request, whatever size the request declares.
- Tokens signed with unknown keys no longer make the server fetch Google's certificates for each request.
- Messages waiting in the chat app's queue are dropped when the project was archived or its organization suspended meanwhile.
