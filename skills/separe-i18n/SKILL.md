---
name: separe-i18n
description: Translate and localize Separe content over MCP - languages and fallbacks, field-level versus document-level translations, translation status, translating documents yourself or with AI, translation jobs and review, the glossary, the UI dictionary, translated URLs, permalinks and redirects. Use when the user asks to add a language, translate a page or a whole type, find missing or outdated translations, run a translation job, manage UI strings or redirects, change URL prefixes or domains per language, or query content per language. Triggers include localized fields, i18n document, _lang, _translationOf, separe::locale, get_translation_status, separe.action.document.translate, start_translation_job, glossary, hreflang, getDictionary.
metadata:
  audience: server
  separe-version: ">=0.84.0"
---

# Separe translations and languages

> **Audience:** server skill, for an agent connected to a Separe server over MCP. Map of skills, packages and agent surfaces: [Ecosystem](../../docs/getting-started/ecosystem.md).

Separe has two translation models, chosen per type. Know which one a type uses before you write:

| Model | Schema | Stored as | Read in GROQ |
|---|---|---|---|
| Field-level | `localized: true` on fields | `{ "en": "Hello", "de": "Hallo" }` in one document | `separe::locale(title, $lang)` (follows fallbacks) |
| Document-level | `"i18n": "document"` on the type | one document per language with `_lang`, linked by `_translationOf` (the source's base id) | `*[_type == "post" && _lang == $lang]`, `separe::translations(_id)` |

`get_schema` marks document-level types (`[doc-i18n]`). Guide: [Localization](../../docs/guides/localization.md). Website code (passing `$lang` to queries, hreflang alternates, the Next.js proxy, `t()` with `getDictionary`) is the client skill `separe-best-practices` (reference `localization`), for a coding agent in the site's repository; see also [Localization: Next.js routing](../../docs/guides/localization.md#nextjs-lang-routing). Choosing a model for a new type is the client skill `separe-content-modeling`.

## When to Apply

- Translating one document, a whole type or every missing language.
- Finding what is missing or outdated per language.
- Running translation jobs (the server's AI, or you as the translator) and their review; the glossary.
- Adding or removing a language, fallbacks, languages per site.
- URL strategy, language domains, translated permalinks, redirects.
- Menu labels and button texts (the UI dictionary).

## Global Rules

1. **Orient first**: `get_project_context` (locales, the default locale and the sites), `get_schema` (languages per site, fallback chains, document-level and site-scoped types), and `get_settings` with section `i18n` when URLs matter.
2. **Do not translate into a language the project does not have.** Add it first, with the user's consent.
3. **Translations are drafts.** Publish only when the user asked and you hold `content:publish` (server skill `separe-content-ops`).
4. **Groups are flat.** Never point `_translationOf` at another translation; it always points at the source (`translation_chain`).
5. **Do not overwrite a human-edited translation without asking**; check `get_history` when a translation is marked outdated.
6. **Translate only `translate` fields**; `copy` fields come from the source, `ignore` fields stay empty, `doNotTranslate` glossary terms stay as they are. Keep product names, URLs, code, Markdown structure and `{placeholders}` intact.
7. **URL and language changes are dry runs first.** Show `urlImpact` and confirm before applying; `force: true` (removing a language with content) only after the user agreed.
8. **AI translation costs money.** Run jobs with `dryRun: true` first and tell the user the item count and characters.
9. **Accepting translation results is a human decision** unless the user explicitly asks you to.
10. **When unsure, read the docs** with `search_docs` and `read_docs`.

**Toolsets.** The translation, dictionary and review tools are the toolset `i18n`; redirects and routing are in `content`: connect with `/mcp?toolsets=core,i18n,content`. The translation workflow tools also need the `translation` module on. Any tool your permissions allow can also be called by name; `get_project_context` lists the toolsets ([Toolsets](../../docs/reference/mcp-tools.md#toolsets)).

## Quick Reference

- [translate-documents](references/translate-documents.md) - the status matrix, translating one document in either model, synced types, AI translation with `run_agent_action`
- [translation-workflow](references/translation-workflow.md) - jobs and providers, you as the translator, review, glossary
- [urls-and-redirects](references/urls-and-redirects.md) - languages and fallbacks, per-site languages, URL strategy and permalinks, route rebuilds, managed redirects
- [dictionary](references/dictionary.md) - UI strings, plurals and placeholders, registering keys from website code

## How to Use

1. Apply the Global Rules, then read the reference for the task: one document or a few, [translate-documents](references/translate-documents.md); many, [translation-workflow](references/translation-workflow.md); languages and URLs, [urls-and-redirects](references/urls-and-redirects.md); UI strings, [dictionary](references/dictionary.md).
2. Work type by type, and report what you translated and what is left.
