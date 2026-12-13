Summary:
- A media file's ✨ next to Title or Description says **Generate title** or **Generate description**, and alt text puts each language above its own full-width field.
- `separe-server upgrade` no longer stops after a healthy start when the new container answers its first command late.

### Fixed
- Media: the ✨ menu of one field names an action that fills several fields for that field (**Generate title**, **Generate description**), since it fills only that field from there; a plugin action without its own field names reads "<action>: <field> only".
- Media: alt text in several languages shows each language's name, code and ✨ on a line above a full-width text field, like Title and Description, instead of a narrow column beside it.
- Install script: reading the running instance's site address retries for a few seconds and falls back to `SEPARE_PUBLIC_URL`, so an upgrade whose new container answers its first command late finishes its web server check instead of stopping after "answers /healthz".
