Summary:
- Analytics over long ranges is faster: the agent and firewall counts have day and month rows, the overview's five top lists come from one grouping, and charts by UTC day read day rows (TES-508).

### Changed

- **Analytics over long ranges** (TES-508). The numbers are the same; [Benchmarks › Analytics](docs/reference/benchmarks.md#analytics) has the timings.
  - The agent (MCP) tool calls and the firewall decisions keep day and month rows (UTC) like the other hourly rollups: the overview, the agent report and the firewall counts of a long range read whole months and days from them. `analytics.db` gains them in its step `002_agent_firewall_days.sql`, which also fills them from the hours the file has already rolled up.
  - The overview's top sources, origins, clients, tags and document types come from one read of the filterable rollups instead of five.
  - Charts by day (the timeseries, the explore chart and the agent series) read the day rows when their days are UTC days: in the time zone `UTC`, or one at UTC+0 when the range starts. In other time zones, and for steps under a day, they sum the hours, as before.
  - Measured back to back with `bench/analytics.ts` (10 busy projects, on a busy machine, so relative): a year's instance overview in about half the time, its timeseries in UTC in about an eighth, the filtered breakdown in about a third; the overview of 24 hours about 30% faster.
