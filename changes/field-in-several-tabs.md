Summary:
- A field can show on several tabs, as in Sanity: `group: ["content", "seo"]`, with one value on each.

### Added
- **A field on several tabs** ([A field on several tabs](docs/guides/content-modeling/fields.md#a-field-on-several-tabs)). `group` takes one group name or a list. The editor shows the field on each of its tabs and on **All fields**, with one value, and counts its validation problems on every tab. Each name must be a declared group, listed once (`422 invalid_schema`). `include` entries take a list too.
- **Type builder:** the field's **Layout › Tabs** is a list of checkboxes, the row says **Also on …**, each other tab lists the field under **Also shown on this tab** (it no longer reads empty), and the facts list every tab. Dragging a field to another tab moves it from the tab it is listed under and keeps its other tabs.
- **Demo:** a blog post's **Excerpt** is on **Content** and **SEO**.

### Changed
- **Typegen, JSON Schema, `get_schema`, the resolved schema and schema diffs** carry `group` as a string or a list.
