Summary:
- Changed: faster on large projects: organization usage and uploads with a storage quota, the calendar, translations, a document's history, the Getting started checklist and the Inbox of many open Studios.
- Changed: the content list, the editor, notes and the Inbox no longer load the chart library, about 450 kB less code on the first visit.

### Changed
- **Storage quota and usage.** The check before an upload adds up the files without reading the history. The usage of an organization reads the history only for the files whose owner the live content does not settle. The numbers are the same.
- **Orphaned files.** The scan reads the stored content once for all candidates, in small pages, and the server answers other requests meanwhile. Each file is still checked again right before it is deleted.
- **Translations.** The overview reads the edit times of all its documents together, not one history per document.
- **Calendar.** A date outside the shown days is not converted to the project's time zone, and the conversion itself reuses one formatter per zone.
- **Inbox.** Studios that one person has open share one computation when their sessions reach the same, and other requests run between two people. Sessions with another reach (single sign-on, See as) always have their own. The waiting automation steps read their runs in one query.
- **Access checks.** The schema is found without writing out the form settings for every document checked.
- **Getting started.** The number of published documents is kept until the content or the caller's access changes.
- **Email.** The hourly limit counts sent emails through an index of its own (migration `161_email_sent_index.sql`).
- **Studio.** A file's Traffic tab loads the chart library when it opens.

### Fixed
- **Document history on SQLite.** Reading the history of one document, and the revision before an edit, could go through the whole history of the dataset (0.300). Both use the index of the document again.
