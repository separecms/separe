---
updated: 2026-12-20
---

# Passages and file text

Cite the exact piece of text an answer came from. The server cuts the text of every document and uploaded file into passages, each with a stable key, and keeps them up to date with every write.

Passages are part of the core: there is no module to turn on. Agents and people read them with the caller's own access.

**On this page**

- [Passages](#passages)
- [Cite a passage](#cite-a-passage)
- [Text of uploaded files](#text-of-uploaded-files)
- [Agents](#agents)
- [Over HTTP](#over-http)
- [Limits](#limits)
- [Errors](#errors)

## Passages

A passage is a piece of a document's text, cut at headings and paragraphs: about 1,200 characters, at most 2,000.

Each passage has a place:

- **`key`**: stable while the text around it stays: `body#<block key>` for rich text, `summary@0` for a text field, `page:3#0` for a page of a file. A long block is cut in pieces (`body#<key>~1`).
- **`path`**: the field. **`heading`**: the heading trail above it. **`page`**: the page of a file.
- **`start`**, **`end`**: characters in the field's text.

Passages are derived data: rebuilt from the documents, never a second copy to edit.

## Cite a passage

Cite a passage by `{ document, revision, passage }`. Reading it later by key and revision tells whether the source changed since (`changed: true`).

A short paragraph is joined into the passage before it. Its block key still reads: the answer is the passage that holds it, with `joinedKey` set to the key you asked for. Cite the passage's own `key`.

Search returns passages too. `passages: true` on a [search](search.md) adds each hit's passage, the one that matched best:

```bash
curl "$SEPARE/p/$PROJECT/v1/search/production?q=alt+text&perspective=drafts&passages=true" -H "Authorization: Bearer $TOKEN"
```

Read a document's passages, or the one passage of a citation:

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

## Agents

- **`search_documents { q, passages: true }`**: each hit with the passage that matched.
- **`get_passages { id }`**: the passages of a document or a file. `key` reads one passage, and `rev` says whether it changed since.
- **`get_passages { q }`**: the text of the dataset's files, by words.

```json
{ "name": "get_passages", "arguments": { "id": "handbook-alt-text", "key": "body#r1" } }
```

Reference: [MCP tools: content](../reference/mcp-tools/content.md#passages).

## Over HTTP

- **`GET /p/:projectId/v1/passages/:dataset/:id`**: the passages of a document or a file asset.
- **`GET /p/:projectId/v1/file-text/:dataset?q=`**: the passages of the dataset's files that hold every word of `q`.

Both need `content:read` and answer only what the caller may read. Reference: [HTTP API: passages and file text](../reference/http-api/querying.md#passages-and-file-text).

## Limits

- 2,000 passages per document.
- Files up to 50 MB, and 1,000,000 characters of text per file.

## Errors

- **`404 passage_not_found`**: the document has no passage with this key, for example because the text changed since the citation.
- **`404 not_found`**: no such document or file, or one the caller may not read.
