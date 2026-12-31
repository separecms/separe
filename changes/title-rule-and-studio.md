Summary:
- Fixed: **AI proposals** show a reference by its document's title, and the image picker says which files are public when the document is private.
- Fixed: **Feeds name authors, terms and posts by their title field**, also when the type is titled by `label`, `headline` or the field its preview names. Some feed titles change.
- Fixed: **One title everywhere in the Studio.** Lists, pickers and the editor take a document's title from the same field as the server, and a type titled by `headline` can be created from the page picker.

### Changed
- **Titles in feeds.** The feed of an author or a term, an item without a title of its own, its authors and its categories use the field that names the type's documents, in the feed's language and then in the default one ([What an item carries](docs/guides/feeds.md#what-an-item-carries)).

### Fixed
- **Images in a proposed change.** When you change an image of an AI proposal for a private document, the picker says that files without a lock are public, and **Upload new** stores a private file ([Private files](docs/guides/images-and-media/private-files.md)).
- **References in a proposed change.** When the assistant gives a reference by its id alone, its card, **Tasks** and the review show the document's title (its id for somebody who may not read it), and **Edit** offers the document picker.
- **Titles in the Studio.** A `preview.select.title` that names a field the type does not have no longer leaves lists and pages without a title: the first title-like field is used. The editor's title field counts in every list.
- **Create in the page picker and page lists** is offered for types titled by `headline` or `siteName`.
- **Unsubscribe links with single sign-on.** The link in an email also works in a browser whose session is limited to one organization; it answered `403 sso_session_limited` ([One-click unsubscribe](docs/reference/emails.md#one-click-unsubscribe)).
