Summary:
- Internal: one level check for routes served at the instance, an organization and a project, ordered hook lists instead of wrapped store and service methods, and one write gate for content. Nothing changes for users.

### Changed
- **Internal refactor (module seams).** Routes served at three levels ask one helper for the caller (`h.levelCaller`), which also checks the module at the organization. The content store, the schema service and deletions of accounts, projects, datasets and organizations have named, ordered hook lists that modules attach to. Content writes and every commit pass one write gate (archived project, suspended organization, frozen dataset). Behaviour, answers and permissions are unchanged.
