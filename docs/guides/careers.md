---
updated: 2026-12-08
---

# Careers and job postings

Publish open positions on your website, with `JobPosting` structured data for Google's job search, an application form, and postings that go offline when they close. Write postings in the Studio, or import them from your applicant tracking system (ATS).

- [Model a job posting](#model-a-job-posting)
- [The application form](#the-application-form)
- [Structured data (JobPosting)](#structured-data-jobposting)
- [Take closed postings offline](#take-closed-postings-offline)
- [Import from an ATS](#import-from-an-ats)
- [For agents](#for-agents)

The demo project has a Careers page with an application form (*About › Careers › Open positions*, the `jobApplication` form). This page adds postings as their own type.

## Model a job posting

```ts
// schema/job-posting.ts
import { defineType, defineField } from 'separe/schema'

export const jobPosting = defineType({
  name: 'jobPosting',
  type: 'document',
  title: 'Job posting',
  icon: 'briefcase',
  validation: [
    {
      expr: 'defined(@.description) || defined(@.atsContent)',
      message: 'Write a description',
    },
    {
      expr: '!defined(@.salaryMin) || !defined(@.salaryMax) || @.salaryMax >= @.salaryMin',
      message: 'The salary range ends below its start',
    },
  ],
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({
      name: 'slug',
      type: 'slug',
      options: { source: 'title' },
      validation: { required: true },
    }),
    defineField({ name: 'description', type: 'array', of: [{ type: 'block' }] }),
    defineField({
      name: 'employmentType',
      type: 'array',
      of: [{ type: 'string' }],
      options: { list: ['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'TEMPORARY', 'INTERN'] },
    }),
    defineField({ name: 'datePosted', type: 'date', validation: { required: true } }),
    defineField({
      name: 'validThrough',
      type: 'date',
      description: 'The last day to apply. The posting goes offline the day after.',
    }),
    defineField({ name: 'remote', type: 'boolean', title: 'Remote' }),
    defineField({
      name: 'locality',
      type: 'string',
      title: 'City',
      hidden: { field: 'remote', op: '==', value: true },
      validation: { required: true },
    }),
    defineField({ name: 'country', type: 'country' }),
    defineField({ name: 'salaryMin', type: 'number' }),
    defineField({ name: 'salaryMax', type: 'number' }),
    defineField({
      name: 'salaryCurrency',
      type: 'string',
      options: { list: ['EUR', 'CZK', 'PLN', 'GBP', 'USD'] },
    }),
    defineField({
      name: 'salaryUnit',
      type: 'string',
      options: { list: ['HOUR', 'MONTH', 'YEAR'] },
    }),
    defineField({
      name: 'applyUrl',
      type: 'url',
      description: 'Empty: the application form on the page.',
    }),
    // Written by the ATS import, read-only in the Studio:
    defineField({
      name: 'externalId',
      type: 'string',
      title: 'ATS id',
      readOnly: true,
      validation: { unique: true },
    }),
    defineField({
      name: 'atsUpdatedAt',
      type: 'datetime',
      title: 'Changed in the ATS',
      readOnly: true,
    }),
    defineField({
      name: 'atsContent',
      type: 'text',
      title: 'Description from the ATS',
      readOnly: true,
      description: 'HTML, written by the import.',
    }),
  ],
})
```

What the fields are for:

- **`employmentType`** and **`salaryUnit`** use schema.org's values, so the JSON-LD needs no mapping.
- **`locality`** is required unless the job is remote. A field hidden by its condition is not validated.
- **`externalId`** is unique, so the import updates a posting instead of adding a second one.
- **The description** is Portable Text for postings written here, or the ATS's HTML in `atsContent`. One of them must be filled.

Give the type a permalink, such as `/careers/{slug}`, in **Settings › Languages & URLs** ([Permalinks](urls-and-routing.md#3-permalinks)). Deploy as usual:

```bash
npx separe schema diff
npx separe schema deploy
```

## The application form

Applications are personal data. Take them with a [form](forms.md): stored privately, with consent and a retention period.

```ts
// lib/forms.ts
import { defineForm } from 'separe/forms'

export const jobApplication = defineForm({
  name: 'jobApplication',
  title: 'Job applications',
  icon: 'briefcase',
  fields: [
    { name: 'posting', type: 'string', title: 'Position', required: true, max: 200 },
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'portfolio', type: 'url', title: 'Portfolio or LinkedIn' },
    { name: 'coverLetter', type: 'text', title: 'Cover letter', required: true, max: 5000 },
    { name: 'cv', type: 'file', title: 'CV', description: 'A PDF, up to 5 MB.' },
    {
      name: 'consent',
      type: 'boolean',
      title: 'I agree that my application is kept for six months and then deleted.',
      consent: true,
    },
  ],
})
```

- The posting page sends the posting's id in a hidden `posting` input.
- Set `"retentionDays": 180` in the [form settings](forms.md#form-settings), to match the consent text. Older applications are erased daily.
- Set `"notifyIncludeData": false`, so notification emails carry a link to the Submissions screen and not the application.
- When the ATS takes applications itself, fill `applyUrl` and link to it instead. The import below fills it.

## Structured data (JobPosting)

Google shows jobs in its job search from `JobPosting` JSON-LD. The SEO plugin's `JobPosting` preset builds it from the posting's fields ([Structured data](seo/structured-data.md#structured-data-json-ld)).

1. Give the type the `seo` field, with the preset as its initial value:

   ```ts
   // schema/job-posting.ts, in fields
   defineField({
     name: 'seo',
     type: 'seo',
     initialValue: {
       jsonLd: [{ _key: 'jobPosting', _type: 'seoJsonLd', preset: 'JobPosting' }],
     },
   }),
   ```

   - New postings start with the item: from the Studio, the API, a CSV import and the ATS import below.
   - Postings that exist need it once. Add it in the posting's **SEO › Structured data**, or let an agent set it with `edit_document`.

2. Render the page's JSON-LD inside `<main>`:

   ```tsx
   // app/careers/[slug]/page.tsx
   import { seo } from '@/lib/seo'

   export default async function JobPage({ params }) {
     const { slug } = await params
     const meta = await seo.meta({ path: `/careers/${slug}` })
     return (
       <main>
         <script
           type="application/ld+json"
           dangerouslySetInnerHTML={{ __html: seo.jsonLd(meta) }}
         />
         {/* the posting */}
       </main>
     )
   }
   ```

What the preset reads from the posting:

- **`title`**: the title.
- **`description`**: the Portable Text `description` as plain text, else `atsContent`.
- **`datePosted`**, **`validThrough`** and **`employmentType`**: the fields with these names.
- **`hiringOrganization`**: the site identity from the site settings (name, logo, `@id`).
- **`jobLocation`**: `locality` and `country`.
- **Remote jobs**: with `remote` on, `jobLocationType` is `TELECOMMUTE` and `country` is where applicants must live.
- **`baseSalary`**: `salaryMin`, `salaryMax`, `salaryCurrency` and `salaryUnit`.
- **`identifier`**: `externalId`.

A field set on the item wins over the posting's. Set `organization` for a job at another company, and `directApply` when people apply on the page.

The SEO audit checks every posting:

- **Missing required properties** are a problem: `datePosted`, a hiring organization, a location (or a country for a remote job).
- **Missing recommended properties** are an improvement: `validThrough`, `employmentType`, a salary, an identifier.
- **An expired posting** is a problem. The automation below takes it offline.
- `seo_audit` and the SEO tab show the checks. `seo_audit` without `id` groups the postings under `structured_data`.

What to know:

- `seo.jsonLd()` escapes `<`, `>` and `&`, so a description cannot close the script tag ([Set up the helpers](seo/nextjs.md#set-up-the-helpers)).
- The preset passes `atsContent` as it is. Google accepts HTML in a job description. Some job boards send it HTML-escaped (`&lt;p&gt;`): unescape it, and sanitize it before you render it on the page.
- Without the SEO plugin, build the same object on the website. Escape it the way `seo.jsonLd()` does.
- Check a posting with Google's Rich Results Test after the first deploy.

## Take closed postings offline

Google asks for expired postings to disappear. Unpublish each posting the day after `validThrough` with an [automation](automations.md) (an optional module):

```json
{
  "id": "job-expiry",
  "title": "Take job postings offline after their closing date",
  "trigger": {
    "type": "date.relative",
    "types": ["jobPosting"],
    "field": "validThrough",
    "offset": "P1D",
    "timezone": "Europe/Bratislava"
  },
  "steps": [
    {
      "id": "offline",
      "type": "content.unpublish",
      "with": { "id": { "expr": "$trigger.documentId" } }
    }
  ]
}
```

Changing `validThrough` moves the run. Without automations, schedule the unpublish on the document ([Releases and scheduling](releases.md)).

## Import from an ATS

Greenhouse, Lever and Workable publish open jobs through a public job board API. An automation reads it on a schedule and keeps the postings in step:

- new jobs become postings;
- changed jobs update their posting;
- jobs that closed in the ATS go offline.

This example reads a Greenhouse job board (board token `acme`):

```json
{
  "id": "ats-jobs",
  "title": "Import job postings from the ATS",
  "trigger": { "type": "schedule", "cron": "15 * * * *", "timezone": "Europe/Bratislava" },
  "steps": [
    {
      "id": "fetch",
      "type": "http.request",
      "with": {
        "method": "GET",
        "url": "https://boards-api.greenhouse.io/v1/boards/acme/jobs",
        "query": { "content": "true" }
      }
    },
    {
      "id": "each",
      "type": "forEach",
      "with": { "items": { "expr": "$steps.fetch.body.jobs" }, "concurrency": 2 },
      "body": ["changed"]
    },
    {
      "id": "changed",
      "type": "if",
      "with": {
        "condition": {
          "expr": "!defined(*[_type == \"jobPosting\" && externalId == string($item.id) && dateTime(atsUpdatedAt) == dateTime($item.updated_at)][0])"
        }
      },
      "then": ["upsert"]
    },
    {
      "id": "upsert",
      "type": "content.upsert",
      "with": {
        "type": "jobPosting",
        "matchBy": "externalId",
        "publish": true,
        "document": {
          "expr": "{ \"externalId\": string($item.id), \"atsUpdatedAt\": $item.updated_at, \"title\": $item.title, \"locality\": $item.location.name, \"atsContent\": $item.content, \"applyUrl\": $item.absolute_url, \"datePosted\": string::split($item.updated_at, \"T\")[0] }"
        }
      }
    },
    {
      "id": "closed",
      "type": "forEach",
      "with": {
        "query": "*[_type == \"jobPosting\" && defined(externalId) && !(externalId in $open)]._id",
        "params": { "open": { "expr": "$steps.fetch.body.jobs[]{ \"id\": string(id) }.id" } }
      },
      "body": ["unpublish"]
    },
    {
      "id": "unpublish",
      "type": "content.unpublish",
      "with": { "id": { "expr": "$item" } }
    }
  ]
}
```

How it works:

- **`fetch`** reads the board. A 4xx or 5xx answer fails the run, so a broken board never takes your postings offline.
- **`changed`** skips jobs whose ATS change date is already stored. Unchanged jobs are not written again.
- **`upsert`** matches on `externalId` and publishes. A new posting's slug is made from its title.
- **`closed`** unpublishes imported postings that the board no longer lists. Postings written in the Studio have no `externalId` and stay.

Adapt it to your ATS:

- **Field names.** Map the fields your board returns. Lever and Workable name them differently. Use the ATS's first-published date for `datePosted` when it has one.
- **The ATS owns what it writes.** The next import overwrites an edit to `title` or `atsContent`. Edit those in the ATS. Fields the import does not write, such as `salaryMin` or `employmentType`, stay as editors set them.
- **Private APIs.** A board that needs an API key: put the key in an [automation secret](automations/runs-and-security.md#secrets) with the ATS host in its allowed hosts, and send it in `headers`.
- **Limits.** `forEach` takes at most 1,000 items, and a response at most 256 KB ([Limits](automations/runs-and-security.md#limits)).
- **Same titles.** Two open jobs with the same title make the same slug, and slugs are unique. Give one a different title in the ATS, or write `slug` from the title and the id.

Before you enable it:

1. Validate it.
2. Dry-run it with the board's real answer. A plain dry run skips `http.request` (a mocked `200` without a body), so the loop sees no jobs. In the Studio's **Test**, tick the `fetch` step under **Really perform**; over the API, send `perform: ["fetch"]` (it needs `automations:run`). The board is read for real, and the content writes stay simulated ([Dry runs](automations/runs-and-security.md#dry-runs)).
3. Read what `upsert` and `unpublish` would do, then save and enable it.

Without automations, export the jobs as CSV and import them with upsert by `externalId` ([CSV import](csv.md#update-rows-that-exist-upsert)).

## For agents

An agent sets this up over MCP with the server skill `separe-automations`:

1. `list_automation_step_types` for the exact fields.
2. `upsert_automation` with `dryRun: true` (validation), then `test_automation` on a posting.
3. `upsert_automation`, then `set_automation_enabled`.

The schema goes through the site's repository and `npx separe schema deploy`, with the client skill `separe-content-modeling`.

## See also

- [SEO: structured data](seo/structured-data.md#structured-data-json-ld)
- [Forms: retention and GDPR](forms/submissions.md#retention-and-gdpr)
- [Compliance](compliance.md)
- [Automation reference](../reference/automations.md)
