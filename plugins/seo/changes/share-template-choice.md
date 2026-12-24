### Changed
- **A template chosen for a type wins over the one of its schema** (`typeTemplates` before `options.og.template`). The schema's template is what the type starts with, and **From the schema** goes back to it. A row in `typeTemplates` for such a type had no effect before and counts now: remove it to keep the schema's template.
- `seo_card_templates` names the schema's template of a type in `template.schema`.
- **All templates** says what a click does, and starts a new template for the type.

### Fixed
- The **Share image** tab says **the default** for a type that uses the project's default template.
