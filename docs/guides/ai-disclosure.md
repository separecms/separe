---
updated: 2026-12-22
---

# AI disclosure and human review

Separe records which documents an AI agent wrote or changed, and whether a person reviewed them. A website shows a disclosure line from that record, and a type can refuse to publish AI-written content until a person reviewed it.

In the Studio: [Check what an AI agent wrote](../manual/check-ai-work.md).

**On this page**

- [What the law asks](#what-the-law-asks)
- [The AI stamp](#the-ai-stamp)
- [What counts as an AI write](#what-counts-as-an-ai-write)
- [What counts as a review](#what-counts-as-a-review)
- [Require a person's review](#require-a-persons-review)
- [Review in the Studio](#review-in-the-studio)
- [Show the disclosure on the website](#show-the-disclosure-on-the-website)
- [Structured data](#structured-data)
- [Agents and the API](#agents-and-the-api)
- [What Separe does not do](#what-separe-does-not-do)

## What the law asks

Article 50(4) of the EU AI Act has applied since 2 August 2026. It covers deployers of AI systems that generate or manipulate text published to inform the public on matters of public interest:

- The text must say that it was generated or manipulated by AI.
- The duty does not apply when the text went through human review or editorial control, and a person or organization holds editorial responsibility for its publication.
- Article 50(5): the information must be clear and distinguishable, and given at the latest at the first exposure.

The Commission's Code of Practice on the transparency of AI-generated content (June 2026) adds guidance for deployers.

> This page is not legal advice. Whether your texts are "on matters of public interest", and what your label must say, depends on your site and the law that applies to it. Ask your legal adviser.

## The AI stamp

Every version of a document an AI agent wrote or changed carries a system field `_ai`. The server sets it on every write; a value in the input is ignored.

```json
{
  "_id": "how-we-label-ai-writing",
  "_type": "post",
  "title": "How we label AI-assisted writing",
  "_ai": {
    "generated": "generated",
    "writtenAt": "2026-11-23T09:12:40.118Z",
    "reviewedAt": "2026-11-23T10:02:11.540Z",
    "review": "mark"
  }
}
```

The fields:

- **`generated`:** `generated` when an AI agent created the document (its first version, a translation or a copy an agent made), `assisted` when an AI agent changed a document a person created.
- **`writtenAt`:** the last AI write.
- **`reviewedAt`:** the first review by a person after that write. Absent while nobody reviewed it.
- **`review`:** how the person reviewed it: `edit`, `publish`, `mark` or `approval`.
- **`untrusted`:** `true` while the last AI write came from an AI run that had read untrusted input (a form submission, an outsider's comment, a fetched page, [a private document members did not provably write](custom-agents.md#what-counts-as-written-by-your-members)), and no person reviewed it since. A later AI write keeps it; a review removes it. Such content is never published unreviewed, on any type ([Untrusted content](custom-agents.md#untrusted-content)).
- **`internal`:** `true` while the last AI write came from a run that had read private content your members wrote, and no person reviewed it since. It can be published. An AI run that reads it asks a person before it sends data out.

A document no AI agent touched has no `_ai`. The stamp holds no names: it is part of the published document, and anonymous readers of a public dataset see it.

Query it like any field. Published posts with unreviewed AI content:

```groq
*[_type == "post" && defined(_ai) && !defined(_ai.reviewedAt)]{ _id, title, _ai }
```

Who wrote and who reviewed is in the document's history, and in `ai` of this route for signed-in readers ([Agents and the API](#agents-and-the-api)):

```http
GET /p/:projectId/v1/data/info/:dataset/:id
```

## What counts as an AI write

A write is an AI write when one of these makes it:

- the AI assistant (also when its tools call the HTTP API for you), an AI action, a saved AI action, an AI translation or a transcript;
- an automation's AI step, and every later step of the same run: once a run asked a model, what it writes may be the model's text;
- a custom AI agent's run;
- an agent over MCP: a project token used on `/mcp`, a personal agent token or an OAuth grant.

AI content stays AI content when it is copied. A duplicate, a translation, a page made from a template, a restored revision, a release version or a document back from the Trash keeps the stamp of the content it copies. The same holds the other way: an agent that restores a revision a person wrote brings back the person's content, without a stamp.

A project API token on the HTTP API counts as a script, not as AI. OAuth grants and personal agent tokens count as AI on every route, so give an agent one of those, not a plain project token. Agent tokens with an approval policy cannot write over the HTTP API at all.

## What counts as a review

A person reviewed the AI content when, after the last AI write, a person signed in to the Studio did one of these:

- **edited** the document: in the Studio's editor, or with an edit sent with their session to the `data/actions` or `data/mutate` route;
- **published** it;
- **marked it reviewed** (**AI** badge › **Mark as reviewed**, or the action `separe.action.document.review`);
- **approved the AI's change** in **All tasks**: a held tool call, an AI agent's proposal, a suggestion they previewed and applied, a draft review, or an automation's approval step about the document.

These are not reviews:

- anything agents, API tokens, automations or the scheduler do, even when they act for a person, and anything done in **See as**;
- a person's duplicate, translation, page from a template, restored revision, patch by query or bulk field change: the AI content goes along unreviewed;
- what Separe's features write while a person works: moving a page in a tree (its siblings are renumbered), merging taxonomy terms, moving a date in the calendar, reverting an AI run, importing.

This review is about the disclosure. Whether agents may treat a private document as your members' own text is stricter ([A review makes it your members' text](custom-agents.md#a-review-makes-it-your-members-text)).

An approval covers the change the person saw, as it was when it was asked for:

- An approved AI change is reviewed only when the document held no unreviewed AI content before it. Approving a small change to an AI draft does not review the rest of the draft.
- An approved publish covers the content as it was when the call was held. When an AI agent changed the document after that, the publish is refused with `409 approval_stale`: nothing goes live, and the agent asks again.
- An automation's approval step reviews the document of its run (in the run's dataset) as it was when the step asked. An AI change after that is not covered, and the run's publish is refused.
- Text an AI action generates inside an approved call is not covered.

The person needs `content:write` to edit or mark a draft reviewed, and `content:publish` to mark the published version.

## Require a person's review

Add `ai: { requireHumanReview: true }` to a document type:

```ts
import { defineType } from 'separe/schema'

export const post = defineType({
  name: 'post',
  type: 'document',
  ai: { requireHumanReview: true },
  fields: [/* … */],
})
```

A published version of the type may then hold AI content only after a person reviewed it. Every publish path checks it: the publish action, a mutation of the published id, releases, scheduled publishing, automations, bulk actions, MCP tools and AI agents' runs. They answer `409 human_review_required`:

```json
{
  "error": {
    "code": "human_review_required",
    "message": "post-1 holds AI-written content that no person reviewed; post documents are published only after a person's review",
    "details": {
      "id": "post-1",
      "type": "post",
      "ai": { "generated": "generated", "writtenAt": "…" },
      "rule": "ai.requireHumanReview"
    },
    "hint": "A person reviews it in the Studio: edits the draft, marks it reviewed (Review), or publishes it. …"
  }
}
```

- A dry run answers the same.
- A person's own publish is their review, so it always passes.
- A scheduled publish or a scheduled release of unreviewed AI content fails. A failed single-document schedule waits in **All tasks** for the person who scheduled it. A release keeps the error. Review the draft before the scheduled time.
- Turning the rule on later leaves what is already published alone. A write that keeps the same unreviewed content in place passes, for example a field an automation sets. The next AI change needs a review before it goes live.

## Review in the Studio

The editor shows an **AI** badge next to the title of every document with a stamp:

- **AI · not reviewed** (amber): no person reviewed the last AI change.
- **AI** (grey): a person reviewed it.

Open it to see:

- whether an agent created or changed the document, and when;
- the last AI writes, with the agent and the model;
- who reviewed it and how;
- whether the type needs a person's review before publishing.

**Mark as reviewed** records your review without changing the content. The history lists it as a `review` revision.

Agents' drafts also wait in **All tasks** as draft reviews. Approving one is a person's review: the change stays in the draft, marked reviewed, and **Publish** is a separate step ([Tasks](ai-agents.md#tasks)).

## Show the disclosure on the website

`separe/ai-disclosure` turns the stamp into a label and a sentence. Ask for `_ai` in the query:

```ts
import { aiDisclosure } from 'separe/ai-disclosure'

const post = await client.fetch('*[_type == "post" && slug.current == $slug][0]{ title, body, _ai }', { slug })
const ai = aiDisclosure(post._ai)
```

`ai` is `null` when no AI wrote the post. Otherwise:

```json
{
  "generated": "assisted",
  "reviewed": true,
  "reviewedAt": "2026-11-21T10:00:00.000Z",
  "writtenAt": "2026-11-20T10:00:00.000Z",
  "label": "AI-assisted",
  "text": "This text was written with the help of AI. A person reviewed it on November 21, 2026.",
  "digitalSourceType": "https://schema.org/CompositeWithTrainedAlgorithmicMediaDigitalSource"
}
```

Render it where readers see it first, under the title:

```tsx
{ai && <p className="ai-note">{ai.text}</p>}
```

The options:

- **`when`:** `always` (default) discloses every AI-written or AI-changed text. `unreviewed` returns `null` for reviewed text, the minimum Article 50(4) asks for.
- **`locale`** and **`timeZone`:** for the review date.
- **`text`:** your own wording, for example in another language. The keys are `generated` and `assisted` (the labels), `generatedText`, `assistedText`, `reviewedText` (with `{date}`) and `unreviewedText`:

  ```ts
  aiDisclosure(post._ai, { locale: 'de', text: { reviewedText: 'Geprüft am {date}.' } })
  ```

Other helpers: `aiStamp(_ai)` (the stamp or `null`), `isAiReviewed(_ai)`, `aiDigitalSourceType(_ai)` and `aiJsonLd(_ai)`.

The Next.js example shows the line on every post with a stamp (`components/views/PostView.tsx`). In the demo, *How we label AI-assisted writing* is a post the Demo agent wrote and Mira reviewed ([The demo project](../getting-started/demo/what-the-demo-shows.md#agents-and-ai)).

## Structured data

The SEO plugin adds schema.org's `digitalSourceType` to the page's creative work (`WebPage`, `Article`, `BlogPosting`, `FAQPage`, `HowTo` and the like) when the document has a stamp:

- `generated`: `https://schema.org/TrainedAlgorithmicMediaDigitalSource`
- `assisted`: `https://schema.org/CompositeWithTrainedAlgorithmicMediaDigitalSource`

These are the IPTC digital source types that schema.org adopted for creative works. The plugin adds them whether a person reviewed the text or not: they say where the text came from. The visible label is the website's.

Without the SEO plugin, merge `aiJsonLd(post._ai)` into your own JSON-LD.

## Agents and the API

- **`get_document`** (MCP) and the `data/info` route answer `ai`: both versions' stamps, the last AI writes (`writers`: agent, `via`, model, time, who approved it), `reviewedBy` (the person, from history) and `requireHumanReview`.
- **Publishing** AI content of a type with the rule answers `409 human_review_required` until a person reviewed it. The agent tells the user; the draft waits in **All tasks**.
- **Marking reviewed** is for people only: an agent or a token gets `403 human_required`.
- **An approved publish** of content an AI agent changed after the call was held answers `409 approval_stale`: ask for approval again.
- **History** records who approved an AI change: the revision's `agent.approvedBy`.

## What Separe does not do

- It does not decide whether your text is "on matters of public interest" or which label your site needs.
- It knows about AI writes only through the paths above. Text written with an AI tool outside Separe and pasted by a person is a person's write.
- It never trusts a review an archive brings. An import keeps the stamps of its documents, without their review. An AI agent's import is AI content throughout.
- An import of published documents with unreviewed AI content, of a type with the rule, is refused (`409 human_review_required`) and nothing is imported. Import them as drafts and review them.
- A promotion from another dataset of the same server keeps the stamps and meets the rule too. A snapshot restore puts back what the server had.
- It does not check how carefully a person reviewed: an edit, a publish or **Mark as reviewed** counts.
- It does not label images. Images from the AI Assets plugin carry `source.name: "ai"`; say so in their caption or credit ([Compliance](compliance.md#ai-transparency-eu-ai-act)).
- History is kept for the retention period ([Revision retention](drafts-and-publishing.md#history-and-restore)); the stamp on the document stays.

## See also

- [Compliance](compliance.md): GDPR, accessibility and AI transparency
- [Agent policies, AI actions and Tasks](ai-agents.md)
- [Drafts and publishing](drafts-and-publishing.md)
- [Mutations and actions](../reference/mutations-and-actions.md#review-ai-written-content)
