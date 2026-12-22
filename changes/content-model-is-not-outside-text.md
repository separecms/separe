Summary:
- Fixed: **Do it** in the assistant works in projects with private types: reading the content model no longer counts as reading text from outside.

### Fixed
- **The assistant and agents** treated the answer of `get_schema` as private content written by outsiders when the project has a private type. In **Do it** every change then asked, and agent runs waited for approval without a reason. The content model is written by people with `schema:write` only; private documents, form submissions and everything else from outside count as before.
- **The report after Apply** no longer invents document links to types and taxonomies: the card has them.
