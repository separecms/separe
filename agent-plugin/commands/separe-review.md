---
description: Review a website or plugin repository that uses Separe against the Separe best practices and report concrete fixes.
---

# Separe code review

Load the `separe-best-practices` skill first (and `separe-content-modeling` for the schema). Then review, file by file, and report findings with the file, the line, why it matters and the fix. Do not change code unless the user asks.

## Setup

- The `separe` package is a dependency, its version matches the server's minor version (`npx separe doctor` reports both).
- The server address, project and tokens come from the environment (`SEPARE_URL`, `SEPARE_PROJECT_ID`, `SEPARE_READ_TOKEN`); no token is committed, and no write token reaches browser code.

## Schema

- Types use `defineType`, `defineField` and `defineArrayMember` from `separe/schema`, in `separe.config.ts`.
- Data over presentation: fields describe content, not looks (no `bigHeroRed`).
- References for shared things (authors, categories), objects for parts of one document; singletons for one-off documents.
- Validation where editors need it; removed fields deprecated first, renames migrated.
- `npx separe schema diff` reports no drift between the code and the server.

## Queries and data

- GROQ queries wrapped in `defineQuery`, with parameters instead of string interpolation, projecting only the fields the page needs.
- Types from `npx separe typegen`, not hand-written.
- Drafts and private datasets only with a token on the server side; public pages read the published perspective.

## Frontend

- Images through the image URL helpers with sizes and alt text, not raw asset URLs.
- Rich text rendered with the Portable Text helpers and custom components for custom blocks.
- Array items keyed by `_key`, not by index.
- Revalidation or live updates wired to Separe webhooks or the live API as the framework guide says; preview and visual editing only behind a secret.
- SEO fields (title, description, Open Graph image) come from the content.

Finish with a short summary: what is good, the three most important fixes, and what to do next.
