## A dry run never stands in for an approval

Module: mcp, agents

Summary:
- Security: an agent whose changes need approval could restore deleted comments, notes and discussions without it, by adding `dryRun: true`.

### Security
- **`restore_deleted_document` with `kind: comments`, `notes` or `discussions`** ignored `dryRun: true`: the call skipped the approval of the agent's policy and restored the item. It now answers `400 dry_run_unsupported`, also through `call_api` and over HTTP. The agent still needed the permission to restore the item; documents and media were not affected.
- **Every tool that calls a route** refuses a `dryRun` that would not reach the route.
