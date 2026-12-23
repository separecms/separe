---
updated: 2026-12-22
---

# Connect Slack

Connect a project's [chat app](../chat-channels.md) to one Slack workspace. People write to it in a direct message, or mention it in a channel.

You need a Slack account that may install apps in the workspace, and a Separe server with a public HTTPS address.

Separe's side is tested against a local stand-in that signs requests as Slack documents it, not against a real workspace. Test your connection before you announce it.

**On this page**

- [Set it up](#set-it-up)
- [The app manifest](#the-app-manifest)
- [Channels](#channels)
- [Change or replace the app](#change-or-replace-the-app)
- [What Separe checks](#what-separe-checks)
- [Troubleshooting](#troubleshooting)

## Set it up

1. In **Settings › Notifications › Chat app**, select **Add a connection** and pick **Slack**. The connection starts in the **Setup** state, with its events URL and its app manifest.
2. Open [api.slack.com/apps](https://api.slack.com/apps) and choose **Create New App › From a manifest**. Pick the workspace, choose **JSON** and paste the manifest.
3. Choose **Install to Workspace** and allow it.
4. Copy two values from the app into the connection, then **Save**:
   - **Signing Secret**, from **Basic Information › App Credentials**;
   - **Bot User OAuth Token** (`xoxb-…`), from **OAuth & Permissions**.
5. In the app's **Event Subscriptions**, select **Retry** next to the Request URL. Slack verifies the address, which works only after the signing secret is saved.
6. Select **Test** in Separe. With a channel id it also posts a test message there; invite the app to the channel first.
7. Tell people to [link their account](../chat-channels.md#link-your-chat-account).

When you save the bot token, Separe asks Slack which workspace it belongs to. The connection answers that workspace only.

## The app manifest

Copy it from the connection: it has your events URL in both places. The app gets the connection's name, or **Separe** while the connection has "Slack" in its name.

```json
{
  "display_information": { "name": "Separe", "description": "Ask your Separe project and decide what waits for you" },
  "features": {
    "app_home": { "home_tab_enabled": false, "messages_tab_enabled": true, "messages_tab_read_only_enabled": false },
    "bot_user": { "display_name": "Separe", "always_online": true }
  },
  "oauth_config": { "scopes": { "bot": ["app_mentions:read", "chat:write", "im:history"] } },
  "settings": {
    "event_subscriptions": { "request_url": "<events URL>", "bot_events": ["app_mention", "message.im"] },
    "interactivity": { "is_enabled": true, "request_url": "<events URL>" },
    "org_deploy_enabled": false,
    "socket_mode_enabled": false,
    "token_rotation_enabled": false
  }
}
```

What the scopes allow:

- `im:history`: read the direct messages people send to the app.
- `app_mentions:read`: read messages that mention the app.
- `chat:write`: post answers and edit them.

The app cannot read the other messages of a channel.

## Channels

In a channel, invite the app and mention it:

```text
/invite @Separe
@Separe which posts are still drafts?
```

It answers in the thread of the message. Unless **Answer in channels** is on, the answer is a note to write a direct message ([Shared spaces](../chat-channels.md#shared-spaces)).

A channel shared with another organization (Slack Connect) never gets content, also when the setting is on. Messages from people of another organization are ignored.

## Change or replace the app

- **A new bot token of the same workspace** keeps everyone linked.
- **Another signing secret, or a token of another workspace,** unlinks everyone who linked through the connection. The Studio asks first. People link again with a new code.
- **Removing the connection** unlinks its people too. Remove the app in Slack yourself.

Token rotation, org-wide installation and Socket Mode are not supported.

## What Separe checks

- The signature of every request, over its raw body, with the app's signing secret.
- Its timestamp: at most five minutes old.
- The workspace: another one is refused with `403 chat_workspace_refused`.
- Repeats: an event or a click that Slack sends twice is handled once.

Answers go to the channel and the thread the question came from. Separe never calls an address from a Slack message.

## Troubleshooting

- **Slack says the Request URL did not respond with the challenge**: save the signing secret in Separe first, then select **Retry**. The server must be reachable from the internet.
- **`401 chat_signature_invalid`**: the signing secret is another app's, or the server's clock is wrong by more than five minutes.
- **`invalid_auth` when you save or test**: copy the bot token again. It changes when the app is reinstalled.
- **`not_in_channel`**: invite the app to the channel.
- **`missing_scope`**: compare the app's scopes with the manifest, reinstall the app and save its new token.
- **The person cannot write to the app**: in the app's **App Home**, the **Messages Tab** must be on and not read-only. The manifest sets both.
