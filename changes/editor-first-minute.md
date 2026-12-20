Summary:
- A new document opens with the cursor in its title, counts its validation errors on the tabs and Validation at once, and reads "Created an untitled blog post" in the activity log instead of its id.

### Fixed
- **The editor's first minute.** After **New** (a list, ⌘K, a template) the cursor is in the field the type takes its titles from, wherever it sits in the form, instead of nowhere.
- **Validation before publishing.** The editor counts the errors the document list counts as soon as a document opens, a new one included: on each tab, on the Validation button (its panel lists every error) and on the sidebar's rail while the sidebar is collapsed (the article layout keeps the byline there). A document that is not new shows each error under its field at once; a new, blank document shows no "Required" under its empty fields until you edit one, jump to it, or try to publish. A tab's count is its accessible description ("2 errors"), so the tab keeps its name.
- **Plain words for required fields.** The Validation panel, Publish's tooltip and the Publish error say "Byline is required", with the field's title; the server's hint, which names the field by its path for agents, is no longer shown in the Studio.
- **Activity for untitled documents.** A document created without a title reads "Created an untitled blog post" (by its type's title), not "Created 951764d7-… (post)", in the Studio's activity, the activity API and MCP. Private documents still keep no title.
