# HTTP recipes: projects and the server

Actions without a tool of their own, as the arguments of `call_api`. Content, media, notes and discussions: [api-recipes-content](api-recipes-content.md). Automations and translation have theirs in their own skills.

- Replace each `<…>`; ids come from the list named in the line or from a `GET` of the same path.
- A recipe with `"dryRun": true` changes nothing: send it as written, show the result, then send it without `dryRun`.
- `"confirm": true` belongs in the call once the user agreed.
- `describe_api { route: "POST /v1/projects/:pid/hooks" }` documents a route; `{ q: "webhook" }` finds others.
- A setting (a switch, a limit, a pause) is not here: `update_settings`.

## Webhooks

A change waits for a person's approval in the Inbox.

- List them: `{ "method": "GET", "path": "/v1/projects/<project>/hooks" }`
- Create one (the answer has the secret once): `{ "method": "POST", "path": "/v1/projects/<project>/hooks", "body": { "name": "Revalidate", "url": "https://www.example.com/api/revalidate", "events": ["published", "unpublished", "deleted"], "filter": "_type == \"post\"" } }`
- Change or turn off: `{ "method": "PATCH", "path": "/v1/projects/<project>/hooks/<id>", "body": { "enabled": false } }`
- Send a test event: `{ "method": "POST", "path": "/v1/projects/<project>/hooks/<id>/test" }`
- Failed deliveries: `{ "method": "GET", "path": "/v1/projects/<project>/hooks/<id>/deliveries" }`
- Send a delivery again: `{ "method": "POST", "path": "/v1/projects/<project>/hooks/deliveries/<id>/retry" }`
- Rotate the secret (the receiver needs the new one): `{ "method": "POST", "path": "/v1/projects/<project>/hooks/<id>/secret", "confirm": true }`
- Delete: `{ "method": "DELETE", "path": "/v1/projects/<project>/hooks/<id>", "confirm": true }`

## Schema

- Ask the project's AI model for a type (nothing is saved): `{ "method": "POST", "path": "/v1/projects/<project>/schema/propose", "body": { "prompt": "An event with a date, a venue and a ticket link" } }`
- Replace the whole schema (types left out are removed; for some types use `upsert_type`): `{ "method": "PUT", "path": "/v1/projects/<project>/schema", "body": { "types": [{ "name": "post", "type": "document", "fields": [{ "name": "title", "type": "string" }] }] }, "dryRun": true, "confirm": true }`

## Caches and URLs

- Drop cached query results (and purge the CDN): `{ "method": "POST", "path": "/v1/projects/<project>/cache/invalidate", "body": { "dataset": "<dataset>", "purgeCdn": true } }`
- Rebuild the table of URLs: `{ "method": "POST", "path": "/v1/projects/<project>/routes/rebuild" }`

## Snapshots and copies

- Schedule snapshots (cron in UTC): `{ "method": "POST", "path": "/v1/projects/<project>/backup/schedules", "body": { "name": "Nightly", "cron": "0 3 * * *", "targetId": "local", "retention": { "keepLast": 14 } } }`
- Change a schedule: `{ "method": "PATCH", "path": "/v1/projects/<project>/backup/schedules/<id>", "body": { "enabled": false } }`
- Run a schedule now: `{ "method": "POST", "path": "/v1/projects/<project>/backup/schedules/<id>/run" }`
- Delete a schedule (its snapshots stay): `{ "method": "DELETE", "path": "/v1/projects/<project>/backup/schedules/<id>", "confirm": true }`
- Find snapshots a target holds that the list does not show: `{ "method": "POST", "path": "/v1/projects/<project>/snapshots/rescan", "body": { "target": "local" } }`
- Copy a snapshot to another target: `{ "method": "POST", "path": "/v1/projects/<project>/snapshots/<id>/copy", "body": { "to": "<target>" } }`
- Copy the project to another Separe server (a target of kind `separe`): `{ "method": "POST", "path": "/v1/projects/<project>/copy-to-server", "body": { "target": "<target>" }, "dryRun": true, "confirm": true }`

## Dashboards

- Change named widgets: `{ "method": "PATCH", "path": "/v1/dashboards/project/<project>/definition", "body": { "widgets": { "<key>": { "width": 6 } } }, "dryRun": true }`
- Save the dashboard as a template of the organization: `{ "method": "POST", "path": "/v1/dashboards/project/<project>/templates", "body": { "title": "Editorial" }, "dryRun": true }`
- Delete a saved template: `{ "method": "DELETE", "path": "/v1/dashboards/project/<project>/templates/<template>", "dryRun": true, "confirm": true }`

## Logs, alerts and AI checks

- Send a test to the analytics alert channels: `{ "method": "POST", "path": "/v1/projects/<project>/analytics/alerts/test" }`
- Archive old activity now: `{ "method": "POST", "path": "/v1/projects/<project>/activity/archive/run", "dryRun": true }`
- Stop a running AI eval: `{ "method": "POST", "path": "/v1/projects/<project>/ai/evals/runs/<id>/cancel" }`
- Cancel a plugin's pending job (`GET` the same path without the id): `{ "method": "DELETE", "path": "/v1/projects/<project>/plugins/<plugin>/jobs/<id>", "confirm": true }`

## Email and notifications

- Send a logged email again (only when its body was stored): `{ "method": "POST", "path": "/v1/projects/<project>/email/messages/<id>/resend", "confirm": true }`
- Make a new token for the provider's event webhook (shown once; the old one stops): `{ "method": "POST", "path": "/v1/projects/<project>/email/events-token" }`
- Test the organization's transport: `{ "method": "POST", "path": "/v1/organizations/<organization>/email/test", "body": { "to": "<address>" } }`
- Test the server's transport: `{ "method": "POST", "path": "/v1/instance/email/test", "body": { "to": "<address>" }, "confirm": true }`
- Send a failed account email again: `{ "method": "POST", "path": "/v1/instance/email/messages/<id>/resend", "confirm": true }`
- Send a chat or SMS message again (`list_notification_deliveries`): `{ "method": "POST", "path": "/v1/projects/<project>/notification-deliveries/<id>/retry" }`
- The same for an organization: `{ "method": "POST", "path": "/v1/organizations/<organization>/notification-deliveries/<id>/retry" }`
- The same for the server: `{ "method": "POST", "path": "/v1/instance/notification-deliveries/<id>/retry" }`
- The email notifications of the person you act for: `{ "method": "PATCH", "path": "/v1/auth/notifications", "body": { "delivery": { "<kind>": "daily" } } }` (`GET` lists the kinds)

## The server

For instance admins.

- Install a bundled plugin: `{ "method": "POST", "path": "/v1/instance/plugins/<plugin>/install", "dryRun": true, "confirm": true }`
- Uninstall it: `{ "method": "POST", "path": "/v1/instance/plugins/<plugin>/uninstall", "dryRun": true, "confirm": true }`
- Light database maintenance: `{ "method": "POST", "path": "/v1/instance/database/maintenance", "body": { "action": "optimize" }, "dryRun": true, "confirm": true }`
- Try waiting file moves again: `{ "method": "POST", "path": "/v1/instance/file-moves/retry", "dryRun": true }`
- Archive old activity of every project: `{ "method": "POST", "path": "/v1/instance/activity/archive/run", "dryRun": true }`

The site address changes how everyone reaches the server: read [site-address-and-setup](site-address-and-setup.md) first.

- Move the server to its domain: `{ "method": "PUT", "path": "/v1/instance/site-address", "body": { "url": "cms.example.com" }, "dryRun": true, "confirm": true }`
- Stop redirecting from the previous address: `{ "method": "DELETE", "path": "/v1/instance/site-address/previous", "confirm": true }`
- Give projects their own hosts: `{ "method": "PUT", "path": "/v1/instance/site-address/base-domain", "body": { "baseDomain": "api.example.com" }, "dryRun": true, "confirm": true }`
- Check the address from the internet (only when the user asks): `{ "method": "POST", "path": "/v1/instance/site-address/check-outside" }`
- Choose the probe of that check: `{ "method": "PUT", "path": "/v1/instance/site-address/reach-probe", "body": { "url": "default" }, "confirm": true }`
- Let this server check others (waits for a person's approval): `{ "method": "PUT", "path": "/v1/instance/site-address/serve-probe", "body": { "enabled": true }, "confirm": true }`
- Close the first-run wizard: `{ "method": "PATCH", "path": "/v1/instance/setup", "body": { "steps": { "site": "skipped" }, "completed": true }, "confirm": true }`
