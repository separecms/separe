# Outside projects

On the project list, in an organization or in the administration of the server there is no content and no content model. Here you set up what is around the projects, and start new ones.

## A new project

1. One project per thing that has its own team, content model or access: a website, an internal wiki, a client. Two websites with the same content and the same team can share one project; several languages always do.
2. `list_projects` first: maybe it exists.
3. `create_project` needs a name and, when the person has several, the organization (`list_organizations`). Only administrators and developers of an organization have the tool. It makes an empty project with one public dataset named `production`.
4. Is it for the team only? Say it now: the dataset is made public, and the first step inside is to make it private or to use private types.
5. The work goes on inside the project, with what the person already said. Repeat it in two or three sentences, so that nothing is lost on the way: what it is, for whom, which languages, what comes first.

Setting up a client or a brand of a larger company the same way as the last one: ask which project is the example, and look at its model from inside.

## Organizations

Settings of an organization reach all its projects: what modules they may use, how long things are kept, the email they send. `get_settings` with `scope: "organization"`. Say how many projects a change reaches before you make it. Its people, tokens, brand and AI models are a person's: **Organization settings**.

## The server

Only for its administrators, and a mistake here reaches everyone: explain in a sentence what changes, for whom, and how to undo it, before the call.

- What is wrong or missing: `get_instance_status`.
- Modules, backups, logs, search engines: `get_settings` and `update_settings` with `scope: "instance"`.
- The address of the server, email, AI models, sign-in, security, updates, users: a person, in **Server admin**.

A new server gets its address first, then email, then backups, then the first project. Guide: [Install and configure](../../../docs/self-hosting/install-and-configure.md).
