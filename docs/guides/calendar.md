---
updated: 2026-12-20
---

# Publishing calendar

See what is scheduled, planned and published, day by day. Move an entry to another day, plan a draft on an empty one, and subscribe from your calendar app.

The calendar is an optional [module](../self-hosting/modules.md#publishing-calendar-calendar). It is off until an instance admin turns it on in **Server admin › Modules & plugins**. The demo has it on.

**On this page**

- [Open the calendar](#open-the-calendar)
- [What the calendar shows](#what-the-calendar-shows)
- [The planned date of a draft](#the-planned-date-of-a-draft)
- [Month, week and list](#month-week-and-list)
- [Filters](#filters)
- [Colours](#colours)
- [Move an entry](#move-an-entry)
- [Plan a draft on a day](#plan-a-draft-on-a-day)
- [Empty days](#empty-days)
- [Subscribe in a calendar app](#subscribe-in-a-calendar-app)
- [Who sees and moves what](#who-sees-and-moves-what)
- [The calendar over HTTP](#the-calendar-over-http)
- [Agents](#agents)
- [Activity](#activity)
- [Errors](#errors)

## Open the calendar

Open **Calendar** in the **Content** section of the sidebar, under **Releases**. It needs permission to read content.

The address holds the layout, the day and the filters, so you can link a view:

```text
/admin/p/<project>/production/calendar?view=week&date=2026-12-01&type=post
```

## What the calendar shows

Each entry is one dated thing in the dataset.

- **Scheduled publish** and **Scheduled unpublish**: a [single-document schedule](releases.md#scheduling-one-document), at the time it runs. A failed schedule stays on its day, marked **Failed**.
- **Release**: a [release](releases.md) at its planned or scheduled time. A published release shows at the time it went live.
- **Planned draft**: a draft with a planned date. See [the planned date of a draft](#the-planned-date-of-a-draft).
- **Published**: a published document at its published date. A type without a published date field shows at the time of its last publish.
- **Embargo ends**: a draft under [embargo](drafts-and-publishing.md#embargoes), at its embargo time, the earliest it can be published. It shows next to the draft's scheduled publish, if there is one.

Every entry has a status:

- **Planned**: a draft with a date, or a release with a date that is not scheduled yet.
- **Scheduled**: it goes live by itself at that time.
- **Failed**: the scheduled publish did not go through. Open it to see why.
- **Published**: it is live.

A draft that has a pending scheduled publish is one entry, the schedule. Site settings (singletons), form submissions and taxonomy terms are not on the calendar.

## The planned date of a draft

A type says which field holds the plan of its drafts.

**A field of its own.** Name a `date` or `datetime` field in `options.dates.planned`:

```ts
defineType({
  name: 'post',
  type: 'document',
  options: { dates: { published: 'publishedAt', planned: 'plannedFor' } },
  fields: [
    defineField({ name: 'title', type: 'string' }),
    defineField({ name: 'publishedAt', type: 'datetime' }),
    defineField({ name: 'plannedFor', type: 'date', title: 'Planned for' }),
  ],
})
```

In the Studio: **Schema** → the type → **Publishing** → **Planned date**.

**Without it.** A draft that was never published uses its published date field (`options.dates.published`). Set that date on the draft and the draft shows on that day. The same holds while the planned-date field is empty.

What to know:

- A `date` field makes an all-day entry. A `datetime` field has a time.
- Publishing leaves the planned date alone.
- A published document with a newer draft shows a planned entry only when the draft's planned date differs from the published one.
- A type with neither field has no planned drafts. Its documents still show when they are scheduled, in a release or published.

## Month, week and list

Pick the layout with **Month**, **Week** or **List**. The arrows move by a month or a week, **Today** goes back.

- **Month**: a grid of weeks. A day shows up to three entries, then **+N more**. What is still to come (scheduled, planned, releases) comes before what is published.
- **Week**: seven days with every entry and its time.
- **List**: the days of the month that have entries, in order. In the current month it starts at today; **Show earlier this month** adds the days before. A day with many published entries lists three of them, then **Show N more published**.

Click an entry for its card: what it is, when, and **Open** or **Move to…**. A release's card lists its first documents, with links. A document in an open release names the release on its entry and its card.

On a phone the calendar opens as a list. The month becomes a compact grid: tap a day to see its entries under it. The Studio remembers the layout you pick, per project.

Times are in your browser's time zone.

## Filters

**Filter** narrows the calendar. Each group is "any of", and the groups combine with "and".

- **Type**: document types.
- **Status**: planned, scheduled, failed, published.
- **Kind**: scheduled publish, scheduled unpublish, release, planned draft, published, embargo ends.
- **Author**: people. **Me** is whoever looks at the calendar.
- **Site** and **Language**: for projects with several.
- **Release**: an open release and the documents in it.
- **Saved database view**: only the documents a [saved view](notion-style-pages/database-views.md#database-views) matches.

What counts as the author of an entry:

- the people named in the document's top-level `user` fields;
- for a schedule or a release, also the person who made it.

A document that belongs to no site in particular matches every site. A document that is not per language matches every language.

A saved database view brings its own filters, including `@me` and relative dates such as "due within the next 7 days". The calendar then shows only documents of that view's type.

## Colours

Entries are coloured by their status: **Planned**, **Scheduled**, **Failed** and **Published**. The legend above the calendar names the statuses in use.

## Move an entry

**Drag** an entry to another day in the month or the week. It keeps its time of day.

**Without dragging**: open the entry and choose **Move to…**, then pick the day and the time. This is also the way on a phone and with the keyboard.

What happens depends on the entry:

- **A scheduled publish or unpublish** moves to the new time. You confirm first. Needs `content:publish` for the type, and a time in the future.
- **A scheduled release** stays scheduled and publishes at the new time. You confirm first. Needs `content:publish`, every document of the release in your reach, and a release that still validates.
- **A planned release** only changes its plan. Needs `content:write`.
- **A planned draft** gets a new planned date. Needs `content:write` for the type.
- **Published content** does not move. Change its published date in the editor.
- **An embargo** does not move. Its time is the document's own date: change it in the editor.

The entry shows on its new day at once. If the server refuses the move, it goes back and a message says why. **Undo** in the message, or `⌘Z`, moves it back to where it was ([Undo and instant changes](studio.md#undo-and-instant-changes)).

Point at a document entry and click its eye button, or focus it and press `Space`, to [peek](studio.md#peek) at the document without leaving the calendar.

The Studio asks the server first, as a dry run. When a check fails you see why, and nothing changes.

An entry you may not move says so when you open it.

## Plan a draft on a day

1. Point at a day and press **+**, or use **Plan a draft**.
2. Choose the type.
3. Give it a working title.
4. Press **Create draft**, or **Create and open** to start writing.

The draft is an ordinary draft with its planned date set. You can plan types that have a [planned date](#the-planned-date-of-a-draft) and that you may write.

To publish it on that day, open it when it is ready and [schedule the publish](releases.md#scheduling-one-document).

## Empty days

Turn on **Show empty days**. Days from today on with nothing planned, scheduled or in a release are marked, and the toolbar counts them.

The marks follow the filters. Filter by type **Post** to see the days without a post.

Published content does not fill a day: an empty day is one with nothing going out.

## Subscribe in a calendar app

Get the calendar in Google Calendar, Apple Calendar or Outlook.

1. On the calendar press **Subscribe**.
2. Name the feed. Tick **Only what the current filters show** to keep the filters.
3. Press **Create feed address** and copy the address. It is shown once.
4. In your calendar app choose **Add calendar from URL** and paste it.

The address looks like this:

```text
https://cms.example.com/p/<project>/v1/calendar-feed/cal_<secret>.ics
```

What to know:

- **It is private.** The secret in the address is the only key. Anyone who has it reads the calendar as you. Separe stores only a hash of it.
- **It is read-only.** Nothing can be changed through a feed.
- **It follows your access.** Each read runs with what you may read at that moment. Content you cannot read is never in it. When you leave the project or your account is disabled, the feed is closed.
- **It covers** the last 30 days and the next 365.
- **Apps refresh on their own schedule**, often every few hours.
- You can have up to 10 feeds per project.

### Revoke a feed

Revoke a feed you no longer use, or one that may have leaked.

1. On the calendar press **Subscribe**.
2. Under **Your feeds in this project**, find the feed. Each shows its dataset, when it was made and when an app last read it.
3. Press the bin next to it, then **Revoke**.

The address stops working at once. Account › Sessions does not list feeds.

While the calendar module is off, the Calendar screen is hidden and your feeds answer 404. These routes of your Studio session still list your feeds in every project and revoke one:

```http
GET    /v1/calendar/feeds
DELETE /v1/calendar/feeds/:id
```

**Feeds end with your other sessions.** A feed address is a credential of its own. Everything that signs out your other devices also revokes all your feeds:

- **Sign out everywhere**;
- a password change or reset;
- turning on two-factor authentication;
- an administrator ending your sessions, resetting your two-factor authentication or disabling your account.

Subscribe again afterwards.

A feed belongs to a person. Tokens and agents read the calendar with their own credential.

## Who sees and moves what

- The calendar needs `content:read` in the dataset.
- Types outside your role's read scope are not listed.
- Private types and private documents are listed only when you may read them. A token needs the private grant.
- A release shows to everyone who reads the dataset. Its document count is what you can see of it.
- Moving an entry needs what the write behind it needs. See [Move an entry](#move-an-entry).
- An archived project is read-only on the calendar too.

## The calendar over HTTP

Read a range:

```bash
curl -H "Authorization: Bearer $SEPARE_TOKEN" \
  "https://cms.example.com/p/<project>/v1/calendar/production?from=2026-12-01&to=2026-12-31&type=post"
```

Check a move, then make it:

```bash
curl -X POST -H "Authorization: Bearer $SEPARE_TOKEN" -H "Content-Type: application/json" \
  "https://cms.example.com/p/<project>/v1/calendar/production/reschedule" \
  -d '{ "entry": "schedule:sch_1a2b3c4d5e6f7a8b", "to": "2026-12-04", "dryRun": true }'
```

Plan a draft:

```bash
curl -X POST -H "Authorization: Bearer $SEPARE_TOKEN" -H "Content-Type: application/json" \
  "https://cms.example.com/p/<project>/v1/calendar/production/plan" \
  -d '{ "type": "post", "date": "2026-12-09", "title": "Year in review" }'
```

Every route, parameter and answer: [HTTP API: Publishing calendar](../reference/http-api/documents.md#publishing-calendar).

## Agents

Agents work with the calendar through two MCP tools and `create_document`. The two tools are hidden while the module is off.

- `list_calendar`: the entries of a range, with the same filters, the empty days and `planning`, the types that can be planned with their date field.
- `reschedule_calendar_entry`: move an entry. Call it with `dryRun: true` first.
- `create_document`: plan a draft. Pick a type from `planning` and set its date field to the day. The draft then shows as kind `planned`.

A typical run: read `emptyDays` for the next four weeks, plan drafts on the gaps, and leave the publishing to a person.

Moving a schedule or a release changes when content goes live. An agent with the **Ask before publishing** policy waits for a person in **All tasks**.

See [MCP tools: Publishing calendar](../reference/mcp-tools/collaboration.md#publishing-calendar).

## Activity

The [activity log](activity.md) records:

- `schedule.rescheduled`: a single-document schedule moved, with the old and the new time;
- `release.rescheduled`: a release moved;
- `calendar.rescheduled`: the planned date of a draft moved, with the field and both values;
- `calendar.feed_created` and `calendar.feed_revoked`: iCal feeds. The secret is never recorded.

A planned draft made on the calendar is an ordinary `document.created` event.

A moved scheduled release sends the `release.scheduled` [webhook](webhooks.md#events) again, with the new time.

## Errors

Every error has a `hint` with the next step.

- `404 module_disabled`: the calendar is off for the instance or the project.
- `400 invalid_calendar_range`: `from` and `to` are not days, the range is over 400 days, or `within` is not a period.
- `404 calendar_entry_not_found`: no such entry, or you may not read its document.
- `422 calendar_entry_fixed`: the entry cannot move (published content, or a type without a planned date).
- `422 calendar_type_not_plannable`: the type has no planned date, or is a singleton, a form type or a taxonomy.
- `422 publish_at_in_past`: a schedule or a release cannot move to the past.
- `422 release_invalid`: the release would not validate at the new time.
- `403 type_not_allowed`: your role does not cover the type, or a document in the release.
- `403 calendar_feed_people_only`: a token or an agent asked for a feed.
- `404 calendar_feed_not_found`: no such feed of yours.
- `409 too_many_calendar_feeds`: 10 feeds per person and project.

The full list: [HTTP API: Publishing calendar](../reference/http-api/documents.md#publishing-calendar).
