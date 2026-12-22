Summary:
- Breaking: Digests and Chat channels are part of the Notifications module, with one page at each level: Rules, Channels, Digests, Chat app and Delivery log. An upgrade keeps everything, and what was off stays silent.
- Rules, digests and the chat app can each be paused for a project, an organization or the server, for a while or until someone resumes.
- A digest goes to the same channels as rules and automations. Slack, Microsoft Teams, Discord and Google Chat are channel kinds of their own.

Module: notifications

### Added

- **Pauses.** `GET` and `PUT …/notification-pauses` at each level pause `rules`, `digests` or `chat`, with an optional end. The Studio has **Pause all** on Rules and Digests, **Pause** on Chat app, and a notice that says who paused and why.
- **Merging modules.** `mergeSwitches` (`src/lib/switch-merge.ts`) and `scripts/merge-modules.mjs` join the stored switches of several modules into one, for both databases (CONTRIBUTING › Merging modules).

### Changed

- **One registry of channel kinds** (`src/channels/`): Slack, Microsoft Teams, Discord, Google Chat, signed webhook, email and SMS. Each kind defines its settings, secrets, check, message, sending and limits in one place. Rules, digests and the automations' **Post to a channel** send through it.
- **One transport.** Channels, content webhooks, the automations' signed webhook step and alerts share the address guard, the signature and the timeout. Content webhooks are not part of the module and do not depend on its switch.
- **Google Chat** is one kind: through the space's webhook, or as the project's chat app.
- **The Studio's Notifications page** has the tabs Rules, Channels, Digests, Chat app (projects) and Delivery log. Each tab has its own address.
- **Form emails** go out as one message per address, so one refused address does not stop the others and nobody sees the other recipients.
- A channel body with a field its kind does not have is refused, with the fields it takes in the hint.

### Upgrade notes

The migrations run at the first start. Nothing is deleted, and nothing starts to send that was silent.

- **The module** is on at the server, an organization or a project when Notifications, Digests or Chat channels was on there.
- **What was off stays off.** Where one of the three was off and the module is now on, its part is paused with the reason "off before an upgrade". Look for the notice on **Rules**, **Digests** and **Chat app**, and select **Resume** if you want it.
- **Digests that named a chat space** name a Google Chat channel now. The upgrade creates it, with the digest's history.
- **Digests' channels in a place where Notifications was off** are paused with a reason, so that rules do not start to use them.

Change these in scripts, settings files and agents:

- **Module names:** `digests` and `chat` are not modules. A switch write that names one answers `400 not_a_module` with what to use. Use `notifications`.
- **Channel kinds:** `kind: "webhook"` with `format` is `kind: "slack"`, `"teams"`, `"discord"` or `"google_chat"`; `format: "json"` is `kind: "webhook"`. `kind: "chat"` is `kind: "google_chat"` with `connectionId` and `space`. This holds for the API and for `notifications.channels` in a settings file.
- **Digest targets:** `{ "chat", "space" }` is gone. A target is `{ "channel": "nch_…" }`.
- **Pausing digests:** `PUT …/digests/pause` is `PUT …/notification-pauses` with `"part": "digests"`. `GET …/digests` has no `pause`. The error `digests_paused` is `notifications_paused`, and the activity entries `digest.paused` and `digest.resumed` are `notification.paused` and `notification.resumed`.
- **Studio addresses:** `settings/digests` is `settings/notifications/digests`, and `settings/ai/chat` is `settings/notifications/chat`. A link to a digest in an email sent before the upgrade opens "Page not found".
