Summary:
- Added: **a review before people publish.** An approval rule can let the document types and datasets you pick go live only after somebody else approved exactly that content. Off by default.
- Added: **Request review** in the editor, in bulk actions and on releases; approvers find the request in Needs you with the changes, and approve, approve and publish, or reject with a comment.
- Added: a review rule of the server or an organization is **required**, or **recommended**: then the levels below may change it or switch it off.

### Added
- **Review rules** (TES-584): `review`, `exception`, `enforcement` and `replaces` on an approval rule, and `off` next to `rules`, at the project, the organization and the server. `inherited` says for each rule from above whether it holds here (`state`: `on`, `off`, `replaced`) ([Review before publishing](docs/guides/approvals.md#review-before-publishing)).
- **One check for every publish path**, in dry runs too: the editor, bulk actions, `data/actions`, `data/mutate`, upserts, imports, releases, schedules, automations, plugins, promotions, term merges and file replacement answer `409 review_required` without an approval. Scheduled releases and documents are checked again when they run. What is exempt, and why: [What meets the rule](docs/guides/approvals.md#what-meets-the-rule).
- **An approval is for one content.** Any later change of the draft asks again. Everyone who changed the draft since it was last published counts as its author and does not approve it (`403 review_own_change`). So does the person who created the API token that changed it.
- **The exception**: an administrator signed in to the Studio publishes without the approval with a written reason, kept in Activity (`review.exception`), unless the rule forbids it. Over HTTP: `reviewException: { reason }`. Agents and tokens never can.
- **Action `separe.action.document.requestReview`**, also in `run_document_actions`; the task kind `publish_review` in `GET …/tasks`, `list_tasks` and `decide_task`; `review` in `GET …/data/info`.
- **Notification `review.decided`** to whoever asked for the review (email, daily digest, chat).
- Error codes `review_required`, `review_exception_forbidden`, `review_reason_required`, `review_nothing_to_publish`, `review_not_needed`, `review_own_change`. Activity actions `review.requested`, `review.approved`, `review.rejected`, `review.cancelled`, `review.exception`.
- The demo reviews client projects before they are published, with one request waiting.

### Changed
- `types` and `datasets` of an approval rule refuse `"*"` (`400 invalid_approval_rules`): leave the field out to cover every one.
- **Approvals** has the starting points **Two approvers for agents** and **Review before publishing**.
