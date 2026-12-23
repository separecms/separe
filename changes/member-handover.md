## Handing over when somebody leaves, and planned publishing that waits for a person

Summary:
- Breaking: planned publishing runs only while whoever planned it may still publish it; otherwise it waits in the Inbox: publish it now, plan it again or cancel it.
- Removing somebody shows what they leave, and one person can take it over: planned publishing, restricted documents and, as drafts, fields that name them.
- **Set a field…** replaces one person with another in bylines and person fields of many documents.

### Added
- **Planned publishing that waits for a person.** At its time, a schedule or a scheduled release is checked against whoever planned it: a person, a token, an AI agent or an automation. When they left, were disabled, or lost the role, the type or the document, nothing is published and a task waits in **Needs you** for the people who may publish it, with **Publish now**, **Plan again** and **Cancel**. A release waits as a whole. The calendar, the release page and the editor say so.
- API and MCP: `waiting` (`{ since, code, message, hint }`) and `plannedBy` on schedules, `waiting` on releases, the calendar status `waiting`, the task kind `publish_waiting`, and the activity `schedule.waiting` and `release.waiting`.
- **What somebody leaves.** Removing a member (one or several), leaving an organization and deleting an account show what the person leaves in each project, with links: planned publishing, restricted documents only they manage, documents that name them, automations, AI agents and author pages. One person takes it over, after a check of what they may take. **Remove without handing over** always works. With nothing to hand over the dialog is as short as before.
- **What they leave** on a member's page, for project admins, with **Hand over…**. The page of somebody who left shows what is still there.
- **Set a field…** takes person and byline fields. **Replace a person** swaps one for another and keeps the rest, also for people who left.
- API: `GET` and `POST /v1/projects/:projectId/hand-over`, `GET …/hand-over` for a member of an organization and for an account, `handOver` on the four removals, `replace` for the bulk action `setField`, the error `hand_over_target` and the activity `member.handed_over`.
- MCP: `list_members` with `leaves`, and `replace` in `run_bulk_action`. Handing over is Studio only.
- The demo has a member who left things behind, and a post that waits for a person.

### Changed
- **Breaking:** a schedule made by somebody who may not publish the document at its time does not run. Whoever moves a schedule or a release to another time is its planner from then on.
- A schedule of a locked document or a form submission waits for a person when its planner lost the right. It does not turn `failed` with `document_locked` or `form_submissions_forbidden`.
- The Inbox view **Failed schedules** is **Planned publishing** and holds both what waits and what failed.

### Upgrade notes
- Look at the calendar after the upgrade. Schedules and scheduled releases of people who left, of revoked tokens and of automations that were deleted do not go live at their time. They wait in the Inbox of the people who may publish them.
- Nothing is published late by itself. What came due while the server was stopped for the upgrade is checked the same way when it starts.
- To keep such a plan running, let somebody who may publish it move it in the calendar, to the same day with another time or to another day. They are its planner then.
- An integration that waits for `schedule.failed` with `document_locked` or `form_submissions_forbidden` reads `waiting` of the schedule instead (`GET /p/:projectId/v1/schedules/:dataset`).
