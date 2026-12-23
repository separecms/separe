Summary:
- Separe alerts administrators when many sign-ins fail in a short time, on the server or against one account.
- Organization administrators see the sign-ins and failed attempts of their members in Organization settings › Sign-ins.

### Added
- **Alert on failed sign-ins.** 30 failures on the server or 15 against one account in 10 minutes send an email and an Inbox notice to the instance admins, with a link to the attempts. An organization's administrators get one about their own members. The same account or the server then stays quiet for an hour. The switch and the numbers are in Server admin › Live traffic › Sign-ins › Settings (`alerts`, `alertServerFailures`, `alertAccountFailures`, `alertMinutes` of `PATCH /v1/instance/security/settings`); each person turns the emails off in Account › Notifications (`server.signins`, `organizations.signins`). Notification rules can send it to a team chat: `security.sign_in_alert`, `organization.sign_in_alert`.
- **Sign-ins of an organization's members.** Organization settings › Sign-ins lists when members signed in and why an attempt failed, with filters by person, result and period (`GET /v1/organizations/:oid/sign-ins`). Administrators only, for people in the Studio. It shows current members from the time they joined, and addresses are always shortened.

### Changed
- **Server admin › Sign-ins.** A filter by user shows the person's email address instead of an id.
