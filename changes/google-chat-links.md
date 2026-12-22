## Google Chat links hold for one connection

Summary:
- Security: a linked Google Chat account counts only for the connection it was linked through, as in Slack and Microsoft Teams
- Breaking: people who use Google Chat apps of several projects link their account to each of them, and `POST /v1/auth/chat-link-codes` needs `connectionId`

Module: notifications

### Upgrade notes

- **Who has to link again.** An existing link stays with the connection it was made through. For the Google Chat app of any other project, a person gets a new code in **Account › Chat accounts**. A link whose connection was deleted is removed; that person links again too.
- **What stops until then.** An app a person is not linked to answers with the way to link, and sends them no direct messages. The Inbox and emails are not affected.
- **HTTP.** `POST /v1/auth/chat-link-codes` without `connectionId` is `400 bad_request`. `GET /v1/auth/chat-links` lists the apps (`apps`). Codes made without one before the upgrade do not work; get a new one.
- **Review.** On a server where several projects have a Google Chat app and their admins do not trust each other, look through the activity log for decisions and changes with the channel **Chat** that their person does not recognize.

### Changed

- Another Cloud project number in a Google Chat connection unlinks its people; the Studio asks first.
- `people` of a chat connection, and **Linked people** in the Studio, count the people linked through it.
- Removing a Google Chat connection unlinks its people.
- **Account › Chat accounts** shows the app and the project of every linked account, and says when no app is ready to link to.
- Migration `133_google_chat_links`.

### Security

- One Google Chat link used to count for every Google Chat connection of the server. Google's token proves which Cloud project a request is for, not who wrote the message. An admin of one project who controlled its Google Chat app could therefore ask the assistant and decide approvals in the name of a linked person in that project, although the person had linked through another project's app. It affected servers with Google Chat connections in more than one project.
