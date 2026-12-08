# Translate documents

Finding what is missing or outdated and translating documents one by one, in both translation models (field-level and document-level; see the table in SKILL.md). For more than a handful of documents use a job: [translation-workflow](translation-workflow.md). Guide: [Localization](../../../docs/guides/localization.md).

## Find what needs translating

- Document-level types: `get_translation_status` with `type` (the whole matrix) or `id` (one group). Each cell is `source`, `up-to-date`, `outdated` (the source changed after the translation) or `missing`.
- Field-level coverage: `get_translation_status` with `coverage: true`; empty localized values also show as `missing_translation` warnings in `validate_documents`. Both follow the languages of the document's sites: a document on sites that serve English and German is never missing Slovak, even when the project has it.

## Translate a document

1. Read the source with `get_document` (the field values) and `get_document { format: "text" }` (Portable Text as Markdown).
2. Translate yourself, keeping product names, URLs, code and Markdown structure intact. Follow the project's instructions (`get_project_context` → `instructions`: terminology, formality).
3. Write it:
   - **Which fields**: translate only fields whose mode is `translate`. The MCP instructions list each document-level type's `translate`, `copy` and `ignore` fields (`options.translate`); `copy` fields come from the source and `ignore` fields stay empty.
   - **Document-level, language missing**: `run_document_actions` with `{ "actionType": "separe.action.document.translate", "publishedId", "lang" }` and the translated text fields in `attributes`. References, images, dates and other `copy` fields are copied from the source; the slug is generated from the translated title when empty. It fails with `translation_exists` if that language exists: edit that document instead.
   - **Document-level, outdated**: `edit_document` on the existing translation (find its id in `get_translation_status`).
   - **Field-level**: `edit_document` with locale paths, e.g. `set: { "title.de": "…", "body.de": "## …" }`. `copy_locale_values` (`id`, `fromLang`, `toLang`) copies one language's values as a starting point.
   - **Synced types** (`[sync]`): `copy` fields of translations follow the source on every save; do not edit them on a translation. If one language needs its own value (a local price), `set_translation_sync` with `unlink: ["price"]`, then edit it. On a site-scoped synced type the translations' sites (`_sites`) follow the source too; change the source's sites, not a translation's.
4. With AI actions enabled you may instead use `run_agent_action` with `action: "translate"`, `documentId` and `to: ["de"]`: the server translates and validates against the schema. Review its output.
5. Translations are drafts. Publish only when asked and allowed (see the `separe-content-ops` skill); a source and its new translation can publish together with `publish` and both `ids`.

For many documents, work type by type from the status matrix and report what you translated and what is left.

