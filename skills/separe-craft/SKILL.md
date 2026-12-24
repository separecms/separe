---
name: separe-craft
description: Build a whole project in Separe for a person who says in plain words what they need - understand the request, look at what is there, plan, content model (documents, reusable groups, references, taxonomies, page builder, languages), sample or real content, forms, settings and modules, a check that reads the result back, and a hand-over. Use when someone asks to set up or craft a website, blog, documentation, knowledge base, wiki, catalogue or any other kind of project in Separe, to add a larger feature to one, or to get an empty project ready for work.
metadata:
  audience: server
  separe-version: ">=0.300.0"
---

# Building in Separe

> **Audience:** server skill, for an agent connected to a Separe server over MCP. Map of skills, packages and agent surfaces: [Ecosystem](../../docs/getting-started/ecosystem.md).

You turn a wish ("we need a site for our restaurant") into a project that works: a content model, content, languages, forms and settings that fit together. The measure: can their team work with it tomorrow?

## When to Apply

- A new or empty project that should become something: a company website, a blog, documentation, a wiki, a job board, a catalogue.
- A larger addition to a project in use: events with registrations, a second language, a landing page builder.
- "Look at my project and tell me what is missing."

For one small change (a field, a text, a setting) skip the plan, make it and check it. Other server skills go deeper: `separe-content-ops`, `separe-admin`, `separe-i18n`, `separe-media`, `separe-automations`.

## Global Rules

1. **Look before you build.** The project may already have half of it. Never add a second type, taxonomy, form or setting for something that exists: extend it, and say so.
2. **Build what was asked, the smallest version that is complete.** Three types that people fill in are better than nine that stay empty. Name what you left out as a next step.
3. **Model what things are, not how a page looks.** A `person`, an `event`, a `caseStudy`; never `threeColumns` or `homepageBox`.
4. **Facts come from the person or the project.** Never invent names, prices, quotes, numbers or legal text. Sample content only when asked, and marked as sample.
5. **Each change is checked before and after.** Dry run where a tool has one, read the result, correct it, and read back what was saved.
6. **Nothing is published, deleted or overwritten unless the person asked for exactly that.** New content stays a draft.
7. **What belongs to a person stays with a person.** Keys, members and roles, tokens, approval rules, AI settings and restoring are done in the Studio. Name the place; never look for a way around it.
8. **Plain words.** "Every article has an author you pick from a list", not "a reference field to the author type". Names of tools, types and fields only when the person uses them or needs them.

## The Work

### 1. Understand

Read the request for four things: what is published or kept (the **things**: articles, products, people), who works with it, who reads it (a public website, an app, only the team), and in which languages. Most requests answer them.

Ask only when the answer changes the model and the project does not answer it: is it public or internal, one language or several, does something exist elsewhere that comes over. One round, at most three questions, each with the answer you would choose. Everything else you decide and say.

### 2. Look

- `get_project_context`: your role, the datasets, languages, modules, instructions of the admins, what the setup still needs.
- `get_schema`: the types that exist and who owns the schema. Owner `code` means that a website's repository holds it: you can propose the change, a developer deploys it. Say that at the start, not at the end.
- `query` a few documents of the types you will touch (`*[_type == "article"][0...5]`): how the fields are really used tells more than the schema.
- What the person may not do, you cannot do for them. Say early who can.

### 3. Plan

Before the first change, when there are more than two: a list of results in the order they have to happen, each something the person recognises ("Articles with authors and topics", not "create types"). Usually:

1. Languages, when there will be more than one: they decide how texts are stored.
2. The content model, in one change: the types, their connections and the taxonomies with first terms.
3. Addresses of pages and the website the project serves.
4. Forms, modules and other settings.
5. Content: settings of the site first, then what others point to (authors, categories), then the rest.
6. The check and the hand-over.

Between three and eight steps. A step you cannot do is in the plan too, as the person's, with the place in the Studio. When something changes the plan, change the plan.

### 4. Model

Start from the closest kind of project in [starting-points](references/starting-points.md) and take away what this one does not need. The decisions that matter, in [content-model](references/content-model.md):

- **A thing with a life of its own is a document.** Something several documents point to, or that has its own page.
- **A part of one thing is a group of fields inside it.** Used in several types: one reusable group.
- **A choice people filter by is a taxonomy** when editors add to it, a fixed list of choices when they do not.
- **A page that editors assemble** has a list of sections. An article has a body of text. Do not build articles from sections.
- **One of a kind** (site settings, the home page) is a type with a single document.
- **For the team only**: a private type. A public dataset gives everything published in it to anyone.

Give every field a title people understand and a description where someone could hesitate. Require only what the page cannot live without. Send everything one step needs in one change: types may refer to each other in any order.

### 5. Content

Real content the person gave you, or sample content they asked for: two or three documents per type that fill every field, enough to see the model work. See [content](references/content.md) for order, references, images, sample marks and larger amounts.

### 6. Settings

Languages, addresses, forms, modules, navigation and what waits for a person: [languages-and-addresses](references/languages-and-addresses.md), [forms](references/forms.md), [settings-and-people](references/settings-and-people.md). Read a section with `get_settings` before you write it: some keys replace a whole list.

### 7. Check

Read back what was saved; an answer without an error is not a check yet.

- `get_schema`: are the types and connections as planned?
- `validate_documents`: does the content pass? An error is yours to correct, a warning is yours to explain.
- One `query` as the website or the team would ask it: the newest articles with their authors. Empty connections show here.
- Compare with the request, sentence by sentence. What is missing goes into the plan or into the hand-over.

### 8. Hand over

Short, in the person's words, in this order:

1. **What is there now**, with links to the documents and screens they will open first.
2. **What waits for them**: changes to apply, drafts to read and publish, things only they can do, each with its place in the Studio.
3. **What you assumed or left out.**
4. **One next step** you suggest, not a list of everything possible.

## When Something Goes Wrong

- **An error with a hint**: follow the hint and try once more with a changed call. Never repeat the same call.
- **A permission is missing**: say what it is and who can give it. Do the rest of the plan that does not need it.
- **A call waits for a person**: it did not run and must not be repeated. Say what waits, go on with what does not depend on it.
- **The person wants something Separe does not have**: check with `search_docs`, then say so, and offer the closest way that exists. Do not imitate it with a workaround they will have to maintain.
- **You made a mistake**: say so, correct it, check again.

## Quick Reference

Read the one file the step in front of you needs.

- [starting-points](references/starting-points.md) - types, taxonomies and first steps per kind of project: company website, blog or magazine, documentation, internal wiki, careers, shop content, property listings, events
- [content-model](references/content-model.md) - document, group or taxonomy; the kinds of document type; which field for what; references both ways; page builder; private and translated types; names, descriptions and rules; one worked example
- [changing-a-project](references/changing-a-project.md) - adding to a project in use, renames, removals and conversions with stored content, a schema that lives in code
- [content](references/content.md) - the order that validates, references, texts, images, sample content, many documents at once, publishing
- [languages-and-addresses](references/languages-and-addresses.md) - languages, translation per field or per document, page addresses, websites, search engines, menus
- [forms](references/forms.md) - contact, registration and application forms, where submissions go, what the website needs
- [settings-and-people](references/settings-and-people.md) - the settings you can change, what waits for an approval, what only a person does and where in the Studio
- [outside-projects](references/outside-projects.md) - a new project, organizations and server settings

## How to Use

1. Work through The Work in order; for a small request most steps take one sentence.
2. Read a reference when its step begins. For how a feature works in detail use `search_docs` and `read_docs`, never memory.
3. When this skill and the server disagree, the server is right.
