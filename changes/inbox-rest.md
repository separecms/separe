Summary:
- The Inbox is live: new tasks, mentions and approvals show in the Inbox, its counts and the bell without a reload (a per-person event stream, `GET …/inbox/events`).
- Follow or unfollow a saved view from its menu; edit a proposed reference or image before you approve an agent's proposal.

### Added
- **Live Inbox.** `GET /v1/projects/:projectId/inbox/events` streams a person's own Inbox counts as Server-Sent Events (`welcome`, `inbox`); at most 5 streams per person. The Studio keeps the Inbox, the sidebar's count, the bell and Tasks current with it and polls only while it is down (TES-843).
- **Follow view.** The menu of a saved view (its tab's ⋯, or the list's ⋯ when the type has one view) has **Follow view** and **Unfollow view**; matches arrive under Updates. Agents use `call_api` on `PUT …/inbox/subscriptions` (TES-843).
- **Edit references and images before approving.** In Tasks › AI review, **Edit** turns a proposed reference or image into chips: remove one, pick another document (of the field's types) or another image from the media library, then apply (TES-843).

### Changed
- An end-to-end test covers two approvers on a shared project: the first approval waits, the second publishes, and the first person's Inbox follows live.
