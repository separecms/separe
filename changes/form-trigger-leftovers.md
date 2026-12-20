Summary:
- Fix: form automations no longer drop submissions without a record right after a server start, or when their chosen run-as credential lacks `content:private-fields`: Separe runs the run-as check at once, refuses such a credential on enable, and pauses the automation when it loses the permission later (`run_as_credential_lacks_permission`).

### Fixed

- **Automations:** a form trigger, or a `waitFor` on a form event, that meets a submission its run-as credential cannot read runs the run-as check at once (before the first periodic check after a server start), then evaluates the event again. The check gives the credential the permission or pauses the automation with the reason; a credential that still cannot read it fails the run with `form_submissions_forbidden`. Nothing is skipped without a record.
- **Automations:** a chosen `runAs.credential` is checked itself, in the trigger's dataset. Enabling refuses one that lacks a permission the steps need (`422 run_as_forbidden`, now with `details.dataset` and `details.credential`; form triggers need `content:private-fields`), and saving warns with the same code. When the token loses a permission later, the run-as check pauses the automation with `run_as_credential_lacks_permission` (failure alert, email to owners and admins, `automation.paused` in the activity log). Separe never changes a token it did not create.
