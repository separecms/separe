---
updated: 2026-12-22
---

# Relation map

See how your documents point at each other, find the ones nothing points at, and find relations that lead nowhere.

**Relations** is in the Content section of the sidebar for everyone who reads content (`content:read`). It has no switch.

**On this page**

- [What counts as a relation](#what-counts-as-a-relation)
- [The map](#the-map)
- [Around one document](#around-one-document)
- [What stands out](#what-stands-out)
- [The list](#the-list)
- [Keyboard](#keyboard)
- [Who sees what](#who-sees-what)
- [Over HTTP](#over-http)
- [Agents](#agents)

## What counts as a relation

- **Relation fields:** a reference, a list of references, a taxonomy field, a byline, a link field that points at a document, and references inside objects and image points.
- **Mentions and links in text** ([Connected pages](notion-style-pages/connected-pages.md#mentions-and-links)).
- **Synced blocks** ([Synced blocks](notion-style-pages/connected-pages.md#synced-blocks)).
- **Parent pages** of a page tree.

Files and images, people of the project and notes are not on the map.

## The map

A project with up to 300 documents opens with its documents. A larger one opens with its types.

- **Types:** a point is a document type, larger the more documents it has. A line is the relations between two types, wider the more there are. Choose a type to read its relations. Double-click it, or use **Show its documents**, to see its documents and what they relate to.
- **Documents:** a point is a document, larger the more documents point at it. The colour is its type. An outline instead of a filled point is a draft that was never published.

Choose a point to read its relations in the panel on the right. **Open** goes to the document, **Show around it** shows only what is near it.

Drag to move the map, scroll or pinch to zoom. **Find a document** goes to any document of the dataset.

**All types** and **All relations** narrow the map. The view is in the address, so you can send a link to it.

The map shows up to 500 documents, the most linked ones first, and says so when there are more. **Show up to 2,000** shows more. For the rest, choose types or open one type.

## Around one document

In the editor, open **Referenced by** from the panels menu in the header and choose **Show on the relation map**. The same action is in ⌘K as **Relation map**.

The document is in the middle. **1 step** shows what it points at and what points at it. **2 steps** adds what those relate to.

## What stands out

With nothing chosen, the panel lists:

- **Target is missing:** documents that point at one that does not exist.
- **Target is not published:** published documents that point at a draft. A website cannot follow such a relation.
- **Nothing points at it:** documents no other document points at. Left out are single documents such as the site settings, form submissions, pages with a parent or child pages, and translations of another document.
- **Most linked:** the documents the most others point at.

## The list

**List** shows the same as a table: the relations between types, or the documents with how many they point at and how many point at them. A row opens the same panel.

## Keyboard

With the map focused:

- **Arrow keys** go to the next point in that direction.
- **Enter** opens the point: a type shows its documents, a document opens in the editor.
- **Escape** clears the choice.
- **+** and **-** zoom, **0** fits the map.
- **Shift** with an arrow key moves the map.

## Who sees what

The map is read with your own access, like a query.

- A document you may not read is not on the map. It is not counted, and a relation to it is not shown.
- **Target is missing** is listed only for people who may read every document of the dataset. Everyone else is told that it is not checked, because a missing document cannot be told from one they may not read.

## Over HTTP

```bash
curl "$SEPARE/p/$PROJECT/v1/data/graph/production?findings=true" \
  -H "Authorization: Bearer $TOKEN"
```

Parameters and the answer: [HTTP API: Relation graph](../reference/http-api/documents.md#relation-graph).

## Agents

The MCP tool `get_backlinks` (toolset `pages`) reads the same graph when you pass `map`. Start with the whole dataset:

```json
{ "map": { "findings": true } }
```

Then go into one document:

```json
{ "id": "topic-content-strategy", "map": { "depth": 2 } }
```

Without `map`, the tool lists what points at one document, with the sentence around each link. Details: [MCP tools: content](../reference/mcp-tools/content.md).
