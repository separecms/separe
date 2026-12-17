Module: automations

Summary:
- Breaking: automations without code. Every trigger and step opens in a large dialog with its own form: people and roles, documents, fields, schedules, values as chips in text (`{{ $trigger.document.title }}`) and conditions as rules; expressions and step ids sit under **More options**. Existing automations should be recreated.
- New steps: **Notify people in the Studio**, **Post to a channel**, **Add a comment** and **Find documents**; emails go to roles, people and addresses; New automation picks what starts it from cards in words.
- The Demo site has three new recipes (*Flag big quote requests*, *Thank newsletter signups*, *Posts without a meta description*), and its other automations use values and rules.

### Added
- **The step dialog.** Clicking a trigger or a step opens it in a dialog (instead of the side panel): the form, what the step does, the values it can use, its last test, and **Delete**, **Duplicate**, **Skip in runs** and **Done**. **More options** holds error handling, retries, the timeout, the step id (renaming it updates the steps that read it) and **Use expressions**.
- **Forms for every field.** Role and people pickers (with addresses for emails), a document picker (*The document that started it*, *The current item*, a document, a value), type, field, form, status, release, channel, saved AI action, page template, locale, time zone and dataset pickers, field values by the type's fields, a schedule picker (every hour, day, weekday, week or month at a time, or cron, with the sentence it means), a date picker with offsets, and durations as a number and a unit.
- **Values in text.** Any text value takes `{{ <expression> }}` placeholders, filled in at run time; a value that is only one placeholder keeps its type; `\{{` escapes. In the Studio they are chips: type `{{` or click the value button, and pick from the trigger's fields (by the project's schema and forms), earlier steps' outputs, remembered values, the loop's item and the automation.
- **Rules.** Conditions (`if`, `filter`, a trigger's `filter`, `content.matches`, `waitFor`, `content.find`) are `{ field, op, value }` rules in `all`, `any` and `not` groups, with 19 operators (`==`, `contains`, `empty`, `in`, `before`, `olderThan`, `changed` and more). The rule builder picks the value, the comparison and what to compare with; **Write it in GROQ** stays for the rest. Tests explain each rule.
- **Steps:** `notify` (a Studio Inbox notification of kind `automations.message`, and email or chat as each person's settings say), `channel.post` (a project or organization notification channel), `comment.add` (a comment as the automation) and `content.find` (documents by rules, sorted and limited: `documents`, `count`, `first`).
- **Recipients.** `email.send` `to` is `{ roles, users, emails }` (each may hold values), at most 50 recipients; `no_recipients` when nobody is left at run time.
- **Registry hints for forms.** Step and trigger types have a one-line `summary` and a `category` (tell people, work with content, decide and wait, AI, connect other apps, advanced; content, forms, time, other); fields have titles, widgets (`x-ui`) and `x-advanced`.
- **Error and validation codes:** `invalid_condition` and `value_not_allowed` (validation), `no_recipients` (run), `channel_disabled` (409).
- **Notification kind** `automations.message` (Account › Notifications, the Inbox and chat).

### Changed
- **Breaking: New automation** asks for a name and what starts it, from trigger cards grouped as content, forms, time and other; the id follows the name.
- **The palette** groups steps by what they do, with a one-line summary each and no type names.
- **The canvas** shows each step in words (*Email editors*, *If Budget is one of …*, *Wait 3 days*) instead of `id · type`, and problems in words (*Fill in subject*).
- **The header** says what starts the automation in words, with **Save**, **Test** and an on/off switch; *Turn on the changes* replaces *Enable draft*.
- **Tests** read *Try it with* a document, a submission or sample data, show the document type by its title, and name skipped sends *not sent*.
- **Runs** show what started them in words (*Blog post published*); the stored summary stays for agents.
- **Templates** are rewritten with values and rules. *Tell the team when something is published* notifies a role in the Studio; *Post to Slack when something is published*, *Review old content*, *Thank people who send a form* and *Alt text for new images* are new.
- **Trigger and step titles** are plain words (*A document changes*, *Send an email*, *Update fields*, *Wait for something to happen*).
- **The demo seed's automations** use values, rules and recipients.

### Fixed
- Renaming a step updates `$steps.<id>` in every text value and in the trigger's rules.
- Choosing the same trigger again keeps its settings.

### Upgrade notes
- Automations from earlier versions keep working: GROQ expressions (`{ "expr": … }`), GROQ conditions and string or array `to` values are still accepted. They open in the new editor with their expressions shown as code, so recreate them with values, rules and recipients to get the forms. Text that contains `{{ $… }}` is now filled in at run time; write `\{{` where you mean the braces themselves.
