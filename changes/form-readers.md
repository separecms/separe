Module: forms
Summary:
- Breaking: form submissions are visitors' personal data, so reading or writing them needs the permission `content:private-fields` as well as `content:read`. Viewers no longer read them; custom roles and tokens need the permission added.

### Upgrade notes

- **Who loses submissions:** viewers, viewer tokens and every custom role or token with `content:read` but without `content:private-fields`, also when its type scope names the form. Owners, admins, developers, editors and contributors keep them, and so do admin tokens and agents with the default contributor role.
- **What to do:** add `content:private-fields` to the custom roles (**Settings › Members › Roles**, the **Private fields** box) and tokens (**Settings › API › Tokens**, or `PATCH /v1/projects/:pid/tokens/:id` with `permissions`) that read submissions: a CRM sync, an export, a triage agent. Keep their type scope as it is. Never give it to a website's read token.
- **What they get without it:** no forms in Submissions and no form tools over MCP; queries, documents, history, exports and the activity log leave the submissions out; the form and its submissions answer `403 form_submissions_forbidden`.
- **Automations:** an automation with a form trigger (`form.submitted`, `submission.status`, `submission.assigned`), a `waitFor` on one of them or a `submission.update` step needs `content:private-fields`. The credential the server made on enable gets it within a minute of the upgrade, when the person who enabled the automation holds it (recorded as `automation.enabled` with `runAsAdded`). If that person does not, the runs fail with `form_submissions_forbidden`: a person who holds the permission enables the automation again. A chosen `runAs` token needs the permission added by hand.
- **Plugin jobs** that read a submission declare `permission: 'content:private-fields'` (a job scheduled from the form intake then reads content too).
- The intake does not change: visitors' submissions and write-only form tokens (`content:create`) work as before.

### Changed

- Form submissions (the documents of form types) need `content:private-fields` besides `content:read` on every read path: GROQ (`*`, by id, `->`, `references()`, `count()`, sub-queries), documents by id, history, search, the activity log, the Trash, exports, backlinks, dataset counts, releases, MCP tools and AI runs. Other private types, such as a handbook, keep needing `content:read` only.
- A write to a form type by a writer without `content:private-fields` is refused; a submission it cannot read does not exist for it.
- Form uploads in **Media › Other files** and the bodies of form mails in the email log follow the same rule.
- Automations add `content:private-fields` to what they need for form triggers, waits on them and `submission.update`.
- The Studio hides **Submissions** for roles without the permission and says why on the screen.
- `get_project_context` names the forms such a credential misses in `privateContent.needsPrivateFields`; `tool_not_granted` for a forms tool names the permission.
- Demo: the *Form export* token holds `content:private-fields`; the viewer Inês has no Submissions.

### Added

- Error code `form_submissions_forbidden` (403) with `details.type`, `details.required: "content:private-fields"` and a hint.
- Docs: [Permissions › Form submissions](docs/reference/permissions.md#form-submissions).
