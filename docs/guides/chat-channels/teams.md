---
updated: 2026-12-22
---

# Connect Microsoft Teams

Connect a project's [chat app](../chat-channels.md) to the Microsoft Teams of one organization (one Entra tenant). People write to it in a personal chat, or mention it in a channel or a group chat.

You need an Azure subscription, the right to upload a custom app to Teams, and a Separe server with a public HTTPS address.

Separe's side is tested against a local stand-in that signs requests as Microsoft documents it, not against a real tenant. Test your connection before you announce it.

**On this page**

- [Set it up](#set-it-up)
- [The app manifest](#the-app-manifest)
- [Channels and group chats](#channels-and-group-chats)
- [Change or replace the bot](#change-or-replace-the-bot)
- [What Separe checks](#what-separe-checks)
- [Limits of the support](#limits-of-the-support)
- [Troubleshooting](#troubleshooting)

## Set it up

1. In **Settings › Notifications › Chat app**, select **Add a connection** and pick **Microsoft Teams**. The connection starts in the **Setup** state, with its events URL.
2. In the Azure portal, create an **Azure Bot**. Choose the type **Single Tenant** and **Create new Microsoft App ID**.
3. Open the bot's **Configuration**:
   - paste the events URL as the **Messaging endpoint** and apply it;
   - copy the **Microsoft App ID** and the **App Tenant ID** into the connection.
4. Select **Manage Password** next to the app ID, add a client secret, and copy its **Value** into the connection. **Save**.
5. In the bot's **Channels**, add **Microsoft Teams**.
6. Make the app package (see [below](#the-app-manifest)) and upload it:
   - for everyone: **Teams admin center › Teams apps › Manage apps › Upload new app**;
   - for yourself: in Teams, **Apps › Manage your apps › Upload an app**.
7. Select **Test** in Separe. It asks Microsoft for a token. With a channel id it also posts a test message there; add the app to the team first.
8. Tell people to add the app and [link their account](../chat-channels.md#link-your-chat-account).

A client secret expires. Note the date, and paste a new one before it does.

## The app manifest

Copy it from the connection once the app ID is saved. Save it as `manifest.json`, next to two icons, and zip the three files at the top level of the zip file:

- `color.png`: 192 × 192 pixels, in color;
- `outline.png`: 32 × 32 pixels, white on a transparent background.

```json
{
  "$schema": "https://developer.microsoft.com/en-us/json-schemas/teams/v1.19/MicrosoftTeams.schema.json",
  "manifestVersion": "1.19",
  "version": "1.0.0",
  "id": "<Microsoft App ID>",
  "developer": {
    "name": "Separe",
    "websiteUrl": "https://cms.example.com",
    "privacyUrl": "https://cms.example.com",
    "termsOfUseUrl": "https://cms.example.com"
  },
  "name": { "short": "Separe", "full": "Separe" },
  "description": {
    "short": "Ask your Separe project and decide what waits for you",
    "full": "Ask the AI assistant of your Separe project, with your own access, and decide what waits for you."
  },
  "icons": { "color": "color.png", "outline": "outline.png" },
  "accentColor": "#2B3FD8",
  "bots": [
    { "botId": "<Microsoft App ID>", "scopes": ["personal", "team", "groupChat"], "supportsFiles": false, "isNotificationOnly": false }
  ]
}
```

The app gets the connection's name, or **Separe** while the connection has "Teams" or "Microsoft" in its name. Put your own company, privacy and terms addresses into `developer`. Teams accepts HTTPS addresses only.

## Channels and group chats

Add the app to the team or the chat, then mention it:

```text
@Separe which posts are still drafts?
```

Unless **Answer in channels and group chats** is on, the answer is a note to write to the app directly ([Shared spaces](../chat-channels.md#shared-spaces)).

A channel shared with another organization never gets content, also when the setting is on.

## Change or replace the bot

- **A new client secret** keeps everyone linked.
- **Another app ID or tenant ID** unlinks everyone who linked through the connection. The Studio asks first. People link again with a new code.
- **Removing the connection** unlinks its people too. Remove the app in Teams yourself.

## What Separe checks

- The token of every request: issued by the Bot Framework for this app ID, valid now, and signed with a published key that Microsoft endorsed for Teams.
- The service address: the one in the token and the one in the message must be the same, and on a Teams host of Microsoft. The bot's own token is sent nowhere else.
- The tenant: another one is refused with `403 chat_workspace_refused`.
- Repeats: a message or a click that Microsoft sends twice is handled once.

A person is known by the Entra object id. Guests without one cannot link an account.

## Limits of the support

- Single-tenant bots only. The bot and its users belong to one tenant.
- The public cloud and GCC. GCC High, DoD and Teams operated by 21Vianet use other sign-in addresses and are not supported.
- Files sent to the app are not read.

## Troubleshooting

- **The app never answers**: check the messaging endpoint, that the bot's **Microsoft Teams** channel is on, and that the server is reachable from the internet.
- **`401 chat_signature_invalid`**: the connection's app ID is another bot's.
- **`chat_workspace_refused`**: the person writes from another tenant than the connection's **Tenant ID**.
- **Test says Microsoft refused the app's credentials**: the client secret has expired, or its **Secret ID** was pasted instead of its **Value**.
- **HTTP 403 or 404 on a test message**: add the app to the team of the channel.
