---
updated: 2026-12-21
---

# Collaboration

Several people and agents can work in one document at the same time. Each one sees who else is there and in which field. Edits arrive live, and edits made at the same moment are merged instead of lost, as in Sanity's Studio.

In the Studio: [Create and edit content](../manual/create-and-edit.md).

**On this page**

- [Who is here](#who-is-here)
- [Editing at the same time](#editing-at-the-same-time)
- [When both change the same thing](#when-both-change-the-same-thing)
- [Rich text](#rich-text)
- [Agents](#agents)
- [Offline and reconnecting](#offline-and-reconnecting)
- [Drafts, releases and publishing](#drafts-releases-and-publishing)
- [Who sees whom](#who-sees-whom)
- [Limits](#limits)
- [For developers](#for-developers)

## Who is here

Open a document. When someone else has it open, their avatar shows in the editor header.

- Click the avatars for the list: each person or agent, and the field they are in ("In Title", "Viewing the document").
- A small avatar next to a field's label shows who is in that field right now. On a Notion-style page it sits beside the title and above the body.
- Fields inside other fields show it too: an SEO title, a field of a list item, a field of a block in rich text.
- In rich text you see the others' carets: a line in their colour with their name, and their selection tinted in that colour. A caret is sent when it rests, about once a second while someone types.
- Document lists and the full-width views (table, board, gallery) show small avatars on the documents someone else has open. Hover the avatars for the names.
- Your own other tabs show as "You (another tab)" in the editor. Lists show only the others.
- People leave the list when they close the document or the tab, a few seconds after they switch to another browser tab, and after 45 seconds without a sign of life (a lost connection).

## Editing at the same time

Type as usual. The Studio saves each field you change a moment after you stop typing.

- **Different fields never conflict.** Anna edits the title while you edit the summary: both are saved, and each of you sees the other's change appear.
- **Changes from others appear live.** A field someone else changed shows their name next to its label for a few seconds. A bar under the header names who changed the document and which fields.
- **Your typing is never replaced.** When someone changes a field you are editing, their change is merged into yours. Your text stays on screen.

## When both change the same thing

Text fields merge. When you and Anna type in different places of the same text, both changes are kept.

When both of you change the **same** words, the same choice, date or number, only one value can stay:

- **The later save wins.** That is usually the person still typing.
- **You are told.** A yellow bar says "Anna changed Title at the same time. Your version was kept."
- **Use theirs** puts Anna's value back in one click.
- Anna sees the field change live, with your name next to it.
- The earlier value is never gone: it is in [History](drafts-and-publishing.md).

## Rich text

Portable Text fields (the body of an article, a page) merge paragraph by paragraph:

- Two people writing in different paragraphs both keep their text.
- Two people typing in different places of one paragraph both keep their text too.
- A paragraph added by someone else appears where they added it.
- A paragraph one person deleted while the other edited it is kept, with the edit.

Changes from others appear in the open editor without moving your cursor.

- You see where the others are: their caret, with their name above it, and the text they selected.
- Rich text inside a block (a toggle's content, a column, a text field of a block) shows carets too. Open the block with **Edit**: the panel shows the others' carets in it.
- A block someone is working in shows their avatar on its edge, also while the block is closed.
- A caret stays in its paragraph while others edit elsewhere. When someone types faster than their text arrives, their caret waits at the end of what you have and moves on when the text comes.
- A long text is saved paragraph by paragraph: only the paragraphs you changed go to the server. Two people in different paragraphs never send each other's text back.

## Agents

Agents work through the same rules ([MCP tools](../reference/mcp-tools.md)):

- An agent's edit appears live, with the agent's name at the fields it changed. For a few seconds the agent also shows in the header, at the field it wrote.
- The assistant's edits show the same way.
- Before it writes, an agent can see who has the document open: `get_document` answers with `presence`.
- An agent can guard its edit per field. It sends `ifMatch` with the field's hash, which `get_document` returns in `fieldHashes` with `hashes: true`. When a person changed that field meanwhile, the edit is refused with `409 field_conflict` and the current value. The agent merges and tries again.

```json
{
  "name": "edit_document",
  "arguments": {
    "id": "post-1",
    "set": { "title": "Spring launch, moved to May" },
    "ifMatch": { "title": "3f1c0a9e5b27d4c8" }
  }
}
```

## Offline and reconnecting

- When the connection drops, your edits stay in the form. The save indicator says "Offline · changes kept, saving when back".
- The Studio tries again on its own, and at once when the connection is back.
- Fields someone else changed while you were offline are merged, as above. Nothing is written over them blindly.
- Closing the tab with unsaved edits asks first. When your session ends, the edits are kept on this device and offered again after you sign in.

## Drafts, releases and publishing

- Edits go to the draft, as always. The first edit of a published document copies it into a draft.
- In a release, the editor edits the release's version of the document. When someone else changed that version meanwhile, your fields are merged into theirs.
- Publish, unpublish, discard and delete save your edits first. The others see the result live.
- Validation, history grouping, synced blocks, page databases and writing mode work the same with several people in a document.

## Who sees whom

- Presence is for project members and agents who may read the document. A person who may not read a document never sees who is in it, and is never shown to its readers.
- Where someone is (the field, the caret) is shown only to the others in the same document. Lists show only who is in it.
- Presence is not API usage: it never counts toward the organization's monthly request quota.
- Website visitors and public API readers never see presence.
- Names come from the account. Email addresses are not shown.
- "See as another user" shows presence but never announces you.

## Limits

- Carets show in rich text (Portable Text) only. In plain text fields, a table cell or a callout's text you see who is in the field, not where.
- A short text, or a change to most of a long one (a paste, a restore), is saved whole. The merge keeps both people's edits either way.
- On SQLite the server is one process. On Postgres several processes see each other at once (`NOTIFY`).

## For developers

- The write API: [`ifMatch` in Mutations and actions](../reference/mutations-and-actions.md#ifmatch) and the `409 field_conflict` error.
- Presence: [HTTP API: Presence](../reference/http-api/querying.md#presence). It covers `POST` and `GET /data/presence/:dataset`, carets as `selection`, the `presence` event of the live stream and `presence=dataset` for lists.
- Block patches for long rich text: [Mutations and actions: Block patches](../reference/mutations-and-actions.md#block-patches-for-long-rich-text).
- Live events name the changed fields: [HTTP API: Live content](../reference/http-api/querying.md#live-content).
- The background: [Live content](live-content.md).
