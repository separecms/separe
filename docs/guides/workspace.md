---
updated: 2026-12-22
---

# Workspace

The Workspace module is where a team writes for itself, next to the content. It has three parts. Each has its own switch, and none needs another.

In the Studio: [Comments and mentions](../manual/comments.md).

- **[Comments](comments.md)**: threads on a document, a field or a block, with mentions, files and reactions. Use them to review content where it is written.
- **[Discussions](discussions.md)**: a forum for the project's team, with categories, answers and followers. Use them for questions that belong to no document.
- **[Notes](notes.md)**: notes in notebooks, written in the page editor, personal or shared with the project, with reminders. Use them for meeting notes, decisions and checklists.

For a handbook or a wiki that people read and link to, use pages: a private document type with a tree ([Knowledge base](knowledge-base.md)).

**On this page**

- [Turn the parts on](#turn-the-parts-on)
- [How the switches work](#how-the-switches-work)
- [What the parts share](#what-the-parts-share)
- [Who sees what](#who-sees-what)
- [Agents](#agents)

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
