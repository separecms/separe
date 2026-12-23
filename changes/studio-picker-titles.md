Summary:
- The document picker shows the title of documents whose type names a localized title field, instead of "Untitled".

### Fixed
- **Document picker with localized titles.** When a type's `preview.select.title` names a localized field, the picker (automation tests, saved-view filters, releases) shows the title in the project's language. It showed "Untitled" for every document of the type.
- **Table headers.** The column names of a table whose cells align to the top, such as Activity and Organization settings › Roles, are centred in their row again.
