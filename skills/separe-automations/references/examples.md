# Automation examples

Starting points an agent adapts to the project. Most of them are also templates (`list_automation_templates`, `create_automation_from_template`), which fill in the project's types, fields and forms for you; use the JSON here when you need to change more. Read the request, pick the closest example, change it to the project's types, fields, forms and people, then validate and dry-run it like any other definition ([worked-examples](worked-examples.md)).

Before you use one:

1. Check every trigger and step with `list_automation_step_types` (`types`).
2. Check the document types and fields with `get_schema`, and form types with `get_form`.
3. Pick a new `id` and `title`.
4. Run `upsert_automation` with `dryRun: true` (validation), then `test_automation` with a real sample.
5. Save it with `upsert_automation`. Enable it only when the user agrees.

**Examples**

- [Notify on publish](#notify-on-publish)
- [Approve before publishing](#approve-before-publishing)
- [Unpublish after a date](#unpublish-after-a-date)
- [Weekly digest email](#weekly-digest-email)
- [Translate on flag](#translate-on-flag)
- [Lead routing](#lead-routing)
- [Assign an enquiry to the listing's agent](#assign-an-enquiry-to-the-listings-agent)
- [Remind if a lead is not answered](#remind-if-a-lead-is-not-answered)

## Notify on publish

Post to Slack when a post is published.

Adapt:

- `types`: the document types to announce.
- `SLACK_WEBHOOK_URL`: a secret a person adds under Automations › Secrets, with `hooks.slack.com` as its host.

```json
{
  "id": "notify-on-publish",
  "title": "Announce published posts",
  "trigger": {
    "type": "content.changed",
    "events": [
      "published"
    ],
    "types": [
      "post"
    ]
  },
  "steps": [
    {
      "id": "slack",
      "type": "http.request",
      "title": "Post to Slack",
      "with": {
        "method": "POST",
        "url": {
          "secret": "SLACK_WEBHOOK_URL"
        },
        "json": {
          "expr": "{ \"text\": \"Published: \" + coalesce($trigger.document.title, $trigger.documentId) }"
        }
      },
      "retry": {
        "attempts": 3,
        "backoffSeconds": 30
      }
    }
  ]
}
```

## Approve before publishing

A **Publish request** button on posts: an admin approves or rejects it in the Inbox, and an approved post is published. Nobody deciding within three days counts as rejected.

Adapt:

- `trigger.types`: the types that need an approval.
- `assignees`: `{ roles: [...] }` or `{ users: [...] }`.
- `timeout` and `onTimeout`: how long people have, and what silence means.

```json
{
  "id": "approve-before-publishing",
  "title": "Approve before publishing",
  "description": "Publishes a post only after an admin approved it.",
  "trigger": {
    "type": "manual",
    "on": [
      "document"
    ],
    "types": [
      "post"
    ]
  },
  "steps": [
    {
      "id": "approve",
      "type": "approval",
      "title": "Ask an admin",
      "with": {
        "title": {
          "expr": "\"Publish “\" + coalesce($trigger.document.title, $trigger.documentId) + \"”?\""
        },
        "description": {
          "expr": "\"Requested by \" + $trigger.actor.id + \". Open the document to review the draft.\""
        },
        "assignees": {
          "roles": [
            "admin"
          ]
        },
        "form": {
          "type": "object",
          "properties": {
            "note": {
              "type": "string",
              "title": "Note for the author"
            }
          }
        },
        "timeout": "P3D",
        "onTimeout": "reject"
      }
    },
    {
      "id": "approved",
      "type": "if",
      "title": "Approved?",
      "with": {
        "condition": {
          "expr": "$steps.approve.decision == \"approved\""
        }
      },
      "then": [
        "publish"
      ]
    },
    {
      "id": "publish",
      "type": "content.publish",
      "title": "Publish the post",
      "with": {
        "id": {
          "expr": "$trigger.documentId"
        }
      }
    }
  ]
}
```

## Unpublish after a date

Take an event offline one day after its date. The time is recomputed when the date changes.

Adapt:

- `types` and `field`: a type with a `date` or `datetime` field (check with `get_schema`).
- `offset`: an ISO 8601 duration after the date (`P1D`), or before it (`-P7D`).

```json
{
  "id": "unpublish-after-date",
  "title": "Unpublish past events",
  "trigger": {
    "type": "date.relative",
    "types": [
      "event"
    ],
    "field": "date",
    "offset": "P1D"
  },
  "steps": [
    {
      "id": "unpublish",
      "type": "content.unpublish",
      "title": "Unpublish the event",
      "with": {
        "id": {
          "expr": "$trigger.documentId"
        }
      }
    }
  ]
}
```

## Weekly digest email

Every Monday at 07:00, email the posts published since the last digest. No email when there is nothing new.

Adapt:

- `cron` and `timezone`: when it runs.
- The query: the type and the fields the email lists.
- `to`: the recipients.

```json
{
  "id": "weekly-digest",
  "title": "Weekly digest",
  "trigger": {
    "type": "schedule",
    "cron": "0 7 * * 1",
    "timezone": "Europe/Bratislava"
  },
  "steps": [
    {
      "id": "recent",
      "type": "query",
      "title": "Posts since the last digest",
      "with": {
        "query": "*[_type == \"post\" && _updatedAt > $since] | order(_updatedAt desc)[0...20]{ title, \"slug\": slug.current }",
        "params": {
          "since": {
            "expr": "coalesce($trigger.previousAt, \"1970-01-01T00:00:00Z\")"
          }
        }
      }
    },
    {
      "id": "anything",
      "type": "filter",
      "title": "Anything new?",
      "with": {
        "condition": {
          "expr": "count($steps.recent.result) > 0"
        }
      }
    },
    {
      "id": "mail",
      "type": "email.send",
      "title": "Send the digest",
      "with": {
        "to": [
          "team@example.com"
        ],
        "subject": {
          "expr": "\"Weekly digest: \" + string(count($steps.recent.result)) + \" new posts\""
        },
        "text": {
          "expr": "array::join($steps.recent.result[].title, \"\\n\")"
        }
      }
    }
  ]
}
```

## Translate on flag

When an editor ticks `needsTranslation` on a post, AI translates it into German and French drafts and clears the flag. Needs the `ai` module.

Adapt:

- `condition`: a boolean field of the type (add it to the schema first).
- `from` and `to`: the project's languages (`get_project_context`).

```json
{
  "id": "translate-on-flag",
  "title": "Translate flagged posts",
  "trigger": {
    "type": "content.matches",
    "types": [
      "post"
    ],
    "condition": "needsTranslation == true"
  },
  "steps": [
    {
      "id": "translate",
      "type": "ai.action",
      "title": "Translate",
      "with": {
        "action": "translate",
        "documentId": {
          "expr": "$trigger.documentId"
        },
        "from": "en",
        "to": [
          "de",
          "fr"
        ]
      }
    },
    {
      "id": "clearFlag",
      "type": "content.patch",
      "title": "Clear the flag",
      "with": {
        "id": {
          "expr": "$trigger.documentId"
        },
        "set": {
          "needsTranslation": false
        }
      }
    }
  ]
}
```

## Lead routing

Big contact-form leads: AI classifies the request, a Lead document is created, and e-shop leads go to Slack while the rest are emailed to sales. Needs the `forms` and `ai` modules.

Adapt:

- `form` and `filter`: the form type and the fields its submissions have (`get_form`).
- `labels`: the segments that matter to this business.
- The `lead` type and its fields; `SLACK_WEBHOOK_URL` as a secret.

```json
{
  "id": "lead-routing",
  "title": "Route big leads",
  "description": "Big contact-form leads: classify, create a Lead, then Slack (e-shop) or email (everything else).",
  "trigger": {
    "type": "form.submitted",
    "form": "contact",
    "filter": "$trigger.submission.budget >= 10000"
  },
  "steps": [
    {
      "id": "classify",
      "type": "ai.classify",
      "title": "Classify the request",
      "with": {
        "input": {
          "expr": "$trigger.submission.message"
        },
        "labels": [
          "website",
          "eshop",
          "marketing",
          "other"
        ]
      }
    },
    {
      "id": "lead",
      "type": "content.create",
      "title": "Create the lead",
      "with": {
        "type": "lead",
        "publish": true,
        "document": {
          "expr": "{ \"name\": $trigger.submission.name, \"email\": $trigger.submission.email, \"budget\": $trigger.submission.budget, \"segment\": $steps.classify.label }"
        }
      }
    },
    {
      "id": "isEshop",
      "type": "if",
      "title": "E-shop lead?",
      "with": {
        "condition": {
          "expr": "$steps.classify.label == \"eshop\""
        }
      },
      "then": [
        "slack"
      ],
      "else": [
        "mailSales"
      ]
    },
    {
      "id": "slack",
      "type": "http.request",
      "title": "Post to Slack",
      "with": {
        "method": "POST",
        "url": {
          "secret": "SLACK_WEBHOOK_URL"
        },
        "json": {
          "expr": "{ \"text\": \"New e-shop lead: \" + $trigger.submission.name + \" (budget \" + string($trigger.submission.budget) + \")\" }"
        }
      }
    },
    {
      "id": "mailSales",
      "type": "email.send",
      "title": "Email sales",
      "with": {
        "to": [
          "sales@example.com"
        ],
        "subject": {
          "expr": "\"Lead: \" + $trigger.submission.name"
        },
        "text": {
          "expr": "$trigger.submission.name + \" <\" + $trigger.submission.email + \">\\n\\n\" + $trigger.submission.message"
        }
      }
    }
  ],
  "settings": {
    "concurrency": 5,
    "onError": "stop"
  }
}
```

## Assign an enquiry to the listing's agent

A viewing request names a listing in a `reference` field (`{ "name": "listing", "type": "reference", "to": "listing" }`, checked on submit: a published listing); the request is assigned in Submissions to the agent of that listing, with a follow-up for tomorrow and a note. Requests without an agent go to the office by email. Needs the `forms` module. The agent gets the Submissions screen's assignment email.

Adapt:

- `form`: the form type, and its reference field to the listing (`get_form`). The trigger's `submission.<field>` is `{ _type: "reference", _ref }`: pass `._ref` to a query, or follow it in an expression (`$trigger.submission.listing->agent->email`).
- The query: the listing type, and how a listing names its agent (`agent->user.id` for an agent profile with a Studio account, `agent->email` for a member's email).
- The office's address.

```json
{
  "id": "viewing-to-agent",
  "title": "Assign viewing requests to the listing agent",
  "trigger": {"type": "form.submitted", "form": "viewingRequest"},
  "steps": [
    {"id": "listing", "type": "query", "title": "Find the listing's agent", "with": {"query": "*[_type == \"listing\" && _id == $id][0]{ title, \"agentUser\": agent->user.id, \"agentEmail\": agent->email }", "params": {"id": {"expr": "$trigger.submission.listing._ref"}}}},
    {"id": "hasAgent", "type": "if", "title": "Has an agent?", "with": {"condition": {"expr": "defined($steps.listing.result.agentUser) || defined($steps.listing.result.agentEmail)"}}, "then": ["route"], "else": ["toOffice"]},
    {"id": "route", "type": "submission.update", "title": "Assign it to the agent", "with": {"id": {"expr": "$trigger.documentId"}, "status": "in_progress", "assignee": {"expr": "coalesce($steps.listing.result.agentUser, $steps.listing.result.agentEmail)"}, "followUp": "P1D", "note": {"expr": "\"Viewing request for \" + $steps.listing.result.title"}}},
    {"id": "toOffice", "type": "email.send", "title": "Email the office", "with": {"to": ["office@example.com"], "subject": "Viewing request without an agent", "text": "Open Submissions to answer."}}
  ]
}
```

## Remind if a lead is not answered

When the contact form is submitted, wait up to two days for someone to change the submission's status. If nobody did, email sales a reminder. Needs the `forms` module.

Adapt:

- `form` in the trigger and in `waitFor`: the form type.
- `timeout`: how long a lead may wait.
- `to`: who gets the reminder.

```json
{
  "id": "lead-reminder",
  "title": "Remind about unanswered leads",
  "trigger": {
    "type": "form.submitted",
    "form": "contact"
  },
  "steps": [
    {
      "id": "answered",
      "type": "waitFor",
      "title": "Wait for an answer",
      "with": {
        "event": {
          "type": "submission.status",
          "form": "contact"
        },
        "filter": "$event.documentId == $trigger.documentId",
        "timeout": "P2D"
      }
    },
    {
      "id": "unanswered",
      "type": "if",
      "title": "Still unanswered?",
      "with": {
        "condition": {
          "expr": "$steps.answered.timedOut"
        }
      },
      "then": [
        "remind"
      ]
    },
    {
      "id": "remind",
      "type": "email.send",
      "title": "Remind sales",
      "with": {
        "to": [
          "sales@example.com"
        ],
        "subject": {
          "expr": "\"Unanswered lead: \" + coalesce($trigger.submission.name, $trigger.documentId)"
        },
        "text": {
          "expr": "\"Nobody has answered this lead for two days.\\n\\nMessage: \" + coalesce($trigger.submission.message, \"(none)\")"
        }
      }
    }
  ]
}
```
