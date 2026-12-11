Summary:
- One list header for Tasks, Submissions, Activity, Media, the Trash, the AI runs and the email logs: search, Filter with chips, Display (sort, density, layout, Live, Refresh), a count and **Copy link to this view**; a selection swaps it for the bulk bar.
- Every filter, the search and the sort of those lists are in the address, with the names of the list's API route, so a link opens the same view and an agent asks for it with the same parameters.
- Tasks opens on **All**, every open task in one table; `GET …/tasks` and `list_tasks` search (`q`) and filter by document type, who asked and age; `GET …/ai/runs` and `list_ai_runs` search and sort by cost.

### Added

- **The list header** (Studio): search (`/`), **Filter** (`F`) with a chip per filter and **Clear all**, **Display** (the sort and its order, the density of a table, the layout, **Live** and **Refresh**, the screen's export), the count of matching rows and **Copy link to this view** (also in the `⌘K` palette while the list is open). On Tasks › All, Submissions, Activity, Media, the Trash, Settings › AI › Calls › Runs, Email › Log, Server admin › Email and Organization settings › Email.
- **Selection with the keyboard:** `X` selects or unselects the focused row in every list with a selection; `J` and `K` move. While rows are selected, the bulk bar (how many, **Select all**, the list's actions, Clear) takes the place of the header.
- **Tasks › All:** every open task in one table (task, kind, document, who asked, how long it has waited), with search, filters by kind, **Requested by**, document type and **Waiting**, the sort and the count. A row opens the tab of its kind.
- **Tasks API:** `GET /v1/projects/:projectId/tasks` and `list_tasks` take `q` (title, summary, who asked, the document's title or id), `type`, `requestedBy` and `olderThanDays`.
- **AI runs API:** `GET /v1/projects/:projectId/ai/runs` and `list_ai_runs` take `q` (run id, task, error), `sort` (`time` or `cost`) and `order`. The Studio's runs list searches and sorts by time or cost.
- **Email logs:** filter by status and source with chips, sort by time, subject, status, source or recipient, and a count.
- **Media:** the upload date, tags, uploader, file type, usage, alt text and look-alikes are filters of the header, each with its counts; the kind is a filter with chips.

### Changed

- **Tasks:** the tabs are views without icons, with plain counts; **All** comes first and is where Tasks opens. A link to an automation task still opens Automations.
- **Submissions:** the statuses are tabs above the list (**All** first); the assignee and **Follow-up due** are filters with chips.
- **Activity:** Live, Refresh and Export are in Display; the count of events is in the header.
- **Media:** the sort and the grid, list and Storage layouts are in Display; the kind chips, **Uploaded** and **Filters** moved into Filter; the bulk bar sits at the top of the library instead of floating at the bottom. The URL keys are unchanged.
- **Trash:** the type, who deleted it and when are filters with chips; the bulk bar replaces the header while items are selected.
- **AI runs:** agent, status, trigger and kind are filters with chips; the run tree is a chip.

### Fixed

- The Studio guide's shortcut table named `X` and `F` for the document list and Submissions only; they work in every list with the header.
