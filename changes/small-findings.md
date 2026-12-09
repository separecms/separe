Summary:
- Fixed: the SEO analysis counts a generated share card, table views show referenced titles, and automation notes name the automation.
- Fixed: an MCP tool the credential may not use answers `tool_not_granted` with what to grant, not `unknown_tool`.
- Fixed: clearer copy in roles, glossary issues, the transfer preview, the CSV import and the install script.

### Fixed

- **Roles without writable types:** the roles lists say "Writes: No types" for a role that writes no type, not "All types".
- **Share images in the SEO analysis:** the editor's SEO panel, `seo_audit` and the site audit count the generated share card as the share image, as `seo_meta` does. A card mapping that uses `$lang` plans and serves the card.
- **Notes written by an automation:** a submission note added by an automation's `submission.update` step names the automation (`automation: { id, title }`), and Submissions shows it instead of "Former member".
- **Table and list views:** reference columns, the built-in primary item included, show the referenced documents' titles, and lists of strings show their values, not JSON or "2 items".
- **Glossary issues:** the message of `glossary_term_missing` and `glossary_untranslatable_changed` names the words it looked for and says that terms match whole words as written, so an inflected form is reported too. The localization guide says so.
- **Transfer preview:** the effects of a project transfer count in English ("1 project token keeps working", "2 agent credentials"), without "(s)".
- **CSV import:** the "Rows that exist" select takes the whole row, so "Update the document with the same Slug" is not cut off.
- **MCP:** a project tool that exists but that the credential's permission or type scope does not grant (a read token calling `list_submissions`) answers `403 tool_not_granted` with the tool, its toolset and what to grant. Unknown names and tools of a module or plugin that is off stay `unknown_tool`.
- **Install script:** the end of a server install that `--dir` moved prints the upgrade command with `--dir`, and Server admin › Updates says `cd <your install folder>` for a server install instead of guessing `/opt/separe`. `--purge` removes the installer's lock file, so only the log stays.
- **Docs:** naming an organization administrator or creating an organization asks for the step-up confirmation, superadmins included; the organization guides and the accounts reference show `currentPassword` and `403 reauth_required`.
