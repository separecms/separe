---
updated: 2026-12-22
---

# Forms and private data

Store what your website's forms send, such as a contact form, a consultation booking or an order form. Define each form in your frontend's code with `defineForm` and deploy it with the schema.

In the Studio: [Read and answer form submissions](../manual/form-submissions.md).

Separe stores submissions **privately**. They never reach the website, the public API, search or caches. They arrive in **Submissions** in the Studio with a "new" count, statuses, search and CSV export. For who may read private data in general, read [Access control](access-control/private-content.md#private-types-and-datasets).

One website form is one form type, with its own fields and its own validation. The path is always the same:

1. **Define** the form with `defineForm` and deploy it with the schema.
2. **Set it up** for daily use: who is notified, which websites may post, how long submissions are kept. These are the form settings, in the Studio or with `update_form`.
3. **Submit** from your server with a write-only token, for example from a Next.js server action or an Astro endpoint.
4. **Work through** the submissions in Submissions.

**On this page**

- [The Submissions queue](#the-submissions-queue)
- [Define a form in your frontend's schema](#define-a-form-in-your-frontends-schema)
- [Form settings](#form-settings)
- [Let an agent set up your form](#let-an-agent-set-up-your-form)
- [Check a form in the browser](#check-a-form-in-the-browser)
- [Submit with types](#submit-with-types)
- [Examples](#examples)
- [Without a repository](#without-a-repository)
- [How it works](#how-it-works)
- [Private types](#private-types)
- [The form type underneath](#the-form-type-underneath)
- [Two ways to submit](#two-ways-to-submit)
- [Captcha per provider](#captcha-per-provider)
- [Spam, rate limits and origins](#spam-rate-limits-and-origins)
- [Files](#files)
- [Turn it off](#turn-it-off)
- [Reference](#reference)
1. [Define a form in your frontend's schema](#define-a-form-in-your-frontends-schema)
2. [Form settings](#form-settings)
3. [Let an agent set up your form](#let-an-agent-set-up-your-form)
4. [Check a form in the browser](#check-a-form-in-the-browser)
5. [Submit with types](#submit-with-types)
6. [Examples: Next.js, plain HTML, fetch, SDK](#examples)
7. [Without a repository](#without-a-repository)
8. [How it works](#how-it-works)
9. [Private types](#private-types)
10. [The form type underneath](#the-form-type-underneath)
11. [Two ways to submit](#two-ways-to-submit)
12. [Captcha per provider](#captcha-per-provider)
13. [Spam, rate limits and origins](#spam-rate-limits-and-origins)
14. [Files](#files)
15. [Statuses, sites and submission metadata](forms/submissions.md#statuses-sites-and-submission-metadata)
16. [Notifications: email and webhooks](forms/submissions.md#notifications-email-and-webhooks)
17. [Retention and GDPR](forms/submissions.md#retention-and-gdpr)
18. [Submissions](forms/submissions.md#submissions)
19. [Turn it off](#turn-it-off)
20. [Reference](#reference)

## The Submissions queue

What happens after a visitor submits a form has its own page:

- [Forms: Submissions](forms/submissions.md): the Submissions queue and team work on it, statuses, sites and metadata, notifications by email and webhooks, documents and newsletter sign-ups from submissions, retention and GDPR, agents.

## Define a form in your frontend's schema

1. Write one `defineForm()` per form on your site, in the schema your frontend already deploys ([Content modeling](content-modeling/deploying.md#deploying-the-schema)):

   ```ts
   // lib/forms.ts
   import { defineForm } from 'separe/forms'

   export const contact = defineForm({
     name: 'contact', // the type name and the endpoint: …/forms/<dataset>/contact
     title: 'Contact requests',
     fields: [
       { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
       { name: 'email', type: 'email', title: 'Email', required: true },
       { name: 'phone', type: 'phone', title: 'Phone' },
       { name: 'message', type: 'text', title: 'Message', required: true, max: 5000 },
       {
         name: 'consent',
         type: 'boolean',
         title: 'I agree that my details are stored to answer my request.',
         consent: true,
       },
       // For the team. The form never accepts it.
       { name: 'internalNote', type: 'text', title: 'Internal note', readOnly: true },
     ],
   })

   export const metrologyOrder = defineForm({
     name: 'metrologyOrder',
     title: 'Metrology orders',
     fields: [
       { name: 'company', type: 'string', required: true, max: 200 },
       { name: 'email', type: 'email', required: true },
       {
         name: 'instrument',
         type: 'string',
         required: true,
         options: { list: ['Torque wrench', 'Pressure gauge', 'Caliper'] },
       },
       { name: 'quantity', type: 'number', required: true, min: 1, max: 500 },
       { name: 'pickupDate', type: 'date' },
       { name: 'consent', type: 'boolean', title: 'I agree that my details are stored.', consent: true },
     ],
     requireToken: true, // only the site's server may submit (write-only token)
   })
   ```

2. Add the forms to the schema in `separe.config.ts`:

   ```ts
   // separe.config.ts
   import { defineConfig } from 'separe/schema'
   import { contact, metrologyOrder } from './lib/forms.ts'

   export default defineConfig({
     projectId: 'a1b2c3d4',
     schema: [/* your document types, */ contact, metrologyOrder],
   })
   ```

3. Deploy it like the rest of the schema, dry run first:

   ```bash
   npx separe schema diff      # shows type_added contact, metrologyOrder
   npx separe schema deploy
   ```

`defineForm` is sugar over `defineType`. It returns a private document type that accepts submissions, with:

- its fields mapped to normal schema fields with validation rules;
- a spam-trap input (`honeypot: "website"`, unless a field has that name);
- a preview that shows who sent a submission.

The output is plain JSON ([The form type underneath](#the-form-type-underneath)). The demo project's seven forms are defined this way, in `examples/next-site/lib/forms.ts`: contact, consultation, metrology order, newsletter signup, job application, event registration and quote request, each with its own fields ([Try it in the demo](forms/submissions.md#try-it-in-the-demo)).

### How this maps to Sanity

Sanity has no built-in forms. A Sanity site stores form posts with a custom document type and an API route. Separe follows the same pattern:

- `defineForm` is a `defineType` for that custom type.
- `separe schema deploy` is `sanity schema deploy`.
- Separe adds the part you would otherwise build yourself: the private storage, the public endpoint, spam protection, validation in the browser and on the server, notifications, retention and Submissions.

### Field shorthand

Each shorthand type, the website input it stands for, and what is checked on submit and by `validateForm`:

- **`string`**: one-line text. `required`, `min` and `max` characters (default max 500), `pattern`.
- **`text`**: a `<textarea>`. The same checks, with a default max of 10,000 characters.
- **`email`**: `type="email"`. A valid address.
- **`phone`**: `type="tel"`. Digits, spaces and `+ ( ) . / -`, 5 to 40 characters, or your `pattern`.
- **`url`**: `type="url"`. A valid URL.
- **`number`**: `type="number"`. `min` and `max` value.
- **`date`**: `type="date"`. A date (`YYYY-MM-DD`).
- **`string` with `options: { list }`**: a `<select>` or a radio group. One of the listed values.
- **`boolean`**: a checkbox. With `consent: true`, it must be ticked.
- **`file`**: `type="file"`. Images, PDF or plain text, up to 10 MB, stored privately ([Files](#files)).
- **`reference`**: a hidden input with a document id. A published document of a `to` type that visitors can read ([Link the document the page shows](#link-the-document-the-page-shows)).

Rules:

- For a consent checkbox, the consent text (`title`) is stored with the submission.
- `pattern` works like the HTML attribute: the whole value must match.
- A field with `validation`, or of another type, is used as written. An example is an internal note with `readOnly: true`, which the form never accepts.
- A **multi-select** is such a field: an array of strings with a list. Give each checkbox on the website the same `name`. Repeated inputs, or a JSON array, arrive as an array, and every value must be one of the list. The Studio's form editor keeps the field as written.

  ```ts
  {
    name: 'topics',
    type: 'array',
    title: 'Topics',
    of: [{ type: 'string' }],
    options: { list: ['Product news', 'Guides and tutorials', 'Events'] },
    validation: { required: true },
  }
  ```

- `name` must be what the input sends: letters, digits and `_`, starting with a letter.
- A form has at most 60 fields.

### Link the document the page shows

A viewing request names its listing, a registration its event. Give the form a `reference` field, and let the page fill in the id of the document it shows.

```ts
export const viewingRequest = defineForm({
  name: 'viewingRequest',
  title: 'Viewing requests',
  fields: [
    { name: 'listing', type: 'reference', title: 'Listing', to: 'listing', required: true },
    {
      name: 'related',
      type: 'reference',
      title: 'Also interested in',
      to: ['listing', 'development'],
      multiple: true,
      max: 5,
    },
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
  ],
})
```

The page sends the id in a hidden input. For a list, it repeats the input, one per id:

```html
<input type="hidden" name="listing" value="listing-flat-12">
<input type="hidden" name="related" value="listing-house-3">
<input type="hidden" name="related" value="development-riverside">
```

- **`to`** names the document type, or a list of up to 20 types. Sanity's shape (`[{ type: 'listing' }]`) works too.
  - Each type must be a public document type. A private type, a form, or a type the schema does not have is refused when you deploy or save the form.
  - A type with per-document visibility is allowed. Its private documents are refused on submit.
- **`multiple: true`** takes a list of documents. `max` caps it: 10 by default, at most 20. `min` sets the fewest. Without `multiple`, the field takes one document.
- **A form may have several reference fields**, each with its own `to`.
- **What the page sends:**
  - an HTML form: the id as the value; repeated inputs for a list;
  - JSON: the id as a string, or `{ "_ref": "<id>" }`; a list is an array of them.
- **Checked on submit.** Each id must name a published document of a `to` type, in the dataset the form posts to, that anonymous visitors can read.
  - An unknown id, a draft and a private document all get the same answer: `validation_failed` with `reference_missing` at that field. Separe never confirms that a draft or a private document exists.
  - A public document of another type gets `reference_type`.
  - The same document twice in a list gets `duplicate_reference`. More than `max` gets `max`.
  - An anonymous post to a private dataset finds no documents there. Submit from your server with a write-only token instead.
- **Stored as a weak reference** (`{ _type: "reference", _ref, _weak: true }`; an array of them, each with a `_key`, for a list). A submission never blocks deleting or unpublishing the document. Submissions keep the id, and **Submissions** shows the document as deleted or not published.
- **Never a document picker.** The form definition, `get_form` and the embed code name only the types, never a list of documents. The embed code has a hidden input with a placeholder such as `LISTING_ID`.
- **Hand-written form types** get the same check: a `reference` field, or an array of references, that the form accepts may point only to public types.
- **In the Studio**, the field is **Linked document**, with the same settings everywhere: the form editor in **Submissions**, the **Website form** kind of **Schema › Add document type**, and the type builder of a form type. Each offers only the public document types.

Automations read the reference with GROQ. For example, `$trigger.submission.listing->agent->email` is the email of the listing's agent ([Viewing requests to the agent](real-estate.md#viewing-requests-to-the-agent)).

### Other keys of defineForm

Next to `name` and `fields`, `defineForm` takes what the form **accepts**:

- the type keys `title`, `description`, `icon`, `siteScoped`, `i18n`, `preview`, `groups`, `fieldsets`, `orderings` and `validation`;
- the [form options](#form-options) `enabled`, `requireToken`, `honeypot`, `maxFiles`, `maxFileMb`, `accept`, `publishOnSubmit` and `studioCreate`.

Unknown keys are refused when the file loads, so typos never reach the server.

### Who owns what: code and the Studio

The developer owns what the form accepts. The team owns how it is run.

- **The form's fields and rules** are schema. With the schema in code (the default), they change only in code and deploy with `separe schema deploy`. The Studio shows them read-only ("Fields defined in code"). Field changes through `update_form` or `PATCH /v1/projects/:pid/forms/:type` answer `409 schema_managed_in_code` with that hint.
- **The form's settings** are project settings, not schema: `notify`, `origins`, `retentionDays`, `captcha`, `statuses`, `rateLimit`, `successRedirect` and `errorRedirect`. People change them in the Studio or with `update_form` at any time, and deploys never touch them. `defineForm` refuses them with a message that says where they go.

## Form settings

Once a form is deployed, set it up for daily use:

- **Studio:** **Submissions** › the form › **Form settings** (the sliders icon) opens the form's settings page, `submissions/<form>/settings`. **Edit settings** there opens them beside the page. The form's card on the **Schema** screen has the same button.
- **MCP:** `update_form` with the settings to change. `null` removes one. Run it with `dryRun: true` first.
- **HTTP:** `PATCH /v1/projects/:pid/forms/:type` (`schema:write`).

For example:

```json
{
  "notify": ["office@example.com"],
  "notifyIncludeData": false,
  "origins": ["https://www.example.com"],
  "retentionDays": 365,
  "statuses": [
    { "value": "new", "title": { "en": "New", "de": "Neu" }, "color": "blue" },
    { "value": "done", "title": "Done", "color": "green" },
    { "value": "spam", "title": "Spam", "color": "gray" }
  ],
  "captcha": { "provider": "turnstile", "secretEnv": "TURNSTILE_SECRET" },
  "rateLimit": { "perMinute": 5, "perHour": 50 },
  "successRedirect": "https://www.example.com/thanks"
}
```

The settings:

- **`notify`** (default: nobody emailed): the email addresses notified of each submission, at most 50. `[]` or `null` removes them.
- **`notifyIncludeData`** (default `true`): `false` sends notification emails with only a link to the submission, never its field values. That keeps less personal data in mailboxes. Studio: **Include the submission in emails**.
- **`notifyWebhook`** (default `true`): `false` stops this form from sending the [`submitted` webhook event](forms/submissions.md#notifications-email-and-webhooks). The project's webhooks still get the other events. Studio: **Send the "submitted" webhook event**.
- **`origins`** (default: the project's CORS origins): browser origins that may post. Each is a scheme and a host, without a path.
- **`retentionDays`** (default: keep): submissions older than this are erased daily. From 1 to 3650. A form made with **Create a form** or `create_form` starts with 365.
- **`captcha`** (default: none): `{ provider, secretEnv, minScore? }`. The provider is `turnstile`, `hcaptcha` or `recaptcha`. See [Captcha per provider](#captcha-per-provider).
- **`statuses`** (default `new`, `in_progress`, `resolved`, `spam`): `[{ value, title, color? }]`. Titles may be locale maps. The first status is given to new submissions.
- **`rateLimit`** (default `{ perMinute: 5, perHour: 50 }`): per visitor and form. A visitor is a hashed IP address; an IPv6 /64 is one visitor. Each value is from 1 to 10,000.
- **`successRedirect`, `errorRedirect`** (default: none): where plain HTML form posts go (`303`). An absolute URL, or a path that starts with `/`. Errors append `error=<code>` to the query.

The three notify settings are stored as one object, `notify: { emails?, webhook?, includeData? }`. `get_form` and `GET …/forms/:type` return that shape. You can send the object back as `notify`: keys you leave out keep their value, and `notifyIncludeData` or `notifyWebhook` win over its keys when you send both.

Invalid settings answer `400 invalid_form_settings`, with one entry per problem. The schema API returns each form type with its settings merged into `form`, so the endpoint and the Submissions screen always see the current values.

## Let an agent set up your form

Connect an agent to the project ([AI agents](ai-agents.md)) and ask it, for example:

> Read the contact form on my website and define it with defineForm in the frontend's Separe schema, with the same fields and validation. Run `separe schema diff`, then deploy, set notifications to office@example.com, wire the submit with client.forms.submit and send a test submission.

The agent follows the `forms` reference of the `separe-best-practices` [skill](../getting-started/connect-an-agent.md#4-install-the-skills):

1. **Reads the form** in your code and lists each input: its `name`, type, `required`, `minlength`/`maxlength`, `min`/`max`, `pattern`, the options of a select, and consent checkboxes.
2. **Writes `defineForm`** with those fields into the frontend's schema. Then it runs `separe schema diff` and `separe schema deploy`.
3. **Sets the settings** with `update_form`: notifications, origins, retention.
4. **Wires the submit**, preferably from your server with a write-only token (see [Two ways to submit](#two-ways-to-submit)). It adds `validateForm` in the browser.
5. **Runs `send_test_submission`** to check the whole path: validation, the first status, the notification email and webhooks.

`get_form` shows a form as the website sees it: its fields, settings, the schema owner, and the endpoint with snippets. Projects without a repository use `create_form` instead ([below](#without-a-repository)). The tools are listed in the [MCP reference](../reference/mcp-tools/collaboration.md#forms).

## Check a form in the browser

`validateForm(form, values)` applies the server's rules in the browser, or in a server action before any request:

```ts
import { validateForm } from 'separe/forms' // zero dependencies
import { contact } from '@/lib/forms'

const r = validateForm(contact, new FormData(formElement))
// r.valid        false
// r.errors       [{ path: 'email', code: 'invalid_email',
//                   message: 'Invalid email address', field: 'Email' }]
// r.fieldErrors  { email: 'Invalid email address' }   (first message per field)
// r.values       the values as the server stores them
//                (numbers parsed, checkboxes true or false, emails trimmed)
```

- It takes the `defineForm` result (or the form type from the schema API) and a plain object or a `FormData`.
- It checks required fields, consent, email, URL and date shapes, list values, `min` / `max` and patterns.
- It returns errors with the **same codes and messages as the server's `422`**.

The codes:

- `required`, `consent_required`;
- `invalid_email`, `invalid_url`, `invalid_date`;
- `not_in_list`, `min`, `max`, `length`, `regex`, `integer`, `type_mismatch`;
- `duplicate_reference`: the same document twice in a reference list;
- `unknown_field`: an input the form does not have. Inputs starting with `_` are ignored.

The server stays the authority. It also checks files, the captcha, rate limits, origins and whether a referenced document exists and may be read. The test suite submits the same cases to both and compares them (`test/forms-code.test.ts`).

## Submit with types

1. Run [`separe typegen`](../reference/cli/content.md#typegen) in the site. The values are then typed per form:

   ```ts
   // lib/separe.types.ts (generated)
   export interface ContactSubmission {
     name: string
     email: string
     phone?: string
     message: string
     consent: boolean
     _site?: SiteId
   }
   declare module "separe" { interface SepareForms extends FormSubmissions {} }
   ```

2. Submit with `client.forms.submit(name, values, options)`:

   ```ts
   // Typed: a missing `message` is a type error.
   await writer.forms.submit('contact', { name, email, message, consent: true })
   ```

`client.forms.submit` posts to the form's endpoint. `values` is a plain object or a `FormData`. A server action's `FormData` can be passed as is.

- Typegen writes the `declare module "separe"` block only when the project depends on `separe`. So the generated file also type-checks where the package is not installed.
- A `422` throws `SepareClientError`. Its `details` have the shape of `validateForm` errors (`[{ path, code, message, field }]`), so the page shows server and browser errors the same way.
- Options: `page`, `formTitle`, `captchaToken`, `files`, `idempotencyKey`, `clientIp` and `clientUserAgent` (server only), `screen` and `token`.
- `screen: true` sends the visitor's screen size as `_screen` (`"1440x900"`), read from `window.screen`. In a server action pass the value the page sent. It is kept only while [client details](client-details.md#the-screen-size-of-a-form) records forms.

## Examples

Each example posts the `contact` form defined [above](#define-a-form-in-your-frontends-schema). The form's card on the Schema screen, and `get_form`, show the same snippets with your project's address.

### Next.js server action (recommended)

The example site has a complete version for all seven demo forms: one form component rendered from the definitions and one server action, in `examples/next-site/components/forms/`, with the forms in `examples/next-site/lib/forms.ts`. It works without JavaScript: the form posts to the server action, and React renders the returned state. With JavaScript, the browser checks the form first.

```ts
// app/contact/actions.ts
'use server'
import { headers } from 'next/headers'
import { validateForm } from 'separe/forms'
import { client } from '@/lib/separe'
import { contact } from '@/lib/forms'

// A write-only token. Server only.
const writer = client.withConfig({ token: process.env.SEPARE_FORMS_TOKEN })

export async function submitContact(_prev: unknown, formData: FormData) {
  // The same rules as the server: no request when something is missing.
  const check = validateForm(contact, formData)
  if (!check.valid) return { status: 'error', fieldErrors: check.fieldErrors }
  const ip = (await headers()).get('x-forwarded-for')?.split(',')[0]?.trim()
  const idempotencyKey = String(formData.get('_idem') ?? '') || undefined
  // Not a field of the form: Separe would refuse it as unknown_field.
  formData.delete('_idem')
  try {
    await writer.forms.submit('contact', formData, {
      page: '/contact',
      clientIp: ip,
      idempotencyKey,
    })
    return { status: 'sent' }
  } catch (e) {
    return { status: 'error', message: (e as Error).message }
  }
}
```

```tsx
// app/contact/ContactForm.tsx
'use client'
import { useActionState, useState } from 'react'
import { validateForm } from 'separe/forms'
import { contact } from '@/lib/forms'
import { submitContact } from './actions'

export function ContactForm({ idem }: { idem: string }) {
  const [state, action, pending] = useActionState(submitContact, { status: 'idle' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  if (state.status === 'sent') return <p role="status">Thank you!</p>
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    const r = validateForm(contact, new FormData(e.currentTarget))
    setErrors(r.fieldErrors)
    if (!r.valid) e.preventDefault()
  }
  return (
    <form action={action} onSubmit={onSubmit}>
      <input type="hidden" name="_idem" value={idem} />
      <input name="name" required /> {errors.name && <small>{errors.name}</small>}
      <input name="email" type="email" required /> {errors.email && <small>{errors.email}</small>}
      <textarea name="message" />
      <label><input type="checkbox" name="consent" required /> I agree…</label>
      <input name="website" tabIndex={-1} autoComplete="off" hidden />
      <button disabled={pending}>Send</button>
    </form>
  )
}
```

Render `idem={crypto.randomUUID()}` per page view. A double submit then returns the first result instead of creating a duplicate.

### Plain HTML (no JavaScript)

1. Define the forms in a `separe.config.ts` next to the site, with `defineConfig({ schema: [contact] })`.
2. Deploy them:

   ```bash
   npx separe schema deploy
   ```

3. Add the site's address to the allowed origins: the form's `origins` setting, or the project's CORS origins. The form posts straight to Separe from the visitor's browser.
4. Write the form:

   ```html
   <form action="https://cms.example.com/p/a1b2c3d4/v1/forms/production/contact"
         method="post" enctype="multipart/form-data">
     <input type="hidden" name="_page" value="/contact">
     <input name="name" required maxlength="200" placeholder="Name">
     <input name="email" type="email" required placeholder="Email">
     <textarea name="message" required maxlength="5000"></textarea>
     <label>
       <input type="checkbox" name="consent" required>
       I agree that my details are stored to answer my request.
     </label>
     <!-- honeypot: hidden from people, filled by bots -->
     <input name="website" tabindex="-1" autocomplete="off" aria-hidden="true"
            style="position:absolute;left:-10000px">
     <div class="cf-turnstile" data-sitekey="0x4AAAAAAA…"></div>
     <button>Send</button>
   </form>
   <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
   ```

- A browser form post (`Accept: text/html`) is answered with a `303` redirect to `successRedirect`, or to `errorRedirect?error=<code>`. Without them, Separe renders a minimal "Thank you" or error page.
- Checkbox values `on`, `true`, `1` and `yes` become `true`, and numbers are parsed, so plain forms validate against the schema.
- To check the form in the browser too, bundle `separe/forms` (one file without dependencies) with your form definitions.

### fetch (JSON)

```js
const url = 'https://cms.example.com/p/a1b2c3d4/v1/forms/production/contact'
const res = await fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
  body: JSON.stringify({
    _page: location.pathname,
    name,
    email,
    message,
    consent: true,
    'cf-turnstile-response': token,
  }),
})
```

A stored submission answers `201`:

```json
{ "ok": true, "id": "…" }
```

A refused one answers `422`:

```json
{
  "error": {
    "code": "validation_failed",
    "details": [
      { "path": "email", "keyedPath": "email", "code": "invalid_email", "level": "error",
        "message": "Invalid email address", "field": "Email" }
    ],
    "hint": "Fix the listed fields and submit again."
  }
}
```

### SDK

```ts
import { createClient } from 'separe'

const client = createClient({ apiHost, projectId, dataset: 'production' })
await client.forms.submit(
  'contact',
  { name, email, message, consent: true },
  { page: '/contact', captchaToken },
)

// With files (multipart):
await client.forms.submit('consultation', fields, { files: { attachment: file } })
```

`values` may also be a `FormData`, for example straight from a server action. The SDK drops Next's `$ACTION_*` keys. Remove any other helper inputs yourself, because unknown fields are refused.

## Without a repository

A project without a site repository can have its schema **edited live**. That covers projects built by an agent over MCP, or by people who never touch code.

1. An admin takes the schema over once ([Owner: code or live](content-modeling/deploying.md#owner-code-or-live)). Use **Edit in the Studio** on the Schema screen, or `set_schema_owner` with `dryRun: true`, then confirm.
2. Create the form in the Studio, over MCP or over HTTP, as below.

### In the Studio

1. Open **Submissions › Create a form**. It is on the empty page, or the **+** next to "Submissions".
2. Start from the four common fields, or **Read the fields from my form's HTML**. For the last one, paste the `<form>` markup or JSX.
3. Name the form and adjust the fields: label, type, required, the input `name`, min and max, a pattern, consent. A **Linked document** field takes the document types the page can send and, with **Several documents**, a limit ([Link the document the page shows](#link-the-document-the-page-shows)).
4. Set notifications, websites and retention.
5. Click **Create form**.

The next screen shows the form's address and the code for your server, Next.js, plain HTML and fetch. It has a button that creates the write-only token, and **Send a test submission**. To change the fields later, use **Edit fields** on the form's settings page (**Submissions** › the form › **Form settings**).

### Over MCP and HTTP

- **MCP:** `create_form` with the website's fields (or its `html`), `dryRun: true` first. `update_form` with `fields`, the whole list as `get_form` returns it, changes them later: a field left out is removed, a new name is added. Field types are `string`, `text`, `email`, `phone`, `url`, `number`, `boolean`, `date`, `file`, `select` with `options` (a list of choices), and `reference` with `to` and, for a list, `multiple`.
- **HTTP:** `POST /v1/projects/:pid/forms`, then `PATCH /v1/projects/:pid/forms/:type`. For example:

  ```json
  {
    "title": "Contact requests",
    "fields": [
      { "name": "name", "type": "string", "title": "Name", "required": true, "max": 200 },
      { "name": "email", "type": "email", "title": "Email", "required": true },
      { "name": "consent", "type": "boolean", "title": "I agree that my details are stored to answer my request.", "consent": true }
    ],
    "notify": ["sales@example.com"],
    "origins": ["https://www.example.com"],
    "dryRun": true
  }
  ```

While the schema is managed in code, **Create a form** is not offered, and `create_form` answers `409 schema_managed_in_code`.

When the project later gets a repository, turn live forms into `defineForm` code:

```bash
npx separe schema pull --out schema.ts
```

### Where submissions are stored, and who can see them

- Each submission is a document in this project, in the dataset the form posts to. Your website can add new ones but never read them back.
- Submissions are visitors' personal data. Project members with the permission `content:private-fields` see them in Submissions: owners, admins, developers, editors and contributors. Viewers do not ([Permissions: Form submissions](../reference/permissions.md#form-submissions)).
- API tokens and agents see them only when they hold `content:private-fields` and their type scope names the form ([Tokens and private data](access-control/private-content.md#tokens-and-private-data)).
- The rest of the dataset stays public for the website.

A private form is not a **private dataset**. In a private form, only these records are private (a *private type*). In a private dataset, nothing is readable without a token. Private datasets are meant for a staging copy or an intranet, not for forms.

### A website without a form yet

Separe has no built-in form templates. Start from the fields your website will ask for.

**In the Studio**, **Create a form** starts with four common fields: name, email, message and a consent checkbox. Change, remove or add fields until they match the form you will build.

**With an agent**, ask for the form in plain words, for example "a quote request form with a budget and an attachment". The agent adapts an example of the `separe-admin` skill and creates it with `create_form`. The skill has five examples, each with fields, statuses and retention:

- **Contact form**: name, email, phone, message and consent. Deleted after 1 year.
- **Newsletter sign-up**: email, name and an opt-in. Statuses new, subscribed, unsubscribed, spam. Kept.
- **Quote request**: contact details, company, service, budget, deadline, details and an attachment. Statuses new, in progress, quote sent, won, lost, spam. Deleted after 2 years.
- **Job application**: contact details, position, CV (PDF), cover letter and portfolio. Statuses new, reviewing, interview, hired, rejected. Deleted after 6 months.
- **Event registration**: contact details, event, tickets, dietary requirements and a note. Statuses new, confirmed, wait list, cancelled, spam. Deleted after 6 months.

The `separe-admin` skill is served over MCP, with nothing to install ([Connect an agent: the skills](../getting-started/connect-an-agent.md#the-skills)). With the schema in code, the agent writes the same fields into `defineForm` instead.

Every form made this way gets a spam trap (a hidden `website` input that bots fill in) and rate limits per visitor. Submissions are kept for 365 days unless you choose otherwise.

## How it works

Underneath, a form is a **private type** that accepts submissions. `defineForm` writes one.

- A **private type** (`visibility: 'private'`) is invisible to anyone without `content:read`. The website, anonymous API calls and CDN caches never see its documents, their ids, their files or their schema. A form's submissions also need `content:private-fields`, so viewers do not read them either.
- A **form** (`form: { enabled: true }`) on a private type opens `POST /p/<project>/v1/forms/<dataset>/<type>` for submissions. The endpoint has validation, spam protection, file uploads, notifications and retention.
- Submissions land in **Submissions** in the Studio, one list per form, with statuses you define.

## Private types

[Access control: private types and datasets](access-control/private-content.md#private-types-and-datasets) has the full list of what is and is not exposed, and which tokens may read private data. No query, reference, count, webhook or cache shows a submission to an anonymous reader, a write-only token or a token without a grant.

## The form type underneath

`defineForm` writes this for you. Written out, the `contact` form above deploys as:

```json
{
  "name": "contact",
  "type": "document",
  "title": "Contact requests",
  "icon": "inbox",
  "visibility": "private",
  "preview": { "select": { "title": "name", "subtitle": "email" } },
  "fields": [
    { "name": "name", "type": "string", "title": "Name",
      "validation": { "required": true, "max": 200 } },
    { "name": "email", "type": "email", "title": "Email",
      "validation": { "required": true } },
    { "name": "phone", "type": "string", "title": "Phone",
      "options": { "inputType": "tel" },
      "validation": {
        "regex": "^[+()0-9 ./-]{5,40}$",
        "regexName": "a phone number (digits, spaces, + ( ) . / -)",
        "max": 40
      } },
    { "name": "message", "type": "text", "title": "Message",
      "validation": { "required": true, "max": 5000 } },
    { "name": "consent", "type": "boolean",
      "title": "I agree that my details are stored to answer my request.",
      "options": {
        "consent": true,
        "consentText": "I agree that my details are stored to answer my request."
      },
      "validation": { "required": true } },
    { "name": "internalNote", "type": "text", "title": "Internal note", "readOnly": true }
  ],
  "form": { "enabled": true, "honeypot": "website" }
}
```

### Form options

The `form` block of the schema says what the form accepts. Its settings (notifications, origins, …) are [project settings](#form-settings), merged into `form` when the schema is read.

- **`enabled`** (default `true` with `defineForm`): `false` closes the endpoint and keeps the data.
- **`fields`** (default: every field that is not `readOnly` or `hidden`): the allow-list of accepted fields. Anything else is rejected with `422 unknown_field`. `defineForm` does not take this key: mark a field `readOnly` instead.
- **`requireToken`** (default `false`): only token-authenticated (server-side) submissions. See [Two ways to submit](#two-ways-to-submit).
- **`honeypot`**: the name of a hidden decoy field. It must not be a real field. `defineForm` and `create_form` set the first free name of `website`, `homepage`, `url2` and `fax`.
- **`maxFileMb`, `maxFiles`, `accept`** (defaults `10`, `5`, and images, PDF and text): upload limits, at most 100 MB and 20 files. SVG is never accepted.
- **`publishOnSubmit`** (default `true`): `false` stores submissions as drafts.
- **`studioCreate`** (default `false`): `true` lets project admins add a submission by hand in the Studio. See [Add a submission by hand](forms/submissions.md#add-a-submission-by-hand).

Field options:

- `options: { consent: true, consentText: '…' }` on a boolean field makes it a required consent. The submission stores the text and the time it was accepted.
- Schema rules (`required`, `max`, `regex`, `email`, …) are enforced exactly as on publish.

## Two ways to submit

### A. From the browser (anonymous)

The visitor's browser posts directly to Separe. This is the simplest option, and it works with plain HTML and no JavaScript.

Anyone can post, so protect the form with a **captcha**, the **honeypot**, **rate limits** and **origins**.

### B. From your server with a write-only token (recommended)

Your site's backend receives the form and forwards it to Separe with a **write-only token**. The backend can be a Next.js server action or API route, a PHP handler, or anything else on a server.

1. Open **Settings › API › Tokens › New token › Form submissions (write-only)**.
2. Tick the private types it may create, for example `contact`. This creates a token with the permission `content:create` and those types in its type list.
3. Put the secret in a **server** environment variable (`SEPARE_FORMS_TOKEN`). Never ship it to the browser.
4. Optional: set `requireToken: true` in `defineForm`, so anonymous posts are refused (`401 token_required`).

What a write-only token can and cannot do:

- It can create documents of its listed private types, through the forms endpoint, `create` mutations or the `sanity.action.document.create` action.
- It cannot read anything. Queries, `/data/doc`, history, schema, Submissions API, signed file URLs and MCP all return `403`, even for public content. Content reads answer `write_only_token`.
- It cannot update, publish or delete, and cannot choose document ids. `_id`, `createIfNotExists` and `createOrReplace` are refused. A leaked token therefore cannot even learn whether a given document exists.
- It gets back only `{ ok, id }` or mutation `results`, never document bodies. `returnDocuments` is ignored.
- It cannot be given public types, so a leaked token cannot deface the site.

Token submissions skip the captcha. Your server is expected to check one if it wants.

Forward the visitor to Separe in two headers. Both are trusted only from tokens:

- **`X-Separe-Client-IP`** (the SDK's `clientIp` option): rate limits then apply per visitor. Without it, one limit applies to the token: 20 times the form's.
- **`X-Separe-Client-User-Agent`** (the SDK's `clientUserAgent` option): the visitor's browser, for [client details](client-details.md). Without it, the submission's browser is your server's.

## Captcha per provider

1. Put the provider's secret key in an environment variable on the Separe server.
2. Set the `captcha` [setting](#form-settings): `provider`, and `secretEnv` with the **name** of that variable. Anything that looks like an inline secret is rejected.
3. Add the provider's widget to the form, as below.

Separe verifies the token server-side with `fetch`, passing the visitor's IP.

- **Cloudflare Turnstile.** The widget sends `cf-turnstile-response`. Separe verifies it at `challenges.cloudflare.com/turnstile/v0/siteverify`.

  ```html
  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
  <div class="cf-turnstile" data-sitekey="…"></div>
  ```

- **hCaptcha.** The widget sends `h-captcha-response`. Separe verifies it at `api.hcaptcha.com/siteverify`.

  ```html
  <script src="https://js.hcaptcha.com/1/api.js" async defer></script>
  <div class="h-captcha" data-sitekey="…"></div>
  ```

- **Google reCAPTCHA v2.** The widget sends `g-recaptcha-response`. Separe verifies it at `www.google.com/recaptcha/api/siteverify`.

  ```html
  <script src="https://www.google.com/recaptcha/api.js" async defer></script>
  <div class="g-recaptcha" data-sitekey="…"></div>
  ```

- **Google reCAPTCHA v3.** Get a token in your submit handler and send it as `g-recaptcha-response` (or `_captcha`). Separe verifies it at the same endpoint as v2. The `score` must be at least `minScore` (default 0.5).

  ```js
  const token = await grecaptcha.execute(siteKey, { action: 'submit' })
  ```

JSON clients can send the token as `_captcha` instead.

Behaviour:

- **Fail closed.** If the secret variable is missing, the form answers `503 captcha_unavailable` and logs the problem. It never accepts submissions without verification.
- If the provider is unreachable, the form answers `503 captcha_unavailable` too.
- A missing or invalid token answers `400 captcha_failed`.
- Tokens are never stored.
- Captcha applies to anonymous submissions. Token (server) submissions skip it.

## Spam, rate limits and origins

- **Honeypot.** A decoy input that people never see (`honeypot: "website"`, added by `defineForm`). A submission that fills it gets a normal-looking `201` with a fake id and is dropped, so bots learn nothing.
- **Rate limits.** The defaults are 5 per minute and 50 per hour, per visitor and form. Over the limit, the answer is `429` with `Retry-After`.
  - Visitors are identified by a keyed hash of their IP.
  - Behind a reverse proxy, list it in `SEPARE_TRUSTED_PROXIES` so `X-Forwarded-For` is used.
  - The limit is checked before the body is read, so a refused post never uploads its files. Every post counts, also one that later fails validation.
  - The limiter is in memory. With several Separe instances, also rate limit at the proxy.
- **Origins.** A browser request whose `Origin` is not in the form's `origins` setting (or the project CORS origins) is refused with `403 origin_not_allowed`. Preflights are answered only for allowed origins. Requests without an `Origin` (servers, curl) are allowed, because origin checks only constrain browsers. Captcha and rate limits still apply.
- **Allow-list.** Unknown or disallowed fields are rejected (`422 unknown_field`) rather than silently stored. So are `readOnly` fields and system fields such as `_submission`.
- **Idempotency.** Send `Idempotency-Key: <unique>` (1–200 printable ASCII characters, else `400 bad_request`).
  - A retry within 24 hours returns `200 { ok, id, replayed: true }` instead of a duplicate.
  - A retry that arrives while the first request is still running (a slow captcha check or file upload) gets `409 idempotency_in_progress`. Retry it a moment later.
  - A request that fails frees its key.
- **Cookies are ignored.** A logged-in Studio session gives a form post no extra rights. The endpoint needs no CSRF token and cannot be abused through an editor's browser.

## Files

Send `multipart/form-data`, with file inputs named after `file` or `image` fields (or arrays of them) in the allow-list.

- **Limits:** `maxFileMb` (default 10), `maxFiles` (default 5) and `accept` (default JPEG, PNG, WebP, GIF, AVIF, PDF, text).
- **Types are sniffed from the bytes**, not taken from the client. SVG and HTML are never accepted, because files served from the CMS origin must not be able to run scripts.
- **Private assets.** Files are stored with ids `private-file-…` or `private-image-…`, `private: true` and `url: null`. The blobs live under a private prefix that no public CDN route can resolve.
- **Signed URLs.** Readers get short-lived signed URLs (HMAC-SHA256 with `SEPARE_SECRET_KEY`). They are valid for 5 minutes, or for `ttl` seconds, at most 3600:

  ```http
  GET /p/<project>/v1/assets/private-url/<dataset>/<assetId>
  ```

  ```text
  → { url, expiresAt }
  ```

  An expired link answers `410 url_expired`, a changed one `403 invalid_signature`.

  The file is served with `Cache-Control: private, no-store`, `nosniff` and a sandboxing CSP. Anything but raster images and PDF gets `Content-Disposition: attachment`.
- **Image sizes.** Signed URLs of images take transform parameters after the signature, for example `&w=320&auto=format`. Variants are never cached on the server. See [Private files](images-and-media/other-files-and-privacy.md#private-files).
- **Agents.** The MCP tool `get_asset` with a `private-image-…` or `private-file-…` id returns `{ asset, private: true, url, expiresAt }` for readers.
- **No attaching by id.** A form cannot attach an existing file by id (`422 file_upload_required`). A submitter cannot pull someone else's upload into their submission.
- **Quota.** Attachments count toward the organization's `storageBytes` [quota](organizations.md#quotas-and-usage). A submission whose files would pass it gets `409 quota_exceeded` and stores nothing. The error has `details: { quota: "storageBytes" }` only, with no usage figures. Submissions without files keep working.
- **Studio uploads.** Files uploaded in the Studio into a private document are stored privately too.

## Turn it off

Forms and submissions are the `forms` [module](../self-hosting/modules.md#forms-and-submissions-forms-on-by-default). It is on by default. Turn it off when a server or project has no website forms:

- **For the server:** **Server admin › Modules & plugins**, the MCP tool `update_settings` (`scope: "instance"`, section `modules`), or the CLI:

  ```bash
  npx separe-server instance off forms
  ```

- **For an organization:** **Organization settings › Modules & plugins**, or `PATCH /v1/organizations/:oid/modules` with the body below.
- **For one project:** **Settings › Modules & plugins**, or:

  ```http
  PATCH /v1/projects/:pid/modules
  Content-Type: application/json

  { "modules": { "forms": false } }
  ```

While it is off:

- The intake answers `404 module_disabled`, so the website's forms accept no new submissions. Tell your developers first.
- Submissions, its sidebar count, form settings, the form MCP tools and the form automation triggers are hidden. Submissions routes answer `404 module_disabled`.
- Form types stay in the schema. Members still read the submissions in **Content**, under **Form submissions**, with a notice that the module is off.
- Retention keeps running: submissions past their form's retention period are still deleted.

Turning it on again brings Submissions back with every submission and status.

## Reference

Every route, with its body, its answer and the permission it needs: [HTTP API: Forms and submissions](../reference/http-api/forms.md#forms-and-submissions). The MCP tools: [MCP tools: Forms](../reference/mcp-tools/collaboration.md#forms).

The routes this page uses:

```http
POST  /p/:pid/v1/forms/:dataset/:type        # submit: 201 { ok, id }
POST  /p/:pid/v1/forms/:dataset/:type/test   # a test submission (content:write)
GET   /p/:pid/v1/forms/:dataset              # the forms with counts (content:read)
GET   /v1/projects/:pid/forms/:type          # one form: fields, settings, snippets
PATCH /v1/projects/:pid/forms/:type          # settings; fields on a live schema (schema:write)
POST  /v1/projects/:pid/forms                # create a form on a live schema (schema:write)
```

Reserved input fields: `_page`, `_formTitle`, `_site`, `_lang`, `_captcha`, `_screen` (`"<width>x<height>"`, else `422 invalid_screen`), plus the provider token fields and the honeypot.

### Error codes

When reading a form or its submissions:

- `403`: `form_submissions_forbidden` (`content:read` without `content:private-fields`), `private_type_not_granted` (a type scope that does not name the form).

When creating or changing a form:

- `400`: `invalid_form_fields`, `invalid_form_settings`, `invalid_type_name`;
- `404`: `form_not_found`;
- `409`: `form_type_exists`, `schema_managed_in_code`, `plugin_type`.

When submitting:

- `400`: `captcha_failed`, `bad_request` (a malformed body or `Idempotency-Key`);
- `401`: `token_required`;
- `403`: `forbidden`, `origin_not_allowed`, `write_only_token`;
- `404`: `form_not_found`;
- `409`: `quota_exceeded` (files past the organization's storage quota), `idempotency_in_progress` (the first request with this `Idempotency-Key` is still running);
- `413`: `too_large`, `too_many_files`;
- `415`: `unsupported_media_type`;
- `422`: `unknown_field`, `unexpected_file`, `file_upload_required`, `consent_required`, `validation_failed`, `invalid_screen`, `unknown_site`, `unknown_locale`;
  - a reference field's issues are in the `validation_failed` details: `reference_missing` (unknown, draft or private), `reference_type`, `duplicate_reference`, `max`;
- `429`: `rate_limited`;
- `503`: `captcha_unavailable`.

### Environment

- `SEPARE_SECRET_KEY`: signed URLs and IP hashing.
- `SEPARE_TRUSTED_PROXIES=loopback` (or your proxy's address): use `X-Forwarded-For` from that proxy.
- Your captcha secret variables.
- The email transport variables.
