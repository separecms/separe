Summary:
- Fixed: **Do it** in the assistant works in projects with private types: reading the content model no longer counts as reading text from outside.
- Fixed: a field that the editor layout, the preview or an ordering uses can be removed, in the Studio and by the assistant.

### Fixed
- **The assistant and agents** treated the answer of `get_schema` as private content written by outsiders when the project has a private type. In **Do it** every change then asked, and agent runs waited for approval without a reason. The content model is written by people with `schema:write` only; private documents, form submissions and everything else from outside count as before.
- **The report after Apply** no longer invents document links to types and taxonomies: the card has them.
- **Removing a field** also removes its place in the editor layout, the preview and the orderings, in the type builder and in a schema change by AI. It ended with a schema error that the assistant could not solve. Publishing dates, an embargo and a slug's source still have to be changed first.
- **`separe-server doctor`** checks the AI connections of organizations too, each on a line of its own.
- A tool call refused at the assistant's limit has the code `ai_run_limit`, as in agent runs.
- **Server admin › AI › Connections** links to the organization's own connections.
- A field that points at a taxonomy or a type may name it as text as well as in a list. The assistant wrote the name as its instructions said and was refused with "no taxonomy named (none)".
- A newer proposal of the assistant that makes the same new type replaces the older one, so the chat does not fill with cards that exclude each other.
