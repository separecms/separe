Summary:
- **Slow requests at a glance (TES-766):** a **Slow** chip in Analytics › Requests (the project's slow threshold), a **Duration** filter with presets, p50, p95 and max per endpoint sortable by p95, and a click on Overview's latency chart opens that moment's slow requests.
- **Scanner traffic (TES-764):** probes for secret files and 404s of addresses Separe never serves are the `scanner` source, hidden with the Studio by default and kept out of **Errors**; the instance firewall preset **Secret-file probes** blocks them and bans after 3 hits, and any block rule can ban with `ban`.
- Breaking: **the server keeps out of search engines (TES-765):** every response has `X-Robots-Tag: noindex, nofollow` and `/robots.txt` disallows everything, set in **Server admin › Search engines**, with one exception for public media files.

### Added

- **Analytics › Requests › Slow.** A chip next to the status buttons: the requests at or above the project's `slowQueryMs` (200 ms by default, the instance default on the instance page), slowest first. Its tooltip says the threshold. Every analytics answer carries `slowQueryMs`. ([Requests](../docs/self-hosting/analytics.md#requests-browsing-and-debugging))
- **Duration filter.** In the **Filter** menu of the request log: **≥ 100 ms**, **≥ 500 ms**, **≥ 1 s** or a custom range (`ms`). The chip reads "Duration ≥ 500 ms" and opens the same editor.
- **Slowest request per group.** Requests grouped by a dimension show p50, p95 and max (`maxMs`), and every latency column sorts. Sorted by latency, a row opens that group's requests slowest first.
- **Overview › Latency.** A click on the chart opens the slow requests of that time bucket; **Slow requests** opens those of the period.
- **The `scanner` source.** Anonymous requests for secret files and scripts this server never serves (`.env`, `.git/`, `.aws/`, `*.php`, `/cgi-bin/`, `.DS_Store`, …), and anonymous 404s of other addresses outside the API without an Origin or a Separe client. Filter on it like any source (`source=scanner`). ([Where requests come from](../docs/self-hosting/analytics.md#where-requests-come-from))
- **Firewall preset `secret-file-probes`** (instance). Blocks anonymous requests for the same probe paths, one list for the preset and Analytics, and bans an address after 3 of them in 5 minutes, for an hour. In monitor mode it only logs, and the event says it would ban. ([Presets](../docs/self-hosting/firewall.md#presets))
- **`ban` on block rules.** `{ hits, windowSeconds, banSeconds }` bans an anonymous address after a rule blocked it that many times. In the Studio: **Ban repeat offenders** in the rule sheet. ([Rules](../docs/self-hosting/firewall.md#rules))
- **Server admin › Search engines.** **Keep out of search engines** (on by default) and **Media files may be indexed** (off by default), with the `robots.txt` the server answers. `GET` and `PATCH /v1/instance/search-engines`, MCP `get_settings` and `update_settings` with `scope: "instance"` and `section: "searchEngines"`, error `invalid_search_engine_settings`, activity `instance.search_engines_updated`. ([Search engines](../docs/self-hosting/security.md#search-engines))
- **Health check `search_engines`** (area security). Warns while search engines may index the server.
- **Demo.** The Slow chip lists real slow requests, and scanner probes are tagged as scanner traffic.

### Changed

- **Studio and scanners hidden.** The Analytics filter bar hides the Studio and scanner traffic by default; its menu shows either again (`studio=show`, `scanner=show`). Scanner 404s are not in **Errors** while hidden.
- **The request log's Duration** moved from **More** to the **Filter** menu.

### Upgrade notes

- The server now answers `X-Robots-Tag: noindex, nofollow` on every response and a Disallow-all `/robots.txt`. Your website keeps its own `robots.txt`; only the CMS's addresses change.
- If your website's images load from this server and you want them in image search, or social networks stop showing share images of your pages, turn on **Server admin › Search engines › Media files may be indexed** (or `update_settings { scope: "instance", section: "searchEngines", value: { indexMedia: true } }`).
- To allow indexing of the whole server as before, turn off **Keep out of search engines**. The `search_engines` health check then warns.
