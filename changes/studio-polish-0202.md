Summary:
- Inbox in the sidebar: one "needs you" count everywhere (sidebar, Inbox, the bell's new Needs you tab, My work); Tasks moves to More.
- An agent's page has one section, What this agent may do, with the effect of each action and which setting decides it.
- Polish of tonight's screens: automation templates in a wide dialog, run pages, approval and notification rule pickers, two-factor placement, tones in light and dark.

### Changed

- **Inbox and its counts.** Inbox is in the sidebar with the Needs you count: the open tasks you may decide plus the comment threads that wait for your answer, without the snoozed and done ones. The Needs you tab, the bell's new **Needs you** tab (it replaces **Waiting for me** and lists the same items) and the My work banner show the same number. Updates counts unread updates, and its list says "N items, M unread". `GET /v1/projects/:pid/inbox/counts` computes every number from the lists' own rules. Tasks is under **More** and ⌘K, and the Inbox header has **All tasks**.
  - Inbox rows: snooze and done show on hover and keyboard focus (opening an update marks it read, **Mark all read** stays), the expiry is quiet until the last day, a proposal names who proposed it, and the page header and tabs have no icons.
  - A failed automation's update names the step by its title (*Step: Fail the run*), not its id and error code.
  - Tasks: the Task column keeps its width next to the row menu.
- **What this agent may do** (custom agents). Autonomy, the ask-first list and trust per action are one section. Each action shows what the agent does with it and which setting decides, in the server's order; an action a wider ask-first entry covers is locked and names the entry. **Also ask a person first** keeps only the entries that are not one of the four actions, shown by their labels. **May do** on the agent's status strip follows the same effects, with the quiet hours. Quiet hours pick a time zone from a list. Delete moved to the ⋯ menu.
- Agent run report: the title says what waits (*2 proposals wait for your review*), failed steps use step names, and **Open Needs you** opens the Inbox. Replay focuses **Start replay**.
- The agent's activity sentence names the changed settings in words (*trust per action, quiet hours*); `details.fields` keeps the keys.
- **Automation templates** open in a wide dialog with a card grid that fits a 1280 × 720 window (**From a template** in the Automations header, or in the New automation dialog).
- Automation runs: **Retry from here** only on the step where the run failed for real (not on a Stop or Fail step), the header button reads **Retry the run**, a step the automation carried on from has a warning icon, and the run page is titled by its start (*Run of Dec 14, 10:25 PM*) with the status once. A version with no differences says so, with **Show the JSON**.
- Approval rules and notification rules pick document types, datasets, roles (every project role, Developer and custom ones included) and people from lists instead of comma-separated text. The notification rules list shows each action in words with its name on hover, the tabs show counts, and the activity picker starts with a **Common** group.
- Two-factor: the project policy is at the top of **Settings › Members**, its count of people without it links to the filtered table, role names keep their case, and the filter reads **Two-factor: any / on / off**.
- The wide document list widens the title while a search is on, with one row height.
- Warning and success colours come from the tone map in light and dark (a `warn` alert variant).

### Fixed

- The demo SEO reviewer's run showed its proposal steps as failed ("Failed · succeeded"): the seed finishes them, and a run that succeeds closes any open step as done.
