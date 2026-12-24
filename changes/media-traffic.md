Module: analytics

Summary:
- Added: Analytics › Media shows which files websites ask for, how much data they send, which are missing and which websites show them.
- Added: a file's Traffic tab, the media library's sort by requests, and a filter for used files without a request in 90 days; agents get the same.

### Added
- **Analytics › Media.** Requests, data, downloads, errors and video starts per file and UTC day, with the busiest files, large images sent without a size, addresses without a file, and the websites that show the files. The numbers are the requests that reached Separe; the page says so, and names the media host when one is set ([Media traffic](../docs/self-hosting/analytics.md#media-traffic)).
- **Findings.** The overview points at large images without a size, missing files that websites still ask for, and websites the project does not know.
- **In the media library.** A **Traffic** tab on the file's page, the sort **Requests in 90 days**, and **Usage › Used, no request in 90 days**. Shown to people who read analytics.
- **For agents and the API.** `list_assets` sorts by `requests` and filters by `usage: "unrequested"`, `get_asset` returns `traffic`, `query_analytics` groups by `file`, and `GET …/analytics/media` has the report. `analytics/export` takes `view=media`.

### Fixed
- The media library's **Suggested tags** filter without a match offers to clear the filters, instead of showing an empty library.
- A list of the Analytics overview that fails to load says so and has **Try again**. An empty **Requests by source** says where the numbers are.

### Security
- The name of a file in the numbers needs the right to see the file in the media library. Files of other datasets, private files and addresses without a file are counted without a name for everybody else. No IP address, user agent or visitor is kept.
