### Changed
- The routes of a project are read once until the next write, not by every list and every document panel.
- A broken request body is `400 bad_request`.

### Security
- **Properties per organization** (`propertyOwners`, set by an instance admin): on a server with more than one organization, a project reads only the Search Console properties assigned to its organization. Its test shows only those. Data stored without the right is deleted with the next refresh.

### Fixed
- The service account key is accepted over the API as Google's file has it, with line breaks.
