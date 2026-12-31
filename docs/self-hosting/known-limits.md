---
updated: 2026-12-31
---

# Known limits

What one Separe server can hold, what its design does not do, and the limits it sets on queries, writes and files. For how to size and tune a server, read [Performance and caching](performance-and-caching.md).

**On this page**

- [Capacity](#capacity)
- [One server process](#one-server-process)
- [One database](#one-database)
- [SQLite or Postgres](#sqlite-or-postgres)
- [Queries and search](#queries-and-search)
- [Writes](#writes)
- [Files and images](#files-and-images)
- [Live connections](#live-connections)
- [Analytics](#analytics)
- [Single sign-on](#single-sign-on)
- [Custom MCP servers](#custom-mcp-servers)

## Capacity

Memory is the limit, not the database. The server holds the content of every dataset it reads in memory, on SQLite and on Postgres.

For news articles of about 500 words, counted over all projects of the server:

| Articles | Node heap | Server memory |
|---:|---:|---:|
| 280,000 | 4 GB (the default) | 16 GB |
| 550,000 | 8 GB | 12 GB |
| 1,100,000 | 16 GB | 24 GB |

- These sizes are estimates from measurements at 50,000, 200,000 and 500,000 articles ([Heap size and large datasets](performance-and-caching.md#heap-size-and-large-datasets)). Shorter documents need less memory, and more of them fit.
- Node takes 4 GB by default only on a machine with 16 GB of memory or more, and less on a smaller one. Set the heap by hand there.
- A server that comes close to its heap limit says so at start and in `separe-server doctor`, with the value to set.
- A cold start takes about 20 s at 550,000 articles and about a minute at 1,100,000.

## One server process

Run one Separe process per database ([Scaling](deployment.md#scaling)).

- **No standby.** Separe does not run behind a load balancer as several servers, and no second server takes over when the first one stops.
- **An upgrade or a restart is a short outage** of the Studio and the API. A CDN in front of the website keeps serving what it has cached.
- **One core for queries and writes.** More cores help with image transforms, not with queries. A CDN in front takes the traffic of public websites.

## One database

- **All organizations and projects of a server share one database.** An organization cannot have a database, a region or a server backup of its own. Run a separate Separe server for a client who needs that.
- **SQLite is a file on the server's disk.** Separe does not connect to hosted SQLite services. Use Postgres for a managed database.
- **The shared firewall counters** are an SQLite file on the server's disk, also with Postgres.
- **API analytics** are an SQLite file on the server's disk by default, also with Postgres. They can be [in Postgres](analytics.md#keep-the-analytics-in-postgres); server backups do not contain them there.

## SQLite or Postgres

Reads are equally fast on both, and the memory limit is the same.

- **SQLite** for up to tens of thousands of documents on one server. Writes are the fastest, and there is nothing to operate.
- **Postgres** when you want a managed database, point-in-time recovery or data that outlives the server, and above 1,000,000 documents. Keep it in the same region: every write waits for the network.

[Which backend for which site](storage.md#which-backend-for-which-site) has the measured numbers.

## Queries and search

Queries are GROQ-lite, a large part of GROQ. [GROQ-lite](../reference/groq-lite.md) lists what it supports.

- **Query text:** 10,000 characters
- **One query parameter:** 64 KB
- **Work of one query:** 20,000,000 steps (`SEPARE_QUERY_BUDGET`)
- **Result of one query:** 256 MB (`SEPARE_QUERY_MAX_RESULT_MB`)
- **Uncached queries without a token:** 10 s of evaluation per network, refilled at 100 ms a second
- **Rows of one page in a paged list:** 500
- **Search results that pages can reach:** 10,000

[Query limits](performance-and-caching.md#query-limits) has the error of each one.

[GraphQL](../guides/graphql.md) reads and never writes, has no subscriptions, and filters with "and" only. Its operations run as queries, so the limits above apply to them after these:

- **Text of a GraphQL operation:** 20,000 characters
- **Items of one GraphQL list:** 100
- **Levels of fields in a GraphQL operation:** 12
- **Fields of a GraphQL operation:** 1,000, and 50 aliases
- **Cost of a GraphQL operation:** 100,000 (its fields times the items of their lists)

## Writes

- **Request body:** 32 MB (`SEPARE_MAX_BODY_MB`)
- **Actions in one request:** 1,000
- **Documents in one bulk action:** 500
- **Filter of a write scope:** 1,000 characters
- **Documents in one bulk action that runs an AI action:** 25
- **Documents added to a release in one call:** 500
- **Nesting inside a document:** 64 levels
- **Pages in one answer of a page tree:** 5,000
- **Import archive:** 2,048 MB (`SEPARE_MAX_IMPORT_MB`)

## Files and images

- **Image upload:** 25 MB (`SEPARE_MAX_IMAGE_MB`)
- **Pixels of an image:** 100 megapixels
- **File upload and import from a URL:** 200 MB (`SEPARE_MAX_FILE_MB`)
- **Output of an image transform:** 8,192 px a side and 25 megapixels
- **Share cards drawn at once:** 2
- **Share cards waiting to be drawn:** 64, nobody longer than 8 s
- **Share cards kept on the disk:** 5,000 of a project and 2 GB on the server
- **Share card templates made in the Studio:** 50 in a project
- **Media folders of a dataset:** 2,000, up to 8 levels deep
- **ZIP download:** 1,000 files and 2 GB
- **Files shared by one preview link:** 100, up to 1 GB as one ZIP
- **ZIP archives of preview links sent at once:** 4, up to 2 of one link

[Limits and formats](../guides/images-and-media.md#limits-and-formats) has the formats and the settings of a project. [Share images](../guides/share-images.md#caching-and-updates) says what happens to a card over the limits.

## Live connections

- **Open at once on the server:** 2,000 (`SEPARE_LIVE_MAX_CONNECTIONS`)
- **Open at once per client:** 20 (`SEPARE_LIVE_MAX_PER_CLIENT`)

## Analytics

- **Request logs of all projects together:** 5 GB, set in Server admin › Activity › Limits
- **Requests logged one by one:** 500 a second per project
- **Time of one report:** 30 s
- **Reports in line:** 50, nobody longer than 30 s
- **Request log kept in memory while Postgres is away:** 32 MB
- **Rows of counts kept in memory while Postgres is away:** 200,000

Charts and counts have no such limit: they cover every request ([The size of the request log](analytics.md#the-size-of-the-request-log)).

A limit with a variable next to it can be changed ([Configuration](../reference/configuration.md)). The others are fixed in the server.

## Single sign-on

[Single sign-on](../guides/single-sign-on.md) speaks OpenID Connect.

- **Links to confirm an address, to one address:** 5 an hour, 10 a day
- **Links to confirm an address, for one person of the provider:** 2 an hour, 4 a day
- **No SAML and no SCIM.** A provider cannot create, change or remove accounts from its side.
- **One provider per organization,** and its groups do not become roles.
- **Sign in at the provider again after:** 30 days, set per organization from 1 to 90
- **Somebody blocked at the provider** keeps an open session until then at the longest. Remove them in Separe to end it at once.
- **Google Workspace, Microsoft Entra ID and Okta** are built from their documentation and tested against a stand-in provider, not with a live tenant.

## Custom MCP servers

[Custom MCP servers](../guides/mcp-servers.md) show a part of one project to an AI.

- **Custom MCP servers of a project:** 20
- **Tokens of one custom MCP server:** 50
- **Life of a token of a custom MCP server:** 90 days, set from 1 to 365
- **Requests of one token or connection to a custom MCP server:** 60 a minute, set from 1 to 600
- **Document types of one custom MCP server:** 100
- **Condition on a type of a custom MCP server:** 1,000 characters
- **People named on one custom MCP server:** 100

One server shows one dataset of one project. A reference to a hidden document keeps its id, and public files stay public on their address ([Security](../guides/mcp-servers.md#security)).
