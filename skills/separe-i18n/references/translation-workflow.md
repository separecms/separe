# Translation workflow

Translation jobs, review and the glossary. This is the optional `translation` module: its tools appear only while it is on (translating with `run_agent_action` or by hand and the UI dictionary work without it). Guide: [Translation workflow](../../../docs/guides/localization.md#translation-workflow).

## Jobs

1. `get_translation_status` without arguments: providers and whether they are ready (`llm`: the server's AI; `agent`: you, over MCP), the default (`llm` when the project can use AI, else `agent`), translatable types, glossary size, how many results wait for review.
2. The glossary comes with `get_translation_work`: follow its terms; never translate `doNotTranslate` terms. Add agreed terminology when the user asks: `call_api` `POST /v1/projects/<project>/translation/glossary { term, translations?, doNotTranslate? }`.
3. `start_translation_job` with `type` (or `ids`), `toLangs`, `scope` (`missing` by default, `outdated`, `all`) and `provider`. Run it with `dryRun: true` first and tell the user the item count and characters (the `llm` provider calls the server's model, which costs money and counts toward the project's AI budget). `400 mt_not_configured` means `llm` is not ready (no model in Server admin › AI, AI off for the project, or your credential has no `ai:use`): use `provider: "agent"` and translate yourself, or ask an instance admin. Which model `llm` uses is the `translation` purpose of the server's AI settings (server skill `separe-admin`, reference `ai-provider`).
4. Watch it with `list_translation_jobs` (`id` for the items). A job ends in `review`: the results are drafts.
5. **You as the translator** (`provider: "agent"`): the job waits. Loop: `get_translation_work` returns segments (`id`, `text`, `format`) plus glossary and instructions; translate every segment (keep inline Markdown, links and placeholders when `format` is `markdown`); `submit_translations` with `translations: { "<segment id>": "text" }` (`dryRun: true` checks completeness and glossary). Repeat until `remaining` is 0.
6. Review: `list_translation_reviews` lists results with glossary issues. Decide them with `review_translation`. `decision: "accept"` keeps them as drafts, `decision: "publish"` makes them live. Both are a human decision unless the user explicitly asks you (they need `content:publish`); `decision: "reject"` (dry run first) reverts localized values or discards a new translation.

## The glossary

- One list per project: a term in the source language with a preferred translation per locale, or `doNotTranslate: true` (brand and product names).
- It applies to every AI translation while the module is on: the `llm` provider of jobs, the work you get from `get_translation_work`, and `run_agent_action` with `translate`. Results of jobs are checked against it.
- Fields set to `copy` or `ignore` in their translate option, references, slugs and enums are never translated.

## HTTP recipes

Actions without a tool of their own, as the arguments of `call_api`. A recipe with `"dryRun": true` changes nothing: send it as written, show the result, then send it without `dryRun`. `"confirm": true` belongs in the call once the user agreed.

- Add a glossary term: `{ "method": "POST", "path": "/v1/projects/<project>/translation/glossary", "body": { "term": "headless", "translations": { "<language>": "<translation>" } }, "dryRun": true }`
- Change it: `{ "method": "PUT", "path": "/v1/projects/<project>/translation/glossary/<id>", "body": { "doNotTranslate": true }, "dryRun": true }`
- Delete it: `{ "method": "DELETE", "path": "/v1/projects/<project>/translation/glossary/<id>", "confirm": true }`
- Cancel a translation job: `{ "method": "POST", "path": "/v1/projects/<project>/translation/jobs/<id>/cancel" }`
- Resume it: `{ "method": "POST", "path": "/v1/projects/<project>/translation/jobs/<id>/resume" }`
