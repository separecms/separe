Summary:
- Added: a review rule can also hold unpublishing and deleting a published document, on every path. Off by default.
- Added: contributors ask for a review without a rule, and delete their own drafts that were never published.
- Fixed: untitled documents, field names, languages, dates and file types read as words in the Studio, and rules can notify about a sent form.

### Added
- **Reviews before unpublishing and deleting.** A review rule has the switch **Unpublishing and deleting need a review too** (`takedown: true`). A published document it covers comes down only after an approval of exactly that action and version, one time. The editor, bulk actions, the page tree, taxonomy merges, releases, schedules, promotions, imports, the API, agents and automations ask the same check as publishing. An administrator can go on with a reason, unless the rule forbids it. `409 review_required` has `details.action`; `requestReview` takes `action`.
- **A review without a rule.** A person who may edit but not publish a document can ask for a review of its draft. People who may publish it answer. It holds nothing back.
- **Contributors delete their own drafts.** A person without the permission to publish may delete a draft they created that was never published. The server decides from its own write log.
- **Notification rules about forms.** The event *A visitor sent a form* (`form.submitted`). It needs **Include private types and datasets**, and the message never has what the visitor wrote.

### Changed
- **Reminders** are one switch under **Approvals**. A number of hours set over the API holds and is shown.
- **Edit settings** of a form opens them on the form's settings page.
- **Focal point and crop** is the one name of the image editor for it.
- **The release menu** shows **Preview in query playground** and **Copy perspective** only to people who may change the schema. The editor's **Release** entry says **None** when no release is chosen.

### Fixed
- **Untitled** documents say so in the Inbox and the document picker, in place of their id.
- **History › Activity** names the changed fields as the editor does. **Notification rules** show an event's description, with its name on hover. **Translations** name languages. Dates in **Agent drafts** and reviews read as dates.
- **Media** says which files a field takes in words. The categories field says "categories", not "categorys".

### Security
- The delete a contributor gets is for people signed in to the Studio only, inside their dataset and type scope. Agents, tokens and "See as" never have it.
