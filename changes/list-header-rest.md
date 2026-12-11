Summary:
- Tasks: approve or reject several tasks at once after a check that says what happens to each; agents get `decide_task` with `ids` and `dryRun`.
- Lists: Display has Group by and Properties (Tasks, Submissions, the Media list, Trash), and the AI runs and Submissions have a period, all kept in the URL.
- Submissions: All forms searches every form, the form's own fields are filters with counts, and email logs filter by template and recipient.

### Added

- **Bulk decide in Tasks.** In **All** and **Agent drafts**, tick the tasks you may decide (the header checkbox selects all of them), then **Approve** or **Reject**. The confirm step lists each task with what will happen (*The draft is published*) or why it cannot be decided, and skips those; rejecting takes an optional reason. Each task is decided on its own.
- `POST /v1/projects/:projectId/tasks/decide` takes `dryRun` (body or query): it decides nothing and answers each task's `outcome` or error. The answer also has `decision`, `ok` and `failed`. MCP: `decide_task` takes `ids` (up to 100) and `dryRun: true` (read-only, never held by a policy).
- **Group by and Properties** in the list header's **Display**: Tasks › All (kind, who asked, document type), Submissions (status, assignee; form in All forms), the Media **List** layout (kind, usage, month uploaded) and the Trash (type or who deleted it; kind for comments, notes and discussions). **Properties** picks the columns or row details. Both are in the URL (`group`, `props`); **Reset grouping and properties** goes back to the default.
- **The period** on the AI runs list and in Submissions: **Any time** (the default), a preset or a custom range, in the URL. `GET …/ai/runs` and `list_ai_runs` take `from` and `to` (ISO 8601; a bad value answers `400 bad_request` with a hint).
- **Submissions › All forms:** one list of every form you may read, with the search, the period, the status, assignee and follow-up filters, and Group by form. `GET /p/:projectId/v1/forms/:dataset/submissions` answers it (`forms` counts per form); `list_submissions` without a type but with `q` or another filter searches across forms.
- **Filters on a form's own fields** in Submissions: its text and select fields, such as **Topics**, with the count of each value. `GET …/forms/:dataset/:type/submissions` takes `field.<name>=a,b`, `from`, `to` and `facets=1`; the export takes the same filters. `list_submissions` takes `fields`, `facets`, `from` and `to`.
- **Email logs** (the project's, the organization's and the server's): **Template** (the message's tag, with its count over the last 30 days) and, for admins, **Recipient** (an address or a part of one). The log routes take `template` and answer `templates`; `list_email_messages` takes `template` and `recipient`.

### Changed

- The Tasks tabs per kind (Agent drafts, Requests, AI agents, Failed schedules, Automations) have the list header: a search over the tab's rows, the count, **Refresh** and **Copy link to this view**. In **Agent drafts**, the row that counts the drafts holds the select-all checkbox.
- The Trash's comments, notes and discussions use the list header: the search in the URL, the order, the count and **Copy link to this view**.
- The file picker of image and file fields uses the media library's list header (search, Filter with chips, the sort, the count); an image field offers only images and vectors under **Kind**.
- **Calm look, Submissions:** new submissions are bold without a coloured dot (the form's *new* count stays), and one **Assigned to me** view at the top of the forms lists your open submissions across every form (`submissions/all-forms?assignee=me`), in place of a link under each form. Classic is unchanged.
