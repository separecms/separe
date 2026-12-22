Summary:
- Fixed: Backlinks and the warning before a delete also list references inside inline objects of a text.

### Fixed
- **Backlinks** list a document that points here from an inline object of its text, as the relation map does. The count in the warning before a delete, `get_backlinks` and `get_document { format: "text" }` include it too.
