Summary:
- Fixed: a click that changes the Studio's URL twice keeps both changes (**Clear filters** in Submissions left the search in place).

### Fixed
- **Two URL changes in one click.** A Studio action that changed the address twice (the list's filters, then the period) lost the first change: **Clear filters** on an empty Submissions list kept the search. Every screen and the plugins' `useSearchParams` now update from the address as it is at that moment, so both changes stay.
