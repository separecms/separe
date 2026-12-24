---
updated: 2026-12-24
---

# Notifications to channels

Send chosen activity to the places your team already reads: a Google Chat space, a Slack, Microsoft Teams or Discord channel, any URL as a signed webhook, a list of email addresses, or phones by SMS. A page was published, a form arrived, an automation failed, two-factor authentication was reset: the message arrives with a link back to the Studio.

In the Studio: [Set up notifications](../manual/notifications.md).

Notifications to channels are part of the optional [Notifications module](../self-hosting/modules.md#notifications-notifications). The module also has [digests](digests.md) and the [chat app](chat-channels.md). It is off until an instance admin turns it on. A person's own notifications (the bell and **Account › Notifications**) are not part of it and work either way.

**On this page**

- [Turn it on](#turn-it-on)
- [Three levels](#three-levels)
- [Channels](#channels)
- [Set up Google Chat](#set-up-google-chat)
- [Set up Slack](#set-up-slack)
- [Set up Microsoft Teams](#set-up-microsoft-teams)
- [Set up Discord](#set-up-discord)
- [Signed webhook](#signed-webhook)
- [Email addresses](#email-addresses)
- [SMS](#sms)
- [Rules](#rules)
- [What a rule may send](#what-a-rule-may-send)
- [The message](#the-message)
- [Bursts, limits and quiet hours](#bursts-limits-and-quiet-hours)
- [Delivery, retries and pausing](#delivery-retries-and-pausing)
- [Pause rules, digests or the chat app](#pause-rules-digests-or-the-chat-app)
- [In the settings file](#in-the-settings-file)
- [Agents and the API](#agents-and-the-api)

## Turn it on

1. An instance admin opens **Server admin › Modules & plugins** and turns on **Notifications**.
2. Open the **Notifications** page of the level you want (below).
3. Add a channel in **Channels** and check it with **Send a test**.
4. Add a rule in **Rules**: choose the activity, the channel, and run **Preview**.

From the command line:

```bash
npx separe-server instance on notifications
```

## Three levels

Each level has its own rules, channels, digests and delivery log:

- **The server**: **Server admin › Notifications**. Instance admins. Its rules see every activity entry of the server.
- **An organization**: **Organization settings › Notifications**. Organization administrators. Its rules see the activity of the organization and of its projects.
- **A project**: **Settings › Notifications** in the project. Project admins. Its rules see the project's activity.

The levels add up: a project's rules and its organization's rules both send. A rule sends only to the channels of its own level.

An organization or a project can turn the module off for itself in its **Modules & plugins**.

## Channels

A channel is where messages go. It has a name, a kind and its settings:

- **Slack**, **Microsoft Teams**, **Google Chat** and **Discord**: the chat's incoming webhook URL. In a project, a Google Chat channel can post as the project's [chat app](chat-channels.md#post-activity-to-a-space) instead.
- **Signed webhook**: any URL. It gets JSON [signed](#signed-webhook) like a content webhook.
- **Email**: up to 20 addresses.
- **SMS**: up to 10 phone numbers, through Twilio, Vonage or your own HTTP gateway.

Rules, [digests](digests.md#channels) and the automation step [Post to a channel](automations/flows.md) send through the same channels, with the same checks, retries and log.

Webhook URLs, auth tokens and API secrets are secrets:

- They are stored encrypted with `SEPARE_SECRET_KEY`.
- No page, API answer, log or activity entry shows them again. A webhook URL shows as its host only (`https://chat.googleapis.com/…`).
- To change one, paste the new value. Leave the field empty to keep the saved one.

An instance admin can keep a secret in the server's environment instead. Through the API or the settings file, set the field to an environment reference such as `"url": "env:TEAM_CHAT_WEBHOOK"`:

- The channel is checked with the variable's value and stores only the reference.
- Only an instance admin may set one. Anyone else gets `403 env_reference_forbidden`.
- Separe's own secrets cannot be named (`403 secret_env_forbidden`), nor variables outside `SEPARE_TARGET_ENV_ALLOW` when it is set.

Treat a chat's webhook URL like a password: anyone with it can post to the channel.

**Send a test** sends a message that starts with `Separe test:` and shows the answer of the receiving service (HTTP status and the first part of its body). At most 10 tests per channel in 10 minutes.

## Set up Google Chat

1. In Google Chat, open the space.
2. Open the space's menu (its name at the top) › **Apps & integrations** › **Webhooks** › **Add webhook**.
3. Give it a name, for example `Separe`, and save.
4. Copy the URL. It starts with `https://chat.googleapis.com/v1/spaces/`.
5. In Separe, **Notifications › Channels › New channel** › **Google Chat**, paste the URL, and add the channel.
6. Click **Send a test**. The space shows *Separe test: notifications to “…” work*.

A Google Workspace administrator may have to allow incoming webhooks for your organization.

A message in Google Chat is a card:

- **The header:** the activity (*Published “Spring sale”*) and where it happened (*Demo site · Acme*), with the Separe mark when the server has a public address.
- **The facts:** Who, What (the document and its type), When, and Changed (the fields an update changed).
- **The button:** **Open in Separe** opens the entry in the Studio.

**Reply in threads** (on by default) puts messages about the same thing in one thread of the space: every change to one document, one rule or one automation, and the bursts of one rule. Turn it off in the channel to post each message on its own.

## Set up Slack

1. Go to `https://api.slack.com/apps` and create an app for your workspace (from scratch).
2. Open **Incoming Webhooks**, turn them on, and click **Add New Webhook to Workspace**.
3. Choose the channel and allow it.
4. Copy the URL. It starts with `https://hooks.slack.com/services/`.
5. In Separe, add a **Slack** channel and paste the URL.

Slack messages have the title in bold, where it happened, the facts as fields, and an **Open in Separe** button.

## Set up Microsoft Teams

Teams receives webhooks through the Workflows app:

1. In the Teams channel, open **…** › **Workflows**.
2. Choose the template **Post to a channel when a webhook request is received**.
3. Confirm the team and the channel, and finish.
4. Copy the URL it shows.
5. In Separe, add a **Microsoft Teams** channel and paste the URL.

Separe posts an Adaptive Card with the title, where it happened, the facts and an **Open in Separe** button.

## Set up Discord

1. In Discord, open the channel's settings › **Integrations** › **Webhooks** › **New Webhook**.
2. Click **Copy Webhook URL**.
3. In Separe, add a **Discord** channel and paste the URL.

Messages never ping anyone: `@everyone` and other mentions in a title are not resolved.

## Signed webhook

A **Signed webhook** channel posts JSON to any URL, for your own service or a tool such as n8n. Adding the channel shows its signing secret once. Rotate it with `rotateSecret: true` on the API.

The body:

```json
{
  "type": "separe.notification",
  "id": "ndl_…",
  "test": false,
  "channel": { "id": "nch_…" },
  "rule": { "id": "nrl_…", "name": "Published posts" },
  "title": "Published “Spring sale”",
  "subtitle": "Demo site · Acme",
  "text": "",
  "url": "https://cms.example.com/admin/p/abc123/production/activity/aud_…",
  "facts": [
    { "label": "Who", "value": "Ann" },
    { "label": "What", "value": "Spring sale (post)" },
    { "label": "When", "value": "2026-12-14 09:30 UTC" }
  ],
  "count": 1,
  "lines": [],
  "more": 0,
  "thread": "separe-4f1c…",
  "events": [{ "id": "aud_…", "ts": "2026-12-14T09:30:00.000Z", "action": "document.published", "summary": "Published “Spring sale”", "actor": "Ann", "docType": "post", "projectId": "abc123", "url": "…" }]
}
```

The headers:

- `separe-signature`: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, the same scheme as content webhooks ([Verifying signatures](webhooks.md#verifying-signatures)).
- `separe-delivery-id`, `separe-channel-id`, and `separe-event: notification`.

## Email addresses

An email channel sends to the addresses you type in. Use it for a team mailbox or people without a Separe account.

- The mail goes through the email settings of the level: the project's, the organization's, or the server's.
- The email pipeline's rate limits, suppression list, sandbox and log apply. The email log shows these messages with the source `channel`.
- Each message names the rule and links to the Notifications page.

## SMS

An SMS channel texts up to 10 numbers in E.164 form: a plus, the country code and the number, without spaces (`+421900123456`).

Choose a connector:

- **Twilio**: the Account SID, the auth token, and the sender (a Twilio number, or a Messaging Service SID that starts with `MG`).
- **Vonage**: the API key, the API secret, and the sender (a number or a name of up to 11 characters).
- **HTTP gateway**: your own URL. Separe posts `{ "to", "from", "text", "id", "test" }` as JSON, signed like [a signed webhook](#signed-webhook), with an optional bearer token.

Text messages cost money. Each channel has a daily cap (50 by default, at most 1000, counted per UTC day). Messages over the cap are skipped and logged with `sms_daily_cap`. A text holds the title and the link.

**Short links** (on for a new channel) replace the long Studio link with a short one of this server, so the title keeps its room:

```text
Hello world was published https://cms.example.com/n/7k2m9q4x1c8v3b6n0p5r
```

- The short link opens the same Studio page, which asks for a sign-in like any Studio link.
- It works while the delivery is in the log (30 days), then answers `404 short_link_not_found`.
- The code is random (about 100 bits) and leads only to this server's Studio, never elsewhere.

Turn it off in the channel to send the full link. In the API it is the channel's `shortLinks`.

## Rules

A rule says which activity goes to which channels. In **Rules › New rule**:

- **When**: the activity. Pick actions from the list (**Common** first, then grouped by area), or type a pattern:
  - an action: `document.published`
  - a prefix: `forms.*`, `auth.2fa.*`, `automation.*`
  - every action: `*`
- **Only**: optional filters:
  - document types, picked from the project's schema (at an organization or the server, typed by name)
  - datasets, picked the same way
  - who acted: people, agents and tokens, or Separe itself
  - projects, picked by name (rules of an organization or the server). An organization's rule names its own projects only; another project is `422 invalid_notification_rule`.
- **Send to**: one or more channels of the same level.
- **Message**, **Pace** and **Preview**: below.

The rules list shows, for each rule:

- what it sends, in words (*Published a document*), and its filters, pace and quiet hours
- where it sends it and when it last did; a channel that fails or is off says so
- a switch that turns it on or off

**Suggested rules** under the list are common ones that you do not have yet. A click opens a new rule with its actions filled in; nothing is saved until you create it.

**Preview** checks the rule against the latest 50 activity entries of the level. It lists the entries it would have sent and shows the message each channel would get. Nothing is saved or sent. Agents do the same with `dryRun: true`.

Turn a rule off to keep it for later. Deleting a channel takes it out of every rule that used it.

## What a rule may send

A rule forwards only what the administrators of its level read in their own activity log:

- A project's rule sees only that project's activity.
- An organization's rule sees the organization and its projects, never another organization's.
- **A sent form** is `form.submitted` (*A visitor sent a form*). Submissions are private, so the rule also needs **Include private types and datasets**; without it nothing is sent, and the Studio says so. Pick the form under the document types to hear of one form only. The message names the form and links to it, never what the visitor wrote.
- Activity of private document types and private datasets stays out, unless the rule turns on **Include private types and datasets**. A chat or a phone is outside Separe; its readers are not the project's members.
- Email addresses in a message are shortened (`a…@example.com`).

## The message

Every message has a title, where it happened, and the facts of the entry: Who, What, When, and Changed for an update. The title is the activity in one sentence; the text is empty unless the rule or the action sets one.

To change the title or add a text, fill in **Title** and **Text** with placeholders:

- `{summary}`: the activity in one sentence, as the activity log reads it, without the list of changed fields (that is the Changed fact).
- `{actor}`: who did it.
- `{target}`, `{type}`, `{dataset}`: what it was about.
- `{project}`, `{organization}`, `{where}`: where it happened.
- `{time}`, `{url}`, `{rule}`, `{count}`, `{action}`.

Example:

```text
Title: {summary}
Text:  Check it before the newsletter goes out.
```

## Bursts, limits and quiet hours

- **Bursts**: *Collect for 1 minute* (up to 1 hour) puts every matching entry in that time into one message: a title such as *12 activity entries: Published posts*, the first ten entries as a list, and *And 2 more*.
- **Most messages an hour, per channel**: entries over the limit are not sent. The delivery log counts them in one row with the status *Skipped*.
- **Quiet hours**: for example 22:00 to 07:00 in your time zone. Entries in that time wait and go out as one message when the quiet hours end.

## Delivery, retries and pausing

Delivery never slows down the action that caused it. Separe records the activity first, then matches the rules in the background and sends within seconds.

- A failed attempt is retried after 30 seconds, 2 minutes, 10 minutes and 1 hour. An answer the retry cannot change (a 4xx other than 408 or 429) fails at once.
- After 10 failed attempts in a row, the channel pauses itself. The page shows it as *Paused* with the last error, and the activity log records `notification.channel_paused`. Its messages wait. Fix the URL or the credentials, **Send a test**, then **Resume**.
- **Delivery log** lists every message for 30 days: when, channel, rule, status, HTTP status, error and attempts. **Retry** sends a failed message again.
- An instance admin sees the messages of every level in one list, next to the emails, in **Server admin › Message log** ([Message log](../self-hosting/email.md#message-log)).

## Pause rules, digests or the chat app

Three parts of the module send by themselves, and each can be paused for a whole place: a holiday, an incident or a migration. Nothing is turned off or deleted.

1. Open **Notifications** at the level, then **Rules**, **Digests** or **Chat app** (projects).
2. Select **Pause all** (**Pause** for the chat app), and choose: until you resume, for a day, for a week or for 30 days.
3. To end it, select **Resume** on the notice. A pause with an end lifts itself.

What each pause holds:

- **Rules**: new activity matches no rule. Messages that already wait stay in the delivery log until it ends, the automations' messages to channels too.
- **Digests**: scheduled digests are skipped. Each person's next one covers the time since their last. **Send now** is refused.
- **Chat app**: it answers nobody and posts nothing.

A test still works: a channel's, a digest to yourself, a connection's.

A pause reaches down. The server's holds the part everywhere, an organization's its own and that of its projects. The pages below show it, and only the level that paused can resume.

A part that was off before an upgrade joined it into this module is paused with that reason. Nothing was started; resume it when you want it.

Agents use the settings section `notificationPauses` ([Sections](../reference/mcp-tools/settings.md#sections)). Scripts use one route at each level ([HTTP API](../reference/http-api/automations-and-webhooks.md#notifications-to-channels)):

```text
PUT /v1/projects/<id>/notification-pauses
{ "part": "rules", "paused": true, "until": "2026-12-31T08:00:00Z" }
```

`until` is optional. The activity log records `notification.paused` and `notification.resumed`.

## In the settings file

A project's channels and rules travel in its [settings file](settings-as-code.md), in the `notifications` section, while the module is on:

```json
"notifications": {
  "channels": [
    { "name": "Editorial team inbox", "kind": "email", "enabled": true, "addresses": ["editorial-team@example.com"] },
    { "name": "Team chat", "kind": "google_chat", "enabled": true, "threads": true, "url": "env:TEAM_CHAT_WEBHOOK" }
  ],
  "rules": [
    { "name": "Published posts to the team", "enabled": true, "channels": ["Editorial team inbox"],
      "filters": { "action": ["document.published"], "docType": ["post"] }, "batchSeconds": 60,
      "maxPerHour": null, "quietHours": null, "template": null, "includePrivate": false }
  ]
}
```

- Channels and rules are matched by name. A rule names its channels by name too.
- Secrets never go into the file. A secret field is there only as an environment reference (`"url": "env:TEAM_CHAT_WEBHOOK"`), which an instance admin sets. Leave a secret out, or set it to `null`, to keep the target's.
- Anything else in a secret field is refused (`secret_in_file`). So is a Vonage API key: set it in the Studio.
- Push creates and updates channels and rules. It never deletes one.

## Agents and the API

Channels hold addresses and secrets, so a person sets them up in the Studio: agents get `403 studio_only` for channel changes ([Agent boundaries](../reference/permissions.md#agent-boundaries)). Agents read the channels and manage the rules. The MCP tools take `scope` (`project`, `organization` or `instance`):

- `list_notification_channels`
- `list_notification_rules` (with `actions: true`, the catalog of actions), `upsert_notification_rule` (with `dryRun: true`, the preview), `delete_notification_rule`
- `list_notification_deliveries`

A good order for an agent:

1. `list_notification_channels`: pick the channel. With none, give the user the Studio link to add one.
2. `upsert_notification_rule` with `dryRun: true`: read the preview.
3. The same call without `dryRun`.

For example, a rule for published posts:

```json
{ "tool": "upsert_notification_rule", "arguments": { "name": "Published posts", "filters": { "action": ["document.published"], "docType": ["post"] }, "channels": ["nch_…"], "dryRun": true } }
```

The HTTP routes are under `/v1/projects/:projectId`, `/v1/organizations/:organizationId` and `/v1/instance`: [HTTP API: notifications to channels](../reference/http-api/automations-and-webhooks.md#notifications-to-channels). The errors are [notification error codes](../reference/http-api/error-codes/operations.md#notification-error-codes).
