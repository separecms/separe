# Automation steps (example)

Automation steps (example) is a small plugin for developers. It adds two steps to [Automations](../../../docs/guides/automations.md) that any automation in the project can use: **Slugify text** and **Post to a chat webhook**. Its real job is to show how a plugin extends Automations, in about a hundred lines you can copy.

- **Slugify text** turns a text, usually a title, into a URL slug: "Café Opening Hours" becomes `cafe-opening-hours`.
- **Post to a chat webhook** sends a message to Slack, Mattermost, Rocket.Chat or Discord through an incoming webhook.

Editors and site owners see the two steps in **Automations › Add step**, under the plugin's title. Developers read `index.js` in this folder and the [automation steps API](../../../docs/reference/plugin-api/routes-and-tools.md#automation-steps) to write their own. Agents use the steps like any built-in step.

## Contents

- [Turn it on](#turn-it-on)
- [Settings](#settings)
- [The two steps](#the-two-steps)
- [Recipes](#recipes)
- [Write your own step](#write-your-own-step)
- [For agents](#for-agents)
- [FAQ](#faq)

## Turn it on

The plugin is in the repository under `examples/plugins/automation-step-example/` (MIT). It does not ship with the server. A server loads it from its config file, and Automations must be on.

1. Turn on the Automations module in **Server admin › Modules & plugins** ([Optional modules](../../../docs/self-hosting/modules.md)).
2. Copy the folder next to your `separe.config.*` and add it:

   ```js
   plugins: ['./plugins/automation-step-example/index.js']
   ```

3. Check that it is on for the server in **Server admin › Modules & plugins**, and in the project in **Settings › Modules & plugins**. It is on in every project by default.
4. Open **Automations**, build or open an automation, and choose **Add step**. The two steps are listed under **Automation steps (example)**.

The steps do nothing on their own. They run only when an automation uses them.

## Settings

The settings are defaults that the two steps start with. A step in an automation can still set its own value, and that value wins.

- **Server admin › Modules & plugins › Automation steps (example) › Configure › Defaults**: the defaults for every project. Instance admins set them.
- **Settings › Modules & plugins › Automation steps (example) › Configure › Steps** in a project: the same defaults for this project. **Reset** goes back to the server's value.

**Longest slug.** Default 96 characters, from 1 to 200. **Slugify text** cuts longer slugs to this length, and never ends a slug with a hyphen. Search engines and people read short URLs better, so most sites stay between 50 and 100.

**Sender name in chat.** Empty by default. The name **Post to a chat webhook** shows as the sender, for example "Separe" or "Website". Some chat tools ignore it and show the webhook's own name.

## The two steps

### Slugify text

- **Type:** `plugin:automation-step-example/slugify`
- **Input:** `text` (required), and `maxLength` to override **Longest slug**.
- **Output:** `{ slug }`. The slug is empty when the text has no letters or digits.
- **Side effects:** none, so dry runs run it as usual.

Accents are removed, letters are lowercased, and everything else becomes a single hyphen.

### Post to a chat webhook

- **Type:** `plugin:automation-step-example/chat-post`
- **Input:** `url` (required, an automation secret), `text` (required, up to 4000 characters, Slack formatting), and `username` to override **Sender name in chat**.
- **Output:** `{ ok, status }`.
- **Side effects:** a call to the chat tool. Dry runs skip it and return `{ ok: true, mocked: true }`.

The webhook URL is always an [automation secret](../../../docs/guides/automations/runs-and-security.md#secrets), never pasted into the step. The step can read only the secret its `url` names. An answer that is not `2xx` fails the step.

## Recipes

### Post to Slack when a post is published

1. In Slack, create an incoming webhook for the channel and copy its URL.
2. In Separe, open **Automations › Secrets** and add a secret named `SLACK_WEBHOOK_URL` with that URL.
3. Create an automation with the trigger **Content changed**, type `post`, event `published`.
4. Add the step **Post to a chat webhook**. Pick the secret for **url**, and write the text as an expression.

The same automation as JSON:

```json
{
  "id": "post-to-slack",
  "title": "Tell Slack about new posts",
  "trigger": { "type": "content.changed", "types": ["post"], "events": ["published"] },
  "steps": [
    { "id": "notify", "type": "plugin:automation-step-example/chat-post",
      "with": { "url": { "secret": "SLACK_WEBHOOK_URL" }, "text": { "expr": "\"Published: \" + $trigger.document.title" } } }
  ]
}
```

### Fill in a missing slug when a page is published

1. Create an automation with the trigger **Content changed**, type `page`, event `published`.
2. Add **Slugify text** with the page title as the text.
3. Add **Patch document** with the slug the first step returned, and publish the result.

```json
{
  "id": "fill-slug",
  "title": "Fill in missing slugs",
  "trigger": { "type": "content.changed", "types": ["page"], "events": ["published"], "filter": "!defined($trigger.document.slug.current)" },
  "steps": [
    { "id": "slug", "type": "plugin:automation-step-example/slugify", "with": { "text": { "expr": "$trigger.document.title" } } },
    { "id": "save", "type": "content.patch",
      "with": { "id": { "expr": "$trigger.documentId" }, "set": { "slug": { "expr": "{ \"_type\": \"slug\", \"current\": $steps.slug.slug }" } }, "publish": true } }
  ]
}
```

Test it with a dry run before you enable it. The slug step runs, and the patch is only simulated.

### Use one sender name for every project

1. Open **Server admin › Modules & plugins › Automation steps (example) › Configure › Defaults**.
2. Set **Sender name in chat**, for example "Website", and choose **Save**.

Projects that set their own name keep it.

## Write your own step

Copy `index.js` and change it. The parts that matter:

- `defineStep({ name, title, description, group, sideEffect, dryRun, withSchema, outputSchema, run })` describes one step. The type becomes `plugin:<plugin>/<name>`.
- `withSchema` is the JSON Schema of the step's input. Mark a field that takes a secret with `"x-secret": true`, and read it with `ctx.secret()`.
- `ctx.options` holds the plugin's settings in the run's project, as in `ctx.options.maxLength`.
- `ctx.fetch` sends outbound calls through the server's guard. Pass `ctx.signal`, so a timeout or a cancelled run stops the call.
- `options` in `definePlugin` are the settings on this page. The manifest's `settings` decides which page shows them.

The full contract is in [Plugin API: automation steps](../../../docs/reference/plugin-api/routes-and-tools.md#automation-steps). The rules every plugin step follows, such as dry runs and secrets, are in [Automations: plugin steps](../../../docs/guides/automations/flows.md#plugin-steps).

## For agents

The plugin has no MCP tools of its own. Its steps appear in the automation tools:

- `list_automation_step_types` lists both steps, with their input schema, output and examples.
- `validate_automation` and `test_automation` check an automation that uses them. A dry run never posts to chat.
- `get_plugin_settings` and `update_plugin_settings` with `plugin: "automation-step-example"` and `page: "steps"` read and change the defaults.

## FAQ

### I cannot find the steps in Add step. Why?

The plugin is off in this project, or the server does not load it. Check **Settings › Modules & plugins** first. Validation answers `unknown_step_type`, with a hint to turn the plugin on, until it is on.

### My chat message did not arrive. Where do I look?

Open the automation's **Runs** tab and the failed run. The step shows the chat tool's HTTP status. Check the secret's URL, and that the run was not a dry run: dry runs skip this step.

### Can I paste the webhook URL into the step?

No. The URL field takes a secret only, so the URL never appears in the automation's JSON or in run logs. Add it under **Automations › Secrets**.

### Does it work with Discord or Mattermost?

Any tool that accepts a Slack-style incoming webhook with a JSON `{ "text": "…" }` body works: Slack, Mattermost and Rocket.Chat. For Discord, add `/slack` to the end of the webhook URL. For other tools, such as Microsoft Teams, use the built-in **HTTP request** step.

### Should I use this plugin in production?

You can, but it is an example. For a one-off slug or chat message, the built-in steps (**Transform**, **HTTP request**) often do the same without a plugin. Its value is as a starting point for your own steps.
