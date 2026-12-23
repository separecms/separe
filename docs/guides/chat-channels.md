---
updated: 2026-12-22
---

# Chat app

Talk to your project from the team chat. People ask the AI assistant in a direct message with the project's chat app, and they decide what waits for them there: an approval, a held agent call or a proposed change, with buttons. The app can also post chosen activity to a space.

It works in Google Chat, [Slack](chat-channels/slack.md) and [Microsoft Teams](chat-channels/teams.md).

The chat app is part of the optional [Notifications module](../self-hosting/modules.md#notifications-notifications). It also needs the [AI module](../self-hosting/modules.md#ai-ai-on-by-default) and a model in Server admin › AI.

**On this page**

- [How it works](#how-it-works)
- [Turn it on](#turn-it-on)
- [Connect a chat service](#connect-a-chat-service)
- [Connect Google Chat](#connect-google-chat)
- [Link your chat account](#link-your-chat-account)
- [Ask the assistant](#ask-the-assistant)
- [Decide from chat](#decide-from-chat)
- [Direct messages for your notifications](#direct-messages-for-your-notifications)
- [Post activity to a space](#post-activity-to-a-space)
- [Shared spaces](#shared-spaces)
- [Security and privacy](#security-and-privacy)
- [Limits](#limits)
- [Agents and the API](#agents-and-the-api)
- [Troubleshooting](#troubleshooting)

## How it works

- **A connection** is one chat app of a project. A project admin adds it in **Settings › Notifications › Chat app**.
- **A linked account** ties one person to their chat account. The person proves it with a one-time code; Separe never matches people by name or email.
- **The app answers linked people only**, with their own access. Someone who has not linked gets instructions and nothing else.
- **Every answer is an assistant turn.** It is logged in the AI log like the Studio's assistant, with the trigger **Team chat**, and its changes carry `chat:google_chat`, `chat:slack` or `chat:teams` as their origin.

## Turn it on

1. An instance admin opens **Server admin › Modules & plugins** and turns on **Notifications** (AI must be on too).
2. A project admin opens **Settings › Notifications › Chat app** and adds a connection.

From the command line:

```bash
npx separe-server instance on notifications
```

Without a connection there is no chat app: turning the module on answers nobody. An organization or a project can turn the module off for itself in its **Modules & plugins**.

**Pause** on the page stops the project's app for a while: it answers nobody and posts nothing ([Pausing](notification-channels.md#pause-rules-digests-or-the-chat-app)).

## Connect a chat service

A project can have several connections, also to different services. Each service has its own setup:

- **Google Chat**: [below](#connect-google-chat).
- **Slack**: [Connect Slack](chat-channels/slack.md).
- **Microsoft Teams**: [Connect Microsoft Teams](chat-channels/teams.md).

The order is the same everywhere:

1. Add the connection. It starts in the **Setup** state with its **Events URL**.
2. Create the app at the service, with the events URL.
3. Paste the app's credentials into the connection, **Save** and **Test**.

Credentials are stored encrypted (it needs `SEPARE_SECRET_KEY`, see [Configuration](../reference/configuration.md)) and are never shown again. Paste a new one to replace it.

Each connection has these settings:

- **Dataset**: where the assistant reads and proposes changes. Empty: the project's default dataset.
- **Answer in shared spaces** (**Answer in channels** in Slack and Teams): off by default. See [Shared spaces](#shared-spaces).
- **On**: off stops the app without removing the connection.

A connection's state:

- **Setup**: a credential is missing. The app does not answer yet.
- **Active**: the app answers linked people.
- **Failing**: three sends in a row failed. The card shows the last error. Check the credentials and test again.
- **Off**: turned off by an admin.

## Connect Google Chat

You need a Google Workspace account that may create Chat apps, and a Google Cloud project.

1. In **Settings › Notifications › Chat app**, select **Add a connection** and pick **Google Chat**. The connection is created in the **Setup** state with its **Events URL**.
2. In the Google Cloud console, pick or create a project and enable the **Google Chat API**.
3. Under **IAM › Service accounts**, create a service account. Open it, then **Keys › Add key › Create new key › JSON**. A key file downloads.
4. In the Chat API's **Configuration**:
   - name the app and give it an avatar;
   - under **Connection settings**, choose **HTTP endpoint URL** and paste the Events URL;
   - set **Authentication audience** to **Project number**;
   - under **Visibility**, choose who may find the app.
5. Copy the **project number** from the Cloud project's dashboard.
6. Back in Separe, paste the project number and the whole key file, then **Save**. The state changes to **Active**.
7. Select **Test**. It checks the key with Google. Add a space (`spaces/…`, with the app added to it) to also post a test message there.

## Link your chat account

Each person links their own account.

1. Open **Account › Chat accounts**. With more than one chat app, pick the one you write to. Select **Get a link code**.
2. In your chat, open a **direct message** with the app.
3. Send the message shown, for example `link ABCD2345`.

The app answers with your name, and your account appears in the list. A code works once and for 10 minutes. It is accepted in a direct message only, and only by the app you picked. A code sent in a channel stops working: others could have read it.

To unlink, select **Unlink** in **Account › Chat accounts**, or send `unlink` to the app. `help` lists the commands.

How far a link reaches:

- A link holds for one connection: the app of one project. **Account › Chat accounts** shows the app and the project next to each account.
- Link again for the app of another project. This way the admin of one project's app cannot speak for you in another project.
- Connecting another app unlinks everyone who linked through the connection: another Cloud project number in Google Chat, another signing secret or workspace in Slack, another app ID or tenant in Teams. The Studio asks first.
- Removing the connection unlinks its people too.

**Within that one project, you trust whoever holds the app's credentials.** They can send events in the name of the people linked to that connection: ask the assistant with their access, and decide what waits for them, approvals included.

- In Google Chat, that is anyone who controls the app's Google Cloud project. Google's token proves which project a request is for, not what the message says.
- In Slack, that is anyone who knows the app's signing secret.
- In Teams, that is anyone who controls the bot. Microsoft's token proves which bot a message is for, not what the message says.

So:

- Give these credentials to trusted admins only. Replace them when one of those people leaves.
- Tell people who approve important changes about this before they link an account.

A chat account is linked to one person. Linking it again with another person's code moves it.

## Ask the assistant

Write to the app in a direct message as you would in the Studio's assistant panel:

```text
Which blog posts are still drafts? Summarize the newest one.
```

- The answer appears at once and grows as the model writes (the message is edited every second or two).
- The assistant has your access in the project: what you may read, it may read; what you may not, it cannot.
- Its sources are listed under the answer, with links to the Studio.
- Each thread is one conversation. A new thread starts a new one. A direct message in Slack or Teams is one conversation, until you answer in a thread. Conversations are listed in **Settings › AI › Calls** like the Studio's.
- Changes are never written directly: the assistant proposes them (see the next section).

The assistant, its persona and its instructions are the project's ([AI assistant](ai-assistant.md), [Instructions](ai-instructions.md)).

## Decide from chat

Three kinds of decisions come as a card with buttons, in direct messages only:

- **Needs you**: an item of [Tasks](approvals.md) that you may decide, such as a review approval or an escalated agent call. **Approve**, or **Reject** with a reason in the card's field. Reject without a reason asks for one. For an agent's draft the card says what each button does: **Approve** keeps the agent's change in the draft, **Reject** undoes it. Neither publishes; open the draft in Separe to publish it.
- **A held call** of the assistant (a policy or the autonomy holds it): **Run** or **Cancel**. When it publishes a document with a proposed change you did not decide, the button is **Apply and publish**. After Run, the assistant continues the turn.
- **A proposed change** of the assistant: **Apply** writes it to the drafts, **Discard** drops it. Schema changes are not applied from chat; **Open in Separe** opens them in the Studio.

A held call says the same as its card in the Studio: what will happen, the documents by title, the values and the result of the check ([What a card says](approvals.md#what-a-card-says)). It says so when something is left out; open it in Separe to read the whole call.

The decision is made with your access, as in the Studio, and recorded in the activity log with the channel **Chat** (`via: "chat"`). So are the assistant's changes for you in a chat and linking your account. After a decision, the card shows the outcome instead of the buttons.

A card in a shared space never decides anything: the buttons there answer "decide in a direct message".

## Direct messages for your notifications

Once you linked an account, the app also sends some of your notifications as direct messages. Choose them in **Account › Chat accounts › Direct messages**:

- **On until you turn them off**: approvals waiting for you, their reminders, and agent calls escalated to you. They come with Approve and Reject buttons.
- **Off until you turn them on**: review requests, finished agent runs, standing goals and failed automations.

Your Inbox and your emails are not affected. A direct message is best effort:

- It is sent once, with no retry. If the chat is unreachable or the service refuses it, the message is lost; the Inbox still has the item.
- A failed send shows on the connection's card as its last error and counts toward the **Failing** state.

## Post activity to a space

A Google Chat [channel](notification-channels.md#channels) of the project can post as the chat app instead of through the space's webhook:

1. Add the app to the space in Google Chat.
2. In the project's **Settings › Notifications › Channels**, add a **Google Chat** channel.
3. Under **Posts through**, pick the chat app, and type the space: its address ends with `/space/<id>`, so the space is `spaces/<id>`.
4. Add a rule, or a digest, that sends to the channel.

The message is the same card as a Google Chat webhook's, posted by the app. Messages about the same document, rule or run go to one thread (turn off **Reply in threads** to post each on its own).

For Slack and Teams, add a **Slack** or **Microsoft Teams** channel with the incoming webhook URL instead: their chat apps do not post activity.

Such a channel belongs to a project, and it sends while the AI module is on and the chat app is not paused.

A connection that channels still send through cannot be removed. **Remove** lists those channels, each a link to it in **Settings › Notifications › Channels**. Delete them, or pick another connection in them, then remove the connection. Over the API the delete answers `409 chat_connection_in_use`.

## Shared spaces

By default the app answers only in direct messages. In a space with more people it answers with a short note.

Turn on **Answer in shared spaces** in the connection to let it answer there:

- It answers linked people only, with each person's own access.
- **Everyone in the space sees the answer**, including people who may not open that content in Separe. Turn it on only for spaces whose members may all read the project.
- Channels that other organizations are in (Slack Connect, shared channels in Teams) never get content.
- Decisions stay in direct messages; proposals and held calls are mentioned, not shown.

## Security and privacy

- **Signed requests**: Separe checks that a request comes from the chat service for this app before it reads the message; anything else answers `401 chat_signature_invalid`. Google and Microsoft send a signed token; Separe checks its signature, audience and expiry. Slack signs the message itself, with a time that may be at most five minutes old.
- **One workspace**: a Slack connection answers one workspace, a Teams connection one tenant. Others get `403 chat_workspace_refused`.
- **The app's credentials**: whoever holds them, or controls the app at the chat service, can act as the people linked to that connection ([How far a link reaches](#link-your-chat-account)).
- **No names**: a person is linked only by a code they send from their own chat account.
- **Your access**: the assistant and the buttons act as the linked person. A person who loses access to the project gets nothing more.
- **Stored data**:
  - a linked account keeps the chat's user id and display name;
  - a thread keeps the id of its conversation;
  - a message waits in a queue until it is answered, then its text is removed from the queue (kept 7 days without the text, for duplicates).
  - The conversation itself is kept like the Studio assistant's, under the project's [AI log retention](ai/projects.md#the-ai-log).
- **What the chat service receives**: the answers, the cards and the notifications you chose, through its API. It keeps them under its own rules.

## Limits

- **Per connection**: 60 messages a minute and 600 an hour. Messages over it are not answered.
- **Per person**: 20 messages a minute. Clicks count too. Messages over it get a short note and are not answered.
- **Retries**: a message that fails is tried again after 5 seconds, 30 seconds and 2 minutes.
- **Duplicates**: a message or a click the service sends twice is answered once.
- **Size**: an event is at most 256 KB.

## Agents and the API

Chat connections hold keys, so a person sets them up in the Studio. Agents get `403 studio_only` for connection changes, notification channels and a person's chat links ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

Agents read the connections with `call_api`:

```text
GET    /v1/projects/<pid>/chat-connections
```

- Your chat notifications, with `call_api`: `PATCH /v1/auth/notifications { "chat": { "review.waiting": true } }`.
- Every route and field: [HTTP API: chat app](../reference/http-api/ai.md#chat-app).

## Troubleshooting

- **The app does not answer at all**: check that the connection is **Active**, and that the app at the service has the connection's Events URL. The activity log shows nothing while the service cannot reach the server: the server's address must be public (HTTPS).
- **Slack and Teams**: see the troubleshooting of [Slack](chat-channels/slack.md#troubleshooting) and [Teams](chat-channels/teams.md#troubleshooting).
- **`401 chat_signature_invalid` in the server log (Google Chat)**: the project number is wrong, or the app's **Authentication audience** is not **Project number**.
- **"I don't know you yet"**: link your account for this app (above). A link for another project's app does not count here. A code from another server, a code made for another app and an expired code are refused.
- **Test fails with `chat_platform_error` (Google Chat)**: the key is wrong or the Chat API is off in the key's Cloud project. A test message also needs the app in the space.
- **The state is Failing**: the last error is on the connection's card. Fix it and select **Test**; a good send resets the state.
- **Remove says the connection is still in use**: notification channels send through it. Open each from the list, delete it or pick another connection, then remove the connection again.

Every error code: [Error codes: agents, AI and MCP](../reference/http-api/error-codes/ai-and-mcp.md#chat-app).
