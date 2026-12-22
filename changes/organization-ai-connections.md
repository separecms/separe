## AI connections per organization

Module: ai

Summary:
- Added: an organization can have its own AI connections (providers, keys and models). Its projects use them before the server's, and the organization pays; a project admin chooses whose connection the project uses

### Added

- **Organization settings › AI › Connections** (TES-864). [Guide](../guides/ai/projects.md#connections-of-an-organization).
  - An administrator of the organization sets providers, write-only keys, the main model, fallbacks and models per purpose, on the same screen as Server admin › AI. The page lists whose connection each project uses.
  - The nearest connection answers: the project's own models, then the organization's connection, then the server's. Nothing changes until an organization adds one.
  - **Settings › AI › Connection** of a project: automatic, the organization's or the server's, and which one answers now. Project admins never see the organization's key or address.
  - The organization pays: the permission to use the server's models is not needed, and the project's budget, which caps the server's money, does not apply. The AI log says who paid (`paidBy`).
  - A removed connection gives way to the server's where the project may use it. A broken one fails and never falls back to the server. A moved project uses the connection of its new organization from the next call, and a suspended organization's key is not used.
  - Base URLs must be public addresses unless `SEPARE_ALLOW_PRIVATE_NETWORK` allows private ones.
  - HTTP: `GET`, `PATCH`, `DELETE /v1/organizations/:oid/ai`, `POST …/ai/test`, `POST …/ai/models`. Changing connections and the project's choice is a person's; agents read them with `get_settings` (scope `organization`, section `ai`; `effective.source` in the project's) and test them with `test_ai { scope: "organization" }`.
  - Migration `107_organization_ai` adds the payer to the AI log.

### Changed

- The summaries of an organization's digests use the organization's connection when it has one.
