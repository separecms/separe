Summary:
- The document picker no longer picks from the previous results when Enter is pressed while a search is still running: it waits for the results and picks the first match.

### Fixed

- **Document picker** (Add documents on a release's page, the Query builder, saved-view filters, automation tests): the list keeps the previous results until the search for the new text answers. Enter in that window picked the highlighted row of the previous results (or nothing when that row could not be picked). Enter now waits for the answer and picks its first match, and each answer highlights its own first row.
