## Organization guards

Summary:
- Changed: administrators of a suspended organization can still take access away: revoke tokens, connections, invitations and preview links, and remove members
- Added: a spending cap an organization sets on its own AI connection
- Added: a private document an agent wrote counts as your members' text once a person approved exactly what the agent wrote

### Added

- **A spending cap on an organization's AI connection** (TES-864, [guide](../guides/ai/projects.md#spending-cap)). Its administrators set a limit per day, week or month in **Organization settings › AI › Connections**, where a bar shows the spend against it.
  - Only calls the organization's key paid for count, in its projects and its digests. At the cap they answer `402 ai_budget_exceeded` with `details.scope: "organization"`, and the server's connection does not take over.
  - A project's own budget holds on the organization's connection as well; the stricter one stops the call.
  - HTTP: `budget` in `PATCH /v1/organizations/:oid/ai`, `usage` in its `GET`. Changing it is a person's.
  - Migration `125_organization_ai_budget` adds an index to the AI log.

- **A review makes an agent's text your members' own** (TES-935, [guide](../guides/custom-agents.md#a-review-makes-it-your-members-text)). When a person approves or publishes an agent's draft of a private type from its card in **Agent drafts**, agents that read the document no longer have to ask before they publish. Sending data out still waits.
  - It covers the revision the card showed and the writes in it. A later write by an agent, a token, an import or an automation marks the document again; copies and restored revisions are not covered.
  - Approving several drafts at once, chat buttons, the editor's publish and **Mark as reviewed**, agents, tokens and **See as** sessions do not count.
  - The card also lists link addresses, alt texts and other texts the before and after leave out.
  - HTTP: `reviewed: true` in `POST …/tasks/decide`, `details.review` on a draft review. Migration `126_content_reviews`.

### Changed

- **A suspended organization can shut people and credentials out** (TES-894, [guide](../guides/organizations.md#suspending-an-organization)). Its administrators revoke organization tokens, agent connections and invitations and remove members, and in its projects they also revoke preview links (`revoke_preview_links` for agents). Everything else still answers `423 organization_suspended`. The Studio shows only these actions there.
- Preview links can be revoked, and members removed, in an archived project too.
- A project of a suspended organization cannot be unarchived until the suspension is lifted.
