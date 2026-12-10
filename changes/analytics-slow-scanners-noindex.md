Summary:
- **Slow requests at a glance (TES-766):** a **Slow** chip in Analytics › Requests (the project's slow threshold), a **Duration** filter with presets, p50, p95 and max per endpoint sortable by p95, and a click on Overview's latency chart opens that moment's slow requests.
- **Scanner traffic (TES-764):** probes for secret files and 404s of addresses Separe never serves are the `scanner` source, hidden with the Studio by default and kept out of **Errors**; the instance firewall preset **Secret-file probes** blocks them and bans after 3 hits, and any block rule can ban with `ban`.
- Fixed: **the administration stays out of search engines (TES-765):** the Studio, the APIs, MCP and sign-in always answer `X-Robots-Tag: noindex, nofollow` and are disallowed in a `/robots.txt` built from the route groups; public files are `noindex`; images and share cards stay indexable, with a **Hide media from search engines** switch in Server admin › Search engines.

### Added

- **Analytics › Requests › Slow.** A chip next to the status buttons: the requests at or above the project's `slowQueryMs` (200 ms by default, the instance default on the instance page), slowest first. Its tooltip says the threshold. Every analytics answer carries `slowQueryMs`. ([Requests](../docs/self-hosting/analytics.md#requests-browsing-and-debugging))
- **Duration filter.** In the **Filter** menu of the request log: **≥ 100 ms**, **≥ 500 ms**, **≥ 1 s** or a custom range (`ms`). The chip reads "Duration ≥ 500 ms" and opens the same editor.
- **Slowest request per group.** Requests grouped by a dimension show p50, p95 and max (`maxMs`), and every latency column sorts. Sorted by latency, a row opens that group's requests slowest first.
- **Overview › Latency.** A click on the chart opens the slow requests of that time bucket; **Slow requests** opens those of the period.
- **The `scanner` source.** Anonymous requests for secret files and scripts this server never serves (`.env`, `.git/`, `.aws/`, `*.php`, `/cgi-bin/`, `.DS_Store`, …), and anonymous 404s of other addresses outside the API without an Origin or a Separe client. Filter on it like any source (`source=scanner`). ([Where requests come from](../docs/self-hosting/analytics.md#where-requests-come-from))
- **Firewall preset `secret-file-probes`** (instance). Blocks anonymous requests for the same probe paths, one list for the preset and Analytics, and bans an address after 3 of them in 5 minutes, for an hour. In monitor mode it only logs, and the event says it would ban. ([Presets](../docs/self-hosting/firewall.md#presets))
- **`ban` on block rules.** `{ hits, windowSeconds, banSeconds }` bans an anonymous address after a rule blocked it that many times. In the Studio: **Ban repeat offenders** in the rule sheet. ([Rules](../docs/self-hosting/firewall.md#rules))
- **Server admin › Search engines.** **Hide media from search engines** (off by default) gives images, thumbnails and share cards `X-Robots-Tag: noindex`; they stay crawlable, so link previews keep working. The page shows what each kind of path answers and the `robots.txt`. `GET` and `PATCH /v1/instance/search-engines` (`{ hideMedia }`), MCP `get_settings` and `update_settings` with `scope: "instance"` and `section: "searchEngines"`, error `invalid_search_engine_settings`, activity `instance.search_engines_updated`. ([Search engines](../docs/self-hosting/security.md#search-engines))
- **Demo.** The Slow chip lists real slow requests, and scanner probes are tagged as scanner traffic.

### Changed

- **Studio and scanners hidden.** The Analytics filter bar hides the Studio and scanner traffic by default; its menu shows either again (`studio=show`, `scanner=show`). Scanner 404s are not in **Errors** while hidden.
- **The request log's Duration** moved from **More** to the **Filter** menu.

### Fixed

- **The administration in search results.** The Studio, the APIs, MCP, OAuth, sign-in and setup, and private files answer `X-Robots-Tag: noindex, nofollow` on every response, and `/robots.txt` (on every host) disallows them. The list comes from the firewall's route groups. Public files (`/files/`) answer `noindex`, so documents stay out of search results. Images, thumbnails and share cards stay crawlable and indexable, and `robots.txt` always allows them, so link previews keep their images.
