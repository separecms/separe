---
updated: 2026-12-22
---

# AI product enrichment

Write product stories, SEO titles and descriptions, alt text and translations for hundreds of products with AI, in your brand's voice, as drafts that people review before anything goes live. This page is a recipe: it joins features Separe already has into one flow.

1. [Set the rules](#1-set-the-rules): instructions for the voice, and a glossary for names.
2. [Save the story prompt](#2-save-the-story-prompt) as a saved AI action.
3. [Fill the alt text](#3-fill-the-alt-text) on the images.
4. [Build the automation](#4-build-the-automation) that drafts stories and SEO texts.
5. [Estimate the cost](#5-estimate-the-cost) with a dry run, then confirm the run.
6. [Review in All tasks](#6-review-in-all-tasks).
7. [Translate the approved products](#7-translate-the-approved-products).

The model is the `product` type of [Commerce content](commerce-content.md#product-content): a localized `title` and `story`, `images` with `alt`, and the SEO plugin's `seo` field. The same recipe works for any type: listings, recipes, courses.

**Before you start:**

- The project may use the server's models, with a model and a budget ([Server AI](ai/projects.md#budgets)). Alt text needs a model that reads images.
- The [automations](automations.md) module is on, for steps 4 and 5.
- The `translation` module is on, for the glossary and step 7 ([Optional modules](../self-hosting/modules.md)).

## 1. Set the rules

**Instructions** tell every AI surface how to write: the ✨ actions, saved actions, automation steps and translation ([Instructions](ai-instructions.md)). Add two in **Settings › AI › Instructions**:

- **Brand voice**, always on:

  ```json
  {
    "slug": "brand-voice",
    "title": "Brand voice",
    "activation": "always",
    "body": "Warm and plain. Short sentences. No superlatives (\"best\", \"revolutionary\"). British spelling."
  }
  ```

- **Product copy**, only for products:

  ```json
  {
    "slug": "product-copy",
    "title": "Product copy",
    "activation": "auto",
    "appliesTo": { "types": ["product"] },
    "body": "Lead with what the product does for the buyer. Name materials and care. Never invent specifications, prices or certifications."
  }
  ```

Agents propose them with `propose_instruction`; a person accepts them in the Studio ([Agent boundaries](../reference/permissions.md#agent-boundaries)). As code, they go in `ai.instructions` of the [settings file](settings-as-code.md).

**The glossary** keeps brand and product names the same in every language ([Glossary](localization.md#glossary)):

1. Open **Translations › Glossary**.
2. Add each product line and brand name with **Do not translate** on.
3. Add terms with a fixed translation, such as "waterproof" → "wasserdicht".

Agents add terms with `call_api`:

```http
POST /v1/projects/<project>/translation/glossary
```

The glossary goes into the prompt of the translate action and of translation jobs, and jobs check their results against it.

## 2. Save the story prompt

A [saved AI action](ai-instructions.md#saved-ai-actions) is a reusable prompt for one field. Save one for `story`:

1. Open a product, then the ✨ menu of **Story**.
2. Choose **Save an action…**, then **New action**.
3. Name it **Write the product story** and give it the prompt:

   ```text
   Write the product story for {{field:title}} from the facts in {{document}}.
   Follow {{instruction:brand-voice}} and {{instruction:product-copy}}.
   Two short paragraphs, 120 to 180 words, in {{locale}}.
   ```

4. Turn on **Visible to everyone**, and choose **Create**. The automation runs as its own credential, which sees shared actions only.
5. Run it on two or three products from the ✨ menu. Adjust the prompt until the drafts read right.

Note its id (`act_…`): the automation names it. Agents find it with `list_ai_actions`, and create one with `upsert_ai_action`.

## 3. Fill the alt text

Alt text belongs on the image asset, once for every use. Image fields with an empty `alt` inherit it ([Alt text](images-and-media/images.md#alt-text)).

- **Many images:** in **Media**, set the filter **Alt text** to **Missing alt text**, select the images and choose **AI › Fill in**. It writes every project language ([AI for images](images-and-media/library.md#for-a-selection)). Agents page through `list_assets` with `alt: "missing"` and use `run_agent_action`.
- **One image:** the ✨ **Generate alt text** of an image field writes one image's `alt`.
- **In the automation below:** an `ai.action` step with `action: "altText"` and the image field's `path` describes each product's image. Images that have alt text already are skipped without a model call ([Alt text for images](automations/flows.md#alt-text-for-images)).

## 4. Build the automation

The automation picks products, asks a person to confirm the run with a cost estimate, then drafts the story, the SEO texts and the image's alt text of each product, three at a time:

```json
{
  "id": "enrich-products",
  "title": "Enrich products with AI",
  "trigger": {
    "type": "manual",
    "on": ["selection", "automation"],
    "types": ["product"],
    "input": {
      "type": "object",
      "properties": {
        "costPerProductUsd": {
          "type": "number",
          "description": "What one product cost in the pilot run (Settings › AI › Usage)."
        }
      }
    }
  },
  "steps": [
    {
      "id": "pick",
      "type": "query",
      "with": {
        "query": "*[_type == \"product\" && select(count($ids) > 0 => _id in $ids, !defined(story))][0...100]._id",
        "params": { "ids": { "expr": "coalesce($trigger.documentIds, [])" } }
      }
    },
    {
      "id": "confirm",
      "type": "approval",
      "with": {
        "title": { "expr": "\"Enrich \" + string(count($steps.pick.result)) + \" products with AI?\"" },
        "description": { "expr": "\"Story, SEO title and description. Estimated cost: \" + string(round(count($steps.pick.result) * coalesce($trigger.input.costPerProductUsd, 0), 2)) + \" USD.\"" },
        "assignees": { "roles": ["admin"] },
        "timeout": "P2D"
      }
    },
    {
      "id": "approved",
      "type": "if",
      "with": { "condition": { "expr": "$steps.confirm.decision == \"approved\"" } },
      "then": ["each"]
    },
    {
      "id": "each",
      "type": "forEach",
      "with": { "items": { "expr": "$steps.pick.result" }, "concurrency": 3 },
      "body": ["story", "seo", "alt"]
    },
    {
      "id": "story",
      "type": "ai.saved_action",
      "with": { "actionId": "act_…", "documentId": { "expr": "$item" } }
    },
    {
      "id": "seo",
      "type": "ai.action",
      "with": { "action": "seo", "documentId": { "expr": "$item" } }
    },
    {
      "id": "alt",
      "type": "ai.action",
      "with": { "action": "altText", "documentId": { "expr": "$item" }, "path": "images[0]" }
    }
  ]
}
```

How it works:

- **`manual`** puts a button on a selection of products in Content, and on the automation's page. Agents start it with `run_automation`.
- **`pick`** takes the selected products, or, from the automation page, up to 100 published products without a story. Pick another slice by running it again.
- **`confirm`** is an [approval](automations/flows.md#approvals-waiting-for-a-person): a task in All tasks that names the number of products and the estimated cost. Nothing is spent until an admin approves.
- **`story`** runs the saved action, with the instructions it names and the project's own.
- **`seo`** writes `seo.metaTitle` and `seo.metaDescription` ([Actions](ai-agents.md#actions)).
- **`alt`** writes the first image's `alt` in the draft. An image field without an `alt` field gets the text on the asset instead, which needs `assets:write` (enable the automation as someone who may edit media).
- Every write goes to the product's **draft**, except alt text on an asset. Nothing is published.

To translate in the same pass, add a step to the loop's `body`:

```json
{
  "id": "translate",
  "type": "ai.action",
  "with": {
    "action": "translate",
    "documentId": { "expr": "$item" },
    "from": "en",
    "to": ["de", "cs"]
  }
}
```

The glossary is in its prompt, and the result is checked against it like a translation job's ([Translations and the glossary](automations/flows.md#translations-and-the-glossary)). By default a broken rule still writes the draft and shows in the step's `glossary.issues`. With `"glossaryCheck": "fail"`, the step writes nothing for that product and fails with `glossary_violation`. [Step 7](#7-translate-the-approved-products) shows the other way: translate after review, in a job.

Replace `act_…` with your saved action's id, then:

1. Validate it (`upsert_automation` with `dryRun: true`, or the builder's checks).
2. Dry-run it (`test_automation`, or **Test**). The AI steps are mocked, so this costs nothing. It shows which products `pick` finds, what the approval would say and what the AI steps would cost ([Dry runs](automations/runs-and-security.md#dry-runs)).
3. Save and enable it (`upsert_automation`, then `set_automation_enabled`).

## 5. Estimate the cost

A dry run estimates what the AI steps would cost, from the model's price and the size of each product ([Cost estimates](automations/runs-and-security.md#cost-estimates)):

1. **Dry-run the batch.** Select the products in Content and run **Test** with them, or call `test_automation` with the input. The approval is simulated, so the loop runs with every product.
2. **Read the estimate.** The **Test** panel shows the total above the steps. Agents read `aiEstimate` (`usd`, and `maxUsd` for the longest answers). Each step's output has its own `estimate`.
3. **Divide** `aiEstimate.usd` by the number of products.
4. **Start the real run** with that number as `costPerProductUsd`. The approval task shows the estimate for the whole batch, and an admin approves or rejects it.

The estimate needs the model's price in **Server admin › AI** (OpenRouter fills it in). It counts four characters per token, so check it once against a pilot: run five products, then compare with the usage in **Settings › AI › Usage** ([Costs](ai/models.md#costs)) or `get_ai_usage`.

Two limits protect you on top of that:

- **The project's AI budget.** A call over it fails with `402 ai_budget_exceeded`, and the run stops ([Budgets](ai/projects.md#budgets)).
- **The batch size.** `pick` takes at most 100 products, and `forEach` at most 1,000 items.

Translation jobs estimate before they run too: a dry run counts segments and characters, and the cost from the translation model's price ([Jobs](localization.md#jobs)).

## 6. Review in All tasks

The automation writes with its run-as credential, a token. Drafts written by a token are **agent drafts**, so each product waits in **All tasks › Agent drafts** ([Tasks](ai-agents.md#tasks)):

- Each task shows what the automation changed, field by field.
- **Approve** keeps the change in the draft. **Reject** undoes it. Neither publishes.
- **Publish…** makes one product live. For many, select them in the products list and use its bulk action **Publish**.
- Editing the draft in the editor first is fine. The task notes the person's edit.
- Publishing or discarding in the editor closes the task too.

Approving and rejecting need `content:write`, publishing `content:publish`. Agents list the drafts with `list_tasks` (`kind: ["draft_review"]`) and tell the user what waits.

## 7. Translate the approved products

Translate what people approved, not unreviewed drafts. A translation job does it in bulk, with the glossary in the prompt and its results checked against it ([Translation workflow](localization.md#translation-workflow)):

```bash
curl -X POST "$SEPARE/v1/projects/$PROJECT/translation/jobs" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{
    "type": "product",
    "targetLocales": ["de", "cs"],
    "scope": "missing",
    "dryRun": true
  }'
```

The answer:

```text
→ { "dryRun": true, "items": 120, "estimate": { "segments": …, "characters": … }, … }
```

1. Read the estimate, then send it again without `dryRun`.
2. Review the results in **Translations › Review**, or in All tasks. Glossary issues are listed on each item.
3. **Accept** publishes the translation.

Agents use `start_translation_job`. An agent can also be the translator, with the provider `agent` ([Agents as translators](localization.md#agents-as-translators)).

## Without automations

The same work, by hand:

- **Stories:** select products in Content, then **Actions › Run AI action…** with the saved action ([Bulk actions](studio/lists-and-views.md#bulk-actions)). It writes the drafts directly, one document at a time.
- **SEO texts:** the ✨ **SEO title & description** in the editor's document menu.
- **Agents:** `run_ai_action` with `dryRun: true` first, or `run_bulk_action` with `action: "runAction"` (at most 25 documents per run).

## See also

- [Instructions and saved AI actions](ai-instructions.md)
- [Agent policies, AI actions and Tasks](ai-agents.md)
- [Custom AI agents](custom-agents.md): an agent with its own budget per run, started by the `ai.agent` step
- [Commerce content](commerce-content.md)
