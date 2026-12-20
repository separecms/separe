---
updated: 2026-12-20
---

# Content review dates

Keep pages correct over time: give each page an owner and a review date, list what is overdue, and remind the owner when the date comes. Company sites, public bodies and help centres need this for policy pages, prices, legal texts and product facts.

There is no built-in review option on types. The fields, a view and an automation below do the job. The demo's **Editorial handbook** works this way: its pages have an owner, **Last reviewed** and **Review due**, and the **Needs review** view lists them ([The demo project](../getting-started/demo/what-the-demo-shows.md)).

**On this page**

- [Add the fields](#add-the-fields)
- [List what is due](#list-what-is-due)
- [Query overdue pages](#query-overdue-pages)
- [Remind the owner](#remind-the-owner)
- [Take expired content offline](#take-expired-content-offline)

## Add the fields

Write the fields once and add them to every type that needs review:

```ts
// schema/review-fields.ts
import { defineField } from 'separe/schema'

export const reviewFields = [
  defineField({
    name: 'owner',
    type: 'user',
    group: 'review',
    description: 'Who keeps this page correct.',
  }),
  defineField({ name: 'lastReviewed', type: 'date', group: 'review' }),
  defineField({
    name: 'reviewBy',
    type: 'date',
    group: 'review',
    description: 'Review the page by this day.',
    validation: { required: { field: 'owner', op: 'notEmpty' }, level: 'warning' },
  }),
  defineField({
    name: 'reviewOverdue',
    type: 'formula',
    title: 'Review overdue',
    options: { expression: 'defined(reviewBy) && reviewBy < now()', returns: 'boolean' },
  }),
]
```

```ts
// schema/page.ts
import { defineType, defineField } from 'separe/schema'
import { reviewFields } from './review-fields.ts'

export const page = defineType({
  name: 'page',
  type: 'document',
  groups: [
    { name: 'content', title: 'Content', default: true },
    { name: 'review', title: 'Review' },
  ],
  fields: [
    defineField({ name: 'title', type: 'string', group: 'content', validation: { required: true } }),
    // … the page's own fields
    ...reviewFields,
  ],
})
```

What each field does:

- **`owner`** is a Studio member. It stores the user id ([user](../reference/schema/media-and-rich-text.md#user)).
- **`reviewBy`** warns when a page has an owner but no date. A warning never blocks publishing.
- **`reviewOverdue`** is a [formula](../reference/schema/field-types.md#formula): computed when read, never stored. Views filter and sort by it.
- **The Review tab** keeps the fields out of the writing flow. Each type that uses `reviewFields` declares the `review` group.

Adding optional fields is a safe schema change. Existing documents stay valid:

```bash
npx separe schema diff
npx separe schema deploy
```

## List what is due

Save views of the type in the Studio ([Database views](notion-style-pages/database-views.md#database-views)):

1. Open the type in **Content**, then the view menu.
2. Add a table view named **Review due**.
3. Filter **Review by** *is before* **Today**. Sort by **Review by**, oldest first.
4. Show the columns **Owner**, **Last reviewed** and **Review by**.
5. Save it as a shared view.

Each owner adds a personal view, **My reviews**, with **Owner** *is* **Me**.

Agents save the same views with `upsert_view`, with `dryRun: true` first. The shared view:

```json
{
  "kind": "documents",
  "id": "review-due",
  "type": "page",
  "name": "Review due",
  "layout": "table",
  "columns": ["owner", "lastReviewed", "reviewBy"],
  "filter": [{ "field": "reviewBy", "op": "<", "value": "@today" }],
  "sort": [{ "field": "reviewBy", "dir": "asc" }]
}
```

A personal view of the reviews due in the next 30 days:

```json
{
  "kind": "documents",
  "id": "my-reviews",
  "type": "page",
  "name": "My reviews",
  "layout": "table",
  "personal": true,
  "columns": ["lastReviewed", "reviewBy"],
  "filter": [
    { "field": "owner", "op": "==", "value": "@me" },
    { "field": "reviewBy", "op": "within", "value": "next_30_days" }
  ],
  "sort": [{ "field": "reviewBy", "dir": "asc" }]
}
```

- `"@today"` is today in the project's time zone. `"@me"` is whoever opens the view ([Me, today and OR groups](notion-style-pages/database-views.md#me-today-and-or-groups)).
- `within` takes periods such as `this_week`, `next_7_days` or `next_30_days`.
- Agents read the rows with `query_view`.
- On the dashboard, the **Tasks for you** widget lists the review tasks below, and a **Quick link** can open the type's screen ([Dashboards](dashboards.md#quick-links)).

## Query overdue pages

For a report, a script or an agent, query the dates directly:

```groq
*[_type in ["page", "post"] && reviewBy < now()] | order(reviewBy asc){
  _id, _type, title, reviewBy, lastReviewed, "owner": owner.id
}
```

Due in the next 30 days. GROQ-lite has no date arithmetic, so pass both dates as parameters:

```groq
*[_type in ["page", "post"] && reviewBy >= $today && reviewBy <= $soon]
  | order(reviewBy asc){ title, reviewBy }
```

The parameters:

```json
{ "today": "2026-11-24", "soon": "2026-12-24" }
```

Dates compare as strings (`YYYY-MM-DD`), so `reviewBy < now()` holds from the review day on ([GROQ-lite: functions](../reference/groq-lite.md#functions)).

## Remind the owner

An [automation](automations.md) (an optional module) gives the owner a task in **All tasks** on the review day. The owner reviews the page, then approves the task with the next review date:

```json
{
  "id": "page-review",
  "title": "Ask the owner to review a page",
  "trigger": { "type": "date.relative", "types": ["page"], "field": "reviewBy", "offset": "P0D",
    "condition": "defined(owner)", "timezone": "Europe/Bratislava" },
  "steps": [
    { "id": "ask", "type": "approval", "with": {
      "title": { "expr": "\"Review “\" + $trigger.document.title + \"”\"" },
      "description": "The review date of this page has come. Read the page, fix what is out of date, then approve with the next review date.",
      "assignees": { "expr": "{ \"users\": [$trigger.document.owner.id] }" },
      "form": { "type": "object", "required": ["nextReview"], "properties": {
        "nextReview": { "type": "string", "format": "date", "description": "Next review date (YYYY-MM-DD)" } } },
      "timeout": "P14D", "onTimeout": "reject" } },
    { "id": "reviewed", "type": "if", "with": { "condition": { "expr": "$steps.ask.decision == \"approved\"" } }, "then": ["dates"] },
    { "id": "dates", "type": "content.patch", "with": {
      "id": { "expr": "$trigger.documentId" },
      "set": { "expr": "{ \"lastReviewed\": string::split($steps.ask.at, \"T\")[0], \"reviewBy\": $steps.ask.input.nextReview }" },
      "publish": true } }
  ]
}
```

How it works:

- **`date.relative`** fires on the review day. A new `reviewBy` schedules the next run.
- **The task** goes to the owner. They get one email with a link to All tasks, and the task shows on the page's editor ([Tasks and approvals](automations/studio.md#tasks-and-approvals)).
- **Approving** asks for the next review date. The automation writes both dates and publishes.
- **`publish: true` publishes the whole draft.** Finish or discard other edits of the page before approving. To keep the dates in a draft instead, set `publish` to `false`.
- **No answer in 14 days** closes the task with the decision `timed_out`. The `if` step then skips the write and the run ends. The page stays in the **Review due** view.

**A reminder before the day.** Copy the automation with `"offset": "-P14D"` and an `email.send` step instead of the approval. `email.send` needs addresses, and a `user` field holds an id, so send to a team address.

**Check it before you enable it.** Validate it with `upsert_automation` and `dryRun: true`, then dry-run it on a page with `test_automation`. A dry run creates no task and answers `approved`, or what `sample.approval` says ([Dry runs](automations/runs-and-security.md#dry-runs)).

## Take expired content offline

Content that must not outlive a date, such as a campaign or a price list:

- **One document:** schedule its unpublish ([Releases and scheduling](releases.md)).
- **Every document with a date field:** an automation with `date.relative` on the field and a `content.unpublish` step, as [Real estate](real-estate.md#listing-expiry) does for listings.

## See also

- [Notion-style pages](notion-style-pages.md): views, formulas and templates (a template can set `reviewBy` to `"@today+180d"`)
- [Automations](automations.md)
- [Compliance](compliance.md)
