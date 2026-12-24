# Forms

A form stores what visitors send as private documents. The team reads them in Submissions, and the website never gives them out. Forms are a module: when `get_project_context` shows it off, turning it on waits for an approval ([settings-and-people](settings-and-people.md)).

Do not model a form as an ordinary type. `create_form` makes the private type, the checks and the settings in one step.

## Make one

1. Agree on the fields. Each one more costs answers: ask for what the team will use.
   - **Contact**: name, email, message, consent.
   - **Registration**: name, email, the event it is for, number of people, consent.
   - **Application**: name, email, phone, the job it is for, a CV as a private file, consent.
   - **Newsletter**: email, consent.
2. A field that says which page or thing it is about is a reference to that type; the website sends it in a hidden input.
3. Decide with the person: who gets an email about a new one, and how long submissions are kept. They are personal data; a year is a common choice for contact forms.
4. `create_form` with `dryRun: true`, then for real.
5. `send_test_submission`, then look at it: `list_submissions`.

Larger examples with statuses and retention: the reference `form-examples` of the skill `separe-admin`.

When the schema lives in code, the form is defined there too: hand the list of fields to the developer.

## What the website needs

The result has the address the form sends to and ready pieces of code. A form that is sent from a server needs a token that may only create submissions: a person makes it in Settings › API › Tokens. Say that in the hand-over; the form does not work before the website uses it.

## After that

Changing fields: `update_form` with the whole list; a field you leave out is removed. Sending answers somewhere else, or replying by itself, is an automation: skill `separe-automations`. Guide: [Forms](../../../docs/guides/forms.md).
