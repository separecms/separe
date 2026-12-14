Summary:
- Form submissions live in **Submissions** only: the demo's Content structure no longer lists them under **Form submissions**, and a submission opened in the editor has **Apply changes** instead of Publish, with no release picker, scheduling or AI. A form can let project admins add a submission by hand (`form.studioCreate`, a switch in the type builder).
- The editor hides the sites picker (the globe) on private types and on types without a URL, and the publish date field where the footer's date control already shows it.
- Breaking: a new document of a form type that does not come through its form (the data API, actions, MCP) needs a project admin (`403 submission_create_denied`).

### Added
- `form.studioCreate` (default `false`): project admins see **+** (*Add a submission by hand*) in a form's Submissions header; the submission opens in the editor and **Add submission** puts it in the list. Set it in the type builder (**Settings › Submissions**), in `defineForm`, with `update_form` / `PATCH /v1/projects/:pid/forms/:type` (`studioCreate`, a schema change) or `upsert_type`. Meta-validation requires a boolean.
- Demo: **Consultation requests** allows a submission added by hand.

### Changed
- The editor of a form type: **Apply changes** (or **Add submission** for a new one) in place of Publish; no release picker, **Schedule…**, **Unpublish**, **Duplicate** (unless the person may add submissions), ✨ actions on the document or its fields, or saved AI actions and **Delegate** in ⌘K. Edits stay a draft until applied.
- The sites picker (the globe in the editor header) shows only on website content: not on private types, and not on a type without a URL in a project that gives its types URLs (Settings › Languages & URLs).
- The publish date field (`options.dates.published`) is not repeated in the form while the footer's date control shows it; a validation issue on it opens that control. A release's version and a translation whose date is a synced copy keep it as a field.
- Content lists: **New** for a form type shows only to project admins and only when the form has `studioCreate: true`.
- The demo's Content structure leaves the seven forms to Submissions; the Next.js example's `separe.structure.ts` follows.

### Security
- Creating a document of a form type outside its form is refused for everyone but project admins (`403 submission_create_denied`, with a hint to the form endpoint and `send_test_submission`). The public form endpoint, test submissions, write-only tokens and the Trash are not affected, and editors still edit and triage existing submissions.

### Upgrade notes
- A script, automation or agent that created form submissions with `create_document`, a `create` mutation or the `sanity.action.document.create` action under a credential without `admin` now gets `403 submission_create_denied`. Send them through the form endpoint (`POST /p/<project>/v1/forms/<dataset>/<type>`, with a write-only token for server-side posts), or use an admin credential for imports.
