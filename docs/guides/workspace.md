---
updated: 2026-12-23
---

# Workspace

The Workspace module is where a team writes for itself, next to the content. It has three parts. Each has its own switch, and none needs another.

In the Studio: [Comments and mentions](../manual/comments.md).

- **[Comments](comments.md)**: threads on a document, a field or a block, with mentions, files and reactions. Use them to review content where it is written.
- **[Discussions](discussions.md)**: a forum for the project's team, with categories, answers and followers. Use them for questions that belong to no document.
- **[Notes](notes.md)**: notes in notebooks, written in the page editor, personal or shared with the project, with reminders. Use them for meeting notes, decisions and checklists.

For a handbook or a wiki that people read and link to, use pages of a [knowledge base](knowledge-base.md). [Note or page](#note-or-page) says which one to write.

**On this page**

- [Note or page](#note-or-page)
- [Turn the parts on](#turn-the-parts-on)
- [How the switches work](#how-the-switches-work)
- [What the parts share](#what-the-parts-share)
- [Who sees what](#who-sees-what)
- [Agents](#agents)

## Note or page

**New page** starts all three kinds of writing. Pick by who it is for:

- **Personal note**: only you read it, also not a project admin. Use it for drafts, ideas and your own to-dos.
- **Shared note**: everyone in the project who uses notes reads it. Use it for a meeting, a decision or a checklist that matters for a few weeks.
- **Page in a knowledge base or page tree**: the people whose role reads its type. Use it for what the team looks up again: a handbook, a process, documentation. A page has a place in the tree, drafts and publishing. A page of a public type is on the website once you publish it.

When you are not sure, start with a personal note. You can share it later, or copy it into a page.

### Start one

**New page** is on the **Notes** screen, and the `⌘K` palette lists the choices when you type "new page". **New** in Content has the two kinds of notes too. Each choice says who will read it.

You see only what you may create. A project without a page type offers the notes only, and with notes off, pages are created in Content. With one choice left, the button creates it at once.

### See them together

The **Notes** screen lists your notes, the shared notes and the pages you work with: the pages you created or changed in the last 90 days, at most 50. Each card says what it is and who reads it. A page opens in Content.

### Copy a note to a page

When a note turns into something the team looks up, its author copies it:

1. On the note's card or page, open **⋯** and pick **Copy to a page…**.
2. Choose the type of page under **Where**.
3. In a page tree, choose the **Parent page**, or leave the copy at the top level. It goes last there.
4. Read who will be able to read the copy, and what of the note does not fit.
5. Click **Copy to a page**.

The copy is a new draft with the title, the text and what the type takes of the icon, the cover and the properties. The note stays as it is, with its comments, reminders, followers and linked documents.

- **More people may read the page than the note.** A page follows the roles of the project. Under a restricted parent page, only the people that page is shared with read it. For a personal note, you confirm that others will read the copy.
- **Nothing is dropped silently.** Blocks the page type does not take are listed first, and the copy is made only when you agree to leave them out.
- **Files of a note are private.** A page the website can show does not take them. Add them again on the page.

## Turn the parts on

On a new server, Workspace and Discussions are on. Comments and Notes are off.

1. Open **Server admin › Modules & plugins**.
2. Find **Workspace** under **Collaboration**. Its parts are listed below it.
3. Turn on **Comments** or **Notes**.

Or on the server:

```bash
npx separe-server instance on workspace.comments workspace.notes
```

An organization administrator and a project admin have the same rows under their own **Modules & plugins**, and can turn a part off for the organization or the project.

## How the switches work

A part is on in a project when both are true:

- its own switch is on for the server, and neither the organization nor the project turned it off;
- the switch of Workspace is on, by the same rule.

Turning Workspace off turns all three parts off. Their own switches are kept, so turning it on again brings back the parts that were on, and no others.

While a part is off, its screens, routes, agent tools, emails and reminders stop, and everything stored is kept ([Workspace in Modules](../self-hosting/modules.md#workspace-workspace-on-by-default)).

## What the parts share

- **The editor of a message**: bold, lists, links, code, `@mentions` and files work the same in comments, in posts and in the discussion below a note ([Comments: Formatting](comments.md#formatting)).
- **The limits of files**: size, kinds and number per message ([Comments: Limits](comments.md#limits)).
- **The Inbox**: mentions, replies and reminders arrive in one place ([Inbox](inbox.md)). Each person chooses the emails in **Account › Notifications**.
- **The Trash**: deleted comments, discussions and notes have their own tabs ([Trash](drafts-and-publishing/trash.md#comments-notes-and-discussions)).

## Who sees what

Nothing in Workspace is content of the website. It is never in GROQ, the public API, a sitemap, `llms.txt` or a webhook.

- **Comments**: people who may read the document.
- **Discussions**: people with `discussions:read`.
- **Notes**: a personal note, only its author, also not a project admin. A shared note, everyone who uses notes in the project ([Notes: Who may do what](notes.md#who-may-do-what)).

## Agents

The tools of all three parts are in the toolset `collaboration`, which is not in the core set:

```text
https://cms.example.com/mcp?toolsets=core,collaboration
```

An instance admin's agent asks for a part with the modules section. The change waits for a person's approval:

```json
{
  "name": "update_settings",
  "arguments": {
    "scope": "instance",
    "section": "modules",
    "value": { "workspace.notes": true }
  }
}
```

A tool or a route of a part that is off answers `404 module_disabled`. `details.module` is the part, and `details.requires` is `workspace` when the module itself is off.
