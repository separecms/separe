Summary:
- The user manual has a page about the Trash, and Help on the Trash opens it.
- Fixed: closing a picker in a dialog on a busy computer could put the keyboard focus on a button behind the dialog.
- Fixed: an automation's request or a message to a chat channel could fail with a closed connection (`ECONNRESET`).

### Added
- User manual: **Get something back from the Trash**: how to restore, how long things stay, and who can delete for good. **Help** on the Trash opens it.

### Changed
- An empty search or page tree tells an agent which private types it may not read, that no other tool shows them, and where a project admin grants them. For an agent of the project that is **Reads types** in its settings.
- A custom agent does its task without content it may not read and names it in its report.
- `edit_document` on a field that follows the source document says that the same edit again changes nothing, and that the asset's alt text is for translated alt texts only.
- The assistant answers "What is on this screen?" in two or three sentences.

### Fixed
- Studio: a menu that opened a dialog no longer takes the focus back to its button behind the dialog when both close their layers in the same moment.
- Requests of automations, messages to chat channels, imports from a URL and CDN purges each use a connection of their own, so none goes out on a kept connection that the other server is just closing.
