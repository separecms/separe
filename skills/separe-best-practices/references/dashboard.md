# The project dashboard in code

The project dashboard is the first screen of a project in the Studio: sections of widgets, each widget a width of a 12-column grid. A project admin can arrange it in the Studio, or the site's repository defines it: `defineDashboard` from `separe/dashboard` in `separe.config.ts`, deployed by `npx separe schema deploy` together with the schema. Every viewer still sees only the widgets their role allows.

**Jump to:** [When to define one](#when-to-define-one) · [Write and deploy](#write-and-deploy) · [Widgets](#widgets) · [Managed in code](#managed-in-code) · [Common mistakes](#common-mistakes)

Docs: [Dashboards › Define the dashboard in code](../../../docs/guides/dashboards.md#define-the-dashboard-in-code) (the widgets, ownership, the routes).

## When to define one

| Situation | Do |
|---|---|
| The default dashboard is fine | Nothing: without `dashboard` in the config, a deploy leaves the dashboard alone. |
| The dashboard should match the site's model (counts of its saved views, a calendar, a team note) and be reviewed like code | `defineDashboard` in the repository. |
| Editors' admins want to rearrange it themselves | Leave it out of the config; they arrange it in the Studio. |
| An admin already arranged one in the Studio | Pull it first: `npx separe schema pull --format dashboard --out separe.dashboard.ts`. |

## Write and deploy

```ts
// separe.dashboard.ts
import { defineDashboard, section, widget } from 'separe/dashboard'

export default defineDashboard({
  sections: [
    section('Today', [
      widget('text', { key: 'note', width: 4, title: 'Team note', settings: { text: '**This week:** the spring issue.' } }),
      widget('recently-edited', { width: 4, settings: { limit: 6 } }),
      widget('quick-links', { width: 4, settings: { links: [{ label: 'Posts', url: 'content/post' }] } }),
    ]),
    section('Blog', [
      widget('query', { key: 'posts', width: 3, title: 'Posts', settings: { view: 'all-posts', display: 'number' } }),
      widget('query', { key: 'by-category', width: 9, settings: { view: 'posts-by-category', display: 'chart' } }),
      widget('view', { width: 12, settings: { view: 'post-calendar' } }),
    ]),
  ],
})
```

```ts
// separe.config.ts
import { defineConfig } from 'separe/schema'
import schema from './separe.schema.ts'
import dashboard from './separe.dashboard.ts'

export default defineConfig({ projectId: process.env.SEPARE_PROJECT_ID!, api: { url: process.env.SEPARE_URL! }, schema, dashboard })
```

```bash
npx separe schema diff                 # "Dashboard: 2 section(s), 6 widget(s), valid, …" and the changes by key
npx separe schema deploy --dry-run     # + added, - removed, ~ changed, > moved sections and widgets
npx separe schema deploy               # the schema, then the dashboard, with the same Developer token
```

- `defineDashboard` checks the shape when the config loads and fills in each widget's own width and the keys (the widget id, `-2` for a second one of a kind; a slug of the section title). It throws `DashboardDefinitionError` with a path such as `sections[0].widgets[1].width`.
- The server checks the rest as a Studio save: every widget exists in the project, a saved view exists and is shared, settings fit the widget. An invalid dashboard exits `1` after the schema deployed, naming the path and a hint.
- `dashboard: null` deploys the default dashboard, managed in code. `--skip-dashboard` leaves the stored one alone.
- Limits: 12 sections, 24 widgets in a section, 48 in all; widths 3 to 12.

## Widgets

| Widget | Settings |
|---|---|
| `getting-started`, `publish-blockers` | none; they show only while there is something to do |
| `recently-edited` | `types?`, `limit?` (3–20) |
| `quick-links` | `links?: { label, url }[]` (a project screen such as `content/post`, a Studio path or an http(s) address) |
| `tasks` | `limit?` (3–15) |
| `submissions`, `health`, `backups`, `webhook-deliveries` | none |
| `api`, `activity` | `period?`: `24h`, `7d`, `30d`, `90d` |
| `view` | `view` (required): a shared saved view, in its own layout |
| `query` | `view` (required), `display?`: `number`, `list`, `table`, `chart`; `limit?`; `by?` |
| `text` | `text` (required): Markdown, at most 4000 characters |
| `<plugin>.<name>` | a plugin's widget, such as `seo.score`, with its plugin's settings |

The settings of the built-in widgets are typed; `view`, `query` and `text` need theirs. The project's catalogue lists what it can place: `npx separe api GET /v1/dashboards/project/{project}/catalog`. Saved views are created in the Studio (a document list › Views › Share with the project); a widget names the view's id.

## Managed in code

After a deploy, code owns the dashboard. The Studio shows it read-only with a **Managed in code** notice, and the live write paths (the Studio, the definition routes, agents) answer `409 dashboard_managed_in_code`.

```bash
npx separe schema diff                               # what a deploy would change, and who owns it: code or live
npx separe api PUT /v1/dashboards/project/{project}/owner --data '{"owner": "live", "dryRun": true}'   # hand it to the Studio (admin token)
npx separe api PUT /v1/dashboards/project/{project}/owner --data '{"owner": "code"}'                  # back to code, without a deploy
```

- While an admin arranges it live, a deploy stops with `dashboard_managed_live` (exit `2`) instead of overwriting their work. Pull it, review the diff, then `npx separe schema deploy --takeover`.
- A dashboard nobody arranged takes the first deploy without `--takeover`.
- `pull --format dashboard` needs a `schema:write` token, as the deploy does.

## Common mistakes

| Mistake | Fix |
|---|---|
| `invalid_widget_settings` on `settings.view` | The view does not exist in the deploy's dataset, or is personal. Share it with the project in the Studio, or fix the id. |
| `unknown_dashboard_widget` for a plugin widget | The plugin is not installed or is off on this server. Turn it on, or leave the widget out. |
| A deploy reports a widget changed when it only moved | Two widgets of one kind without `key`: the generated keys follow the order. Give repeated widgets explicit keys. |
| Admins say they cannot edit the dashboard any more | It is managed in code since the first deploy. Change it in the repository, or hand it to live editing (the `owner` route above, `"owner": "live"`) and drop `dashboard` from the config. |
| The deploy exits `2` with `dashboard_managed_live` | Someone arranged it in the Studio. Pull it into `separe.dashboard.ts`, merge, and deploy with `--takeover`. |
