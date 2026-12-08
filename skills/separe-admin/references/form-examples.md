# Form examples

Starting points for a website that has no form yet. Separe has no built-in form templates. When the site already has a form, read it and pass its own fields (or its markup as `html`). Otherwise, pick the closest example, change the fields to what the site will ask, and create it.

Each example is the arguments of `create_form`. Most add an `update_form` call with the statuses that fit the work. Before you use one:

1. Check the schema owner with `get_schema`. With the schema in code, write the same fields into `defineForm` in `separe.config.ts` instead (client skill `separe-best-practices`, reference `forms`), deploy it, then call `update_form` for the settings.
2. Change `title`, `typeName`, the fields and the consent text to the site's words and language.
3. Run `create_form` with `dryRun: true`, then without it.
4. Run `update_form` with `dryRun: true` for the statuses and limits, then without it.
5. Send a test with `send_test_submission`. Ask who gets the notification emails (`notify`) and which websites may post (`origins`).

Field types: `string`, `text`, `email`, `phone`, `url`, `number`, `boolean`, `date`, `select` and `file`. A `boolean` with `consent: true` must be ticked, and its title is stored with each submission.

**Examples**

- [Contact form](#contact-form)
- [Newsletter sign-up](#newsletter-sign-up)
- [Quote request](#quote-request)
- [Job application](#job-application)
- [Event registration](#event-registration)

## Contact form

For "Get in touch" and "Contact us" pages: name, email, phone and a message.

Deleted automatically after one year.

`create_form`:

```json
{
  "title": "Contact requests",
  "typeName": "lead",
  "fields": [
    {
      "name": "name",
      "type": "string",
      "title": "Name",
      "required": true,
      "max": 200
    },
    {
      "name": "email",
      "type": "email",
      "title": "Email",
      "required": true
    },
    {
      "name": "phone",
      "type": "phone",
      "title": "Phone"
    },
    {
      "name": "message",
      "type": "text",
      "title": "Message",
      "required": true,
      "max": 5000
    },
    {
      "name": "consent",
      "type": "boolean",
      "title": "I agree that my details are stored to answer my request.",
      "consent": true,
      "required": true
    }
  ],
  "retentionDays": 365
}
```

## Newsletter sign-up

For footers and "Stay in touch" boxes: an email address, an optional name and an explicit opt-in.

Kept while people are subscribed (`retentionDays: null`). The status `unsubscribed` marks people who opted out; delete them.

`create_form`:

```json
{
  "title": "Newsletter sign-ups",
  "typeName": "subscriber",
  "fields": [
    {
      "name": "email",
      "type": "email",
      "title": "Email",
      "required": true
    },
    {
      "name": "name",
      "type": "string",
      "title": "Name",
      "max": 200
    },
    {
      "name": "consent",
      "type": "boolean",
      "title": "I want to receive the newsletter by email. I can unsubscribe at any time.",
      "consent": true,
      "required": true
    }
  ],
  "retentionDays": null
}
```

`update_form`:

```json
{
  "type": "subscriber",
  "statuses": [
    {
      "value": "new",
      "title": "New",
      "color": "blue"
    },
    {
      "value": "subscribed",
      "title": "Subscribed",
      "color": "green"
    },
    {
      "value": "unsubscribed",
      "title": "Unsubscribed",
      "color": "gray"
    },
    {
      "value": "spam",
      "title": "Spam",
      "color": "red"
    }
  ],
  "rateLimit": {
    "perMinute": 3,
    "perHour": 20
  }
}
```

## Quote request

Contact details, company, the service, budget, deadline, project details and an optional attachment. Track each request from new to quote sent, won or lost.

Deleted automatically after two years.

`create_form`:

```json
{
  "title": "Quote requests",
  "typeName": "quoteRequest",
  "fields": [
    {
      "name": "name",
      "type": "string",
      "title": "Name",
      "required": true,
      "max": 200
    },
    {
      "name": "email",
      "type": "email",
      "title": "Email",
      "required": true
    },
    {
      "name": "phone",
      "type": "phone",
      "title": "Phone"
    },
    {
      "name": "company",
      "type": "string",
      "title": "Company",
      "max": 200
    },
    {
      "name": "service",
      "type": "string",
      "title": "Service",
      "max": 200
    },
    {
      "name": "budget",
      "type": "select",
      "title": "Budget",
      "options": [
        "Under 1,000",
        "1,000 to 5,000",
        "5,000 to 20,000",
        "Over 20,000",
        "Not sure yet"
      ]
    },
    {
      "name": "deadline",
      "type": "date",
      "title": "Deadline"
    },
    {
      "name": "details",
      "type": "text",
      "title": "Project details",
      "required": true,
      "max": 10000
    },
    {
      "name": "attachment",
      "type": "file",
      "title": "Attachment",
      "description": "A brief, a drawing or a photo (PDF or image)."
    },
    {
      "name": "consent",
      "type": "boolean",
      "title": "I agree that my details are stored to prepare a quote.",
      "consent": true,
      "required": true
    }
  ],
  "retentionDays": 730
}
```

`update_form`:

```json
{
  "type": "quoteRequest",
  "statuses": [
    {
      "value": "new",
      "title": "New",
      "color": "blue"
    },
    {
      "value": "in_progress",
      "title": "In progress",
      "color": "amber"
    },
    {
      "value": "quoted",
      "title": "Quote sent",
      "color": "violet"
    },
    {
      "value": "won",
      "title": "Won",
      "color": "green"
    },
    {
      "value": "lost",
      "title": "Lost",
      "color": "gray"
    },
    {
      "value": "spam",
      "title": "Spam",
      "color": "red"
    }
  ],
  "rateLimit": {
    "perMinute": 5,
    "perHour": 30
  }
}
```

## Job application

Contact details, the position, a CV (PDF), a cover letter and a portfolio link. Files are stored privately and served only through short-lived links.

Deleted automatically after six months, with the CVs.

`create_form`:

```json
{
  "title": "Job applications",
  "typeName": "application",
  "fields": [
    {
      "name": "name",
      "type": "string",
      "title": "Name",
      "required": true,
      "max": 200
    },
    {
      "name": "email",
      "type": "email",
      "title": "Email",
      "required": true
    },
    {
      "name": "phone",
      "type": "phone",
      "title": "Phone"
    },
    {
      "name": "position",
      "type": "string",
      "title": "Position",
      "required": true,
      "max": 200
    },
    {
      "name": "cv",
      "type": "file",
      "title": "CV",
      "required": true,
      "description": "PDF, up to 10 MB."
    },
    {
      "name": "coverLetter",
      "type": "text",
      "title": "Cover letter",
      "max": 10000
    },
    {
      "name": "portfolio",
      "type": "url",
      "title": "Portfolio or LinkedIn"
    },
    {
      "name": "consent",
      "type": "boolean",
      "title": "I agree that my application is stored for this hiring process and deleted after six months.",
      "consent": true,
      "required": true
    }
  ],
  "retentionDays": 180
}
```

`update_form`:

```json
{
  "type": "application",
  "statuses": [
    {
      "value": "new",
      "title": "New",
      "color": "blue"
    },
    {
      "value": "reviewing",
      "title": "Reviewing",
      "color": "amber"
    },
    {
      "value": "interview",
      "title": "Interview",
      "color": "violet"
    },
    {
      "value": "hired",
      "title": "Hired",
      "color": "green"
    },
    {
      "value": "rejected",
      "title": "Rejected",
      "color": "gray"
    }
  ],
  "rateLimit": {
    "perMinute": 3,
    "perHour": 20
  }
}
```

## Event registration

Contact details, the event, the number of tickets, dietary needs and a note. Confirm, wait-list or cancel each registration.

Deleted automatically six months after registration.

`create_form`:

```json
{
  "title": "Event registrations",
  "typeName": "registration",
  "fields": [
    {
      "name": "name",
      "type": "string",
      "title": "Name",
      "required": true,
      "max": 200
    },
    {
      "name": "email",
      "type": "email",
      "title": "Email",
      "required": true
    },
    {
      "name": "phone",
      "type": "phone",
      "title": "Phone"
    },
    {
      "name": "event",
      "type": "string",
      "title": "Event",
      "required": true,
      "max": 200
    },
    {
      "name": "tickets",
      "type": "number",
      "title": "Tickets",
      "required": true,
      "min": 1,
      "max": 10
    },
    {
      "name": "dietary",
      "type": "string",
      "title": "Dietary requirements",
      "max": 500
    },
    {
      "name": "message",
      "type": "text",
      "title": "Note",
      "max": 2000
    },
    {
      "name": "consent",
      "type": "boolean",
      "title": "I agree that my details are stored to organise the event.",
      "consent": true,
      "required": true
    }
  ],
  "retentionDays": 180
}
```

`update_form`:

```json
{
  "type": "registration",
  "statuses": [
    {
      "value": "new",
      "title": "New",
      "color": "blue"
    },
    {
      "value": "confirmed",
      "title": "Confirmed",
      "color": "green"
    },
    {
      "value": "waitlist",
      "title": "Wait list",
      "color": "amber"
    },
    {
      "value": "cancelled",
      "title": "Cancelled",
      "color": "gray"
    },
    {
      "value": "spam",
      "title": "Spam",
      "color": "red"
    }
  ],
  "rateLimit": {
    "perMinute": 5,
    "perHour": 30
  }
}
```
