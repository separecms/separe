## Image generation and page titles follow the project's rules

Summary:
- Breaking: **AI Assets** generates images only where the project's AI is on, for people and tokens that may use AI.
- Breaking: **SEO page titles** come from the field a type names its documents by. Some titles of live pages change.
- Fixed: **Modules & plugins** opens for an administrator who signed in with the organization's provider.

### Upgrade notes
- **AI Assets:** in a project that generates images with its AI module off, turn the module on in **Settings › Modules & plugins**. On a server with a model in Server admin › AI, give the people their role in **Settings › AI › Access**, and tokens and automations `ai:use`. A server without a model needs only the module.
- **SEO titles:** look at types with `preview.select.title` (or an editor title field) other than `title`, `name`, `headline` or `heading`. Their pages take the title from that field now. When it is a label for editors, name the public field in `preview.select.title`, or make the label a private field (`visibility: "private"`), which is never a page title. Pages with an SEO title stay as they are.

### Changed
- **Generating images** answers `403 ai_disabled` or `403 ai_forbidden` as editing does, a dry run too ([Who may use it](docs/extending/ai-assets.md#who-may-use-it)).
- **The document title in `<title>`,** share texts, structured data and `llms.txt` follows the rule of lists, search and feeds ([How each output is resolved](docs/guides/seo.md)).

### Fixed
- **Single sign-on:** a session limited to one organization reads which modules exist and are on (`GET /v1/instance/modules`), so **Modules & plugins** opens. Nothing of the server can be changed from it ([What such a sign-in opens](docs/guides/single-sign-on.md#what-such-a-sign-in-opens)).
