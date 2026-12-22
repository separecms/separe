## Safe decisions about the work of agents

Summary:
- Breaking: approving an agent's draft keeps the change in the draft and publishes nothing; publishing is the new decision `publish` ([upgrade notes](#safe-decisions-about-the-work-of-agents)).
- Changed: **Reject undoes only the agent's change.** What people wrote in the same draft stays, and the review shows exactly what the agent changed.
- Fixed: **A publish waits for the change it belongs to.** The assistant's card reads **Apply and publish**, and a newer proposal replaces the older one.

### Upgrade notes
- **Scripts and integrations that published with `approve`:** send `"decision": "publish"` for draft reviews (`POST /v1/projects/<project>/tasks/decide`, `decide_task`). `approve` still answers `ok`, but the document stays a draft.
- **Scripts that discarded a draft with `reject`:** `reject` undoes the agent's change and keeps the rest. To drop the whole draft, use the discard action (`discard_draft`).
- **Approval rules for publishing** (`actions: ["publish"]`) cover the decision `publish` on agents' drafts. To ask for approvals on keeping a change too, add the action `content`.
- **Agent policies:** `decide_task` with `publish` counts in the group `content.publish`.
- Drafts that agents changed before the upgrade have no record of the change. They can be approved or published; undo them from the document's history.

### Added
- **Publish… on an agent's draft**, a step of its own for people who may publish. Its dialog names the document, the fields that go live and the validation errors ([Agent drafts](docs/guides/ai-agents.md#agent-drafts)).
- **`decision: "publish"`** for draft reviews in `POST …/tasks/decide` and `decide_task`, and `revs` to refuse a draft that changed since you looked (`409 revision_mismatch`) ([Tasks](docs/reference/http-api/automations-and-webhooks.md#tasks)).
- **`details.changes`, `details.reject`, `details.publishes` and `details.problems`** of a draft review, and `outcome` on a decided one: what the agent changed, what Reject will do, what Publish makes live.
- **Drafts in a run's report:** **Waits for you** and `report.waiting.drafts` count the open reviews of the drafts it wrote.

### Changed
- **Approve** keeps an agent's change in the draft, in the Studio, over HTTP and MCP, in bulk and in chat channels. People need `content:write` for it.
- **Reject** puts the agent's fields back and keeps everything people wrote. A field somebody changed since stays; when all of them were, it answers `409 review_cannot_undo`. A document the agent created and nobody edited moves to the Trash.
- **Approval rules** count approvals to publish an agent's draft on their own, and start again when the draft changes ([Approval rules](docs/guides/inbox.md#approval-rules)).

### Fixed
- A held call that publishes a document cannot run before the proposed change to it is decided (`409 proposal_pending`). The assistant's card offers **Apply and publish** (`apply` on `…/calls/:id/run`) ([Other changes](docs/guides/ai-assistant.md#other-changes-run-or-cancel)).
- A newer proposal for the same document in one conversation or run closes the older undecided one (`409 proposal_replaced`).
- Reverting a run closes its proposals, its held calls and the reviews of its drafts.
- The assistant says that its cards wait in the conversation, not in the Inbox.
