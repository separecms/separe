### Changed
- **A path that is not a document page answers 404 from the route index.** The Markdown and JSON-LD routes look up `?path=` in the core's route index. A path the index resolves to no document, such as the home page, an archive or a redirect, is a 404 at once. It used to read every document of the routed types, once per language, before answering.
