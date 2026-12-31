---
updated: 2026-12-31
---

# Give an AI a part of your content

Let a chat on your website, a support assistant or a partner's AI use the content you choose, and nothing else.

Admins and owners can do this. An admin can also give the right to a colleague with a role of their own. The project must use the module **MCP servers**.

A server here is a door to your content with its own address. Behind it, an AI finds only what you put there.

## Make a server

1. Open **Settings**, then **API**, then the tab **MCP servers**.
2. Click **New MCP server**.
3. Choose an example, such as **Website assistant** or **Translator**. It only fills in the form. For an empty form, click the link under the examples.
4. Write a name, a short description and instructions. The AI reads them, so use plain sentences.
5. Under **Document types**, choose what the server shows. Everything else stays hidden.
6. Under **What it can do**, choose **Only read**, **Write drafts** or **Write and publish**.
7. Click **Create server**.

The page of the server opens at **Connect**. The tabs **Content**, **Abilities** and **About** hold the rest. Click **Save** after a change there.

## Show only some documents

1. On the tab **Content**, click the row of the document type.
2. Tick **Only some documents**.
3. Choose a field and its value, for example the category "News".
4. Look at the row. It says how many documents the server shows now.

Private documents stay hidden until you tick **Private documents too**. Notes and contacts in private fields, and what visitors sent in forms, stay hidden until you switch on **Private fields and form submissions**.

## Connect a program

A program, such as the chat on your website, needs a token. It is a password for this one server.

1. On the tab **Connect**, click **New token**.
2. Write where you will use it.
3. Choose **Only reads**. Choose **What the server allows** only when the program must write. Only admins and owners can do that, and Separe asks them to confirm that it is them.
4. Choose how many days it works, and click **Create token**.
5. Click **Copy** next to the secret. You see it only once.
6. Or choose the program under **Connect a client** and click **Copy** there. You get its complete settings. The secret on the screen is shortened, so do not type it from there.

Never put the secret in a web page. Every visitor could read it.

## Connect a person

People need no token. They use their own account.

1. On the tab **Connect**, find **People** and choose the AI they use, for example **Claude**. Send them the address or the command.
2. They add it, sign in to Separe and click **Allow access**.

Under **Who may connect with their own account** you choose who may do this. A change there works at once. Nobody gets more than their role allows.

## Stop it

- **For a while:** click the switch at the top of the page. The address stops answering at once. Switch it on again and everything works as before.
- **One program:** on **Connect**, click the bin next to its token.
- **One person:** on **Connect**, click **Disconnect** next to their name.
- **For good:** open the three dots at the top and choose **Delete server**. You cannot take this back.

## Common questions

**A server says "Stopped".** Its owner has no access to the project any more. Open the server and click **Take over**. It then shows what you may see, and its address and tokens work again.

**A server says "Needs a look".** The project changed, for example somebody deleted a field. Open the server. The tab with the warning sign has what to fix.

**Will the AI publish something wrong?** With **Write drafts** a person always publishes. With **Write and publish**, set **What waits for a person** to **Publishing**. Somebody then approves it first.

**I do not see "MCP servers".** The module is off, or your role does not include it. Ask an admin.

For developers and admins: [Custom servers for AI](../guides/mcp-servers.md).
