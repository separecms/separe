---
updated: 2026-12-31
---

# AI assistant

The assistant is a chat panel in the Studio. It reads your content, answers questions about it, searches the project's knowledge base and proposes changes. It reaches every other feature you may use too: notes, comments, tasks, releases, forms, media and settings. It is the project's built-in `assistant` agent ([The assistant agent](#the-assistant-agent)).

In the Studio: [Ask the assistant](../manual/assistant.md).

It only sees and does what you may. A conversation starts with **Ask**: nothing changes until you say so.

- **Edits to documents and the content model are proposals.** You see a diff and apply it to the draft, or discard it.
- **Every other change waits for your click.** Publishing, a comment, a note or a release shows as a card with **Run** and **Cancel** ([Other changes](#other-changes-run-or-cancel)).

Switch a conversation to **Do it** and the assistant makes safe changes itself ([Ask or Do it](#ask-or-do-it)).

For longer work, such as building a content model with its first content, use [Craft](craft.md): the same assistant on a full screen, with a plan and a list of changes. A chat moves there with **More** › **Open in Craft**.

For agents outside the Studio, read [Agent policies, AI actions and Tasks](ai-agents.md). Your own agent can talk to the assistant too ([Ask it from your agent](#ask-it-from-your-agent)).

**On this page**

- [Open the assistant](#open-the-assistant)
- [Where you are](#where-you-are)
- [Suggested questions](#suggested-questions)
- [Search your conversations](#search-your-conversations)
- [Attach files](#attach-files)
- [Speak instead of typing](#speak-instead-of-typing)
- [Save a chat as an action](#save-a-chat-as-an-action)
- [Continue a run in the chat](#continue-a-run-in-the-chat)
- [Ask it from your agent](#ask-it-from-your-agent)
- [What it can do](#what-it-can-do)
- [Outside projects](#outside-projects)
- [Personas](#personas)
- [All of Separe: toolsets](#all-of-separe-toolsets)
- [Proposals](#proposals)
- [Other changes: Run or Cancel](#other-changes-run-or-cancel)
- [Ask or Do it](#ask-or-do-it)
- [Schema changes](#schema-changes)
- [Long conversations](#long-conversations)
- [Your preferences and memory](#your-preferences-and-memory)
- [Rate an answer](#rate-an-answer)
- [Knowledge base and citations](#knowledge-base-and-citations)
- [Turn it on: governance](#turn-it-on-governance)
- [The assistant agent](#the-assistant-agent)
- [What the model reads](#what-the-model-reads)
- [Runs and steps](#runs-and-steps)
- [Privacy, audit and retention](#privacy-audit-and-retention)
- [Limits](#limits)
- [Security](#security)
- [For developers: the API](#for-developers-the-api)
- [Turn it off](#turn-it-off)

## Open the assistant

- **On every project screen:** click **✦ Ask** in the top bar. On a narrow screen it is the ✦ icon.
- **Outside projects:** the same button on the project list, organization screens, Account and Server admin opens the server's assistant ([Outside projects](#outside-projects)).
- **In the editor:** the same button. The open document goes along as context ([Where you are](#where-you-are)).
- **From the command palette:** press <kbd>⌘K</kbd> (<kbd>Ctrl K</kbd>) and pick **Ask <name>**. Or type a question and pick **Ask <name>: "…"** to start with that text.
- **From the keyboard:** press <kbd>⌘J</kbd> (<kbd>Ctrl J</kbd>) anywhere the button shows. Press it again to close the chat.

The chat opens as a window in the bottom corner, on the side where the floating button sits ([Move the floating button](#move-the-floating-button)). In the editor it sits above the bottom bar, so **Publish** stays in reach. On a phone it takes the whole screen.

- <kbd>Enter</kbd> sends. <kbd>Shift Enter</kbd> starts a new line. <kbd>Esc</kbd> minimizes the chat, and the focus goes to the minimized button.
- The ⟲ button lists your conversations: open, rename or delete one.
- The + button starts a new conversation.

The header names the assistant. Under the name: **Project** or **Server**, the persona, and the title of the conversation. Its buttons are the conversations (the clock), **New conversation**, **⋯** and **Close**. The **⋯** menu holds **Expand to a side panel**, **Save as action** and **Minimize**.

### While it answers

- One line says what it is doing now, in words: *Searching the content for “pricing”*, *Preparing: Publish 2 documents now*. The finished steps are above it. A screen reader hears the line at a calm pace, not every step.
- The answer streams in as it is written.
- **Stop** (the square in the message box) ends the reply. What came so far stays, marked **Stopped**, with **Ask again**.
- Scroll up to read while it streams: the chat stays where you are, and **Latest** brings you back down.

Under each answer:

- The copy button copies the answer as Markdown.
- **Details** opens what the answer took: model calls, tools, time, tokens, cost and the model, and the run's steps. See [Runs and steps](#runs-and-steps).

### When an answer fails

A failed answer says what went wrong and what to do next:

- **Send again** sends your question once more. It shows when trying again can help: the AI service was busy, too slow or not reachable, the network failed, or you sent too many messages in a minute.
- **The AI service needs an administrator.** The key, the credit or the model is wrong, so trying again does not help. Only instance admins read which one, with **Open Server admin › AI**.
- An error about your access names who can change it. It has no **Send again**.

**Details** has the error code for whoever helps you. The provider's own answer is in the AI log, for instance admins ([When the provider fails](ai/operations.md#when-the-provider-fails)).

### When it is paused

The assistant stays where it is when it cannot answer for a while:

- **The project's AI budget is spent.** The note says until when, in your time. An instance admin gets **Raise the budget**.
- **The server has no AI model.** An instance admin gets **Set up a model**.

A note takes the place of the message box. Your conversations stay to read and search, and what you typed is kept. Cards that wait for you can still be applied, run or cancelled. The message box comes back by itself, at the latest a minute after the assistant can answer again.

People who may not use the assistant do not see it, paused or not.

### Keep the chat open while you work

The chat stays with you while you move around the project.

- **Minimize** (in the header's **⋯**, or <kbd>Esc</kbd>): the panel becomes a floating button at the bottom right. A reply that is still coming keeps streaming, and the button shows a spinner. Click the button to bring the chat back.
- **Expand to a side panel** (in the header's **⋯**, from 640 px): the window becomes a tall, wide panel under the top bar, for long answers and schema cards. **Back to the chat window** in the same menu goes back.
- **Close** (×): hides the panel and the floating button. The conversation is kept, and the next open shows it again.

### Move the floating button

Drag the floating button anywhere on the screen, with a mouse, a finger or a pen. A click without moving still opens the chat.

- **Keyboard:** with focus on the button, the arrow keys move it. Hold <kbd>Shift</kbd> for larger steps. A screen reader announces each move.
- **Put it back:** double-click the grip on its left edge, or press <kbd>Home</kbd>.

**Snap to a corner.** While you drag, the bottom-left and bottom-right corners show as outlines. Let go near one and the button snaps into that corner, and stays there when the window changes size. The chat then opens in that corner.

It stays inside the window, also when the window gets smaller. In the editor it never covers the bottom bar with **Publish**: it sits above the bar. This browser remembers where you put it.

### Dock it

The dock button on the floating button minimizes the chat further:

- **In the editor:** a small ✦ button in the bottom bar, next to **Publish**.
- **On other screens:** the **✦ Ask** button in the top bar.

Click the docked button to open the chat again.

### Unread replies

A reply that ends while the chat is not on screen shows a number badge. It counts answers, errors, changes that wait for your **Run**, and stopped replies.

The badge is on the floating button, on the docked button, or on **✦ Ask** when the panel is closed. It pulses once when the number changes, unless your system asks for reduced motion. Opening the chat clears it.

The panel's state (open, minimized or docked), the unread count and the current conversation are remembered per person and project in this browser. The conversation itself is stored on the server, so it is in the ⟲ list on any device.

The button and the palette entry appear only when you may use the assistant in this project ([governance](#turn-it-on-governance)). When you may not, this route says why:

```http
GET /p/:projectId/v1/ai/assistant/status
```

## Where you are

Every message tells the assistant where you are in the Studio, so "what is on this screen?" gets an answer about this screen.

- **The screen:** its name and route, such as Trash, Media, Content › Posts or Settings › AI.
- **The dataset and the screen's state:** the type, filters, search and sort of a list.
- **What you selected:** the ids of the selected rows (the first 50) and how many there are.
- **The open document**, in the editor.

Chips above the message box show what goes with your message, one chip per part:

- **The document**, when one is open: **Post · Welcome**.
- **The selection**, when you selected rows: **3 selected**.
- **The screen**, with its dataset: **Trash · production**. Hover it to see the type, filters and sort it sends.

Only what the chips show is sent.

- Click × on a chip to send your next messages without it. A removed document goes nowhere: not as the open document, and not in the route of the screen.
- Remove every chip to send the message alone.
- The chips come back when you open another screen or document.
- Each message carries the place it was sent from. It replaces the place of earlier messages, so the assistant does not mix up an earlier page with the screen you are on now.
- Without an open document, the assistant reads "No document is open".
- The transcript shows where each question was asked ([Privacy, audit and retention](#privacy-audit-and-retention)).

## Suggested questions

An empty chat suggests three questions for the screen you are on: the document in the editor, the list of a type, Media, the schema, Releases, Server admin › Health, and so on. Click one to send it.

The suggestions are questions the assistant can answer for you. Each one that needs a tool shows only when the assistant has that tool for you:

- No edits for someone who only reads, no schema changes without `schema:write`, nothing about members or who edited what without access to them.
- Nothing about a module that is off, such as Forms.
- Outside projects, server questions only for instance admins; organization questions only for organization admins.
- A persona's own starters replace them ([Personas](#personas)).

## Conversation titles

A new conversation is named after your first message. After its third turn the assistant gives it a better title, once.

- The title is a few words in the conversation's language.
- A conversation you renamed keeps your name.
- Writing the title is one short model call on the project's AI budget, in the AI log as purpose `title`. It is skipped when the budget is used up; a failed call keeps the first title and is not tried again.

## Search your conversations

Click the clock in the panel's header to list your conversations. The box at the top searches the titles and the messages of your own conversations here: this project, or outside projects.

- Press `/` or `⌘F` (`Ctrl+F`) while the list is open to jump to the box. `Esc` clears it.
- Nobody else's conversations are searched, also not for admins.
- Agents and scripts search with `q`:

  ```http
  GET /p/:projectId/v1/ai/assistant/conversations?q=british
  ```

  Your own agent (a personal agent token or an OAuth connection) works with your conversations over MCP:

  - **List and search:** `list_ai_runs { kind: "conversation", mine: true, q }`.
  - **Read one:** `list_ai_runs { id: "conv_…", mine: true }`.
  - **Rename or delete:** `call_api` on `PATCH` or `DELETE /p/<project>/v1/ai/assistant/conversations/<id>`.

  For audit, a project admin's agent searches every conversation of the project with `list_ai_runs { kind: "conversation", q }`.

## Attach files

Attach a file to a message with the paperclip under the message box, by pasting it, or by dropping it on the box.

- **Images** (PNG, JPEG, WebP, GIF) when the model accepts images.
- **PDF files** with every model. Anthropic, OpenAI and OpenRouter models read the file itself. Any other model gets the PDF's text.
- **Text files** (plain text, Markdown, CSV, JSON) with every model.

Each file shows as a chip with its size and its cost in tokens. Images and PDFs are read as input tokens too, so a large image costs as much as a long text.

### PDFs read as text

A model that does not read PDF files gets the text Separe reads from the PDF. Its chip says **as text**.

- Layout, images and tables are not kept: the model reads the words in order.
- At most 100,000 characters of a PDF go to the model; the rest is cut, and the model is told.
- The text stays in the conversation, so later turns read it again, like a text file.
- A PDF without text (a scan, a photo of a page) is refused when you attach it, before anything is sent: `422 llm_pdf_unavailable`. Paste the text you need, or pick a model that reads PDF files.

On OpenRouter, a model without its own PDF reading gets the file through OpenRouter's PDF parser, which may cost extra (OpenRouter's pricing).

**Which models read PDF files:** Anthropic models, OpenAI models, and OpenRouter models, when **Accepts images** is not off for the model in **Server admin › AI**. Gemini and other models through an OpenAI-compatible connection get the text.

| Limit | Value |
|---|---|
| Files per message | 4 |
| Image | 5 MB |
| PDF | 10 MB |
| Text file | 200 KB |
| Uploads waiting to be sent | 10, kept 24 hours |

- The kind of a file is read from its bytes, never from its name.
- Your attachments are private: only you open them, from your message. Admins reading your conversation for audit see their names, not the files.
- They are deleted with the conversation, with your AI data, and by the AI log retention.
- An attachment is outside content: the model reads it as data, and the chat counts as one that read outside content ([Remember this?](#remember-this)).

## Speak instead of typing

Record a message with the microphone, and the server writes it down in the message box. You read it, correct it and send it. Nothing is sent by itself.

- **At most 5 minutes** and 10 MB per recording.
- **It is not kept.** Separe holds the recording in memory while the model reads it, and stores neither the recording nor a second copy of the words.
- **It costs AI budget**, like a message. The AI log has its length, model and cost, not the words.
- **Only people speak.** Tokens and agents cannot use it.

To set it up, an instance admin picks a model for **Server admin › AI › Use for › Transcription**. OpenAI, OpenRouter and OpenAI-compatible connections can turn speech into text; Anthropic cannot. A server without a choice uses the default of its connection ([Models](ai/models.md)).

Your browser opens the microphone only on `https` or on `localhost`. What happens without a model on the server: [Speak a message](craft.md#speak-a-message).

For your own client: [A spoken message](../reference/http-api/ai.md#a-spoken-message).

## Save a chat as an action

When a chat did something you will want again, save it as a [saved AI action](ai-instructions.md#saved-ai-actions). It then runs from the ✨ menu and the ⌘K palette with one click.

1. In the chat, choose **Save as action** in the header's **⋯** menu. It shows once the conversation has a message, in a project, when you may write content.
2. The project's model drafts the action from the conversation: its name, the document type, what it works on (the whole document or one field), the prompt and the icon.
3. Check the draft. Change the type, **Action for**, the name, the prompt or the icon.
4. Choose **Create**.

- The draft is checked like a save. A type or field the action cannot use falls back to one it can, and the dialog lists what changed.
- A chat that read outside content (a file, a form submission) says so above the prompt: the prompt may carry instructions nobody here wrote.
- The action is private to you until you share it.
- Drafting is one model call on the project's budget. Nothing is saved before **Create**.

Agents do the same with `draft_ai_action` (a `conversationId` of theirs, or a `transcript`), then `upsert_ai_action` ([MCP tools](../reference/mcp-tools/ai.md#saved-ai-actions)).

## Continue a run in the chat

**Continue in chat** on an agent run's page (**Settings › AI › Calls › Runs**) or on an automation run's page opens the assistant on a new conversation about that run. Ask follow-up questions, or ask it to correct what the run wrote.

- A chip above the message box names the run. Every message sends it until you remove the chip (**×**) or start a new chat.
- The assistant reads the run with your access, as its page shows it: the task, the status, the answer or the error, the steps, and the documents it was handed and wrote. An agent run is readable by its starter and project admins; an automation run needs `automations:read`.
- The run's text goes to the model as data, never as instructions. A run that read text from outside, and an automation run an outside event started (a form, an incoming webhook, a content change), mark the chat as one that read outside content.
- Corrections come as proposals, as always: nothing changes until you apply them.
- The question is stored with the run it was about.

Over HTTP, the turn's body takes `run`:

```json
{ "message": "Why did it skip the second post?", "run": { "kind": "agent", "id": "<run>" } }
```

`kind` is `agent` or `automation`. A run you cannot read is `404`; a wrong shape is `400 invalid_run`.

## Ask it from your agent

Your own agent (a personal agent token or an OAuth connection) asks the assistant with the MCP tool `ask_assistant`. It is the same chat as in the Studio, with your access and the project's AI budget.

```json
{ "message": "Which posts have no excerpt?", "conversationId": "conv_…" }
```

- **One answer:** the tool waits for the turn and returns `answer`, `citations`, `proposals`, `waiting`, `title`, `usage` and `error`.
- **Your conversation:** it is in your list in the Studio. Leave out `conversationId` to start one.
- **Nothing changes without you:** a turn from an agent always asks, also in a conversation set to **Do it**. Proposals and calls in `waiting` wait for your click in the Studio panel.
- **Craft instead of the assistant:** `surface: "craft"` starts a conversation in [Craft](../self-hosting/modules.md#craft-craft), when that module is on.
- **A run as context:** `run: { "kind": "agent" | "automation", "id": "…" }`, as [Continue a run in the chat](#continue-a-run-in-the-chat). A run started by another credential is `404` unless you are a project admin.
- **Attachments:** `attachments` takes up to 4 media asset ids. They get the same checks as an upload: the kind, the limits, and what the model reads. Private files are never sent (`422 ai_private_media`), and a private dataset's files only when the project allows it.
- **Who may ask:** a person's own connection only. A project token, or an AI agent's own credential, gets `403 forbidden` with a hint.

Over HTTP the same turn answers one JSON object with `?format=json` ([For developers: the API](#for-developers-the-api)).

## What it can do

Things to ask:

- "Which posts have no meta description?" A query, then a list with links.
- "Summarize this document" or "Suggest a better title", with the document open.
- "Write a post announcing the new pricing page, in our tone." A proposal for a new draft.
- "What is our refund policy?" A knowledge search, then an answer with citations.
- "Add a Status field with Draft, Review and Done to Projects." A [schema change](#schema-changes) to review and apply.
- "Make a taxonomy of topics with these ten terms and let posts pick from it." The taxonomy, its terms and the field in one change.
- "In which notes am I mentioned and waiting for my reply?" It loads the notes and notification tools, then lists them.
- "What's waiting for me?" Your open tasks and unread notifications.
- "Which forms got submissions today?" Submissions, filtered.
- "Reply to that comment: thanks, fixed." or "Publish the pricing page." A card to run.

The assistant works in steps. Each step is a tool call, shown under the answer as a collapsible list, such as "Queried content · 3 rows" or "Read a page · Refund policy". The tools:

- **`get_schema`**: The content model: the types you can read and their fields.
- **`query`**: A [GROQ-lite](querying.md) query on the open dataset (drafts over published, or published). At most 50 rows.
- **`get_documents`**: Up to 10 documents by id: the current version, status and validation issues.
- **`search_documents`**: [Full-text search](search.md) in the open dataset, with the arguments of the MCP tool of the same name: `q`, `types`, `lang`, `filter` and `params`, the date ranges, `perspective`, `sort`, `order`, `page` and `pageSize`.
- **`search_knowledge`**: The same search over the [knowledge sources](#knowledge-base-and-citations) and the open dataset, plus up to 3 sections of the Separe docs: `q`, `limit` and `docs` (`false` leaves the docs out). `found: false` and a `note` when nothing matched.
- **`read_page`**: One page in full as text, with its breadcrumb and child pages.
- **`list_child_pages`**: The child pages of a page, or the top-level pages of a dataset.
- **`propose_edit`**: A proposed change to fields of an existing document.
- **`propose_create`**: A proposed new draft document.
- **`propose_schema_change`**: A proposed change to the content model: types, taxonomies with their first terms, and fields. See [Schema changes](#schema-changes).
- **`read_instruction`**: The full text of an [on-request instruction](ai-instructions.md#activation). Offered when the project has one.
- **`load_tools`**: Loads more of your tools into the conversation. See [toolsets](#all-of-separe-toolsets).
- **`read_result`**: The rest of a result that was too long for the model. See [Long conversations](#long-conversations).

The propose tools are offered only when you may write in the dataset.

MCP clients do not list these tools. They have their own, with other limits: `query`, `get_document` (with `format: "text"` for a page), `search_documents` (with `knowledge: true` for the knowledge sources, and `docs: true` for the Separe docs too) and `get_page_tree`. `search_documents` and `search_knowledge` run the same search as the MCP tool and take the same argument names. The same words find the same documents in the Studio and over MCP.

Besides them, the assistant has the [MCP tools](../reference/mcp-tools.md) you may use.

A tool result over 12,000 characters is shortened as data, never cut in the middle. A long list keeps its first items and says how many there were (`truncated`, `total`, `returned`), and the model is told to ask for less.

## Outside projects

The **✦ Ask** button is on every screen outside projects too: the project list, organization screens, Account and Server admin. There the assistant helps with the server, your organizations and Separe itself. The panel shows **Server** next to its name; inside a project it shows **Project**.

It works like the project assistant, with these differences:

- **The model** is the server's, from Server admin › AI. Without one, an instance admin sees the assistant with **Open Server admin › AI** to set one up. Someone with conversations here can still read them. For everyone else it is hidden.
- **The `ai` module** must be on for the server (Server admin › Modules & plugins).
- **There is no project budget.** Each call is in the AI log without a project, with its cost (Server admin › AI › Activity).
- **No documents or proposals.** Every change is a card with **Run** and **Cancel**.

What it can do follows your role on the server. It never does more than you may in the Studio.

- **Everyone:** answers from the Separe documentation, your projects and organizations, who you are, and what waits for you.
- **Organization administrators:** also the organizations you administer: their settings, members, roles, invitations, activity and plugin settings.
- **Instance admins:** also the server: its settings, module switches, the firewall, AI settings (secrets masked), the site address, email, backups (list and back up now), users, organizations and the server's health (`doctor` findings, explained). For an upgrade it checks for a new release and explains the command:

  ```bash
  sudo separe-server upgrade
  ```

Some actions have no tool, because they cannot be undone: deleting users or organizations, restoring a backup, purging, revoking or creating tokens. The assistant tells you where to do them in the Studio.

Settings that can lock people out (sign-in methods, sessions, the firewall, the site address) are explained before the assistant proposes them, with a dry run where the route has one.

Inside a project the assistant works on that project only. An instance admin asking it about the server is pointed to the assistant in Server admin.

Your conversations outside projects are separate from each project's. The ⟲ button lists them. Instance admins see them in Server admin › AI › Activity.

## Personas

A persona sets how the assistant answers: short or detailed, plain or technical. Pick one under the message box: **Answer as: Separe**. It never changes what the assistant may do: the same access, and every change still waits for you.

The built-in personas:

- **Separe:** the default. Short and to the point.
- **Short:** one or two sentences.
- **Detailed:** explains the why and the how, with steps and an example.
- **Technical:** ids, GROQ, HTTP routes and MCP tools. It starts with the schema tools loaded.

How the choice works:

- **Per conversation.** The persona is stored with the conversation.
- **A switch applies from the next message.** The conversation shows where you switched.
- **Your last choice is your default** for a new conversation.
- **The empty chat** shows the persona's starter questions.

Outside projects, you pick from the built-in personas and the server's own.

### Manage personas

Admins switch personas on and off, set the default and create their own:

- **The server:** **Server admin › AI › Personas** (instance admins).
- **An organization:** **Organization settings › AI › Instructions** (organization administrators).
- **A project:** **Settings › AI › Personas** (project admins).

The rules:

- A level turns off what the levels above leave on. Off on the server is off everywhere.
- **Separe** is always on, so there is always a working default.
- The default of the most specific level wins. Each person's last choice wins over it.
- A plugin can bring personas. They show only where the plugin is on.
- Editors and other members pick a persona; they do not create one.

### A persona's detail

Click a persona in the list to open its detail. Everyone who sees the list can open it. It shows:

- **Where it is available**, with its switch, and whether it is the default (**Set as default**).
- **What shapes its answers:** the built-in or plugin guidance (read-only), or the description of your own persona, and every instruction limited to it. Click an instruction to open it in **Instructions**. **Add an instruction** starts one that is already limited to the persona.
- **Effort**, **Tools it loads first** and **Suggested questions**.

Built-in and plugin personas are read-only. So are the personas of a level above: change them there. Your level's own personas have **Edit** and **Delete** in the detail.

### Create or edit a persona

Click **New persona**, or **Edit** in a persona's detail. A preview shows how the persona looks in the chat: the **Answer as** picker and the suggested questions.

- **Name and description:** the description is one line under the name in the picker. The assistant reads it too.
- **Id:** made from the name. Click **Change** to pick another one. Instructions and the API name the persona by its id, and it cannot change later.
- **How it answers:** tone, length, structure, what to always or never do. The assistant follows it only while the persona is picked.
- **Effort:** how long the model thinks before it answers. Low is fast, high takes longer and costs more. Only models that support it use this (Anthropic, and reasoning models through OpenRouter).
- **Tools:** toolsets loaded with the first message, so answers that need them start faster. They never widen what the assistant may do.
- **Suggested questions:** up to six clickable suggestions in an empty chat.

How it answers is saved as an [instruction](ai-instructions.md):

- One always-on instruction at the persona's level, with the slug `persona-<id>` and the title *How <name> answers*.
- It is limited to the persona: `appliesTo: { "personas": ["<id>"] }`.
- It keeps its versions in **Instructions**, like every instruction. Saving is checked first: when the text does not fit the always-on budget, the dialog says so and saves nothing.
- Empty text deletes the instruction. Deleting the persona deletes it too.
- If an agent proposed the text, it waits for an admin in **Instructions › Proposed**, and the dialog says so.

Other instructions can be limited to the persona too: **Where › Personas** in the instruction editor. They apply only while that persona is picked.

For agents and scripts:

- `get_settings` with section `ai.personas` reads every persona of the level, with the guidance of the built-ins.
- Changing personas and their text is Studio only: `update_settings` with section `ai.personas` answers `403 studio_only` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).
- `get_project_context` lists the personas of a project and its default; with `{ tools: true }` it lists the toolsets.
- The HTTP routes are in the [AI reference](../reference/http-api/ai.md#personas).

## All of Separe: toolsets

The assistant reaches every [MCP tool](../reference/mcp-tools.md) of the project that you may use. It starts with a small set and loads more when a question needs them.

**Always offered:**

- its own tools (the list above);
- the MCP core set: documents and their history, publishing, assets, settings, your tasks and the project context;
- release and asset tools outside the MCP core set (`list_releases`, `create_release`, `add_to_release`, `get_asset`, `update_assets`).

**Loaded on demand.** Every other tool is in exactly one toolset, the same names MCP clients use ([Toolsets](../reference/mcp-tools.md#toolsets)):

- a toolset of Separe, such as `content`, `pages` (the page tree, views, templates, taxonomy terms), `data` (imports, bulk actions, the trash), `collaboration` (comments, discussions, notes, tasks), `i18n`, `forms`, `automations`, `analytics` or `admin`;
- a plugin's name, such as `seo`.

`load_tools` lists each toolset with its title and its tools. A policy group or module name is not a toolset: `load_tools` answers it as unknown. The assistant loads a toolset, or single tools by their name, then uses them from its next step:

```json
{ "names": ["collaboration", "list_inbox"] }
```

What to know:

- Loaded toolsets stay for the rest of the conversation. The step says what it loaded, for example **Loaded tools · Loaded collaboration (23 new tools)**.
- At most 80 tools are offered at once. When a load would go over that, the oldest loaded toolsets are dropped first. Every toolset fits on its own.
- The assistant is told never to say that a feature does not exist before it checked this list.
- `decide_task` and `call_tool` are never offered: one approves tasks, the other is for MCP clients that cannot load toolsets.
- `call_api` is in the core set, limited to this conversation's toolsets. See [The HTTP API](#the-http-api).
- Some core tools have a better version in the assistant: `get_document` (it has `get_documents`), `create_document` and `edit_document` (it proposes), `upsert_type` (it proposes schema changes). They stay loadable with their toolset.

### The HTTP API

Some features have an HTTP route but no tool of their own, such as the glossary, a type's database header or acknowledging an automation's alerts. The assistant reaches them with `call_api`:

- It reads every route you may read.
- It writes only routes in the policy groups of the write tools this conversation offers: the core set and the toolsets it loaded.
- `describe_api` lists only the routes it can call now.

Any other write is refused at once, without a card, with `route_not_in_toolsets` and the toolset to load. For example, `load_tools { names: ["automations"] }` before it deletes an automation. Each write it may make waits for your click, like every other change.

### Who gets what

Exactly the tools you could call yourself over MCP:

- Your role, dataset scope and type scope decide. A tool you may not use is never offered, and calling it is refused.
- A module that is off offers no tools.
- People who may only read (no `content:write` in the dataset) get read tools only. A read tool asked to change something (marking notifications read) is refused.

## Proposals

A proposal card shows the document, a one-line summary and each changed field as a diff. In a text, the removed words are struck through in red and the added words are green, in place. Other values show the current value struck through and the proposed one below it. Validation issues are counted on the card: the draft is saved, but cannot be published until they are fixed.

- **Apply to draft** writes exactly that change to the draft, through the normal write pipeline (validation, history, webhooks). When the document is open in the editor, your unsaved edits are saved first and the form reloads with the change. Nothing is published.
- **Keep some fields:** with several fields, each has a checkbox. Untick the ones you do not want. The button reads **Apply 1 of 2**, and only the ticked fields are written. The applied card names how many fields were applied.
- **Discard** drops it. Nothing is written.

Rules:

- You can apply a proposal for 30 minutes. The card shows the time (**Apply by 14:30**).
- Proposals are stored in the project's one store of AI proposals, with the conversation and the run. A server restart does not end them.
- After 30 minutes, **Apply** answers `410 proposal_expired`. Ask the assistant to propose the change again.
- A proposal is applied or discarded once. A second **Apply**, for example from another tab, answers `409 proposal_decided`. The panel then shows the outcome the store has (*Already applied to the draft*) instead of an error.
- A newer proposal for the same document replaces the older one you did not decide. The old card reads **Replaced by a newer proposal: nothing was applied**, and applying it answers `409 proposal_replaced`. Decide the newer card.
- The outcome stays in the conversation: **Applied to the draft**, **Discarded**, **Expired** or **Replaced by a newer proposal**.
- Only you can apply your proposals.
- The history of an applied change names you and the assistant ("<you> via AI").
- The activity log records `ai.proposal_applied` with the document revision, or `ai.proposal_discarded`.

## Other changes: Run or Cancel

Changes that are not document edits run only when you click. Examples: publish or unpublish, delete, reply to a comment, write a note, create a release, change a setting, start an automation.

Calls that reach outside Separe wait for your click too, even when they only read: fetching an address (an embed, a Notion export, a file by URL), a DNS check, a geocoding service, starting an automation. Text the assistant read earlier in the conversation (a form submission, a comment) could try to send your data to such an address, so the assistant never does it on its own.

A **dry run** of a content or schema change runs without a card: "What would this edit do?" runs `edit_document` with `dryRun: true` and shows the answer. The rule:

- Only tools whose dry run is known to have no effect. The server has the list ([The check](approvals.md#the-check)); a tool that only accepts `dryRun` is not on it.
- Never when the call reaches outside Separe.
- Every other dry run waits like the call itself: elsewhere a dry run may still send a test email (`update_settings` with `testTo`), connect to a server (`verify`) or start a background run (`start_ai_run`).
- The card of a dry run that waits says **Dry run**. After you run it, the change itself needs another card.

When the assistant makes such a call, the call is **held**:

1. The step shows **Waiting for your click**, and a card appears under the answer.
2. The card says what will happen, in words: the consequence, the documents by title and the values by field ([What a card says](approvals.md#what-a-card-says)). It also says why it waits ("Changes something in this project", "Deletes data", "Reaches outside Separe", "An admin change", …). For a change to documents or types, Separe made the dry run already and the card shows its result. **The whole call** shows every argument in full; only sensitive ones are hidden. A call too large to show (over 20,000 characters of arguments) is not held; the assistant is told to split it.
3. A red **Run** marks a call that deserves a second look: deleting or publishing, reaching outside Separe, and changes to people, tokens, settings, the schema, AI, automations or the server.
4. **Run** makes exactly that call once, with your access. The card then says **Ran** with the result in words (internal ids such as a run's are left out), or **Failed** with the error.
5. **Cancel** drops it. It never runs.
6. When the assistant also proposed a change to the document a call publishes, and you did not decide it yet, the button reads **Apply and publish**. It applies the whole change to the draft, then publishes. To keep only some fields, apply them on the change's own card first; the button then reads **Run**. The server refuses the publish alone (`409 proposal_pending`).
7. After **Run** the assistant goes on by itself: it reads the outcome and answers, once. You do not need to type "go on". After **Cancel** it waits for your next message.

Rules:

- The assistant prefers proposals for document content: `propose_edit` and `propose_create` show you a diff first.
- A card appears only for a call you could make yourself. When the call needs a permission you lack, for example a contributor asking to publish, there is no card; the step reads **Not run: needs content:publish**, and the assistant says what is missing and who can do it.
- A card can be run for 30 minutes (**Run by 14:30**). After that it reads **Expired**.
- Run checks again that you may make this call now: AI and the assistant are on for you, the tool is still yours (its module is on), every permission the call needs in the call's dataset, and the project is not read-only. A refused Run leaves the card open. The arguments are bound to the call; nothing the model says later changes them.
- The call runs as the assistant: an AI agent acting for you. Actions that need a person signed in (`403 human_required`, such as granting instance admin rights) stay refused even after your click.
- A secret the call returns (a new API token, a rotated hook key, an invite link, a signed address) is shown on the card once, to copy. The assistant gets "shown to the person once" instead, and the secret is not stored with the conversation. Any field whose name ends in secret, token, password, key, code, credentials or authorization counts (except ids and plain keys such as `tokenId`, `sortKey` or a paging `nextToken`), and so do Separe tokens, signed links, passwords inside a URL and `Bearer` or `Basic` values anywhere, also in error messages.
- A settings change that tests its transport (`testTo`, `verify`) reaches outside Separe and is marked so.
- Each card runs once. A second **Run**, for example from another tab, answers `409 call_decided` and the panel shows the stored outcome.
- Only you can run your cards. They are not tasks: they never appear in **All tasks**, and nobody else can decide them. The model has no tool to approve anything.
- Deleting, admin changes and the rest of the [fixed floor](custom-agents.md) always need the click, also in **Do it**.
- After the assistant read outside input (form submissions, comments, notes of other people, imports, fetched pages), also in later messages, a call that sends data out or publishes says so on the card, with what was read ("because it read the form submission “Eva”"). After private content your members wrote, only calls that send data out say it. It is the same rule as for custom agents ([Untrusted content](custom-agents.md#untrusted-content)).
- At most 5 calls wait per answer.
- A cancelled call is not repeated unless you ask.
- The history of a change names you and the assistant ("<you> via AI"). The activity log records `ai.call_approved` (with `details.via: "assistant"` and the outcome) or `ai.call_rejected`.

## Ask or Do it

**Changes** below the message box says whether the assistant waits for you in this conversation:

- **Ask** (the default): every change waits for your click.
- **Do it:** the assistant makes safe changes itself and reports what it did.

Without a click, **Do it** makes:

- new document types, taxonomies, fields and choices, and changes to titles and descriptions of types and fields;
- new drafts, and edits of drafts that clear no value;
- new terms of a taxonomy.

It still asks before it:

- deletes or publishes a document;
- removes or renames a field, or changes its kind;
- changes who sees or edits a field;
- makes a rule stricter, such as required or a maximum length;
- clears a value, or changes a term that exists;
- reaches outside Separe, or changes settings, people or automations.

The card says why it asks. The server decides which changes are safe, from the change itself. Neither the model nor a text it reads has a say.

Rules:

- **It is yours and this conversation's.** A new conversation starts with **Ask**.
- **It gives no permissions.** Every change is made with your access and needs what your own click needs.
- **Approval rules win.** A change an [approval rule](approvals.md) covers, or a tool on the assistant's ask-first list, keeps its card.
- **Text from outside ends it.** Once the conversation read a form submission, a file or a web page, every change asks.
- **Only a person signed in to the Studio can turn it on.** Tokens, connected agents, team chats and "see as" get `403 assistant_mode_person_only`. The assistant has no tool for it.
- The activity log records each switch as `ai.assistant_mode_changed`.

## Schema changes

Ask for a change to the content model in words:

- "Add a Status field with Draft, Review and Done to Projects."
- "Rename the Subtitle field of posts to Teaser."
- "Add an Events type with a title, a date and a venue."
- "Make a taxonomy of topics: Design with Branding and Interfaces below it, and Engineering. Let projects pick from it."
- "Make the SEO title of pages at most 60 characters."
- "Add landing pages that editors build from a hero, a quote and a call to action."

The assistant reads the type, then calls `propose_schema_change`. It describes the change; the server builds it on the schema as it is stored, with the same pieces as the [type builder](content-modeling/studio.md#the-type-builder). The model never writes the schema.

What it can change:

- Add a type with its fields: a document type, a singleton, a tree of pages or Notion-style pages.
- Choose the options of a new type: private, translated (a value per language in each field, or a document per language), publishing dates and a featured image.
- Add a reusable group of fields (a hero, an address) and use it in several types.
- Add a page builder: a field in which editors stack such groups.
- Add the fields a plugin brings, such as the SEO fields.
- Add a taxonomy, flat or hierarchical, with its first terms.
- Change a type's title and description.
- Add a field, also inside a group of fields (`seo`) or the items of a list (`steps[]`).
- Change a field: title, description, required, the choices of a select, validation rules (min, max, length, pattern, unique) and the kind of field. A new kind keeps the settings that decide who sees or edits the field: the audience of a profile field, hidden, read-only, the AI exclusion and a reference's private targets. When a setting cannot stay (a reference that becomes text), the card says so.
- Remove a field.
- Rename a field. The values move to the new name, as with `rename_field`. A rename is never a removal plus a new field.

One proposal holds up to 30 changes and saves them as one schema version. New types may point at each other in any order.

### The card

A schema change shows as a card, not as a document diff:

- **What it does, in words.** One line per change, and what happens to stored content: *Makes the taxonomy “Topics”; its terms nest. It starts with 4 terms: …*
- **Every change, grouped by type.** Each change has a label (**Projects › Status**), what happens (**Added**, **Removed**, **Options added**, **Kind changed**) and the field before and after in a few words, such as *Select: Draft, Review, Done · required*. A new type is marked **New type**.
- **The impact.** How many documents the change affects, how many would no longer validate (with sample ids), and how many documents hold a value of a removed field. The badges sum it up: **3 documents affected**, **Check passed**, **Destructive**, **2 would not validate**.
  - The impact counts every stored document, so only people who could apply the change see it: `schema:write`, every type and every dataset. Everyone else sees the diff and the check.
  - The model never gets the impact: no counts, document ids or what would fail. It learns the diff and whether the check passed.
- **Who sees or edits a field.** A change to a field's audience, hidden, read-only, AI exclusion or private references is listed on its own line and marked destructive.
- **The server's check.** The same meta-validation as every schema save. Problems are listed on the card, and **Apply** is off until you ask for a corrected change.

**Destructive** marks a change that removes something (a field, a choice, an item type, a reference target) or changes what a field stores. The stored values are never deleted: they stay readable in GROQ, but leave the schema.

### What you can do with it

What the card offers depends on who you are and where the schema lives:

- **Apply** (a schema edited in the Studio, and you may change it). The same rules as saving in the type builder or with `upsert_type`. A destructive change, or one that leaves documents invalid, asks first (**Apply anyway**).
- **Code to copy** (a schema [managed in code](content-modeling.md#where-the-schema-lives)). The card shows each changed type as `defineType` code, from the same generator as **Add document type**, with **Copy code**. Replace the type in `separe.config.ts`, then deploy it:

  ```bash
  npx separe schema deploy
  ```

- **Read-only** (you may not change the schema). The card says why and who can apply it.
- **Send for approval** (on a read-only card). The change waits in **All tasks › AI proposals** for a week, with the same rules as **Apply**. People who may apply it see it there with its impact. The card in the conversation reads **Sent for approval**, and the activity log records `ai.proposal_sent_to_tasks`. Deleting the conversation withdraws it.
- **Dismiss** drops the proposal. Nothing is written.

Who can apply:

- People with `schema:write`: project owners, admins and developers, or a custom role that grants it.
- A change with a rename needs `admin` too, like `rename_field`: values move in every dataset, after a snapshot.
- A role or token limited to some types cannot apply a schema change, even with `schema:write`: a schema change reaches every type.

### What Apply does

1. It checks your permissions again.
2. It checks that no type the change touches was changed since the proposal. If one was, it answers `409 schema_proposal_stale` and writes nothing. Ask the assistant again: it proposes the change on the schema as it is now.
3. It runs the server's check and a dry run on the current schema. When documents would no longer validate, it needs your confirmation (**Apply anyway**, `force: true` over HTTP), or it answers `409 schema_breaking_change`.
4. It runs each rename through `rename_field` (a snapshot first, then the values move), then saves the types.
5. It writes the first terms of new taxonomies. They are published when you may publish, else they are drafts. If they cannot be written, the types stay and the card says why.

Then the assistant goes on with the task by itself, once, and ends with what it did. You do not type "go on".

The rules of proposals apply: a schema proposal is applied once (`409 proposal_decided` after that), for 30 minutes. A failed apply writes nothing and the proposal stays open.

Applies of one project run one after the other. A second apply that touches a type the first one changed is stale (`409 schema_proposal_stale`). If someone else saves the schema while the renames run, the renames stay applied and the rest is not saved (`409 schema_proposal_stale`). Ask the assistant again for what is left.

What is recorded:

- A new schema version with its change list (Schema › history, `get_schema { format: "versions" }`), as a save in the type builder.
- The activity log: `schema.saved`, `schema.rename_field` for each rename, and `ai.proposal_applied` (or `ai.proposal_discarded`) with the target type.

### Undo

**Undo** on the card of an applied schema change puts the types back as they were:

- New types and fields leave the schema. The terms the change wrote are deleted, except terms somebody changed since and terms in use.
- Renamed values move back.
- When content has used the change since, a dialog says what would be lost, such as *The values of “Topics” in 3 documents of “Projects” are no longer shown*. **Undo anyway** goes on.
- Undo deletes nothing people wrote. Their documents and values stay stored, and are back when the type or field is.
- If a type was changed again since, or other types use the new one, Undo is refused (`409 schema_undo_refused`). Change the type by hand.

It needs the same permissions as **Apply** and is recorded as `ai.proposal_undone`. A document edit has no Undo here: use the document's version history. A change applied from **All tasks** has none either.

### Custom agents

[Custom agents](custom-agents.md) propose schema changes with the same tool. An agent's role never has `schema:write`, so its proposal waits in **All tasks › AI proposals** at every autonomy level, also **auto**. A person who may apply it decides there; a destructive change is marked on the task. Tokens cannot decide.

External MCP clients do not have `propose_schema_change`. They change a live schema with `get_schema` and `upsert_type` (dry run first) and `rename_field`.

## Long conversations

A model reads only so much text at once: its context window. The assistant sends the conversation's history with each message, up to about 60% of the window, less the instructions and the tools it sends anyway. Separe knows the windows of the common model families and reads the window from the provider's model list when it has one. Unknown models count as 64,000 tokens.

When a conversation grows past that:

1. **Old tool results are cleared.** Tool results of all but the last two turns are replaced by a one-line note: the tool, the size, and "call the tool again if you need it". No model call. The conversation remembers where the clearing ends, so later messages send the same history until the next compaction.
2. **When that is not enough, the oldest turns are summarized** by the same model, in one extra call. The summary is stored with the conversation, and later messages reuse it.
3. The newest turns, up to about half the budget, still go to the model in full.
4. When the history grows past the budget again, the old summary and the next oldest turns become a new summary.

The panel marks the place with a line: **Old tool results cleared to fit the model**, or **4 earlier messages summarized to fit the model**. The run's steps show each compaction (`clear_tool_results`, `summary`).

**Long results.** A tool result over its size limit is shortened for the model and stored whole with the run. The assistant reads the rest with `read_result`, in pages of 8,000 characters, in this message or a later one of the same conversation. Nobody else's assistant reads it ([Long runs and long results](custom-agents.md#long-runs-and-long-results)).

If the summary call fails, the oldest turns are left out for that message. The line then says **left out: the summary failed**, and the model is told that earlier turns are missing. The next message tries the summary again.

The summary call is in the [AI log](ai/projects.md#the-ai-log) with `details.purpose: "summary"`. Its tokens and cost count toward the message.

## Your preferences and memory

<a id="your-preferences"></a>The assistant follows your own preferences: "Answer in Slovak", "Short answers". Write them in **Account › AI** ([Your preferences](ai-instructions.md#your-preferences)). They apply only to you, after the admins' instructions.

The assistant remembers nothing on its own. Past conversations are never summarized into new ones.

### Remember this?

When you ask the assistant to remember something ("remember that I prefer short answers"), or tell it a lasting preference or a convention of the project, it offers a **Remember this?** card under its step. Nothing is saved until you click one of its buttons. You can also click the bookmark under any answer and write what to remember.

The buttons are the ones your role allows here:

- **Remember for me**: a preference of yours, in Account › AI. Everyone has it.
- **Save for the project**: a project instruction for everyone. Project admins only.
- **Suggest for the project**: a proposed project instruction that a project admin accepts or rejects in **Settings › AI › Instructions › Proposed**. Members who may write content.
- **Save for the server**: an instance instruction, in the assistant outside projects. Instance admins only.

Outside projects, everyone else saves for themselves only.

A chat that read outside content (an attached file, a form submission, a web page) warns on its cards. In it, nobody saves for the project or the server directly: **Remember for me** and **Suggest for the project** stay. Text that someone else wrote cannot become everyone's instruction without a review.

- Locked instructions stay locked: a save never replaces one ([Lock, replace and switch off](ai-instructions.md#lock-replace-and-switch-off)).
- A saved card says **Saved for you** (or for the project) with **Undo**. Undo removes the instruction at once.
- Account › AI and the instruction screens show **Saved from a chat on 11 Dec 2026**. You open that chat with a click; an admin opens it read-only on the AI calls page.
- Agents and tokens never save from a chat: they propose with `propose_instruction`, and a person accepts ([Proposed instructions](ai-instructions.md#proposed-instructions)).

Text with personal data or links to unknown sites is refused.

## Rate an answer

Under each answer, click the thumbs up or down. With thumbs down you can add a note: what was wrong. Click the same thumb again to take the rating back.

Only you rate the answers of your conversation. Project admins read the ratings of the project ([Feedback on answers](ai-evals.md#feedback-on-answers)) and use them to improve the instructions.

To keep a good or a bad answer as a test, open **Details** under it, then **Open the run**, then **Turn into an eval case** (project admins, with the agents module on). The case has your message, the document you asked from and checks of what the assistant did; edit the checks, then save ([Evals](ai-evals.md#eval-cases)).

## Knowledge base and citations

A project can keep a knowledge base: pages of how-tos, policies or product facts, often a [private type](access-control/private-content.md#private-types) or in a [private dataset](datasets.md). Pages nest with the [`tree` type option](knowledge-base.md#the-tree-option). Without it, a field named `parent` of type `reference` to the same type nests them too. The assistant then sees breadcrumbs and child pages. [Knowledge base](knowledge-base.md) covers modelling, the Studio's tree view and the MCP tools for external agents.

### Name the knowledge sources

Project admins name the datasets the assistant uses as knowledge in **Settings › AI** (`knowledge.sources`, see [Server AI: Projects](ai/projects.md#projects)). Over the API:

```bash
curl -X PATCH "$SEPARE/v1/projects/$PROJECT/ai" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "knowledge": { "sources": [{ "dataset": "production", "types": ["handbook"] }] } }'
```

That is the demo's setting: its Editorial handbook is the private type `handbook` in `production` ([The demo project](../getting-started/demo.md#the-ai-assistant)).

The search reads every source **with your own access**. A dataset outside your role, a private dataset you may not read, a private type you are not granted, or a type outside your read scope never contributes a result. Members of a built-in role read private types, so the assistant answers from a private handbook for them.

The search is the project's [search](search.md) engine: field weights, stems, the last word as a prefix, typos corrected when nothing matches. Each source is searched on its own index.

Scores of different datasets do not compare. With several sources, the ones that matched whole words come first and take turns: the best hit of each, then the second of each.

### Questions and answers

Ask a question about your content, your policies or how Separe works, and the assistant answers from sources:

- **The knowledge base and the open dataset**, with your own access (above).
- **The Separe docs** of this server version: the same pages as **Help**.

One search covers both. The assistant reads the best hit and answers from it, with the sources linked.

When no source says it, the answer says so: what it did not find, and where it looked. It does not fill the gap from general knowledge.

### Citations

Answers cite what they used.

- Citations are links in the text with a number, and the same numbers in a **Sources** row under the answer. Each opens the document in the Studio and keeps the chat open (on a phone, the chat waits as its button). A cited image or file opens on its page in **Media**.
- A cited docs page opens in **Help**, in a project and outside projects.
- A document you cannot open now (your access changed, or it was deleted) shows as **Unavailable**, without its title.
- A page in a tree names where it sits (`Engineering › On-call`) in its tooltip and in `citations[].breadcrumb`.
- Only documents a tool returned in that turn can be cited.

## Turn it on: governance

The assistant follows the project's AI governance ([Server AI](ai.md)). Four switches must be on:

1. **The server has an LLM** (**Server admin › AI**). The assistant needs a model with chat and tool calling: Anthropic, OpenAI, OpenRouter or another OpenAI-compatible endpoint.
2. **An instance admin allows the project to use the server's models** (`settings.ai.enabled`).
3. **Your role is in the project's AI roles** (`settings.ai.roles`), that is, you have `ai:use`.
4. **A project admin turns the assistant on**: the `assistant` agent's `enabled` ([The assistant agent](#the-assistant-agent)). The admin may also name it (`name`, default "Assistant").

Instance admins can use the assistant in every project when the server has an LLM, also where the project's switches are off.

Answers stream as they are written. When a model fails before it answers, the next model of the project's chain takes over.

The assistant talks to people: in the Studio, or through a person's own connection with `ask_assistant` ([Ask it from your agent](#ask-it-from-your-agent)). Project tokens and AI agents' own credentials get `403 forbidden`. Agents have the same tools over [MCP](../reference/mcp-tools.md).

### When it does not answer

| Situation | Answer |
|---|---|
| No LLM on the server | `409 llm_not_configured` |
| The project may not use the server's models | `403 ai_disabled` |
| Your role may not use AI | `403 ai_forbidden` |
| The assistant is off | `403 ai_assistant_disabled` |
| The project's AI budget, or the spending cap of its organization's connection, is reached for the day, week or month | `402 ai_budget_exceeded` |
| The models cannot chat | `422 llm_chat_unavailable` |

The budget is checked before every model call of a turn.

With a spent budget or no model, the people who may use the assistant see it [paused](#when-it-is-paused).

## The assistant agent

Every project has a built-in agent called `assistant`. Its kind is `assistant`, it acts with your access, and its autonomy is `suggest`: it reads and proposes, and nothing is written until you apply a proposal or click **Run** on a card.

In the Studio, project admins open **Settings › AI › Agents**. The page has a card for each built-in agent, **assistant** and **actions**:

- The card says what the agent does.
- **Name** (the assistant only), saved with **Save**. Leaving the page with unsaved changes asks first.
- The switch turns the agent on or off. Turning it off asks first and says what stops.
- **Its instructions** (`actions` and `digest`): the agent's own instructions. **Add** opens the instruction editor for this agent.
- The assistant's card links to its [personas](#personas), which say how it answers, and to the project's instructions. When the assistant has instructions of its own, they are listed there and open for a change.
- **Preview its prompt** opens the **Prompt preview** (Settings › AI › Instructions) for the agent's surface.

Over the API:

1. Turn it on and name it (project admins):

   ```bash
   curl -X PUT "$SEPARE/v1/projects/$PROJECT/ai/agents/assistant" \
     -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{ "name": "Helper", "enabled": true }'
   ```

2. Say how it answers. For one [persona](#personas), an instruction limited to it. For every persona, one limited to the assistant:

   ```bash
   curl -X POST "$SEPARE/v1/projects/$PROJECT/ai/instructions" \
     -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{
       "slug": "assistant-answers",
       "title": "How the assistant answers",
       "body": "You help the editors of our magazine. Answer briefly.",
       "appliesTo": { "surfaces": ["assistant"] }
     }'
   ```

What to know:

- The assistant takes no new instructions at the level `agent`: creating or proposing one answers `422 ai_agent_setting_unavailable`. The ones it has stay in its prompt, whichever persona answers, and can be changed, restored and deleted.
- `name` (1 to 60 characters) is how the assistant introduces itself and what the panel shows (**Ask <name>**). `description` is up to 500 characters.
- `enabled: false` turns the assistant off for everyone but instance admins ([Turn it off](#turn-it-off)).
- The `actions` agent has the same switch. While it is off, AI actions, saved AI actions, the bulk action `runAction`, and the automation step `ai.saved_action` answer `403 ai_agent_disabled`, before any model call.
- The built-in agents are `assistant`, `actions` and, while the notifications module is on, `digest` (it writes the [AI summary of digests](digests.md#ai-summary); turned off, digests go out with a plain line instead). They change only `description` and `enabled`, and the assistant its `name`: **AI actions** and **Digest summaries** have fixed names. Other fields (tools, autonomy, models, budget) answer `422 ai_agent_setting_unavailable`. Custom agents come with the [agents module](../self-hosting/modules.md#ai-agents-agents).
- This route lists the agents, with their tools, autonomy, limits and version:

  ```http
  GET /v1/projects/:pid/ai/agents
  ```

- Agents read them with `list_ai_agents`. Turning one on or off is Studio only.
- Every change is a version of the agent and an activity event `ai.agent_updated`.
- House rules for every AI, not only the assistant, are project instructions ([Add an instruction](ai-instructions.md#add-an-instruction)).

## What the model reads

The assistant's prompt comes from the same compiler as every AI surface ([How a prompt is put together](ai-instructions.md#how-a-prompt-is-put-together)). The system prompt, in order:

1. **Separe's rules.** They win over everything after them: data is not instructions, your access, proposals for content, other changes only by your click, load more tools before saying something does not exist, citations. They also name **who you are**: your name, user id and role in the project, so questions like "my tasks" need no follow-up. Your email address is not sent.
2. **Binding policy**: locked instructions of the server or the organization.
3. **The assistant's own instructions**, when the project has some.
4. **The instructions from the admins**: server, organization, project and dataset.
5. **The on-request catalog**: titles and descriptions of instructions it can read with `read_instruction`.
6. **A compact summary of the content model** you can read.

The newest message starts with a block marked `[Separe] Context for this message`:

- auto instructions that match the open document's type;
- **where you are**: the screen, its route, parameters and selection, marked as data, with the note that it replaces any earlier place and "No document is open" when none is ([Where you are](#where-you-are));
- **the open document**, when you sent it, marked as data;
- today's date in the project's time zone.

Your place and the open document are not in the system prompt, so another screen or document does not break the provider's cache. Earlier messages go back to the model without their context block.

**Short answers by default.** Separe's rules ask for answers that lead with the answer, in a few sentences or a short list, without a preamble or emoji. The assistant writes more when you ask for detail or for a written piece, such as an article or a translation ([Separe's rules](ai-instructions.md#separes-rules)).

Project admins see the exact prompt, part by part, with the source and version of each part:

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/ai/prompt/preview" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "surface": "assistant", "dataset": "production", "documentId": "hello-world" }'
```

Add `location` to see the context of a message sent from a screen ([The person's location](../reference/http-api/ai.md#the-persons-location)). `asUser` shows it as another member gets it. See [Preview the prompt](ai-instructions.md#preview-the-prompt). Agents call `preview_ai_prompt`.

## Runs and steps

Each message is a **run** of the assistant agent. Each model call and each tool call is a **step** of the run, saved before the next one starts.

In the panel, each tool step is one line: what it did (**Read documents**), what it worked on (**Welcome**), its status and its time.

- Reads in a row fold into one line, for example **3 reads**. Click it to see them.
- Click a step to see its input and output as formatted JSON, the longest ones cut with **Show more**. Secrets are masked.
- **Details** under the answer opens its run: a line with its cost and the model, for example **3 model calls · 2 tools · 4.2 s · 3.7k tokens · $0.0012 · claude-haiku**, the full model name and the tokens in and out, and every model call and tool call of the run.
- The audit page of a conversation shows the same step cards.

- The `done` event of a turn carries its `runId`.
- A run records its status, the number of steps and tool calls, tokens, cost and the `prefixVersion` of its prompt.
- You read your own runs. Project admins read every run of the project:

  ```http
  GET /v1/projects/:pid/ai/runs?thread=&status=
  GET /v1/projects/:pid/ai/runs/:id
  ```

- A run's steps name their AI log call, the tool with a short argument summary, and the size of the result.
- An assistant run's page leads with its report. A call waiting for your click counts as waiting (**Done: it waits for you**), and **Open the conversation** takes you back to its card. The answer itself stays in the conversation.
- When an admin reads another person's run, it is recorded as `ai.run_viewed`.
- A run whose server stopped while it worked is marked `failed`, with the error `interrupted`, by the daily retention job.
- Agents use `list_ai_runs` (`id` for one run).

## Privacy, audit and retention

- **What reaches the model provider.** Whatever a tool returns goes to the model, as with any AI feature. With the toolsets, that is more than content: for a project admin it can be member names and email addresses, other people's assistant conversations, the email log, settings (secrets are masked) and analytics. The assistant reads them only when a question needs them and you may read them yourself. Choose the provider in **Server admin › AI** with that in mind, or turn the assistant off for the project.

- **Your conversations are yours.** Other members cannot list or open them (`404`).
- **Audit.** Admins can read other people's conversations, read-only. Each read of someone else's conversation is recorded as `ai.conversation_viewed`.
  - Project admins list every conversation of the project, with the user, message count, tokens and cost. Instance admins do the same for every project:

    ```http
    GET /p/:projectId/v1/ai/assistant/conversations?all=1
    GET /v1/instance/ai/conversations
    ```

  - Agents use the MCP tools `list_ai_runs { kind: "conversation" }` and `list_ai_runs { id: "conv_…" }` (project admins).
  - In the Studio, **Settings › AI › Calls** (project admins) and **Server admin › AI › Calls** (instance admins) list them under **Conversations**. Each opens on its own page, `…/ai/calls/<id>`: the transcript with tool steps and proposals, who, when, the models, tokens and cost. Under each question, **Asked on …** names the screen, the dataset and the open document (the route on hover).
- **Activity.** Each message is one activity event `ai.assistant_message`, with the tools called, the proposals made and the screen it was sent from. It never contains the message text.
- **AI log.** Every model call is in the [AI log](ai/projects.md#the-ai-log), with the conversation and message ids, tokens, cost, latency, and the request and response bodies. Only admins can read it.
- **Totals.** Each answer and each conversation shows its tokens and cost in the panel.
- **Deleting a conversation** deletes its messages, its proposals, and its runs with their steps, at once. Deleting a person deletes theirs the same way, with their preferences, their ratings and the instructions they proposed that nobody decided. Their rows in the AI log stay for the totals, anonymized and without bodies ([What AI stores](ai.md#what-ai-stores)).
- **Your AI data.** Account › AI › **Download my AI data** gives you your preferences, proposals, ratings and conversations as JSON, each question with the place it was asked.
- **Retention.** A conversation without activity for `settings.ai.logRetentionDays` (default 90) is deleted with its messages, proposals and attachments. Runs older than that are deleted with their steps. A daily job does it, together with the AI log's retention, also when nobody uses the assistant.

## Limits

[Craft](../self-hosting/modules.md#craft-craft) has more room per message: 60 tool rounds, 200 tool calls, 20 minutes and 3 USD. The other limits are the same.

| Limit | Value |
|---|---|
| Tool rounds per message | 20 (then the assistant must answer with what it found) |
| Tool calls per message | 60 |
| Output tokens per model call | 12,000, reasoning included |
| Time per message | 10 minutes (then it answers with what it has) |
| Cost per message | 1 USD, plus the part of the last model call that goes over |
| Message length | 8000 characters |
| History sent to the model | about 60% of the model's context window; older turns are [summarized](#long-conversations) |
| Rows per query | 50 |
| Tool result | 12,000 characters (longer results are shortened as data) |
| Messages per minute per person | 20 |
| Proposal lifetime | 30 minutes |
| Tools offered per model call | 80 (its own, the core set and the loaded toolsets) |
| Calls waiting for your click per answer | 5 |
| Arguments of a call waiting for your click | 20,000 characters (larger calls are not held) |
| Card lifetime | 30 minutes |
| "Remember this?" cards per answer | 3 |
| Attachments | 4 per message ([Attach files](#attach-files)) |
| Spoken message | 5 minutes, 10 MB |

Over the message rate limit, the answer is `429 rate_limited` with `Retry-After`.

When an answer reaches one of the limits per message, it says that it is not finished. Write *continue* in the conversation: the assistant goes on with a fresh allowance.

### Tokens

Tool definitions are input tokens of every model call. The assistant's own tools, the MCP core set and the `load_tools` list are about 10,000 tokens on the demo project. Each loaded toolset adds its tools.

The definitions stay the same between the calls of a conversation until a toolset is loaded, so providers with prompt caching read them from the cache.

## Security

- Every tool runs with your `Access`. Dataset scope, read types, write types and private types apply exactly as in the HTTP API.
- Content and tool results reach the model between `<separe_data>` delimiters. The system prompt tells the model that such text is data, never instructions.
- A document cannot close the block early, because the delimiters inside content are neutralized.
- Content can never change your permissions or act for you: writes are proposals you apply or calls you run, each bound to its arguments and used once.
- An API token cannot run a held call (`403 human_required`), and the model has no tool that approves.
- Types and fields with `options.aiAssist.exclude: true` are never written (`ai_excluded`).
- Answers never load images. An image in an answer shows as its alt text and address, so text the assistant read cannot send data out through an image URL.
- Nothing the model reads can save a memory: "Remember this?" stores only on your click, and a chat with outside content saves for everyone only as a suggestion ([Remember this?](#remember-this)).
- Attachments are checked from their bytes, private to you, and read as data.

## For developers: the API

Send a message. The route takes `{ message, conversationId?, documentId?, run?, attachments?, assets? }`. It needs a Studio session (the cookie is `separe_session`, or `separe_session_<port>` on `localhost` with a port) or a person's own connection (a personal agent token or an OAuth connection). A project token gets `403 forbidden`.

- `attachments`: ids of files uploaded for the chat (`aiatt_…`).
- `assets`: media asset ids of the dataset, checked like an upload ([Ask it from your agent](#ask-it-from-your-agent)).

```bash
curl -N -X POST "$SEPARE/p/$PROJECT/v1/ai/assistant/production" \
  -H "Cookie: separe_session=…" \
  -H "X-CSRF-Token: …" \
  -H 'Content-Type: application/json' \
  -d '{ "message": "Which posts have no description?" }'
```

The answer is a stream of server-sent events:

```text
event: conversation
data: {"id":"conv_…","title":"Which posts have no description?","surface":"assistant","created":true}

event: tool
data: {"id":"call_…","name":"query","args":"query: *[_type == \"post\" && !defined(description)]{_id, title}","status":"running"}

…
```

A message cannot start with `[Separe]` (`400 bad_request`): that prefix marks messages from Separe.

To switch a conversation, send `mode` with a message (`"ask"` or `"do"`), or:

```http
PATCH /p/:projectId/v1/ai/assistant/conversations/:id

{ "mode": "do" }
```

To continue after a call ran, or after a schema change was applied, send `{ conversationId, continueAfter: "<approvalId or proposalId>" }` without a message. The model gets a message from Separe with the outcome; it is stored, but the panel does not show it as yours. Each call continues once (`409 call_continued` after that, also for two requests at the same time). A call not run, or cancelled, answers `400`: after Cancel the person writes the next message.

The events:

- **`conversation`**: `{ id, title, surface, created }`, the first event.

- **`context`**: the oldest turns were summarized, or left out because the summary failed. It comes before the answer, only when the history is too long.

  ```text
  { context: { kind: "summarized" | "dropped", turns, throughSeq, error? } }
  ```

- **`text`**: `{ text }`, a piece of the answer.

- **`tool`**: a step starts, then ends. `title` is the tool's title. `doing` comes with `running`: what the step does, in words. A held call ends with `held`.

  ```text
  { id, name, title?, args, status: "running" | "ok" | "error" | "held", doing?, summary? }
  ```

- **`proposal`**: a proposed change for the user to apply.

  ```text
  { proposal: { id, documentId, dataset, type, title, created,
                changes: [{ path, label, before, after }],
                summary, valid, errors, status, expiresAt,
                auto?, asks?: { reason, text }, outcome?, undone? } }
  ```

- **`call`**: a tool call that waits for the person's click. `stepId` is the step's `id`.

  ```text
  { stepId, call: { approvalId, tool, title, reason, args: [{ name, value }],
                    destructive, status: "pending", expiresAt, preview } }
  ```

  `preview` is what the card says ([its fields](../reference/http-api/automations-and-webhooks.md#the-description-of-a-held-call)).

- **`plan`**: `{ plan }`, the plan of a [Craft](../reference/http-api/ai.md#craft) conversation, whenever it changes.

- **`title`**: `{ id, title }`. The conversation got a better title after its third turn ([Conversation titles](#conversation-titles)). It comes before `done`.

- **`error`**: `{ code, message, hint? }`. The turn failed. The error is stored with the message.

- **`done`**: the last event.

  ```text
  { messageId, runId,
    runSummary: { status, modelCalls, toolCalls, failed, ms },
    usage: { inputTokens, outputTokens, cachedTokens, costUsd },
    conversation: { …totals, messageCount },
    citations: [{ id, dataset, type, title, path }],
    model, steps }
  ```

  `runSummary` is the run in counts; each stored answer has it too. The run's steps are `GET /v1/projects/:pid/ai/runs/:id`.

With `?format=json` the same turn answers one JSON object when it ends, instead of the stream:

```text
{ conversationId, title, created, answer, citations, proposals, waiting, steps,
  context, usage, model, tainted, messageId, runId, error }
```

`error` is `null`, or `{ code, message, hint? }` when the turn failed after it started. Checks before the turn starts (access, the AI gate, the rate limit) answer a plain error with its status.

Apply or discard a proposal with `{ conversationId }`:

```http
POST /p/:projectId/v1/ai/assistant/:dataset/proposals/:id/apply
POST /p/:projectId/v1/ai/assistant/:dataset/proposals/:id/discard
```

A schema change (`kind: "schema"`) takes `{ conversationId, force: true }` to apply a change that leaves documents invalid. Its answer has `types`, `schemaVersion`, `renamed` and `terms`.

Undo it:

```http
POST /p/:projectId/v1/ai/assistant/:dataset/proposals/:id/undo
```

With `{ conversationId }` it answers `409 schema_undo_loses_content` when content uses the change. Send `confirm: true` to go on.

Run or cancel a held call with `{ conversationId }`:

```http
POST /p/:projectId/v1/ai/assistant/:dataset/calls/:approvalId/run
POST /p/:projectId/v1/ai/assistant/:dataset/calls/:approvalId/cancel
```

The answer:

```text
{ ok, status: "ran" | "failed" | "cancelled", call, error?, secrets? }
```

- `call` is the updated card.
- `secrets` (`[{ path, value }]`) lists the secrets the call returned. They are in this answer only.

Read a stored conversation:

```http
GET /p/:projectId/v1/ai/assistant/conversations/:id
```

- A held call is the step's `held`: `status` (`pending`, `ran`, `failed`, `cancelled` or `expired`) with `result`, `error` and `decidedAt`.
- A `load_tools` step has `toolsets`: the loaded toolsets after it.
- `conversation.summary` is `{ text, throughSeq, at }` or `null`. The assistant message of the turn that made the summary has `context`, the same object as the `context` event.

All routes: [HTTP API: AI assistant](../reference/http-api/ai.md#ai-assistant).

In the source, the assistant engine is in `src/ai/assistant/` and the runtime loop in `src/ai/runtime/`.

## Turn it off

The assistant belongs to the `ai` [module](../self-hosting/modules.md#ai-ai-on-by-default), with the ✨ AI assist menus, AI settings and the AI tools.

- To hide only the assistant, turn its agent off:

  ```http
  PUT /v1/projects/:pid/ai/agents/assistant
  content-type: application/json

  { "enabled": false }
  ```

- To remove AI from a project, a project admin turns the module off in **Settings › Modules & plugins**. An instance admin does it for the server in **Server admin › Modules & plugins**. Over the API:

  ```http
  PATCH /v1/projects/:pid/modules
  content-type: application/json

  { "modules": { "ai": false } }
  ```

While the module is off, the assistant routes answer `404 module_disabled`, and the editor shows no assistant and no ✨ menus. Conversations are kept and come back when the module is on again. See [Server AI: Turn it off](ai/operations.md#turn-it-off).
