# Website forms

The website defines the form; Separe stores what it sends. **One website form is one form type**: `defineForm({ name, fields })` in the frontend's schema, deployed with `npx separe schema deploy`. Separe makes it a **private** type with the form enabled: submissions never reach the website, the public API, search or caches, and the server validates them with the same rules the browser runs through `validateForm`. People triage submissions in the Studio's **Submissions**.

**Jump to:** [Fields and settings](#fields-and-settings) · [Read the site's form](#1-read-the-sites-form) · [Define it](#2-define-it) · [Settings](#3-settings) · [Submit](#4-wire-the-frontend) · [Test](#5-test-it) · [Changes](#when-the-form-changes) · [Rules](#rules)

Docs: [Forms and private data](../../../docs/guides/forms.md).

## Fields and settings

| Part | Lives in | Changed by |
|---|---|---|
| **Fields** and what the form accepts (`requireToken`, `siteScoped`, `maxFiles`, `maxFileMb`, `accept`, `honeypot`, `enabled`, `studioCreate`: project admins may add a submission by hand in the Studio) | `defineForm` in code | Edit, `schema diff`, `schema deploy` |
| **Settings**: who is notified, allowed origins, retention, captcha, statuses, rate limit, redirects | The project | The Studio (Submissions › the form › **Form settings**) or HTTP; never a deploy |

Tokens: deploying and changing settings need `schema:write` (Developer, the same token as schema deploys); submitting needs a write-only form token; test submissions need `content:write`. A person creates tokens in the Studio. A project without a repository sets forms up in the Studio or through an agent with the server skill `separe-admin`.

## 1. Read the site's form

Find the form in the code (a component, a template, plain HTML). For each input note:

- `name`: Separe field names allow letters, digits and `_`, so rename `first-name` to `firstName` in the site too.
- The type: `string` (one line), `text` (textarea), `email`, `phone` (tel), `url`, `number`, `boolean` (checkbox), `date`, `file`, or a choice (select, radio): `string` with `options: { list: [...] }` holding the values the site sends. Several checkboxes with one `name` (a multi-select): `array` of `string` with `options: { list: [...] }`, written as a full field (`{ name: 'topics', type: 'array', of: [{ type: 'string' }], options: { list: [...] } }`); repeated inputs arrive as an array ([Field shorthand](../../../docs/guides/forms.md#field-shorthand)).
- The rules: `required`, `min` / `max` (`minlength` / `maxlength` for text, `min` / `max` for numbers), `pattern`.
- Consent checkboxes: `type: 'boolean', consent: true`, with the label text as `title` (stored with every submission).
- A hidden input with the id of the document the page shows (the listing of a viewing request, the event of a registration): `type: 'reference', to: '<document type>'` (a list of types: `to: ['post', 'event']`; several ids: `multiple: true`, `max`). Each `to` type must be public, never a private type or a form. Separe checks each id on submit: a published document of that type that visitors can read, in the form's dataset ([Link the document the page shows](../../../docs/guides/forms.md#link-the-document-the-page-shows)).

Skip other hidden inputs, submit buttons, captcha fields and spam traps (Separe adds its own `website` honeypot).

## 2. Define it

One `defineForm` per website form, in a small module the browser can import too (e.g. `lib/forms.ts`), added to the config's `schema` list:

```ts
// lib/forms.ts
import { defineForm } from 'separe/forms'

export const contact = defineForm({
  name: 'contact',
  title: 'Contact requests',
  fields: [
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'topic', type: 'string', title: 'Topic', options: { list: ['Sales', 'Support'] } },
    { name: 'message', type: 'text', title: 'Message', required: true, max: 5000 },
    { name: 'consent', type: 'boolean', title: 'I agree that my details are stored.', consent: true },
  ],
})
```

```bash
npx separe schema diff     # shows type_added contact; show it to the user
npx separe schema deploy
```

`defineForm` refuses settings (`notify`, `origins`, `retentionDays`, `captcha`, `statuses`, `rateLimit`, redirects). There are no form variants: several website forms are several `defineForm` types.

Incorrect: a hand-written form type.

```ts
defineType({ name: 'contact', type: 'document', visibility: 'private', form: { enabled: true }, fields: [...] })
```

Correct: `defineForm` adds validation, spam protection and retention for you.

## 3. Settings

The settings the user asked for, in the Studio (Submissions › the form › **Form settings**) or with `PATCH /v1/projects/<project>/forms/<type>` and `"dryRun": true` first:

```json
{ "notify": ["office@example.com"], "origins": ["https://www.example.com"], "retentionDays": 365, "dryRun": true }
```

`400 invalid_form_settings` lists the paths to fix. `GET /v1/projects/<project>/forms/<type>` shows the fields, the settings, the endpoint and ready snippets ([Form settings](../../../docs/guides/forms.md#form-settings)).

## 4. Wire the frontend

**Submit from the site's server** (recommended) with a **write-only token** in `SEPARE_FORMS_TOKEN`: it can only add submissions of the form types it lists and reads nothing. A project admin creates it (Submissions › Form settings › **Create a write-only token**). Never put it in browser code.

```ts
// app/contact/actions.ts (Next.js server action; any server route works the same)
'use server'
import { validateForm } from 'separe/forms'
import { client } from '@/lib/separe'
import { contact } from '@/lib/forms'

const writer = client.withConfig({ token: process.env.SEPARE_FORMS_TOKEN })

export async function submitContact(_prev: unknown, formData: FormData) {
  const check = validateForm(contact, formData)           // the same rules and codes as the server
  if (!check.valid) return { status: 'error', fieldErrors: check.fieldErrors }
  await writer.forms.submit('contact', formData, { page: '/contact', clientIp })   // clientIp from the request headers
  return { status: 'sent' }
}
```

- **Check in the browser first** with `validateForm(contact, new FormData(form))` from `separe/forms` (safe in the browser) and show `fieldErrors[name]` next to each input. The server checks again ([Check a form in the browser](../../../docs/guides/forms.md#check-a-form-in-the-browser)).
- **Plain HTML or `fetch` from the browser**: post to `POST /p/<project>/v1/forms/<dataset>/<type>`; the site's origin must be in the form's `origins` setting. Anonymous submissions get captcha and rate limits ([Two ways to submit](../../../docs/guides/forms.md#two-ways-to-submit)).
- Keep input names exactly as the field names; extra inputs are refused as `unknown_field`.
- A reference field: the page fills in the id, `<input type="hidden" name="listing" value={listing._id}>`, one input per id for `multiple`. JSON takes the id or `{ _ref }`, a list as an array. Never render a list of documents for visitors to pick from.
- On `422 validation_failed`, show `error.details[].field` and `message` (the same shape as `validateForm` errors).
- After `npx separe typegen`, `forms.submit('contact', values)` is typed per form ([typegen](typegen.md)).

## 5. Test it

`POST /p/<project>/v1/forms/<dataset>/<type>/test` (a token with `content:write`) sends sample values through the real pipeline (validation, consent, notification email, webhook) and marks the submission as a test; pass `{ "fields": { … } }` to try the site's own values. Or submit the real form on the running site. Tell the user it is in Submissions; they delete test submissions there.

## When the form changes

Edit `defineForm`, `npx separe schema diff`, then `npx separe schema deploy`. `--force` only after the user agrees, when stored submissions would fail the new rules. Removed fields keep their values in stored submissions.

## Rules

- Submissions are personal data: never copy them into public content, prompts or logs, and never query them with a token that feeds pages.
- Do not make a whole dataset private to hide form data: the form type is already private, and a private dataset hides the site's pages too.
- One website form, one type, one endpoint.
- The write-only token stays on the server.
