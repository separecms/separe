## One brand for emails and share cards

Summary:
- Breaking: the name and logo of a project's emails are its Brand; `branding.name` and `branding.logoUrl` can no longer be set in the email settings
- Share cards without a logo of their own show the logo of the project's Brand
- Settings › Email keeps the sandbox, debug mode, the hourly limit and the DKIM selector under Advanced, and a banner says when the sandbox is on

### Added
- **`ctx.brand` for plugins:** the project's own display name and brand images, and `read(slot)` for an image's bytes ([plugin context](docs/reference/plugin-api/context.md)).

### Changed
- **Emails take the name and logo from the project's Brand** (Settings › General), else its organization's. **Look of emails** in Settings › Email keeps the accent colour and the footer line ([Branding](docs/guides/branding.md#emails)).
- **A name stored in the email settings moves to the Brand** when the project has no display name and the name fits its 24 characters (migration 143). It rewrites the settings of those projects. Any other stored name, and a stored logo address, stay in force and show under **Look of emails** with **Remove**.
- **Settings › Email is shorter.** Advanced starts open when one of its values is set. **Delivery events** shows only for a provider of the project's own. Saving sends only what you changed.

### Fixed
- The **Domain check** card in Settings › Email has its inner spacing.
- **SEO › Share images › Site name** can be edited again. What you typed was not shown and not saved.

### Upgrade notes
- **A moved name shows in more places.** The display name is also what the Studio shows for the project in its lists and sidebar. Change or clear it in **Settings › General › Brand**.
- **A name that did not move** is longer than 24 characters, or the project already has another display name. Emails keep using it. To use the Brand instead, choose **Remove** in **Settings › Email › Look of emails**, then save.
- **A stored logo address** keeps working in emails. Upload the logo in **Settings › General › Brand**, then remove the address the same way.
- **Scripts:** `PATCH /v1/projects/:pid/email` with a new `branding.name` or `branding.logoUrl` answers `422 invalid_email_settings`. Set the display name with `PATCH /v1/projects/:pid` and `settings.brand.name`, and upload the logo with `PUT /v1/projects/:pid/brand/logo`. `null` still removes a stored value. The answer leaves both keys out when nothing is stored.
- **Share cards** of a project with its own Brand logo, and no logo under SEO › Share images, show that logo from now on. Their image addresses change once. To keep another logo, choose it in **SEO › Share images › Brand**. An organization's logo never appears on share cards by itself.
