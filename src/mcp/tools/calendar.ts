// TES-501: the publishing calendar for agents (the `calendar` module): list_calendar and reschedule_calendar_entry
// (TES-517: plan_document is gone; a planned draft is create_document with the type's planning date set). They call the calendar routes in-process as the agent (src/server/routes/calendar.ts), so dataset and
// type scopes, private types and documents, and the checks of each move apply exactly as over HTTP. Hidden while the
// module is off.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, int, str, strs } from './_api.ts'

registerToolProvider((tc): Tool[] => {
  const path = (a: { dataset?: string }, rest = '') => `/p/${tc.project.id}/v1/calendar/${enc(a.dataset || tc.project.settings.defaultDataset)}${rest}`
  const dataset = str('Dataset name (default: the project default dataset)')
  const tz = str('IANA time zone the days are cut in, e.g. Europe/Bratislava (default: the project\'s time zone, else UTC)')
  const csv = (v: unknown) => (Array.isArray(v) && v.length ? v.join(',') : undefined)
  return [
    apiTool(tc, {
      name: 'list_calendar', toolset: 'content', title: 'List the publishing calendar', group: 'content.read', perm: 'content:read', ann: 'read', module: 'calendar',
      description: 'What is planned, scheduled and published in a range of days, as you may see it: { range, entries (one page: page, pageSize default 50, total, pages), days (entries per day, for the whole range), emptyDays, planning }. ' +
        'Each entry: id, kind (publish | unpublish: a single-document schedule; release: a release at its planned, scheduled or published time; planned: a draft with a planned date; published: a published document), ' +
        'status (planned | scheduled | failed | published), at (ISO instant), date (the day in the calendar\'s time zone), allDay, title, type, documentId, releaseId, releases (open releases the document is in), lang, sites, authors (user ids) and can.reschedule (with can.reason when not). ' +
        'A draft\'s planned date is the field named in its type\'s options.dates.planned, else its published date field (options.dates.published) while the document was never published (get_schema shows "dates: …"). ' +
        'emptyDays: the days from today on with nothing planned, scheduled or in a release, after your filters (the gaps to fill). planning: the types you can plan a draft of, with their date field: to plan one, create_document of that type with that field set to the day (it then shows here as kind "planned"). ' +
        'Range: from and to (YYYY-MM-DD, both inclusive, at most 400 days), or within (this_week, next_week, this_month, next_month, next_30_days, last_7_days, …); default: today and the next 30 days. ' +
        'Filters combine with AND, each list is "any of". author takes user ids or "@me" (you, when your credential acts for a person). view narrows to the documents a saved database view matches (list_views). Private types and documents you may not read are never listed.',
      props: {
        dataset, from: str('First day, YYYY-MM-DD'), to: str('Last day, YYYY-MM-DD (inclusive)'), within: str('A period instead of from and to: today, tomorrow, this_week, next_week, this_month, next_month, this_year, next_<N>_days, last_<N>_days'), tz,
        types: strs('Only these document types'), sites: strs('Only these sites (documents that belong to no site in particular match every site)'), langs: strs('Only these locales (documents that are not per language match every language)'),
        authors: strs('Only entries of these people: user ids or "@me"'), statuses: strs('Only these statuses', { enum: ['planned', 'scheduled', 'failed', 'published'] }),
        kinds: strs('Only these kinds', { enum: ['publish', 'unpublish', 'release', 'planned', 'published', 'embargo'] }), releases: strs('Only these releases and the documents in them'),
        view: str('Id of a saved database view (list_views): only documents its filters match'), page: int('Page of the entries, from 1', { minimum: 1 }), pageSize: int('Entries per page (default 50, max 5000)', { minimum: 1, maximum: 5000 }),
      },
      call: (a) => ({ method: 'GET', path: path(a), query: { from: a.from, to: a.to, within: a.within, tz: a.tz, type: csv(a.types), site: csv(a.sites), lang: csv(a.langs), author: csv(a.authors), status: csv(a.statuses), kind: csv(a.kinds), release: csv(a.releases), view: a.view, page: a.page ?? 1, pageSize: a.pageSize ?? 50 } }),
    }),
    apiTool(tc, {
      name: 'reschedule_calendar_entry', toolset: 'content', title: 'Move a calendar entry', group: 'content.write', perm: 'content:read', ann: 'update', module: 'calendar',
      // Moving a schedule or a release changes when content goes live: "Ask before publishing" holds it.
      policyFor: (a) => (typeof a?.entry === 'string' && /^(schedule|release):/.test(a.entry) ? { group: 'content.publish', readOnly: a?.dryRun === true } : { group: 'content.write', readOnly: a?.dryRun === true }),
      description: 'Move a calendar entry (its id from list_calendar) to another day or time. Call with dryRun: true first: it runs every check and returns { from, to } without writing. ' +
        '"schedule:<id>" moves a single-document schedule (content:publish on the type, a future time; a failed schedule is pending again). ' +
        '"release:<id>" moves a release: a scheduled release stays scheduled (content:publish, every document in your scope, and the release must still validate), an active release only changes its planned time (content:write). ' +
        '"planned:<documentId>" sets the draft\'s planned date field (content:write on the type). "published:…" entries do not move (422 calendar_entry_fixed). ' +
        'when: a day "2026-12-01" (the entry keeps its time of day), a local time "2026-12-01T09:00" in the time zone, or an instant "2026-12-01T09:00:00Z". Every move is recorded in the activity log.',
      props: { dataset, entry: str('Entry id: "schedule:sch_…", "release:<id>" or "planned:<documentId>"'), when: str('New day or time: "2026-12-01", "2026-12-01T09:00" or "2026-12-01T09:00:00Z"'), timezone: tz, dryRun: bool('Run every check and return what would change, without writing') },
      required: ['entry', 'when'],
      call: (a) => ({ method: 'POST', path: path(a, '/reschedule'), body: { entry: a.entry, to: a.when, timezone: a.timezone, dryRun: a.dryRun === true } }),
    }),
  ]
})
