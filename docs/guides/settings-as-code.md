---
updated: 2026-12-23
---

# Project settings as code

Keep a project's setup in one reviewable file: pull it, commit it, review changes as a diff, and deploy it to the same or another project. An agency reuses one client's setup for the next client this way. The file holds what a real project has; it is not a template. For the schema as code, see [Deploying the schema](content-modeling/deploying.md#deploying-the-schema).

**On this page**

- [What the file holds](#what-the-file-holds)
- [Pull, preview, deploy](#pull-preview-deploy)
- [How deploy applies the file](#how-deploy-applies-the-file)
- [Apply one project's setup to another](#apply-one-projects-setup-to-another)
- [Agents and HTTP](#agents-and-http)

## What the file holds

`separe.settings.json`, a JSON file with these sections:

- **`settings`**: the project's settings: `sites`, `i18n` (languages, routing, permalinks), `modules`, `media`, `cache`, `preview`, `analytics`, `redirects`, `history` (edit grouping), `activity` (the archive), `map`, `timeZone` and `exposeSchema`.
- **`plugins`**: the project options of each plugin, and whether it is on: `{ "seo": { "enabled": true, "options": { … } } }`.
- **`roles`**: the custom roles, by name, with their permissions, datasets, document types and limit on changes (`writeScope`).
- **`webhooks`**: each webhook's name, dataset, events, filter, projection, `includePrivate`, `debounceSeconds` and `enabled`.
- **`forms`**: the settings of each form, by form type: `notify`, `origins`, `retentionDays`, `captcha`, `statuses`, `rateLimit`, `successRedirect` and `errorRedirect` ([Forms](forms.md)). A captcha's `secretEnv` names the variable that holds its secret, so it travels. The form's fields are schema: the form must exist in the project you deploy to.
- **`ai`**: the AI settings ([Server AI: Projects](ai/projects.md#projects)). Provider keys belong to the connections of **Server admin › AI** and are never in the file.
  - `roles` (custom roles by name), `knowledge` and `privateMedia`: project admins change them.
  - `enabled`, `models` and `budget`: only an instance admin changes them.
  - `ai.agents`: whether each built-in agent is on (`enabled`), and the assistant's `name`, by agent: `assistant` and `actions` ([The assistant agent](ai-assistant.md#the-assistant-agent)), and `digest` (**Digest summaries**, [Digests: AI summary](digests.md#ai-summary)) while the notifications module is on in the project. A file that changes `digest` needs the module on in the target project, or turns it on itself under `settings.modules`.
  - `ai.instructions`: the project's own [instructions](ai-instructions.md#instructions-as-code) (levels project, dataset and agent), matched by level, dataset or agent and slug. Instance and organization instructions are not in the file.
- **`retention`**: the values of **Settings › Data retention**: `activity`, `analytics`, `email` and `ai` in days, `history` in days (`null` keeps every revision) and `historyKeepLast`. Only what the project keeps is listed.
- **`views`**: the shared saved views of each dataset (table, board, list and the other layouts), by dataset and id. Filters travel as they are, with values such as `@me`. Personal views stay their owner's.
- **`notifications`**: the project's [notification channels and rules](notification-channels.md#in-the-settings-file), by name. A rule names its channels by name. A channel's secret is there only as an environment reference.

`forms` is left out while the Forms module is off, `ai` while the AI module is off, and `notifications` while the notifications module is off.

It never holds a secret:

- Secret settings are left out: the preview secret, API keys and tokens. An environment reference such as `"apiToken": "env:CF_PURGE_TOKEN"` stays, because it names a variable on the server, not its value. Only an instance admin can deploy a file that adds or changes one (`env_reference_forbidden`).
- Plugin secrets and the options only a server admin sets stay on the server.
- A notification channel's URL, tokens and keys are left out, unless one is an environment reference (`"url": "env:TEAM_CHAT_WEBHOOK"`), which only an instance admin can deploy.
- Webhook secrets and headers are left out. So are webhook URLs: a deploy hook's URL is its key. The file shows the URL's `host` and `"url": null`. The URL of a generic CDN purge is left out for the same reason; a deploy without it keeps the project's.

These are not in the file. Change them where they live:

- the default dataset ([Datasets](datasets.md#the-default-dataset));
- the firewall and the schema owner;
- members, tokens, CORS origins, personal saved views and the saved filters of the activity log and analytics (each person's own).

## Pull, preview, deploy

Every command needs an admin token of the project (`--token` or `SEPARE_TOKEN`), or runs on the server without `--url`.

Over HTTP, a token is an agent: pulling and previews run at once, and the deploy waits for a person's approval in the project's Inbox. The command stops with `approval_required` and the link. On the server without `--url`, the deploy runs at once ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

1. Pull the file:

   ```bash
   npx separe pull settings --url https://cms.example.com --project $PROJECT
   ```

2. Change it, and see what a deploy would change:

   ```bash
   npx separe deploy --only settings --dry-run
   ```

   ```text
   Deploy to https://cms.example.com (project a1b2c3d4): settings (dry run)

   Settings (separe.settings.json)
     ~ settings.cache.maxAge: 60 → 300
     + roles["Translator"] (new)

   Dry run: nothing was saved. Next: separe deploy
   ```

3. Deploy it:

   ```bash
   npx separe deploy --only settings
   ```

   It shows the changes and asks. Scripts and CI pass `--yes`.

Without `--only`, `separe deploy` also deploys the schema, the automations and the dictionary of the repository, and checks every part before it saves one ([Deploying the schema](content-modeling/deploying.md#deploying-the-schema)).

The file is `separe.settings.json` next to `separe.config.*`. `settings: './config/settings.json'` in the config names another one, and `separe pull settings --out <path>` writes there. The reference: [CLI: deploy](../reference/cli/content.md#deploy).

## How deploy applies the file

- **Everything is checked first, against the project as it is.** Unknown keys, secrets, plugins this server does not have, datasets the project does not have and invalid values are listed together, and nothing is written (`422 invalid_settings_file`).
- **Ids of another project are dropped.** Alert webhooks (`analytics.alerts.webhooks`) that are not the project's, and plugin image options that name an asset it does not have, are left out, with a warning each.
- **It gives no documents to a site.** When documents are on none of the file's `sites`, the diff has a warning with their number. Add the site with `PUT …/sites` and `assign` first ([Add a second website](multisite.md#add-a-second-website)).
- **It merges.** A key the file leaves out stays as it is. `null` clears a key. Lists, such as `sites` and a role's permissions, are replaced.
- **It never deletes.** Plugins, roles, webhooks, notification channels and rules are matched by name (webhooks by name and dataset), forms by type, views by dataset and id, and instructions by level and slug, and created or updated. Remove one in the Studio or with the API.
- **Modules first.** `settings.modules` is saved before the other settings and sections. A file that turns the AI, Forms or notifications module on can carry its `ai`, `forms` or `notifications` section. A file that turns a module off and changes its section is refused (`module_disabled`).
- **Views.** Shared views count against the limit of 50 per type for the whole file. A personal view with the id of a view in the file is a `conflict`.
- **Custom roles by name.** The AI settings name custom roles by name. A role the same file creates is created first, so the AI settings can name it.
- **Secrets stay.** Secrets the target project has are kept: the file cannot clear them, because it never names them.
- **The usual checks apply.** Each part is saved through the same route as the Studio, with its validation, permissions and activity log entry. The deploy of the file is recorded as `project.settings_file_pushed`.
- **Webhook URLs.** `"url": null` keeps the target's URL. A webhook that is new to the project needs a URL in the file.

**The settings are not saved atomically.** The checks run before anything is written, so a file with problems changes nothing. But the parts are saved one after the other. If one still fails while saving, because another person changed the project in between, the deploy stops there. The error lists the parts that were saved before it (`details.applied`). Run `separe deploy --dry-run` again and deploy the rest.

## Apply one project's setup to another

1. Pull from the project you want to copy:

   ```bash
   npx separe pull settings --project $CLIENT_A
   ```

2. Edit what belongs to the client: `sites` (their URLs), the webhooks (write each one's `url`, or remove it), the forms' `notify` addresses and `origins`, and options that name things of the old project (an image, alert webhooks).
3. Check it against the new project, then deploy:

   ```bash
   npx separe deploy --only settings --dry-run --project $CLIENT_B
   npx separe deploy --only settings --project $CLIENT_B
   ```

What the target needs:

- the datasets that the roles, webhooks and views name;
- the form types the file has settings for;
- the document types of the views;
- on the server, the plugins the file turns on.

## Agents and HTTP

Agents (project admins) use `call_api` and one MCP tool:

- **`call_api` `GET /v1/projects/<project>/settings-file`**: the file.
- **`import_project_settings`** `{ file, dryRun? }`: `dryRun: true` lists the changes. Show them to the person, then apply with `confirm: true`.

Over HTTP:

```http
GET /v1/projects/<project>/settings-file
PUT /v1/projects/<project>/settings-file?dryRun=true
```

`PUT` takes the file as its body. Without `dryRun` it applies the file ([HTTP API: Settings file](../reference/http-api/projects.md#settings-file)).
