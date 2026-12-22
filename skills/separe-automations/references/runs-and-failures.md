# Changing, running and fixing automations

Editing an existing automation, starting and cancelling runs, explaining failures and failure alerts. Guide: [Runs](../../../docs/guides/automations/runs-and-security.md#runs), [Failure alerts](../../../docs/guides/automations/runs-and-security.md#failure-alerts).

## Change an automation

1. `get_automation` (with `versions: true` to see history). Edit the `draft` you got, not a remembered copy.
2. Validate, dry-run, then `upsert_automation` with `ifVersion` (the `draftVersion` from `get_automation`) so you never overwrite someone's edit; on `version_mismatch`, read it again and reapply your change.
3. Saving does not change what runs: the enabled version keeps running until `set_automation_enabled` with `enabled: true`.
4. What changed, and rollback: `get_automation_version_diff` (`fromVersion`, `toVersion`: a number, `draft` or `active`) says it in words, for the user or to explain why two runs differ. `restore_automation_version` with `dryRun: true` shows what a rollback changes; without it, the old version becomes a new draft version (enable it to make it run).
5. `set_automation_enabled` with `enabled: false` stops new runs. Deleting is `call_api` `DELETE /v1/projects/<project>/automations/<id>` with `confirm: true`, only on the user's explicit request. Prefer disabling.

## Runs

- `list_automation_runs` (`id`, `status: ["failed"]`, `documentId`) and `get_automation_run` show every step's input (secrets redacted), output and error with a hint.
- `run_automation` starts a real run of an enabled `manual` or `mcp` automation; it really performs the steps. Use it only when the user asks; test with `test_automation`, or the same call with `dryRun: true` (the saved draft, without side effects; needs `automations:write`).
- `cancel_automation_run` stops a queued, running or waiting run and cancels its open approval tasks. Finished steps are not undone.
- A `waiting` run says what it waits for: `waiting.kind` is `delay` (a time or a retry), `approval` (`waiting.taskId`: see it with `list_tasks`, id `step:<taskId>`) or `event` (a `waitFor` step). Explain it to the user instead of cancelling it.
- Why a `waitFor` waits: `waiting.event` has the `filter` and `misses` (how many events of that type the filter turned down, and the last one's checks in `misses.last.explain`). When the step ends, its `output.why` says whether an event matched or why it timed out ([Why a wait goes on](../../../docs/guides/automations/runs-and-security.md#why-a-wait-goes-on)).
- Retries and fallbacks: a step's `retry` (the next attempt, while it waits) and `retries` (the failed attempts before), and `fallback` when its `onError` let the run go on.

## Fix a failed run

1. Find it: `list_automation_runs` with `status: ["failed"]`, or the alert's `lastRunId`.
2. `get_automation_run`: explain the failing step and its error to the user in plain words. When a branch went the wrong way, the `if` or `filter` step's `output.explain` lists each check of the condition with the values it read ([Why a condition matched](../../../docs/guides/automations/runs-and-security.md#why-a-condition-matched)).
3. Fix the definition (validate, dry-run, save, enable) or the data.
4. `retry_automation_run` from the failed step, or from an earlier one with `fromStep`. The steps before it keep their outputs (`kept: true` in the new run, which has `retryOf`); a step inside an `if` or `switch` branch keeps the branch, and one inside a `forEach` or `parallel` runs the whole step again. Retrying from an approval step creates a new task.

A step outside the automation's run-as permissions fails at run time; `needs` from `upsert_automation` with `dryRun: true` tells you what it requires.

## Failure alerts

- Ask whether people should hear about failures, and add `settings.alerts` when they should: `{ "afterFailures": 3, "notify": { "roles": ["admin"] }, "webhook": "https://…" }`. The alert opens on the N-th failed run in a row, emails once (project members by role or user id) and resolves on the next success. Dry runs and cancelled runs do not count.
- A `webhook` is signed with the automation secret `ALERTS_WEBHOOK_SECRET`; validation warns `alert_secret_missing` until a person sets it under Automations › Secrets. The webhook's host must be one of that secret's allowed hosts.
- `secret_host_not_allowed`: a step would send a secret to a host the secret does not allow (`details.secret`, `host`, `allowed`). Validation warns about literal URLs. Ask a person to add the host under Automations › Secrets; never work around it.
- `paused` on an automation (`run_as_owner_removed`, `run_as_owner_demoted`): the person who enabled it lost access (or lacks `content:private-fields`, which a form automation needs), so Separe disabled it and told the project admins. `run_as_credential_lacks_permission`: its chosen `runAs.credential` lost a permission the steps need; a person grants it to the token (or removes `runAs.credential`) before an admin enables it again.
- `422 run_as_forbidden` on enable: the chosen `runAs.credential` lacks `details.required` on `details.dataset` (form triggers need `content:private-fields`). Do not retry: ask a person to grant it to the token, or omit `runAs.credential` so Separe creates the credential. Only a project admin can enable it again (`403 automation_paused` for anyone else); tell the user instead of retrying.
- `list_automations` shows failing automations: `alert` (open or acknowledged) with `failures`, the error and `lastRunId`. Open the run with `get_automation_run`, explain the failing step, propose the fix.
- `call_api` `POST /v1/projects/<project>/automation-alerts/<automationId>/acknowledge` tells the team someone is on it. Do it only when the user asks or you are actually fixing it; it sends nothing, and the next successful run resolves the alert anyway. `no_open_alert` means there is nothing to acknowledge.

## Approval tasks

Approvals are for people. `list_tasks` with `kind: ["automation_step"]` lists them. `decide_task` works only when the approval step sets `allowAgents: true` (otherwise `approval_needs_person`); even then decide only when the user explicitly asks you to, and pass their reason as `comment`. Guide: [Who decides](../../../docs/guides/approvals.md#who-decides).

## HTTP recipes

Actions without a tool of their own, as the arguments of `call_api`. `"confirm": true` belongs in the call once the user agreed.

- Delete an automation (its runs stay in the history): `{ "method": "DELETE", "path": "/v1/projects/<project>/automations/<id>", "confirm": true }`
- Store a secret the user gave you for the steps that name it (they can also set it under Automations › Secrets): `{ "method": "PUT", "path": "/v1/projects/<project>/automation-secrets/<name>", "body": { "value": "<secret>", "hosts": ["api.example.com"] } }`
- Remove it: `{ "method": "DELETE", "path": "/v1/projects/<project>/automation-secrets/<name>", "confirm": true }`
- Acknowledge a failure alert: `{ "method": "POST", "path": "/v1/projects/<project>/automation-alerts/<automation id>/acknowledge" }`
