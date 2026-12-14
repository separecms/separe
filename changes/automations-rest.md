Summary:
- Automations start from templates: New automation › From a template, and `create_automation_from_template` over MCP, with this project's types and forms filled in and a test run before saving (TES-774).
- Versions say what changed in words and roll back to a new draft version; runs show retried attempts, onError fallbacks and why a Wait for step waits; each step has Retry from here.
- A failed run is the activity entry `automation.run.failed`, which the Notifications module can send to chat or SMS.

### Added

- **Automation templates** (TES-774): notify on publish, approve before publishing, unpublish after a date, a weekly digest, translate on a flag, email form submissions, remind about unanswered submissions, and the research-write-review team. They are the workflow recipes that make an automation: one catalog and one installer.
  - Studio: **New automation › From a template**: the cards, each template's settings with the project's defaults, a live preview with the validation and a test run on the newest matching document, **Create draft**.
  - HTTP: `GET /v1/projects/:pid/automations/templates`, `POST /v1/projects/:pid/automations/templates/:templateId` (`params`, `id`, `title`, `test`, `dryRun`). Errors `422 invalid_template_params` and `409 automation_exists`.
  - MCP: `list_automation_templates`, `create_automation_from_template`.
  - The first version of an automation made from a template is noted *From the template "…"*; the activity log records `automation.created_from_template`.
- **Version diff and rollback**: `GET …/automations/:id/diff?from=&to=` and `compare_automation_versions` say what changed (steps added, removed and changed with their fields, the trigger, the order, the settings) and sum it up in a line. `POST …/automations/:id/versions/:version/restore` and `restore_automation_version` (with `dryRun`) save an earlier version as a new draft version noted *Restored from version n*; the activity log records `automation.version_restored`. Error `409 no_active_version`.
  - Studio: the Versions tab shows the changes in words above the line diff and each version's note; **Restore as new draft** asks first and saves on the server.
- **Failure visibility**: a step that is retried has `retry` (the next attempt) and `retries` (the failed attempts, with their errors); a failed step that `onError` handled has `fallback`. The run page shows them as badges and an **Attempts** list.
- Every failed or timed-out run (not dry runs) records the activity entry `automation.run.failed` with the automation, run, step and error code, from the same place as the failure alerts.
- **Why a Wait for step waits**: a waiting run's `waiting.event` has the filter and the events of that type the filter turned down (`misses`, with the last one's checks); the step's output has `why` (matched with the checks, or why it timed out). Dry runs say `no_sample` or `filter_false`, and a sample event the filter refuses no longer wakes the step.
- Studio: **Retry from here** on each step of an ended run, with a confirmation.
- The demo: *Take past events offline* (from a template, with a restored version) and *Take a page offline* (a run with a fallback and a failed run).

### Changed

- The automations dry run of a `waitFor` step checks the step's `filter` against the sample event, as a real run does.
