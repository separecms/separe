Summary:
- Releases: **Add documents** on a release's page picks several documents at once (search, type and status, the release's own documents marked) and adds them in one step, the way MCP `add_to_release` does.

### Added
- Releases: **Add documents** on an active release's page (beside the Documents heading, and in the empty state). The Studio's document picker searches the documents of every type you may edit (form submissions and locked types left out), picks several with the mouse or **Enter**, shows each document's type and status (draft, changed, published), and marks the documents already in the release (**In this release**, not pickable). One request of `sanity.action.document.version.create` actions adds them in one transaction: if one cannot be added, none is, and the dialog says why.
- Studio: the document picker picks several documents (`multiple`), marks documents that cannot be picked (`marked`) and shows each one's status (`status`).

### Changed
- Releases: the empty release says how documents get in once (Add documents, or **Add to release** in the editor); the New release dialog, the Release created toast and the empty release list no longer repeat it, and empty states name no MCP tools.
