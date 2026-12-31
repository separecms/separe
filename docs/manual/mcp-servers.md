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
3. Choose an example, such as **Website assistant** or **Translator**, or start with **Empty**. An example only fills in the form.
4. Under **What it is for**, write a name, a short description and instructions. The AI reads them, so use plain sentences.
5. Under **Content**, choose the document types. Everything else stays hidden.
6. Under **What it can do**, choose **Only read**, **Write drafts** or **Write and publish**.
7. Click **Create server**.

## Show only some documents

1. Under **Content**, find the document type and tick **Only some documents**.
2. Choose a field and its value, for example the category "News".
3. Look at the line under the name. It says how many documents the server shows now, with two examples.

Private documents stay hidden until you tick **Private documents too**. Notes and contacts in private fields, and what visitors sent in forms, stay hidden until you switch on **Private fields and form submissions**.

## Connect a program

A program, such as the chat on your website, needs a token. It is a password for this one server.

1. On the page of the server, go to **Connect** and click **New token**.
2. Write where you will use it.
3. Choose **Only reads**. Choose **What the server allows** only when the program must write. Only admins and owners can do that, and Separe asks them to confirm that it is them.
4. Choose how many days it works, and click **Create token**.
5. Copy the secret and give it to the person who sets up the program. You see it only once.

Never put the secret in a web page. Every visitor could read it there.

## Connect a person

People need no token. They use their own account.

1. Under **Connect**, choose the AI they use, for example **Claude**, and send them the address or the command.
2. They add it, sign in to Separe and click **Allow access**.

Under **Who may connect with their own account** you choose who may do this. Nobody gets more than their role allows.

## Stop it

- **For a while:** click the switch at the top of the page. The address stops answering at once. Switch it on again and everything works as before.
- **One program:** click the bin next to its token.
- **One person:** click **Disconnect** next to their name.
- **For good:** open the three dots at the top and choose **Delete server**. You cannot take this back.

## Common questions

**A server says "Stopped".** The person who made it has no access to the project any more. Open the server and click **Take over**. It then shows what you may see, and its address and tokens stay the same.

**A server says "Needs a look".** The project changed, for example somebody deleted a field. Open the server. What to fix is marked.

**Somebody else changed the server while I was working.** Separe tells you. Choose **Load their version**, or **Save mine over it** to replace only the parts you changed.

**Will the AI publish something wrong?** With **Write drafts** a person always publishes. With **Write and publish**, set **What waits for a person** to **Publishing**. Somebody then approves it first.

**I do not see "MCP servers".** The module is off, or your role does not include it. Ask an admin.

For developers and admins: [Connect an agent](../getting-started/connect-an-agent.md).
