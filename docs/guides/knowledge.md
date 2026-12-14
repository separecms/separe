---
updated: 2026-12-14
---

# Knowledge bases (the knowledge module)

Give agents knowledge they can trust: one clean entry per topic, an outline they read first, and exact answers by keyword search and GROQ.

A knowledge base is compiled, not searched blindly:

- **Entries** state each topic once: a summary, the body, the facts to state exactly, and citations of the passages they are built from.
- **The outline** lists every entry's path, title and summary. The assistant and custom agents get it in their prompt; MCP clients read it with one tool.
- **Freshness**: an entry says when a source it cites changed after it was written.

There are no embeddings and no vector search. Agents find entries by the outline, by words and by GROQ, and every answer can point to the passage it came from.

This page is about the `knowledge` module. For a handbook written as nested pages, read [Knowledge base](knowledge-base.md); a knowledge base of this module is often built from one.

Knowledge bases are an optional [module](../self-hosting/modules.md#knowledge-bases-knowledge), off by default. The demo has one ([What the demo shows](../getting-started/demo/what-the-demo-shows.md)).

**On this page**

- [Try it in the demo](#try-it-in-the-demo)
- [Turn knowledge bases on](#turn-knowledge-bases-on)
- [Create a knowledge base](#create-a-knowledge-base)
- [Write an entry](#write-an-entry)
- [The outline](#the-outline)
- [Freshness](#freshness)
- [Passages and citations](#passages-and-citations)
- [Text of uploaded files](#text-of-uploaded-files)
- [Agents](#agents)
- [The assistant and custom agents](#the-assistant-and-custom-agents)
- [Query entries with GROQ](#query-entries-with-groq)
- [Who can do what](#who-can-do-what)
- [Over HTTP](#over-http)
- [Limits](#limits)
- [Errors](#errors)

## Try it in the demo

The demo project has the knowledge base **Editorial knowledge**, built from the editorial handbook.

1. Create the demo project:

   ```bash
   npx separe-server demo   # npm run demo in a checkout
   ```

2. In the Studio, open **Knowledge** (under **Work**).

What you see:

- Six entries in a tree: **Writing** with **Voice and tone** and **Numbers, dates and units**, **Images** with **Alt text**, and **Publishing**.
- Core entries (the rules a writer must follow) and one peripheral entry.
- **Alt text** has the badge **Source changed**: it cites an older revision of its handbook page.
- Open an entry: it is a page of the normal editor, with its critical facts, citations and when it was built.

## Turn knowledge bases on

An instance admin turns the module on for the server:

```bash
npx separe-server instance on knowledge
```

In the Studio: **Server admin › Modules & plugins › Knowledge bases**. An organization or a project can turn it off for itself ([Turn modules on or off](../self-hosting/modules.md#turn-modules-on-or-off)).

While the module is off:

- The **Knowledge** screen, the knowledge tools and the outline in prompts are hidden.
- The routes `/v1/projects/:projectId/knowledge` answer `404 module_disabled`.
- The entry type leaves the schema. Its documents and the knowledge base settings are kept, and come back when the module is on again.
- [Passages](#passages-and-citations) and [file text](#text-of-uploaded-files) keep working: they are part of the core.

## Create a knowledge base

A knowledge base is a record of the project settings. It has:

- **Name**: what people call it, such as *Support handbook*.
- **Purpose**: what the entries are for. It steers what the entries cover, and agents read it with the outline.
- **Entries in**: the dataset that holds its entries. One base per dataset.
- **Sources**: what its entries are built from, each a dataset and a GROQ filter, such as `_type == "handbook"`. Without sources, the base is built from the documents of its own dataset.

In the Studio:

1. Open **Knowledge**.
2. Press **Create a knowledge base** (or **Knowledge bases** when one exists).
3. Fill in the name, the purpose and the dataset, and add the sources.
4. Press **Save**.

An agent does the same with `update_settings`; `dryRun: true` checks the bases without saving them:

```json
{ "project": "<id>", "section": "knowledge", "dryRun": true, "value": { "bases": [
  { "name": "Support handbook", "purpose": "Answer customer questions about orders, returns and shipping.",
    "dataset": "production", "sources": [{ "dataset": "production", "filter": "_type == \"handbook\"" }] }
] } }
```

The list replaces the stored one. A base's `id` comes from its name when you leave it out (`support-handbook`); keep it when you change a base, because tools and links name the base by its id.

## Write an entry

Entries are documents of the built-in type `knowledgeEntry`. The type appears in the schema of a project with the module on and at least one base. Drafts, publishing, history, review, comments and permissions work as for any document.

1. Open **Knowledge** and press **New entry**. The entry opens in the editor.
2. Fill in the fields below, then publish.

The fields:

- **Title** and **Path segment** (`slug`): the entry's place in the outline. Nest entries in the page tree: a child's path is `writing/voice`.
- **Tag**: `core` for what the base is for, `peripheral` for the rest.
- **Summary**: one or two sentences. Agents see it in the outline before they open the entry.
- **Body**: the topic, written once and cleanly.
- **Critical facts**: what an answer must state exactly: numbers, deadlines, prices, names.
- **Citations**: the passages the entry states, each with the source document, its dataset, the revision and the passage key ([Passages and citations](#passages-and-citations)).
- **Built from** and **Built at**: the sources the entry was written from, and when.

An entry type of your own with the name `knowledgeEntry` wins: the module does not add its type then.

## The outline

The outline lists every entry in tree order, with:

- `path`: the entry's place, such as `writing/numbers`;
- `title`, `tag` and `summary`;
- `stale`: a source it cites changed since it was written.

The **Knowledge** screen shows it as a list you filter by words, or by **Only entries with changed sources**. Agents read it with `get_knowledge_outline`.

In a prompt, the outline is short: one line per entry, cut at 6,000 characters. The last line then says how many entries were left out and that `get_knowledge_outline` lists them all.

## Freshness

An entry checks each source it cites against the revision it was written from:

- **`fresh`**: every cited source is as it was.
- **`stale`**: a source changed, or is gone. The Studio shows **Source changed**; `freshness.changed` and `freshness.missing` name the sources.
- **`unknown`**: the entry cites no source.

The sources are those of **Citations** and **Built from**. A source with a `revision` changed when its current revision is another one. A source without one changed when it was edited after **Built at** (or, without it, after the entry's last change).

Update the entry, set the new revisions or **Built at**, and the badge goes away.

## Passages and citations

Passages are the pieces of a document's text, cut at headings and paragraphs (about 1,200 characters each, at most 2,000). They are part of the core, with or without the module.

Each passage has a place:

- **`key`**: stable while the text around it stays: `body#<block key>` for rich text, `summary@0` for a text field, `page:3#0` for a page of a file.
- **`path`**: the field. **`heading`**: the heading trail above it. **`page`**: the page of a file.
- **`start`**, **`end`**: characters in the field's text.

The server keeps the passages up to date with every write. They are derived data: rebuilt from the documents, never a second copy to edit.

Cite a passage by `{ document, revision, passage }`. Reading it later by key and revision tells whether the source changed since (`changed: true`).

Search returns them too. `passages: true` on a [search](search.md) adds each hit's passage, the one that matched best:

```bash
curl "$SEPARE/p/$PROJECT/v1/search/production?q=alt+text&perspective=drafts&passages=true" -H "Authorization: Bearer $TOKEN"
```

Read a document's passages, or one passage of a citation:

```bash
curl "$SEPARE/p/$PROJECT/v1/passages/production/handbook-alt-text" -H "Authorization: Bearer $TOKEN"
curl "$SEPARE/p/$PROJECT/v1/passages/production/handbook-alt-text?key=body%23r1&rev=<revision>" -H "Authorization: Bearer $TOKEN"
```

## Text of uploaded files

The server reads the text of uploaded files in the background, after the upload, with no extra software:

- PDF (text per page);
- Word (`.docx`);
- HTML;
- Markdown and plain text.

The text is stored in passages with the file's page, and searched by exact words (the last word as a prefix). A scanned PDF without text has none (`empty`). A file over 50 MB is not read (`too_large`), and the text of one file stops at 1,000,000 characters.

Search the text of the files:

```bash
curl "$SEPARE/p/$PROJECT/v1/file-text/production?q=refund+policy" -H "Authorization: Bearer $TOKEN"
```

An agent calls `get_passages { q: "refund policy" }`, and `get_passages { id: "<file id>" }` for one file's passages.

## Agents

Agents read a knowledge base in this order:

1. **`get_knowledge_outline`**: every entry's path, title, tag, summary and `stale`. `format: "text"` gives indented lines.
2. **`get_knowledge_entry { entry }`**: one entry by id or path, with its body as Markdown, critical facts, citations with titles, parent and children, and `freshness`.
3. **`search_knowledge_base { q }`**: entries by words, best first, with the passage that matched. `sources: true` also searches the base's sources, for a question no entry covers.
4. **`query`**: exact filters, such as every core entry ([Query entries with GROQ](#query-entries-with-groq)).
5. **`get_passages`**: the passage a citation names, or the passages of any document or file.

Every tool is read-only. The knowledge tools are listed in a project with the module on and at least one base. `base` picks a base by id; without it, the base of the `dataset` (by default the project's dataset). Reference: [MCP tools: content](../reference/mcp-tools/content.md#knowledge-bases).

Agents change bases with `update_settings { section: "knowledge" }`, and write entries with `create_document` and `edit_document` like any document.

## The assistant and custom agents

In a project with the module on, the assistant and custom agents get the outline of the dataset's base in their prompt, after the content model. They read it first, then open the entries they need with the tools above. Their answers cite the entries they opened.

Project admins see what goes into the prompt with `POST /v1/projects/:projectId/ai/prompt/preview` (agents: `preview_ai_prompt`): the segment **Knowledge outline** ([Preview the prompt](ai-instructions.md#preview-the-prompt)).

## Query entries with GROQ

Entries are ordinary documents. Find them with GROQ:

```groq
*[_type == "knowledgeEntry" && tag == "core"]{ title, summary, critical, "path": slug.current }
```

```groq
*[_type == "knowledgeEntry" && "Never start with \"Image of\"" in critical][0]{ title, body }
```

## Who can do what

- **Read** a base, its outline and entries: `content:read` in the base's dataset.
- **Change** the bases: project admins (`admin`).
- **Write** entries: `content:write`, as for any document.

The entry type is private:

- Websites and anonymous callers never read it.
- A token reads entries only when its `types.read` includes `knowledgeEntry` (or it reads every type).
- A citation of a document the caller may not read has no title, and its source counts as missing.

## Over HTTP

The routes:

- **`GET /v1/projects/:projectId/knowledge`**: the bases.
- **`PUT /v1/projects/:projectId/knowledge`**: replace the bases (`dryRun` checks them).
- **`GET /v1/projects/:projectId/knowledge/:base/outline`**: the outline.
- **`GET /v1/projects/:projectId/knowledge/:base/entries/:entry`**: one entry, by id or path.
- **`GET /v1/projects/:projectId/knowledge/:base/search?q=`**: entries by words.
- **`GET /p/:projectId/v1/passages/:dataset/:id`** and **`GET /p/:projectId/v1/file-text/:dataset?q=`**: passages and file text.

Reference: [HTTP API: knowledge bases](../reference/http-api/querying.md#knowledge-bases) and [passages and file text](../reference/http-api/querying.md#passages-and-file-text).

```bash
curl "$SEPARE/v1/projects/$PROJECT/knowledge/editorial/entries/writing/numbers" -H "Authorization: Bearer $TOKEN"
```

## Limits

- 10 knowledge bases per project, 20 sources per base, one base per dataset.
- A name of 80 characters, a purpose of 1,000, a filter of 1,000.
- A summary of 300 characters, 100 citations, a tree 6 levels deep.
- The outline lists 500 entries; the prompt holds 6,000 characters of it.
- 2,000 passages per document; files up to 50 MB, and 1,000,000 characters of text per file.

## Errors

- **`400 invalid_knowledge_settings`**: a base without a name or dataset, an unknown dataset, two bases for one dataset, a filter that is not GROQ, or a limit passed. `details.field` names the field, such as `bases[0].dataset`.
- **`404 knowledge_base_not_found`**: no base with this id, or no base for the dataset.
- **`404 knowledge_entry_not_found`**: no entry with this id or path in the base, or one the caller may not read.
- **`404 passage_not_found`**: the document has no passage with this key, for example because the text changed since the citation.
- **`404 module_disabled`**: the module is off for the project.

Reference: [Error codes: knowledge bases](../reference/http-api/error-codes/content-features.md#knowledge-error-codes).
