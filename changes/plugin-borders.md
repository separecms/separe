## SEO insights on a server with several organizations

Summary:
- Breaking: on a server with more than one organization, **SEO insights** reads a Search Console property only for the organization an instance admin assigned it to.
- Security: an audit of the modules and plugins: agents' plugin changes always wait for approval, a form's captcha cannot name a secret of the server, and eval results are for admins.
- Fixed: a change of the share card settings by an agent was approved and then not saved.

### Upgrade notes
- **SEO insights with several organizations:** open **Server admin › Modules & plugins › Plugins › SEO insights › Configure** and write one line per property under **Properties per organization**, for example `acme sc-domain:acme.com`. Without a line a project has no search data after its next refresh. A server with one organization needs nothing ([Several organizations on one server](docs/guides/seo-insights.md#several-organizations-on-one-server)).
- **Evals:** a token or a role without `admin` that reads eval cases or runs gets `403`.
- **Forms:** only an instance admin names the variable of a captcha secret. Forms that have one keep it, unless it is a variable of Separe itself (`SEPARE_…`): those refuse submissions until the right variable is named.

### Security
- **SEO insights:** one service account serves the whole server, so a project admin could use the property of another organization. Properties are assigned per organization, and what was stored without the right is deleted with the next refresh.
- **Agents:** the HTTP routes behind `seo_llms_txt_update` and `seo_card_font` wait for a person's approval as the tools do ([Agent boundaries](docs/reference/permissions.md#agent-boundaries)).
- **Forms:** `captcha.secretEnv` names a variable of the server. Only an instance admin sets it, and never one of Separe's own ([Captcha per provider](docs/guides/forms.md#captcha-per-provider)).
- **Form notifications:** an email address that an agent adds to a form waits for a person's approval before it gets submissions. Taking one away and the form's other settings run at once.
- **Evals:** cases and results need `admin`, over MCP too.
- **Public plugin routes** have a time budget per network for answers that are built, as anonymous queries have. `llms.txt` is built once per website and language, whatever else the address asks.
- **Plugin routes** answer for a private project as for an unknown one.

### Changed
- **Plugin API:** `api.body(c)` reads a JSON body, `ctx.organization` names the project's organization, and `network.anyHostWith` in the manifest allows any public host only while an option is on.
- A request with a broken body to a plugin route of SEO, SEO insights or AI Assets is `400 bad_request`. Some routes took it as an empty change.

### Fixed
- **Share card settings:** the plugin got an empty body when an agent's change had been approved, or when a token asked for a dry run.
- **Deleting a project for good** removes its rendered share cards from the disk, and uninstalling a plugin removes the files it kept.
- **The Google key file** is accepted over the API as it is, line breaks included.
