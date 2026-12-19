---
updated: 2026-12-19
---

# Forms: Submissions

What happens after a visitor submits a form: the **Submissions** queue and how a team works on it, statuses and metadata, notifications by email and webhooks, retention and GDPR.

Defining forms, submitting them and spam protection are on [Forms and private data](../forms.md).

**On this page**

- [Submissions](#submissions)
- [Statuses, sites and submission metadata](#statuses-sites-and-submission-metadata)
- [Notifications: email and webhooks](#notifications-email-and-webhooks)
- [Retention and GDPR](#retention-and-gdpr)

## Submissions

Form submissions have one place in the Studio: **Submissions**.

The generated Structure leaves form types out. A custom [Structure](../structure.md#a-submissions-folder-3-levels) can add a folder of submissions with ordinary items that filter on `_submission.status`.

**Who sees it.** Submissions hold visitors' personal data, so the screen is for roles with `content:private-fields`: owner, admin, developer, editor and contributor. A viewer has no **Submissions** in the sidebar, and its badge and dashboard card count nothing ([Permissions: Form submissions](../../reference/permissions.md#form-submissions)).

**In the sidebar.** **Submissions** appears once the schema has a form type. Its badge counts new submissions over all forms: those in the first status of each form. The same number is `unread` in `GET /p/:projectId/v1/forms/:dataset`. The dashboard's **Submissions** card shows the same number, and the three forms with the most new submissions.

The Submissions screen has three columns:

- **Left:** **All forms** (with more than one form), then the forms with their counts. Each form has a label such as *3 new* (named after the form's first status), then the total. Under a form, **Assigned to me** counts its open submissions assigned to you. **Create a form** is at the bottom while the schema is edited live.
- **Middle:** the status tabs with their counts (**All** first), then the [list header](../studio/lists-and-views.md#the-list-header):
  - the period: **Any time**, a preset or a custom range of when it was received;
  - search;
  - **Filter**: **Assignee** (assigned to me, unassigned or assigned to anyone), **Follow-up** (due) and the form's own text and select fields, such as **Topics** or **Budget**, with the count of each value;
  - **Display**: the sort (received, follow-up date or status), **Group by** (status or assignee) and **Properties** (the details, the excerpt, the received time, the status, the assignee, the follow-up date and the files);
  - **Copy link to this view**.

  Selecting submissions swaps the header for the bulk bar with **Assign…**, **Mark as…** and **Delete**. The export icon downloads CSV or JSON of the filtered list: the search, the period and the field filters too.
  - Each row shows who sent it, the page, the start of the message, the follow-up date, the assignee, the status and when it arrived.
  - New ones are bold, with a dot in the Classic look ([Appearance](../studio.md#appearance-classic-or-calm)); the form's *new* label counts them. Test submissions carry a **Test** label.
  - **Form settings** (the sliders icon) opens the form's settings page (`submissions/<form>/settings`). It has the endpoint and embed code, **Send a test submission**, the protections, the retention, the notifications and the statuses. **Edit settings** changes them, and **Edit fields** the fields while the schema is edited live. The back link returns to the list with its status tab.
- **Right:** the submission. It has a status radio group, the assignee and the follow-up date, metadata (received, heading shown, page, site, origin, received via), field values, consent records, attachments with short-lived links and internal notes.
  - A reference field shows each linked document's title, with a link that opens it. A document deleted since shows **Deleted document**, and an unpublished one **Not published**, each with its id.

### All forms

**All forms** lists the submissions of every form you may read, newest first. Each row names its form. Use it to find a person who wrote to you without knowing which form they used.

- The list header has the period, the search, **Filter** (status, assignee, follow-up) and **Display** (**Group by** form, status or assignee).
- A row opens the submission on the right, as in its form's list.
- Status changes, assigning and deleting several at once are in each form's own list.

The address is `submissions/all-forms`, with the filters as parameters, so a link opens the same search.

### Work on submissions as a team

The Submissions screen is a work queue. Each submission can have someone who handles it, a date to look at it again and notes for the team.

- **Assignee.** Pick a project member under **Assignee**, or select several submissions and choose **Assign…**. Only members whose role may read the form can be assigned. They get an email with a link to the submission, never its content.
- **Follow-up.** Set a date under **Follow up**. On that day the submission shows under **Follow-up due**, until it is resolved or marked as spam.
- **Assigned to me.** The **Assignee** filter of a form's list narrows it to the open submissions assigned to you. **Assigned to me**, at the top of the left column, lists them across every form (`submissions/all-forms?assignee=me`).
- **Notes.** Write what happened (*Called back, sends the specs tomorrow*). Notes stay with your team: the person who sent the form never sees them, and they are erased with the submission. You can delete your own notes; admins can delete any.

Changing the assignee, the follow-up date or a note needs the same right as changing the status (`content:publish`). They are kept with the status in `_submission`, so queries see them:

```groq
*[_type == "contact" && _submission.assignee == $me && _submission.status != "resolved"]
```

An [automation](../automations.md) with the trigger `submission.assigned` runs when a submission gets a new assignee, for example to post it to the assignee's chat.

An automation can also do the triage: its [`submission.update`](../automations/flows.md#triage-a-submission) step sets the status, the assignee, the follow-up date and a note. Route each request to the right person as it arrives, for example a viewing request to the listing's agent ([Real estate](../real-estate.md#viewing-requests-to-the-agent)):

```json
{
  "id": "route",
  "type": "submission.update",
  "with": {
    "id": { "expr": "$trigger.documentId" },
    "assignee": "sales@example.com",
    "followUp": "P2D"
  }
}
```

The assignee is a member's user id or email address. Agents and the API take an email address too.

Keyboard: <kbd>j</kbd> / <kbd>k</kbd> to move, <kbd>x</kbd> to select, <kbd>1</kbd>–<kbd>9</kbd> to set a status, <kbd>/</kbd> to search.

### A submission in the editor

**Open in editor** (an open submission's header) shows the submission as a form of fields, with the same status switcher under the header. A submission holds a visitor's personal data and never reaches a website, so the editor leaves out what is for website content:

- no **Publish**, release picker, **Schedule…** or **Unpublish**;
- no ✨ AI actions on the document or its fields, and no saved AI actions or **Delegate** in ⌘K;
- no SEO analysis, sites picker or preview.

Your edits are saved as a draft, as for any document. **Apply changes** in the footer makes them the submission; **Discard changes** in the footer's **⋯** drops them. Both need `content:publish`, like changing the status.

### Add a submission by hand

A booking taken by phone or at the front desk can go into Submissions too, when the form allows it.

1. Turn on **Project admins can add a submission by hand** in **Schema › the form › Settings › Submissions**. In code, set `studioCreate: true` in `defineForm`; agents send `studioCreate: true` with `update_form`, or `form.studioCreate` with `upsert_type`.
2. A project admin opens the form in **Submissions** and clicks **+** (*Add a submission by hand*) in its header. The new submission opens in the editor.
3. Fill it in and click **Add submission** in the footer. It lands in the form's list in the first status, with **Received via** *API / Studio* (`_submission.via` is `api`).

Only project admins see the button. On the server, the rule is wider: a new document of a form type that does not come through its form is refused with `403 submission_create_denied` for everyone but project admins, in the Studio, the data API and MCP alike. The form endpoint, **Send a test submission** and write-only tokens are not affected, and editors still edit and triage existing submissions. Admins can create them through the API whatever the option says, for imports and copies.

### Try it in the demo

The [demo project](../../getting-started/demo/what-the-demo-shows.md#forms) has seven forms with 45 submissions over the last five weeks. Sign in as `demo@example.com` and open **Submissions**:

1. The sidebar badge counts the 16 new submissions. On the left, each form shows its own *new* label and total.
2. Open **Quote requests**. The tabs **New**, **In progress**, **Resolved** and **Spam** all have submissions. New ones are bold with a dot.
3. Search for `tatra`. The tab counts change to the one match.
4. Open *Novak & Partners*. The services are a multi-select; the consent text is stored under **Consent**.
5. Open **Job applications** and *Sofia Rossi*. Her CV is a private PDF with a link that is valid for five minutes.
6. Open **Event registrations** and *Laura Meier*. **Event** links to the *Content Summit 2026* page: the event page sent its own id in a hidden input ([Link the document the page shows](../forms.md#link-the-document-the-page-shows)).
7. In a form's header, **Export** downloads CSV or JSON of the form's submissions (the open tab's status). **Form settings** opens the form's settings page: the endpoint, the protections, the retention and who is notified.
8. In an open submission's header, **Export** downloads just that submission as CSV or JSON, and **Open in editor** opens it in the editor, with **Apply changes** instead of **Publish**.
9. Under a form, **Assigned to me** lists the submissions in progress: they are assigned to you, with follow-up dates. Add the filter **Follow-up** › **Follow-up due** for the overdue one and the one due today, and open *Peter Smith* to read its internal note.
10. Open **Newsletter signups** and add the filter **Topics** › **Events**: each value shows how many signups picked it. Pick **Last 30 days** in the period.
11. Open **All forms** and search for a sender's name: the rows come from several forms. In **Display**, group them by form.
12. Open **Consultation requests**: it allows a submission added by hand, so its header has **+** for the project owner. Add a booking taken by phone ([Add a submission by hand](#add-a-submission-by-hand)).

### Agents and submissions

To define and set up forms, see [Let an agent set up your form](../forms.md#let-an-agent-set-up-your-form). Agents with `content:read` that may read the form type also work on the submissions. Treat the output of these MCP tools as personal data.

- `list_submissions`: summaries, or the newest submissions by type, status, assignee (`"me"`, `"none"`, `"any"` or a user id), follow-up (`due: true`), the period (`from`, `to`) and the form's fields (`fields`, with `facets` for the counts). Without a type, `q` or another filter searches every form. Hashed IPs and user agents are left out. With the client details module, `_client` has the browser, system, device, country and screen size, never the address.
- `update_submission_status`: the status, the assignee (a user id, a member's email address, `"me"` or `null`) and the follow-up date. Needs `content:publish`.
- `add_submission_note`: an internal note. Needs `content:publish`.

## Statuses, sites and submission metadata

**Statuses.** Each form has its own statuses, from the `statuses` [setting](../forms.md#form-settings).

**Metadata.** The site may send `_page` (a path or URL) and `_formTitle`, the heading the visitor saw above the form. `_formTitle` is useful when one page has several forms. Every submission carries plain, queryable metadata:

```json
"_submission": {
  "status": "new",
  "receivedAt": "2026-11-06T10:00:00.000Z",
  "formTitle": "Write to us",
  "page": "/contact",
  "origin": "https://www.example.com",
  "userAgent": "…",
  "ip": "8686772d…",
  "via": "anonymous",
  "consents": [{ "field": "consent", "text": "I agree …", "acceptedAt": "…" }],
  "files": ["private-file-…"]
}
```

`via` is `anonymous` (a public form post), `token` (your server) or `api` (an editor, an agent or a test submission).

Query it like any field:

```groq
*[_type == "contact" && _submission.status == "new"] | order(_submission.receivedAt desc)
```

```groq
*[_type in ["contact", "consultation"] && _submission.receivedAt > "2026-11-01"]
```

Documents of a form type created any other way (Studio, API, write-only tokens) get `_submission` stamped by the server too. They show up in Submissions with the first status. Write-only tokens can never set it themselves.

**Multisite.** On a site-scoped form (`siteScoped: true`), send `_site: "<site id>"` to record which website the form was on (`_sites`). Without it, the submission belongs to all sites. An unknown site answers `422 unknown_site`. Form types with `i18n: 'document'` accept `_lang`.

## Notifications: email and webhooks

### Email

The `notify` [setting](../forms.md#form-settings) lists recipients, at most 50. For more people, use a mailing list address.

- Messages go through the project's [email settings](../../self-hosting/email.md), or the server's transport when the project inherits it.
- They use the project's branding and contain the field values and a link into Submissions. A reference shows the document's title and id.
- Set `notifyIncludeData: false` to send only the link.
- Each notification is in the [email log](../../self-hosting/email.md#the-email-log), with source `form` and a link to the submission. Its body is visible only to people (and tokens) that may read that submission type.
- With the `log` transport, Separe logs only the envelope, never the submission, because logs are not a place for personal data. In development, the dev inbox keeps the whole message on your server.

### Webhook event `submitted`

Subscribe a webhook to `submitted` (**Settings › API › Webhooks**) to push new submissions to a CRM or Slack.

- The body is the webhook projection applied to the submission, for example `{_id, _type, name, email, "page": _submission.page}`.
- It is HMAC-signed like every webhook.
- `notifyWebhook: false` turns the event off for one form.
- The webhook itself (its URL, the address checks and the signing secret) is set once per project, not per form.

### Other events

`published`, `unpublished` and `deleted` events of private documents only go to webhooks with **Include private documents** switched on:

- a status change in Submissions, or an edit, is `published`;
- deleting a submission, or its erasure after the retention period, is `deleted`. Its private files send nothing.

On all other webhooks, projections dereference private documents to `null`.

### Activity and live updates

A submission is a content write like any other, so it shows up in the same places:

- **Activity:** one `document.created` event per submission, by an `anonymous` actor (or the token that sent it). Like every private document, it has no title. It also has no IP address and no user agent, because the form never stores them. Status changes and deletions in Submissions are events of the person who made them.
- **Live updates:** the Submissions screen of people who may read the form type updates at once, also after status changes and deletions. Anonymous readers and tokens without read access never hear of it ([Live content](../live-content.md)).
- **Plugins:** hooks see submissions only when the plugin is configured with `includePrivate: true` ([Private documents in hooks](../../reference/plugin-api/options-and-hooks.md#private-documents-in-hooks)).

### Create documents from submissions

An [automation](../automations.md) with the trigger `form.submitted` can create a document of your own type for each new submission, such as a support ticket or a sales lead. Use the `content.create` step.

- Make that type private too (`visibility: 'private'`), so it stays out of public reads like the submission.
- Point at the submission with a **weak** reference. The form's retention or a GDPR erase can then delete the submission while your document stays.

### Hand sign-ups to a newsletter service

A newsletter form in Separe collects the address; the newsletter service you use sends the confirmation email (double opt-in), handles unsubscribing and sends the campaigns. An [automation](../automations.md) passes each new submission on. Separe sends no confirmation email of its own.

The example uses MailerLite. Any service with an HTTP API works the same way.

1. Store the API token as a secret, limited to the service's host. The value is the whole header, `Bearer` included:

   ```bash
   curl -X PUT "$SEPARE/v1/projects/$PROJECT/automation-secrets/MAILERLITE_AUTH" \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{ "value": "Bearer <MailerLite API token>", "hosts": ["connect.mailerlite.com"] }'
   ```

   Or set it in the Studio under **Automations › Secrets**.

2. Save the automation as `automations/newsletter-to-mailerlite.json`. Replace the group id with your MailerLite group:

   ```json
   {
     "id": "newsletter-to-mailerlite",
     "title": "Newsletter sign-ups to MailerLite",
     "trigger": { "type": "form.submitted", "form": "newsletter" },
     "steps": [
       {
         "id": "subscribe",
         "type": "http.request",
         "retry": { "attempts": 4 },
         "with": {
           "method": "POST",
           "url": "https://connect.mailerlite.com/api/subscribers",
           "headers": {
             "authorization": { "secret": "MAILERLITE_AUTH" },
             "accept": "application/json"
           },
           "json": {
             "expr": "{ \"email\": $trigger.submission.email, \"groups\": [\"123456789\"] }"
           }
         }
       },
       {
         "id": "mark",
         "type": "submission.update",
         "with": { "id": { "expr": "$trigger.documentId" }, "status": "subscribed" }
       }
     ]
   }
   ```

3. Add `"enabled": true` to the file, so the deploy turns it on. Then check it and save it:

   ```bash
   npx separe deploy --only automations --dry-run
   npx separe deploy --only automations
   ```

What to know:

- **Double opt-in** is a setting of the service. In MailerLite, turn it on for subscribers added through the API, or the address is subscribed without a confirmation.
- **The status** `subscribed` must be one of the form's [statuses](#statuses-sites-and-submission-metadata). It shows in Submissions which sign-ups reached the service. A failed run leaves the submission as it was, and the run is listed under **Automations › Runs**, where you can retry it.
- **Consent.** Keep the consent checkbox as a required field of the form, so the submission records it.
- **The submission stays in Separe** until its [retention period](#retention-and-gdpr) ends. Erasing a person there does not erase them in the service.

## Retention and GDPR

- **Backups.** Exports and snapshots include private documents and their files, so restores are complete.
  - The export manifest lists `privateTypes`. Treat such archives as personal data.
  - On import or restore, private files go back into the private store and are never served publicly.
- **Data minimisation.** The IP address is never stored. `_submission.ip` is an HMAC-SHA256 of the IP keyed with `SEPARE_SECRET_KEY`, scoped per project. It is enough to spot repeat senders, but not reversible without the key. User agents are truncated. Captcha tokens and honeypot values are discarded.
- **Client details.** With the optional [client details module](../client-details.md) and its forms area on, a submission also gets the browser, operating system, device type and country, the screen size the website sends, and the IP address truncated (the last IPv4 octet and the last 80 IPv6 bits dropped) or as a keyed hash. The full address is never stored, with the module or without it. These details are kept apart from the document (not in its history, webhooks or GROQ) and deleted after the module's retention (default 90 days).
- **Consent.** Boolean fields with `options.consent` must be accepted. The exact consent text and time are stored with the submission.
- **Retention.** With the `retentionDays` setting, a daily job erases older submissions. It also runs in archived projects and in projects of a suspended [organization](../organizations.md#suspending-an-organization), which are otherwise read-only.
- **Erasure.** Deleting in Submissions (or by retention) is real erasure. It removes the published and draft document, their revision history, the payloads of the transactions that wrote them, and private files no other document uses. Each erasure is recorded in the audit log as a count, never with content.
- **Access and export requests.**
  1. Find a person's data with a query:

     ```groq
     *[_type == "contact" && email == $email]
     ```
  2. Export it from Submissions (CSV or JSON, filtered by status). With client details, the export has their columns (`client.*` in CSV, `_client` in JSON).
  3. Delete it. Its client details go with it.

  CSV exports neutralise spreadsheet formulas (`=…`, `+…`, `@…`).
- **Secrets.** Set `SEPARE_SECRET_KEY` (32+ random characters) in production. Without it, Separe generates one in `data/secret.key`. Changing the key invalidates signed URLs and changes future IP hashes.

For personal data in the rest of the project (logs, retention, the services you turn on), accessibility and AI disclosure, read [Compliance](../compliance.md).
