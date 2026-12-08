---
description: Deploy the Separe schema from separe.config.ts - diff first, explain breaking changes and their impact, then deploy.
---

# Deploy the Separe schema

The schema lives in the repository (`separe.config.ts`) and the server gets it with a deploy, like `sanity schema deploy`.

1. **Check the connection.** `npx separe whoami` (or a `SEPARE_TOKEN` with `schema:write` in `.env`). Not signed in: `npx separe login --url <url>`.
2. **Diff.** Run `npx separe schema diff` and read every change. A change marked `BREAKING` with documents under impact would make published content invalid.
3. **Explain before deploying.** Tell the user what changes, which changes are breaking, and how many documents each one affects. Propose a safe path for breaking ones: a new optional field plus a migration, `deprecated` on the old field, or a rename with `npx separe migration run` on the server side.
4. **Dry run** when anything is breaking: `npx separe schema deploy --dry-run`.
5. **Deploy** after the user agrees: `npx separe schema deploy`. Exit code 2 means the deploy was blocked by a breaking change; only add `--force` when the user explicitly accepts invalid documents.
6. **Owner.** If the server answers that the schema is owned by "live" (edited in the Studio), do not use `--takeover` without the user's explicit consent: it replaces the live edits.
7. **Verify.** `npx separe schema diff` reports no changes. Over MCP, `get_schema` shows the new types.
8. **Types.** Regenerate them: `/separe-typegen`.

Never deploy a schema the user has not seen, and never change content to make a breaking deploy pass without asking.
