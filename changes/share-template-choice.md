Summary:
- Changed: an admin can change the share card template of a type whose schema sets one, and go back to the schema's.

### Changed
- **SEO › Share images:** a template chosen for a type wins over the one of its schema (`options.og.template`). The schema's is what the type starts with; **From the schema** goes back to it. **All templates** says that a click takes a template, and has **New template…** for the type. A row in `typeTemplates` for such a type had no effect before and counts now ([Share images](docs/guides/share-images.md#templates)).
- `seo_card_templates` names the schema's template of a type in `template.schema`.
