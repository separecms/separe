## Dates and times one way

Summary:
- **One date and time format in the Studio.** Every date and time follows the browser's order of day and month and its 12- or 24-hour clock, including Insights, tables, Help and the trash.
- **One date and time input.** Dates are typed or picked on a calendar, times are typed, instead of the browser's mm/dd/yyyy controls.

### Changed
- **Dates and times in the Studio** go through one formatter. The words stay in English. Insights followed a fixed 24-hour clock, table cells, the assistant, corrections and page-builder schedules the browser's own format, Help and What's new a British date or an ISO day; they now match the rest of the screen ([The editor: date fields](docs/guides/studio/editor.md#date-fields)).
- **One way to name a time zone:** its short name (for example *CET*), and only where it is not the browser's. Release schedules, the calendar and the page-builder schedule showed the IANA name or a UTC time next to the local one.
- **Date, date-and-time and time inputs** in the editor, properties, filters, dialogs and settings are one input. Type `2026-12-08`, `Dec 8, 2026`, `8 Dec 2026` or `14:30` / `2:30 pm`, or open the calendar with the icon or the Down arrow key. The Up and Down arrow keys move a time by 15 minutes or the field's `step`. Calendars start the week on the browser's first day.
- **Backups › History** filters by period with the period picker of the other lists (presets, a custom range and a time zone).
- **The preview page** writes its dates as the Studio does, in the order and clock of the visitor's browser, with the project's zone as a short name ("Nov 1, 2026, 10:00 AM CET").
- **Activity:** the sentence of `preview_link.created` has no time of its own ("Shared a preview link of …"); the expiry is in `details.expiresAt`.
- **Server backups:** the `stale` warning has no time in its message; the start of the last successful backup is its new `at` field (ISO), shown in the reader's zone.
- **AI budgets:** the reset moment in the tooltip is in the browser's zone.
