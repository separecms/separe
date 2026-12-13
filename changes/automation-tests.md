Summary:
- Automations explain themselves: if and filter steps, and a trigger filter that does not match, list each check of the condition with the values it read. A test can run its AI steps on the model, and `run_automation { dryRun: true }` tests a flow over MCP.
- The automation builder has one step editor, the canvas, with actions on its lines: insert a step on a line, or remove the connection. The Steps and JSON tabs are gone (JSON is **Edit as JSON** in the ⋯ menu).

### Added

- **Why a condition matched.** The output of `if` and `filter` steps has `explain`: each check of the condition (split at `&&`, `||` and `!`), its result and the values it read. A `switch` that runs `default` lists the `cases` it compared. A dry run whose trigger filter does not match ends with `error.explain`, and `POST …/automations/:id/run` answers `422 trigger_filter_false` with `details.explain`. The run page and the **Test** panel show the checks with their values ([Why a condition matched](../docs/guides/automations/runs-and-security.md#why-a-condition-matched)).
- **AI steps on the model in a test.** `POST …/automations/dry-run` takes `ai: true`: `ai.action`, `ai.saved_action`, `ai.classify` and `ai.extract` ask the configured model, so the branches follow its real answers, and their writes stay simulated (`ai.agent` stays mocked). The **Test** panel has **Run AI steps on the model**, and `test_automation` takes `ai` ([AI steps on the model](../docs/guides/automations/runs-and-security.md#ai-steps-on-the-model)).
- **Input in a test.** A dry run takes `input` (`$trigger.input`), also next to `documentId`; `test_automation` takes it too.
- **`run_automation { dryRun: true }`** tests the same run on the saved draft, without side effects. It needs `automations:write`, and the automation need not be enabled.
- **Test again.** A test run's page has **Test again**: it tests the saved draft once more with the same document or trigger data.
- **Demo.** *Ask an editor to review* has a stored test run on *Alt text checklist*, whose *Approved?* step shows why it took the `then` branch.

### Changed

- **One step editor in the builder.** The canvas is the builder's **Steps** tab; below 768 px the indented outline stands in for it. The separate Steps and JSON tabs are gone: **Edit as JSON** (⋯ menu) opens the definition in a side sheet. Links to `…/steps` and `…/json` open the canvas.
- **Actions on the lines between steps**, as in n8n. Hover or click a line: **Insert a step here** puts the step between the two steps (also inside a branch, at the head of a branch or at the start of the flow; on a `next` jump, the new step takes over the jump). **Remove the connection** removes a jump, or ends the flow after the step before it (`next: null`), and the steps after it show a *can never run* problem until they are connected again. Branch and trigger lines have no remove action. Lines are reachable with Tab: `Enter` selects one, `Enter` again inserts, `Delete` removes. Each line's tooltip says what it means.
- **The canvas has the outline's moves.** `Alt+↑`/`Alt+↓` moves the selected step within its branch (its saved position swaps with its neighbour's), and the node toolbar's menu has **Move up**, **Move down** and **Move to branch**.
- **Inline validation per step.** A node shows its first problem in words, not only a count.
- **A minimap only for larger flows**, from eight steps on.
- **No run counts on an automation that never ran** in the list: it says *Never ran*.

### Fixed

- **A test run's page no longer offers Retry**, which dry runs refuse (`409 dry_run`); it offers **Test again**.
- **Deleting a branch line no longer moves its step into the main flow**, where it would have run after the branch's step. Branch lines have no remove action.
