---
updated: 2026-12-24
---

# Make your own role

Make a role that fits a person's work, for example a translator, or a colleague who edits only one website.

Only admins and owners can do this. First look at the ready roles. One of them is often enough: see [What each role can do and see](roles.md).

## Make the role

1. Open **Settings**, then **Members**, then the tab **Roles**.
2. Click **New role**.
3. Write a **Name**, for example "Blog editor", and a short **Description**. Colleagues see it when they choose a role.
4. Under **Permissions**, switch on what the role may do. Start with few.
5. Under **Document types**, choose **Choose per type** when the role should work with some kinds of content only. For each kind, choose if they may read it, change it, or not see it.
6. Click **Create role**.

Then give the role to people. See [Change a role](invite-people.md#change-a-role).

## Limit what the role can change

People with such a role read everything their role allows, but change only a part of it.

1. In the role, find **Limit on changes**.
2. For documents, choose **Only some documents**. Then say which:
   - **A field has a value**, for example the office is North.
   - **The person is named in a field**. Each person changes only the documents with their name.
   - **They belong to one website**.
3. For fields, choose **Only some fields** and tick them, for example the SEO texts.
4. Read the box below. It says in one sentence what the role can change, and how many documents that is now.
5. Save the role.

With **Only some fields**, people cannot make new documents, take them off the website or delete them.

A limit hides nothing. To hide a document, see [Choose who can open or edit a document](restrict-a-document.md).

## Check it

1. Give the role to a person.
2. Under **Members**, open their **⋯** menu and choose **See as this user**.
3. Look around. You see what they see.
4. Click **Exit** at the top.

## Change or delete a role

On the tab **Roles**, open the **⋯** menu of the role and choose **Edit** or **Delete**. A change works at once for everybody who has the role. When you delete a role, its people become viewers. Give them another role afterwards.

## Common questions

**The form asks me to switch off two permissions.** With a limit, a role cannot change how content is built or make automations. Both would be a way around the limit.

**Can one person have two roles?** No. Everybody has one role in a project. Make a role that covers both.

**I see roles that I cannot change.** They come from your organization and are the same in all its projects. An administrator of the organization changes them.

For developers and admins: [Custom roles, members and invitations](../guides/access-control/members.md).
