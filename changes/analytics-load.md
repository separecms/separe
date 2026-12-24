## A size limit for the analytics request log

Module: analytics

Summary:
- Breaking: the analytics request log has a size limit, 5 GB for the server by default. On a server with a larger log, the oldest requests are deleted 24 hours after the upgrade; charts and counts stay.
- Changed: the server answers requests while an analytics report runs and while old analytics data is deleted.

### Upgrade notes
- Look at **Server admin › Activity › Limits**, or at `requestLog` in `GET /v1/instance/logging`. When the request logs take less than 5 GB (about 5 million requests), there is nothing to do.
- To keep a larger log, save a higher **Size of all request logs together** (1 to 1,000 GB) within 24 hours of the first start. The server log and the Limits page say from when on requests are deleted. Any other size than 5 GB applies as soon as you save it.
- `analytics.db` does not shrink by itself: deleted space is used for new rows. To give it back to the disk, run `separe-server database vacuum --database analytics` in a quiet hour.
- A script that erases a project's analytics (`DELETE /v1/projects/:projectId/analytics`) has to accept `202` with `erasing: true`: an erase that takes longer than 15 seconds goes on in the background.

### Added
- **A size limit for the request logs of all projects together** (`analytics.maxLogGb` in the logging limits). Over it, the oldest requests of the projects with the largest logs go first, so a busy project does not push out the log of a quiet one ([The size of the request log](../docs/self-hosting/analytics.md#the-size-of-the-request-log)).
- **How far back the log reaches.** The request log, its export and the MCP answers say since when it is complete when the size limit cut it. Analytics › Settings and the Limits page show the size.
- **Errors of analytics reports**: `analytics_busy`, `analytics_timeout` and `analytics_read_failed`, each with a hint ([Errors of the reports](../docs/reference/http-api/activity-and-analytics.md#errors-of-the-reports)).

### Changed
- **Reports are read in a thread of their own.** An overview of 24 hours over ten projects held up every other request for about 600 ms; now for less than 5 ms. The numbers in the reports are the same ([Benchmarks](../docs/reference/benchmarks.md#analytics)).
- **Old data is deleted in small steps.** Deleting 300,000 logged requests held up the server for 5.6 seconds; now for less than 30 ms at a time. A clean-up that a restart interrupts goes on after the start.

### Fixed
- A request log asked for exactly as many days as it keeps sometimes said that it was incomplete. A slow answer is no longer taken for a gap.
