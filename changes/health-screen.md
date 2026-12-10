Summary:
- **Server admin › Health, redesigned:** the server's state at a glance (healthy, needs attention, has problems), then what needs attention, each with why it matters, the screen that fixes it, its guide and the commands to copy. Passed and skipped checks are collapsed and grouped by area.
- **Every health check has an `area`** and, when it warns or fails, `why`, `screen`, `links`, `call` and `commands`, in `separe-server doctor --json`, `GET /v1/instance/doctor` and MCP `get_instance_status { part: "health" }`.

### Added

- **Health report fields.** Each check has `area` (`configuration`, `security`, `database`, `storage`, `email`, `ai`, `network`, `backups`, `version`) and `docs` (its guide). A check that warns or fails also has `why` (why it matters), `screen` (the Studio screen that fixes it, `{ label, path }`), `links` (one screen per affected project), `call` (an API call that fixes it: Retry now of `file_moves`) and `commands` (the shell commands of its hint). The report lists the `areas` in display order. Existing fields are unchanged. ([The report](../docs/self-hosting/install-and-configure.md#the-report))
- **`POST /v1/instance/file-moves/retry`** answers `message` and `status` as well.

### Changed

- **Server admin › Health.** A status header with the overall state, the count of each result, the version, when the checks ran, Run again and Skip network checks. Then **Needs attention** (failures first, then warnings), each with its severity as an icon and a word, what is wrong, why it matters, what to do, a button to the screen that fixes it, the guide, and long commands shortened in the text and copyable under *On the command line*. **Passed checks** and **Skipped** are collapsed and grouped by area. A calm card when nothing needs attention, and loading and error states.
- **The Server health widget** opens the screen that fixes each problem, when there is one.
- **Clearer check messages:** counts read as sentences ("3 stored document versions hold data their schema does not describe", "1 of 2 projects cannot send email"), kinds read as words ("2 unknown fields"), and the backup messages are split into sentences. What is checked is unchanged.
