## Visual review: first-run setup, agent consent, type builder

Summary:
- Fixed: **A new field order alone saves.** Moving fields in the type builder (or `separe schema deploy`, `upsert_type`) no longer answers "No changes".
- Fixed: the type builder shows long field kinds and field titles whole, and offers only the options a field kind has.

### Fixed

- Schema: the same fields of a type, an object or a list item in another order are a change, `fields_reordered` (not breaking). A reorder alone was dropped as "No changes" by the builder's Save, `separe schema deploy` and the MCP tool `upsert_type`.
- Type builder: the palette wraps long kind titles ("Byline: several people with roles") instead of cutting them, and a reusable group's description is shorter.
- Type builder: a field's title keeps its width in the list; the API name takes the space that is left.
- Type builder: "Points at" of a reference no longer says "No document types to point at yet" next to the type being edited.
- Type builder: "Hide when" uses the full width until a field is picked, so "Never (always shown)" is not clipped.
- Type builder: Text, Long text, Slug, Email and URL no longer offer "List layout" and "Radio direction" under More options.
- Agent consent: the client's icon keeps its size next to a long client name. Back from the client after Allow or Deny reads the request again instead of showing busy buttons, and an answered request says "This authorization request was answered already or has expired." once.
- Setup wizard: the Site address step starts in the Domain field.
