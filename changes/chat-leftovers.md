Module: chat
Summary:
- Removing a chat connection that notification channels still send through is refused (`409 chat_connection_in_use`); the Studio lists those channels with links. Decisions made from chat are recorded in Activity with the channel **Chat**.

### Changed
- **Chat connections in use.** `DELETE /v1/projects/:projectId/chat-connections/:id` answers `409 chat_connection_in_use` while notification channels of kind `chat` send through the connection, with `details.channels` (`id`, `name`) and a hint. Connections list those channels as `channels`. In Settings › AI › Chat channels, **Remove** shows them, each a link that opens the channel in Settings › Notifications (`?tab=channels&channel=<id>`).
- **Activity channel `chat`.** Decisions from a chat card, linking a chat account and the assistant's work for a person in a chat are recorded with `via: "chat"` (Channel **Chat** in Activity and in account emails), not `system` or `api`.
- **Chat direct messages** are documented as best effort: sent once, without retry; the Inbox keeps the item.
