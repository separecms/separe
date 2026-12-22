---
updated: 2026-12-21
---

# Compliance

What Separe does for a website's compliance work in the EU, and what stays with you:

- [Personal data (GDPR)](#personal-data-gdpr): forms, consent, retention and erasure, other logs, the services you turn on.
- [Accessibility (EAA)](#accessibility-eaa): alt text, captions and transcripts, and what to audit on the website.
- [AI transparency (EU AI Act)](#ai-transparency-eu-ai-act): the `_ai` stamp, human review before publishing, and the disclosure line on the website.

This page describes features, not legal duties. Check what applies to your site with your legal team.

Separe is self-hosted. Content, submissions and logs stay in your database and your storage. Nothing is sent to a third party unless you turn on a service that does ([Services you turn on](#services-you-turn-on)).

## Personal data (GDPR)

### Forms

Website forms are where most personal data arrives. Define them with `defineForm` ([Forms](forms.md)):

```ts
import { defineForm } from 'separe/forms'

export const contact = defineForm({
  name: 'contact',
  title: 'Contact requests',
  fields: [
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'message', type: 'text', title: 'Message', required: true, max: 5000 },
    {
      name: 'consent',
      type: 'boolean',
      title: 'I agree that my details are kept for one year to answer my request.',
      consent: true,
    },
  ],
})
```

Then set the form's settings in **Submissions › the form › Form settings**, or with `update_form` ([Form settings](forms.md#form-settings)):

```json
{ "retentionDays": 365, "notifyIncludeData": false, "origins": ["https://www.example.com"] }
```

What Separe does with a submission:

- **Private storage.** Submissions are a private type. Websites, the public API, search and caches never return them. Only roles that may read the form see them in Submissions.
- **Consent.** A field with `consent: true` must be accepted. The exact consent text and the time are stored with the submission.
- **Retention.** With `retentionDays`, a daily job erases older submissions. Match the period to the consent text.
- **A whole project.** A deleted project can be restored for 90 days, so its personal data is still there. An erasure request needs [Delete for good](projects.md#delete-for-good), with the project's snapshots. Backups of the whole server hold it until they expire.
- **Real erasure.** Deleting in Submissions, or by retention, removes the document, its drafts, its revision history, the stored transaction payloads and its private files. The activity log records a count, never the content.
- **Less in mailboxes.** `notifyIncludeData: false` sends notification emails with a link to the Submissions screen and no field values.
- **No IP addresses.** A submission keeps a keyed hash of the sender's IP, enough to spot repeat senders. User agents are truncated. Captcha tokens and honeypot values are discarded. The IP address is never stored.
- **Client details, when you turn them on.** Optional [client details](client-details.md) add the browser, system, device type, country and screen size to submissions, and the IP address truncated or hashed, never in full. They are off by default. Separe keeps them apart from the submission and deletes them after their retention (default 90 days, the server's setting is the maximum). Say so in your privacy policy when you turn it on.

Requests from a person (access, export, erasure):

1. Find their submissions:

   ```groq
   *[_type == "contact" && email == $email]
   ```

2. Export them from Submissions, as CSV or JSON. Client details, when recorded, are in the export.
3. Delete them in Submissions. Their client details go with them.

Details: [Retention and GDPR](forms/submissions.md#retention-and-gdpr).

### Retention of everything else

One list in **Settings › Data retention** shows everything the project deletes by age, with its period:

- the activity log, the analytics request log, the email log, the AI log and conversations;
- revision history, the Trash, trashed comments and trashed discussions (while the Discussions module is on);
- webhook deliveries, automation runs and form submissions.

Agents and scripts read and change the periods over HTTP ([Data retention](../reference/http-api/documents.md#data-retention)):

```http
GET   /v1/projects/:pid/retention
PATCH /v1/projects/:pid/retention
```

What each log keeps about people:

- **Activity log.** Who changed what. IP addresses are truncated by default, and an instance admin can cap them for every project ([Privacy](activity.md#privacy)).
- **Client details.** With [client details](client-details.md) and their security area on, the device and country of activity entries, the country of sessions and the client of each token's last use. Kept for the client details retention, in the activity export, and deleted with the account, the project or the organization ([Retention, export and erasure](client-details.md#retention-export-and-erasure)).
- **Analytics.** The request log's IP mode decides what is stored. With `full`, say so in your privacy policy ([Privacy](../self-hosting/analytics.md#privacy)).
- **Photos.** GPS location, serial numbers and owner names are removed from uploaded images, because originals are public ([Photo metadata](images-and-media/other-files-and-privacy.md#photo-metadata)).
- **Backups.** Exports and snapshots include private documents and their files. Treat archives as personal data.

### Services you turn on

By default the server calls no outside service with content or personal data. These do, once you set them up:

- **An AI provider** (Anthropic, OpenAI, OpenRouter or another endpoint), for AI actions, the assistant, translation and alt text. A local model keeps everything on your network ([Server AI](ai.md)).
- **An email provider**, for notifications and form emails ([Email](../self-hosting/email.md)).
- **A captcha provider** (Turnstile, hCaptcha, reCAPTCHA) on forms that use one ([Captcha per provider](forms.md#captcha-per-provider)).
- **Object storage or a CDN** for media, when you configure one ([Storage](../self-hosting/storage.md)).
- **Address search** in map fields, which uses OpenStreetMap's public Nominatim unless an instance admin picks another geocoder or turns it off in Server admin › Site address › Address search ([Maps: address search](maps.md#address-search)).

List the ones you use in your privacy policy and your records of processing.

## Accessibility (EAA)

The European Accessibility Act has applied since 28 June 2025. For most consumer websites it means WCAG 2.1 AA. Separe holds the content, and the website renders it, so both have a part.

What Separe gives you:

- **Alt text.** A project policy can make alt text required for every image: publishing fails until each image, or its asset, has one ([Alt text policy](images-and-media.md#alt-text-policy)). Media has a **Missing alt text** filter, and AI fills missing alt text of a selection in every language ([AI for images](images-and-media/library.md#ai-for-images)).
- **Alt text per language.** `separe::imageAlt(image, $lang)` returns the right text for the page's language. Decorative images keep `alt=""` on the website.
- **Captions and transcripts.** Video fields hold WebVTT captions and subtitles (`separe::videoTracks()`). Audio and uploaded video get a transcript, made with AI and corrected in the Studio, that websites render as WebVTT ([Video](images-and-media/video-and-audio.md#video), [Transcripts](images-and-media/video-and-audio.md#transcripts)).
- **Structured rich text.** Portable Text stores headings, lists and links as structure, not styled HTML, so the website renders real `<h2>`, `<ul>` and `<a>` elements.
- **Language of the content.** Each document and each localized value knows its language, so the website can set `lang` on the page and on passages.

What Separe does not check yet:

- heading order in rich text, vague link text ("click here"), tables without headers, images of text.

Until it does, put the rules in your [instructions](ai-instructions.md) for AI writing, and in field descriptions for editors.

What you audit on the website:

- the rendered pages, with an automated checker and a manual keyboard and screen-reader pass;
- colour contrast, focus, forms and error messages, which the website's code owns.

## AI transparency (EU AI Act)

Article 50 of the EU AI Act has applied since 2 August 2026. Among other things, AI-generated text published to inform the public on matters of public interest must be disclosed, unless a person reviewed it and holds editorial responsibility. AI-generated or manipulated images that look real have disclosure duties too.

Separe records which documents an AI agent wrote or changed and whether a person reviewed them, on the document itself (`_ai`):

- **The `_ai` stamp** on every version an AI agent wrote or changed: created or changed by AI, when, and when a person reviewed it. A website turns it into a disclosure line with `separe/ai-disclosure`, and the SEO plugin adds `digitalSourceType` to the page's structured data.
- **A type rule:** `ai: { requireHumanReview: true }` publishes AI-written content only after a person reviewed it, on every publish path.
- **Document history, the activity log, the AI log and All tasks** show which agent wrote what, with which model, and which person reviewed or published it.

Images from the AI Assets plugin are recorded in the AI log. Mark them in the asset's description or credit when you publish them.

Read [AI disclosure and human review](ai-disclosure.md) for what counts as an AI write and as a review, the Studio badge, the website helper and what Separe does not do.

## See also

- [Forms](forms.md)
- [Access control](access-control.md): roles, private types and private datasets
- [Security](../self-hosting/security.md): authentication, headers, the SSRF guard and the production checklist
- [Content review dates](content-review.md): owners and review dates for policy pages
- [AI disclosure and human review](ai-disclosure.md)
