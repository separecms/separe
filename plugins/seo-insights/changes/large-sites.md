### Changed
- **Links are read from every page.** **Unlinked pages** and the number of links to a page covered the first 3,000 pages of a site. The word comparison behind the suggestions still does, and the panel says so. A large site is read in steps, so other requests go on.
- `GET /orphans` answers `corpus: { documents }` without `truncated`.

### Fixed
- **The search data of a deleted website goes with the next refresh.** It stayed stored until somebody deleted all the data.
