---
updated: 2026-12-24
---

# Storage: SQLite, Postgres and S3

Switch an instance to **Postgres**, **S3-compatible object storage**, or both, when you want a managed database, provider backups or storage that outlives the server. The defaults need no setup: SQLite and a local directory, both in `SEPARE_DATA_DIR`.

Separe keeps its data in a **database** and its uploaded files (**media**) in a **blob store**. For backups of the default setup, read [Deployment: persistence and backups](deployment.md#persistence-and-backups).

**On this page**

- [Choosing a backend](#choosing-a-backend)
- [Postgres](#postgres)
  - [Collation](#collation)
  - [Move an existing database to C](#move-an-existing-database-to-c)
- [S3-compatible media storage](#s3-compatible-media-storage)
- [Hardening Postgres and S3](#hardening-postgres-and-s3)
  - [TLS](#tls)
- [Moving an existing instance](#moving-an-existing-instance)
- [What stays on the local disk](#what-stays-on-the-local-disk)
- [How it works](#how-it-works)
- [Differences between the engines](#differences-between-the-engines)
- [Performance and sizing](#performance-and-sizing)
- [Backups](#backups)
- [Checking the storage of an instance](#checking-the-storage-of-an-instance)
- [Docker Compose with Postgres and S3](#docker-compose-with-postgres-and-s3)
- [Schema changes](#schema-changes)

## Choosing a backend

The backends are independent. Postgres with local media works, and so does SQLite with S3.

- **SQLite and local files** (the default). Set nothing.
  - Holds everything in `SEPARE_DATA_DIR`.
  - Good for one server with a backed-up disk.
  - No extra latency: it runs in the process.
- **Postgres.** Set `SEPARE_DATABASE_URL=postgres://…`.
  - Holds users, projects, tokens, schema, documents, revisions, webhooks, the audit log, translation, redirects and the rest of the data.
  - Good for managed databases (RDS, Cloud SQL, Neon, Supabase, Hetzner), point-in-time recovery and database tooling.
  - Reads add no latency, because they are cached in the process. A write waits for about one network round trip ([Performance and sizing](#performance-and-sizing)).
- **S3-compatible storage.** Set `SEPARE_S3_URL=s3://…`.
  - Holds uploaded originals: images, files, thumbnails and private form files.
  - Good for media that survives the server, provider-side replication and versioning, and large libraries.
  - The first read of a file per server adds latency. After that, the file is served from a local cache.

## Postgres

1. Create an empty database (or schema) on Postgres 14 or newer, that the user can create tables in. Give a new database the `C` collation ([Collation](#collation)):

   ```sql
   CREATE DATABASE separe TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'en_US.UTF-8';
   ```

   For a least-privilege role, see [Hardening Postgres and S3](#hardening-postgres-and-s3).
2. Set the URL in `.env`. The schema is optional, and defaults to `public`.

   ```bash
   SEPARE_DATABASE_URL=postgres://separe:password@db.example.com:5432/separe
   SEPARE_DATABASE_SCHEMA=separe
   ```

3. For a source install, add the Postgres driver next to Separe. The Docker image includes it.

   ```bash
   npm i pg
   ```

4. Start Separe. It applies the Postgres migrations on start.

**The driver.** The Postgres driver is an optional dependency. Any `pg` 8.x works, and the image pins 8.16.3. Without it, the server stops at start with `pg_driver_missing` and the hint `npm i pg`.

**Migrations.** On start, Separe applies the Postgres migrations (`src/store/postgres/migrations/*.sql`). Each runs in its own transaction. They are recorded in the table `_migrations_applied` and serialized with an advisory lock.

**Connection options.** TLS and other connection options go into the URL, in the [`pg` connection string format](https://node-postgres.com/features/connecting#connection-uri), for example `?sslmode=require`. The CA certificate can come from `SEPARE_DATABASE_CA` instead of a file ([TLS](#tls)).

**Schema.** Without `SEPARE_DATABASE_SCHEMA`, Separe uses `public`, whatever the role's `search_path` says. To keep the tables in another schema, set `SEPARE_DATABASE_SCHEMA` to it.

What to know:

- **One Separe server per database.** As with SQLite, each server keeps its own in-memory mirror of the content, query cache, live event hub and rate limiters, so run one.
  - Safe: CLI commands next to the running server, and a short overlap of the old and new server during a restart.
  - The mirror follows writes by other processes: the server reloads the datasets they changed before its next read ([Performance and sizing](#performance-and-sizing)).
  - Leases keep scheduled releases and automation steps from running twice.
  - `NOTIFY` makes content, token, session and settings changes from another process visible at once.
  - Presence (who has a document open, carets) goes over a `NOTIFY` channel too (`separe_presence`, the project and dataset ids only): during the overlap, people on the old and the new server see each other at once ([Collaboration](../guides/collaboration.md)). The channel is visible to every role of the database ([Hardening](#hardening-postgres-and-s3)).
- **Role names** are compared case-insensitively through an ICU collation. A Postgres server built without ICU still works, but role names are then case-sensitive.
- **Health check:** on Postgres, `GET /healthz` pings the database, and answers `503` when it is unreachable.

### Collation

Create the database with `LC_COLLATE 'C'`. Separe's text columns hold ids, ISO timestamps and JSON, and it compares and sorts them a lot. With the `C` collation Postgres compares bytes, as SQLite does. With a language collation such as `en_US.UTF-8` (the default of the Docker image and of many managed databases) every comparison goes through the operating system's locale rules.

Measured on Postgres 17 with 1,000,000 activity events:

| Statement | `en_US.UTF-8` | `C` |
|---|---|---|
| Count the events of the last 30 days | 54 ms | 7 ms |
| Sort 1,000,000 rows by a text column | 484 ms | 191 ms |

What to know:

- **Only the collation changes.** `LC_CTYPE` stays a UTF-8 locale, so searches stay case-insensitive for non-ASCII letters (`Č` and `č`).
- **Order.** With `C`, names that are sorted in the database come in byte order: uppercase before lowercase, as on SQLite.
- **An existing database keeps its collation.** Everything works with a language collation too, only slower. Separe never changes it for you. To change it, see [Move an existing database to C](#move-an-existing-database-to-c).
- **Docker.** The Compose file and `npm run dev:pg` pass `--lc-collate=C` to `initdb` when they create the database volume.
- **Upgrades of the operating system** can change a language collation and corrupt text indexes built with the old one. The `C` collation never changes.

### Move an existing database to C

A database keeps the collation it was created with. Postgres cannot change it in place, so the way is a dump and a restore into a new database. Plan a short downtime: a few minutes for a database of a few thousand documents, longer for millions of rows.

This is optional. Do it when the instance is large or the activity log and analytics feel slow.

1. Check what you have:

   ```bash
   npx separe-server doctor --only postgres
   ```

   The message names the collation when it is not `C`. Or ask Postgres:

   ```sql
   SELECT datcollate, datctype FROM pg_database WHERE datname = current_database();
   ```

2. Stop Separe, so nothing writes during the copy.
3. Dump the database:

   ```bash
   pg_dump --format=custom --no-owner --file=separe.dump \
     "postgres://separe:password@db.example.com:5432/separe"
   ```

4. Create the new database with the `C` collation. Keep the `LC_CTYPE` of the old one (`datctype` from step 1):

   ```sql
   CREATE DATABASE separe_c TEMPLATE template0
     LC_COLLATE 'C' LC_CTYPE 'en_US.UTF-8' OWNER separe;
   ```

5. Restore into it. The restore builds every index again, now with the new collation:

   ```bash
   pg_restore --no-owner --exit-on-error \
     --dbname="postgres://separe:password@db.example.com:5432/separe_c" separe.dump
   ```

6. Point Separe at the new database in `.env`:

   ```bash
   SEPARE_DATABASE_URL=postgres://separe:password@db.example.com:5432/separe_c
   ```

   `SEPARE_DATABASE_SCHEMA` stays as it is: the dump keeps the schema.
7. Check before you start:

   ```bash
   npx separe-server doctor --only database,migrations,postgres
   ```

8. Start Separe and open the Studio.
9. Keep the old database until you are sure, then drop it:

   ```sql
   DROP DATABASE separe;
   ```

What to know:

- **The bundled Docker Compose Postgres.** A volume created by a current Compose file already uses `C`. For an older one, run the same commands inside the database container, for example:

  ```bash
  docker compose exec postgres pg_dump …
  ```

- **Managed databases.** Create the new database with the provider's tool if it does not allow `CREATE DATABASE`, and choose the `C` collation there.
- **Not in place.** Changing the collation column by column (`ALTER TABLE … ALTER COLUMN … COLLATE "C"`) is not supported: tables that later migrations create would use the database's collation again.
- **Media is not touched.** Files stay where they are.
- **Do not rename a database that Separe is connected to.** Change the URL instead, as above.

## S3-compatible media storage

One connection URL configures the bucket. Set it in `.env`:

```bash
SEPARE_S3_URL=s3://ACCESS_KEY:SECRET@fsn1.your-objectstorage.com/separe-media?prefix=cms/
```

### Examples by provider

- **AWS S3.** Leave out the host. The region picks the endpoint.

  ```bash
  SEPARE_S3_URL=s3://KEY:SECRET@/bucket?region=eu-central-1
  ```

- **Cloudflare R2:**

  ```bash
  SEPARE_S3_URL=s3://KEY:SECRET@<account>.r2.cloudflarestorage.com/bucket?region=auto
  ```

- **Hetzner Object Storage.** The location is for example `fsn1`, `nbg1` or `hel1`.

  ```bash
  SEPARE_S3_URL=s3://KEY:SECRET@<location>.your-objectstorage.com/bucket
  ```

- **MinIO and other self-hosted servers.** `createBucket=1` creates the bucket on start.

  ```bash
  SEPARE_S3_URL=s3+http://KEY:SECRET@minio:9000/bucket?createBucket=1
  ```

  Path style is used automatically for IP addresses, `localhost`, host names without a dot (`minio`) and bucket names with a dot. Add `pathStyle=1` for other host names.

### The URL format

```text
s3://ACCESS_KEY:SECRET@endpoint-host[:port]/bucket
  ?region=…&prefix=…&pathStyle=1&createBucket=1&cacheMb=…&sessionToken=…
```

- **Credentials** go before the `@`, URL-encoded. A `/` in a secret becomes `%2F`, and `+` becomes `%2B`. Without them, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` are used.
- **Scheme:** `s3://` talks HTTPS to the endpoint. `s3+http://` talks plain HTTP, for a local MinIO on a private network.
- **Host:** the endpoint of the provider. Leave it empty for AWS (`s3://KEY:SECRET@/bucket?region=eu-central-1`). An `s3.<region>.amazonaws.com` host also means AWS, and sets the region.
- **Path:** the bucket, optionally followed by a key prefix. `/separe-media/cms/` is the same as `?prefix=cms/`.
- **Parameters:**
  - `region`: the signing region. Default `us-east-1`.
  - `prefix`: a key prefix.
  - `pathStyle`: `1` for path-style URLs, `0` for virtual-hosted.
  - `createBucket=1`: create the bucket on start.
  - `cacheMb`: the local read-through cache of originals. Default `1024`.
  - `sessionToken`: temporary credentials.

A URL that cannot be parsed stops the server with `s3_url_invalid`. The message names the part that is wrong, and the hint shows the format.

### How Separe uses the bucket

- **The bucket stays private.** Separe serves media itself (`/images/…`, `/files/…`), with transforms, `Range` requests and the access rules for private files.
- **Same keys as on disk.** Objects use the same keys as the local layout (`<projectId>/images/<sha1>-<w>x<h>.<ext>`, `private/<projectId>/…`). So a bucket and a `blobs/` directory are interchangeable.
- **The bucket is storage, not the CDN.** As with Sanity, where files live in storage and are delivered by `cdn.sanity.io`, put a pull CDN on a media host in front of Separe (`SEPARE_MEDIA_URL`). See [Media CDN](performance-and-caching.md#media-cdn).
- **No AWS SDK.** Requests are signed with AWS Signature Version 4 using `node:crypto`, and sent with `fetch`.
- **The credentials never appear** in logs, errors, `GET /v1/instance/storage` or project settings.

## Hardening Postgres and S3

Separe needs far less than a superuser or a bucket admin. Give it exactly what it uses, and keep the connection and the credentials private.

### Postgres role

1. Create a dedicated role that owns only Separe's schema. It is not a superuser, cannot create roles or databases, and nothing else in the database is granted to it.

   ```sql
   CREATE ROLE separe LOGIN PASSWORD '…' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
   CREATE SCHEMA separe AUTHORIZATION separe;
   -- Postgres 14 and older grant CREATE on public to everyone
   REVOKE ALL ON SCHEMA public FROM PUBLIC;
   REVOKE ALL ON DATABASE separe FROM PUBLIC;
   GRANT CONNECT ON DATABASE separe TO separe;
   -- Also set by Separe itself, see Timeouts below
   ALTER ROLE separe SET statement_timeout = '30s';
   ```

2. Point Separe at the schema, with TLS:

   ```bash
   SEPARE_DATABASE_URL=postgres://separe:…@db.internal:5432/separe?sslmode=verify-full
   SEPARE_DATABASE_SCHEMA=separe
   ```

3. Check it:

   ```bash
   npx separe-server doctor --only database,postgres
   ```

   The Postgres check reports a role that cannot create tables in its schema, a superuser role on a remote server, a connection to a remote host without TLS, a connection pooler and a Postgres older than 14.

This is the setup the tests run: the demo, the server, a server backup and its restore work with a role that owns only its schema and has no `CREATE` on the database.

Separe creates the schema only when it is missing, so the role needs no right to create schemas.

On a server with other databases, repeat `REVOKE ALL ON DATABASE … FROM PUBLIC` for them. By default every role may connect to every database.

**Give Separe a database of its own.** `NOTIFY` channels belong to the database, not to a schema, and Postgres has no permission on them: every role that can connect to the database can `LISTEN` to Separe's channels and send to them.

- On `separe_presence` that is the project and dataset ids where presence changed, and when (no document ids, names, fields or text).
- A role that sends to it only makes Separe re-read presence from its own table: at most 16 datasets a second, and only what the table holds is ever shown.
- On `separe_changes` a role learns when Separe's settings or tokens changed, and can make Separe refresh its cache.

So keep untrusted roles out of Separe's database: a database only Separe's role may connect to (`REVOKE ALL ON DATABASE … FROM PUBLIC`, as above), not a schema in a database other applications share.

The details:

- **Schema and `search_path`.** Separe pins the connection's `search_path` to `SEPARE_DATABASE_SCHEMA` (or `public` when it is unset) right after connecting.
  - Unqualified table names therefore never resolve to a schema someone else created. An example is a schema named like the role, which Postgres searches first by default (`"$user", public`).
  - Use a schema of its own when the database is shared. Do not grant `CREATE` on that schema or on the database to other roles.
  - A `search_path` in the URL's `options` parameter is overridden.
- **The role.** Separe needs no superuser, no `CREATEDB`, no `CREATEROLE` and no extension. It needs to own its schema (create, alter and drop its tables, indexes and triggers, and one collation in the schema) and `CONNECT` on the database.
  - The bundled Compose Postgres creates one role, which is a superuser of a database only Separe reaches. On a shared or remote server, use the role above.
- **TLS.** Put `sslmode` in the URL, and give Separe the CA certificate when a private CA signed the server's ([TLS](#tls)).
- **Timeouts.** Separe's database calls are synchronous ([How it works](#how-it-works)). While Postgres works on a statement, the server waits. So by default Postgres:
  - cancels statements after 30 seconds;
  - gives up on a lock after 15 seconds;
  - ends a session that sits idle inside a transaction after 60 seconds.

  Change them with parameters on `SEPARE_DATABASE_URL`, in milliseconds, where `0` turns one off:

  ```text
  postgres://…/separe
    ?statement_timeout=20000&lock_timeout=10000&idle_in_transaction_session_timeout=30000
  ```

  Separe removes these parameters before it connects. Migrations run without the statement timeout. Lower them rather than raising them.
- **Lost connections.** When the connection drops (a restart, a failover, a proxy that closes idle connections), Separe reconnects on the next statement.
  - A transaction that was open when it dropped is not continued on the new connection. Its remaining statements fail with `503 database_connection_lost`, nothing of it is written, and the client can retry.
  - Separe keeps one connection, so a pooler adds nothing. Behind PgBouncer in transaction mode, changes made by other processes are not seen ([Which backend for which site](#which-backend-for-which-site)).
- **Advisory locks.** Separe uses two transaction-scoped advisory locks: one for migrations, and one as the write lock of every write transaction.
  - Both use the two-key form `pg_advisory_xact_lock(class, hashtext(schema))`. The class is `7413001` for migrations and `7413002` for writes.
  - So they are per schema. Two Separe instances in different schemas of one database (`SEPARE_DATABASE_SCHEMA`) do not wait for each other's writes or migrations.
  - Two instances on the same schema still share the locks. That is what keeps scheduler leases and migrations safe.
  - Another application that uses the one-key form (`pg_advisory_lock(7413002)`) does not block Separe.
- **Secrets.** The password never appears in logs, errors, `GET /v1/instance/storage` or MCP output. `password`, `sslpassword` and similar URL parameters are redacted too. Postgres error messages, which can contain SQL, table and constraint names, stay in the server log. Clients and agents get `internal_error` with an `errorId`.
- **Network.** Only the Separe server needs to reach the database port. Keep it on a private network, or behind the provider's IP allow-list.

### TLS

Put `sslmode` in `SEPARE_DATABASE_URL`:

- With the `pg` driver, `sslmode=require`, `prefer` and `verify-ca` all verify the certificate like `verify-full`. Use `verify-full` to say so explicitly: the next major version of the driver gives `require` the weaker meaning it has in `libpq`.
- Checked against a server with a self-signed certificate: every mode except `disable` and `no-verify` refuses the connection until Separe has the CA, and `verify-full` also refuses a host name the certificate does not list.
- `sslmode=no-verify` encrypts without checking the server, which only protects against passive listeners. Do not use it across networks you do not control.
- Without `sslmode`, the connection is not encrypted. That is acceptable only on a private network or a Unix socket.

Many managed providers sign their database certificates with a CA of their own, such as DigitalOcean, AWS RDS and Azure. Give Separe that CA in one of two ways.

**As a file**, on a server with a disk. Add `sslrootcert` to the URL:

```text
postgres://separe:…@db.example.com:5432/separe
  ?sslmode=verify-full&sslrootcert=/etc/separe/db-ca.pem
```

**As text**, on a platform without a disk, such as DigitalOcean App Platform. Paste the PEM certificate into `SEPARE_DATABASE_CA`:

```bash
SEPARE_DATABASE_CA="-----BEGIN CERTIFICATE-----
MIIEQTCCAqmgAwIBAgIU…
-----END CERTIFICATE-----"
```

- The variable turns on verified TLS by itself: the certificate chain and the host name. With `sslmode=verify-ca` in the URL, only the chain.
- With `sslmode=disable` or `no-verify` in the URL, the variable changes nothing.
- It replaces a `sslrootcert` in the URL.
- A dashboard that keeps the value on one line works too, with `\n` for each line break.
- A value without a certificate stops the server with `database_ca_invalid`. `separe-server doctor` reports it in the `postgres` check.

### S3 credentials and bucket

1. **Use one private bucket (or prefix) per instance.** Block public access on the bucket. Separe serves every file itself. Private files (form uploads) are only reachable through short-lived signed Separe URLs, and a public bucket would publish them.
2. **Create a least-privilege key.** The key needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:ListBucket` on that bucket (and prefix) only. It needs `s3:CreateBucket` only with `?createBucket=1`, which is meant for local MinIO-style setups. On AWS:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:ListBucket"],
         "Resource": "arn:aws:s3:::separe-media"
       },
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
         "Resource": "arn:aws:s3:::separe-media/*"
       }
     ]
   }
   ```

   R2 and Hetzner offer bucket-scoped keys with object read and write. Use those instead of account-wide keys.
3. **Use TLS.** Use an `https://` endpoint. `http://` is for a server on the same host or private network only, such as MinIO in Compose.
4. **Turn on versioning.** Bucket versioning (or object lock) means a leaked key or a mistake cannot destroy media for good.

The details:

- **Endpoint.** The host in `SEPARE_S3_URL` is operator configuration. Separe sends signed requests there, so only point it at storage you trust. Nothing a project admin or an API caller sends can change it.
- **Credentials** never appear in logs, errors, `GET /v1/instance/storage`, MCP output or project settings. Prefer the environment of the service, or a secrets manager, over a file in the repository.
- **`separe-server instance move`** is a CLI command for operators. Its `--to` targets are the operator's own database and bucket, and it prints the database URL with the password redacted.

## Moving an existing instance

The `instance move` command of the server CLI copies a SQLite instance into Postgres, and its media into a bucket.

1. Stop the server, and take a backup.
2. Copy the database. Every table is copied in foreign-key order, in one transaction. The row counts are verified before the commit.

   ```bash
   # The plan
   npx separe-server instance move --dry-run \
     --from sqlite:/var/lib/separe/separe.db --to "$SEPARE_DATABASE_URL"

   # Copy
   npx separe-server instance move \
     --from sqlite:/var/lib/separe/separe.db --to "$SEPARE_DATABASE_URL"
   ```

3. Copy the media. The S3 settings come from `SEPARE_S3_URL`. The step uploads objects that are missing or differ in size, then lists the bucket to verify every file.

   ```bash
   npx separe-server instance move --from local:/var/lib/separe/blobs --to s3 --dry-run
   npx separe-server instance move --from local:/var/lib/separe/blobs --to s3
   ```

4. Set `SEPARE_DATABASE_URL` and `SEPARE_S3_URL` for the server, and start it.

What to know:

- The target database must be empty, or the move fails with `target_not_empty`. Migrate into a new database or a new `--schema`.
- Without `--from`, the database is `separe.db` in `SEPARE_DATA_DIR`, and the media its `blobs/` directory.
- A dry run opens the SQLite file read-only, and reports pending SQLite migrations. A real run applies them first, as starting the current version would.
- The media step can be repeated. It uploads only what is missing.
- The media step copies every stored file, not only the library: form uploads, files of private documents and comment attachments (`private/<projectId>/…`) move with it. A test proves it for every [file source](../guides/images-and-media/other-files-and-privacy.md#attachments).
- `--json` prints the report for scripts.

Going back is an export and import: [Backups and migration](backups-and-migration.md).

## What stays on the local disk

`SEPARE_DATA_DIR` is needed with Postgres and S3 too. It then holds no `separe.db` or `blobs/`, but it keeps `analytics.db` (unless the [analytics are in Postgres](analytics.md#keep-the-analytics-in-postgres)), the activity archive, the caches and, without `SEPARE_SECRET_KEY`, the secret key. The full layout, with what to back up: [Data directory layout](../reference/configuration.md#data-directory-layout).

With `SEPARE_SECRET_KEY` set, a fresh data directory is enough to run an instance whose data lives in Postgres and S3.

## How it works

The stores are synchronous, because `node:sqlite` is. Postgres and S3 are asynchronous network services. So Separe does not change the store interfaces. It runs the network calls in a worker thread and waits for them.

- **Postgres:** a database object with the `node:sqlite` surface that the stores use (`prepare`, `get`, `all`, `run`, `exec`, transactions).
  - Each statement is translated from SQLite SQL once: placeholders, `INSERT OR IGNORE` and `OR REPLACE`, case-insensitive `LIKE`, and upserts.
  - It is sent over one connection in a worker thread.
  - Every store runs unchanged: content, revisions, users, tokens, agents, webhooks and their outbox, firewall, translation, redirects, dictionary and backups.
  - So do the transactions. A content write, its revisions, the webhook outbox and the route index commit or roll back together, as on SQLite.
- **S3:** uploads and media delivery use non-blocking requests.
  - Originals are read through a local cache, so `sharp`, `Range` requests, exports and snapshots keep working with local files.
  - Rare synchronous paths, such as deleting an asset or restoring a snapshot from the CLI, wait for the request in a worker thread.

The trade-off: while a statement or a synchronous S3 request runs, the server waits, as it does for a SQLite query. Keep the database close to the server, on the same host or in the same data centre. Reads of published content come from the in-memory mirror, and do not touch the database.

## Differences between the engines

The API answers the same on both. The whole test suite and the Studio's end-to-end specs run on SQLite and on Postgres. Four things differ, and each is deliberate:

- **Case-insensitive search of non-ASCII letters.** Searches (the Trash, Activity, users) ignore case. Postgres does that for every letter; SQLite only for A to Z, so there `čaj` does not find `Čaj`.
- **Sort order of names.** Lists that the database sorts by a name follow the database's collation on Postgres, and byte order on SQLite. With the recommended [`C` collation](#collation) both are byte order.
- **The character U+0000.** Postgres cannot store it in text.
  - Names, ids, emails and labels refuse it on both engines: a request to the management API (`/v1/…`) that holds it answers `400 invalid_text`.
  - Any other value Separe stores loses the character on the way into Postgres.
  - A value Separe looks up or compares with (an id, an email, a search) matches nothing on Postgres. `a\u0000b` never finds `ab`.
  - Documents are not affected: they are stored as JSON, where the character is written as an escape.
- **Analytics** have a database of their own, whatever the content uses: `analytics.db` (SQLite), or Postgres ([Keep the analytics in Postgres](analytics.md#keep-the-analytics-in-postgres)). There they use an ordinary connection pool, so a request never waits for them.

## Performance and sizing

A request costs few database statements, so the network distance to Postgres matters much less.

**Reads run no SQL.** Content queries are answered from the in-memory mirror. The project, its datasets and schema version, API tokens, sessions, memberships, CORS rules and webhooks are cached in the process until one of their tables changes.

- On SQLite, the server notices changes by any connection, with temporary triggers and `PRAGMA data_version`.
- On Postgres, it counts its own writes. A trigger sends `NOTIFY`, which the server listens for. So changes made by another process (the CLI, a second server during a deploy) are seen at once.
- Revoking a token or signing out takes effect on the next request.

**Content written by another process is seen at once too.** Examples: `backup restore`, `dataset import` or `separe-server api` in local mode, a second server during a deploy.

- Every content commit adds a row to the transaction log.
- On SQLite, the server reads `PRAGMA data_version` once per event-loop turn. It changes only when another connection commits. Then the new rows of the log name the datasets that changed.
- On Postgres, a trigger on the log sends `NOTIFY separe_documents`. The server ignores the notifications of its own connection.
- The server drops the mirror of each changed dataset and reloads it on the next read. Query caches, ETags, views and live queries move on with it.
- A write that started from a version another process replaced meanwhile is refused with `409 revision_mismatch` (`details.reason: "changed_elsewhere"`). Nothing is written. Read the document again and retry.
- The cost on the normal path: one `PRAGMA data_version` per event-loop turn on SQLite, one shared-memory read on Postgres. Reads still run no SQL.

**A write waits for one round trip** on Postgres. `BEGIN` with the write lock, every document, revision and the transaction row of the commit, and `COMMIT` go to the database together. This is "pipelining". `?pipeline=0` on `SEPARE_DATABASE_URL` turns it off.

- A statement inside the transaction that needs an answer takes the waiting statements along, and adds a round trip. Examples: the last revision of each document a person edits (so that edits within a minute share one revision), and the first webhook or automation lookup after they changed.
- Projects without URL routing make no route index query. The answer "no routes" is remembered per dataset.
- A failing statement still fails the whole transaction. Nothing of it is written, and the request gets the error.
- A release of 200 documents publishes in the same handful of round trips.
- A very large commit, such as a restore of a whole dataset, goes in parts of about 8 MB, inside the same transaction. Other connections see none of it before `COMMIT`, and a failure rolls all of it back.
- Adding 200 versions to a release is one call (`PUT …/releases/:dataset/:id/documents`).

**Log-like writes do not wait.** The audit log, agent activity, last-used stamps and the dataset content version are sent to Postgres without the request waiting for them. This is "write-behind".

- They run in order on the same connection, so anything that reads afterwards sees them.
- Inside a transaction, they go with the transaction, and commit or roll back with it.
- They are flushed before the process exits.
- A failure is logged, not returned to the request that caused it.

### Connection, statements and indexes

- **One connection.** Separe sends its statements over one connection, in order, as it does with SQLite. There is no pool to size, and a pooler in front adds nothing. Plan one connection per Separe process (a CLI command next to the server opens its own for its run), plus one per running server backup.
- **Prepared statements.** Each statement is prepared once per connection and reused. Write batches go as one simple-protocol query, with the values escaped by the driver.
- **Timeouts.** A statement is cancelled after 30 seconds, a lock wait after 15 seconds ([Hardening](#hardening-postgres-and-s3)).
- **Lists do not ask once per row.** The people behind a list (the actor of each activity event, who deleted each Trash item, the profiles of a project's members) come from the process cache or from one statement.
- **Indexes are measured.** `bench/seed-large.ts` fills an instance with 228,000 documents, 1,000,000 revisions and 1,000,000 activity events, and `bench/explain.ts` prints the plan and the time of every statement the common requests run. [Benchmarks: large instances](../reference/benchmarks.md#large-instances-and-query-plans) has the numbers.
- **The activity log is the table to watch.** Counting or grouping the events of a project reads all of them: about 50 ms per million on Postgres. [Retention](../guides/activity.md) keeps 90 days by default, which bounds it.

### Which backend for which site

- **Up to tens of thousands of documents on one server: SQLite.** It is the fastest for writes, has nothing to operate, and backups are a file ([Backups and migration](backups-and-migration.md)).
- **Postgres** when you want a managed database (point-in-time recovery, provider backups, replicas for reporting), or when the data must outlive the server.
  - Keep it close. Reads do not care, but every write waits for its round trip while the server does nothing else. That is one round trip per commit, plus the write-behind flush.
  - **Latency budget:** at 3 ms, a publish takes about 3 to 6 ms longer than on the same host. Above 10 ms, bulk writes by agents and imports feel slow. Use the database's region and zone.
- **Memory is the same on both backends.** So is the in-memory mirror. Plan 150 MB plus about 12 MB per 1,000 documents ([Capacity guidance](performance-and-caching.md#capacity-guidance)).
  - Measured up to 200,000 documents: about 0.9 GB of heap, and 2.5 to 2.8 GB of RSS at peak, on either backend ([Up to 200,000 documents](performance-and-caching.md#up-to-200000-documents)).
  - Queries always run on the mirror, not in the database, so Postgres does not raise this limit.
- **Startup:** the server reads each dataset into the mirror on its first query.
  - Postgres reads in pages of 2,000 rows inside one read-only snapshot, so the load needs little extra memory: its peak RSS at 200,000 documents is 1.6 GB.
  - At 200,000 documents, the load takes 3 to 6 seconds.

The numbers below were measured with the benchmark harness at 10,000 and 50,000 documents on one machine: an Apple M4 Pro, with Postgres 17 on the same host. [Performance: SQLite and Postgres](../reference/benchmarks.md#sqlite-and-postgres) has the tables. Divide by 3 to 6 for a small cloud VM.

| | SQLite | Postgres, ≤ 0.5 ms away | Managed Postgres, 1–3 ms away |
|---|---|---|---|
| Cached reads | 17,000–20,000/s | the same | the same |
| A write, one writer | 1–5 ms; 180–950/s | 3–12 ms; 80–450/s | about 6.6 ms at 2.8 ms |
| Reads while writes run | bounded by writes | about 1,100/s | 500–650/s at 0.9–1.45 ms; 365/s at 2.8 ms |
| 200-document release publish | ≈ 65 ms | ≈ 150 ms | + 14 round trips |
| Add 200 versions to a release | ≈ 8 ms | ≈ 21 ms | + 4 round trips (63 ms at 2.8 ms) |

- **Postgres, ≤ 0.5 ms away** means on the same host or in the same data centre.
- **Cached reads** are delivery, Studio lists and MCP `query`. They run no SQL, so they are the same on every backend.
- **A write** is creating a draft, or an edit and a publish. On managed Postgres, an edit and a publish take one round trip, plus the write-behind flush of the request before: about 6.6 ms at 2.8 ms.
- **Reads while writes run** is a mix of 90 % reads and 10 % publishes.
- **Adding 200 versions to a release** is one call (`PUT …/releases/:dataset/:id/documents`).

### Postgres notes

- **Watch it.** `GET /v1/instance/metrics` reports `database.postgres.roundTrips` and `waitMs`. In Prometheus they are `separe_database_round_trips_total` and `separe_database_wait_seconds_total`. `GET /v1/instance/storage` and the MCP tool `get_instance_status { part: "storage" }` show the same.
- **Connection poolers.** Separe keeps one connection and uses `LISTEN`. Behind PgBouncer in transaction mode, notifications from other processes do not arrive. Point Separe at the database directly, or use session mode.
- **Timeouts.** Use the `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` parameters of `SEPARE_DATABASE_URL` ([Postgres role](#postgres-role)). The connection uses TCP keepalive.
- **Statistics and vacuum.** Separe runs `ANALYZE` on its tables after applying migrations. Autovacuum defaults are fine. Document updates are HOT updates (no index on a column that every write changes), and `documents` has `fillfactor = 90`.
- **SQLite settings:** WAL, `synchronous = NORMAL`, `busy_timeout = 5000`. Larger page caches, memory-mapped I/O and `temp_store = MEMORY` made no measurable difference. The mirror holds the content, and the database file stays in the operating system's page cache.

## Backups

- **Postgres:** use your provider's backups, or `pg_dump`:

  ```bash
  pg_dump -Fc "$SEPARE_DATABASE_URL" > separe-$(date +%F).dump
  ```

- **S3:** turn on bucket versioning or replication at your provider. Blobs are content-addressed and never change, so versioning costs little.
- **Snapshots** ([Backups and migration](backups-and-migration.md)) work on every backend, and can go to another bucket.
- **[Server backups](server-backups.md)** work on every backend too. Postgres is copied as a logical copy in one transaction, without `pg_dump`. S3 media go in as a list of the objects, or as a full copy of the files. A bucket on the same server gets a full copy by default ([Media in S3](server-backups.md#media-in-s3)).
  - The copy is consistent: it reads every table in one `REPEATABLE READ` transaction, so it is the database at one point in time while the server keeps writing.
  - A restore replaces every table in one transaction: all of the archive, or nothing.
  - The round trip is part of the test suite on Postgres (`npm run test:pg`), and works with a least-privilege role.

## Checking the storage of an instance

Instance admins and their agents can see which backends an instance uses, without credentials:

- **`GET /v1/instance/storage`:** the database kind and location (password redacted), reachability, round-trip latency and applied migrations. For media: the kind, bucket, prefix, endpoint and cache size. See the [HTTP API](../reference/http-api/operations.md#caching-and-metrics).
- **MCP `get_instance_status { part: "storage" }`:** read-only, for instance admins' personal agent tokens. See [MCP tools: instance storage](../reference/mcp-tools/instance.md#instance).
- **The startup log** prints the backends when they are not the defaults.
- **Server admin › Database & storage** goes further: the size of every table and area, the database files and settings ([Database statistics](database.md)).

How much space a project's media take (by kind, growth per month, the largest and unused files) is shown in three places ([Media library: Storage overview](../guides/images-and-media/library.md#storage-overview)):

- the Studio's **Media › Storage** view;
- `GET /p/:projectId/v1/assets/:dataset/stats`;
- the MCP tool `get_media_stats`.

### Storage by source and orphaned files

The files outside the media library are counted and checked too ([Attachments](../guides/images-and-media/other-files-and-privacy.md#attachments)):

- **Deleted projects** still take their space until they are deleted for good. Stored files names their number and size apart, and [Deleted projects](../guides/projects.md#deleted-projects) lists each with its files and snapshots. No quota counts them. Snapshots that stay after that are in [Snapshots of deleted projects](../guides/organization-backups.md#snapshots-of-deleted-projects).
- **Server admin › Database & storage › Stored files** shows where files are kept and the stored bytes of every project by source: the media library, comment attachments, discussion attachments, form uploads and files of private documents. The same numbers come from `GET /v1/instance/storage/usage`.
- **The organization's storage quota** counts every built-in source. Plugin sources keep their own bytes and do not count. The organization's **Usage** shows the breakdown, and so does `GET /v1/organizations/:oid` (`usage.storageBySource`).
- **Orphaned files** are private files nothing references any more, such as a form upload whose submission was refused. A background job scans every project once a day (`file-hygiene`, first ten minutes after the start), and expires comment and discussion uploads that were never sent (after a day). **Scan now** queues a scan that the job picks up within seconds. Project admins see the report in Media › Attachments and clean it up there.

The scan never deletes on its own, and a cleanup keeps a file when anything uses it, the Trash names it, or it was written in the last 24 hours. It waits while a server backup runs, a dataset is frozen or files are moving between public and private storage. Library files and files outside `private/<projectId>/` are never touched.

## Docker Compose with Postgres and S3

`docker-compose.yml` has a `storage` profile with two services:

- Postgres 17 (`postgres:17.11`);
- an S3-compatible server, [RustFS](https://github.com/rustfs/rustfs) `1.0.5`. Any S3-compatible server works in its place (MinIO, Garage, SeaweedFS).

1. Generate two passwords and add the settings to `.env`:

   ```bash
   PG_PASSWORD=$(openssl rand -hex 24)
   S3_PASSWORD=$(openssl rand -hex 24)
   cat >> .env <<EOF
   SEPARE_POSTGRES_PASSWORD=$PG_PASSWORD
   SEPARE_S3_ROOT_PASSWORD=$S3_PASSWORD
   SEPARE_DATABASE_URL=postgres://separe:$PG_PASSWORD@postgres:5432/separe
   SEPARE_S3_URL=s3+http://separe:$S3_PASSWORD@s3:9000/separe?createBucket=1
   EOF
   ```

   The profile has no default passwords. Without `SEPARE_POSTGRES_PASSWORD`, Postgres stops with "superuser password is not specified". Without `SEPARE_S3_ROOT_PASSWORD`, the S3 server stops with "RUSTFS_SECRET_KEY must not be empty". Plain `docker compose up`, without the profile, does not need them.

2. Start everything. Add `--profile tls` for Caddy.

   ```bash
   docker compose --profile storage up -d --build
   ```

3. Check the log. It shows "Created bucket separe" and "Storage: Postgres … · media s3://separe/ at s3:9000".

   ```bash
   docker compose logs separe
   ```

4. Back up Postgres, and the `s3-data` volume (or the bucket) like any other:

   ```bash
   docker compose exec -T postgres pg_dump -U separe separe > separe-$(date +%F).sql
   ```

Postgres without the S3 server: the `postgres` profile starts the same Postgres service alone, and media stay in the data volume. Set only `SEPARE_POSTGRES_PASSWORD` and `SEPARE_DATABASE_URL`, then:

```bash
docker compose --profile postgres up -d --build
```

The [install script](install-script.md) sets up either profile on a new install:

```bash
# Postgres and the S3-compatible server
sudo bash install.sh --domain cms.example.com --with storage

# Postgres alone
sudo bash install.sh --domain cms.example.com --with postgres
```

What to know:

- A new Postgres volume is created with the `C` collation ([Collation](#collation)).
- Neither port is published on the host. Separe reaches them by service name.
- Both run without Linux capabilities and with `no-new-privileges`. Postgres keeps the five capabilities its entrypoint needs. See [Deployment: hardening in Compose](deployment.md#hardening-in-compose).
- This command deletes both volumes:

  ```bash
  docker compose down -v
  ```

## Schema changes

<a id="testing"></a>

The schema is a baseline per engine and append-only migrations after it. The server applies the ones a database lacks when it starts ([Database migrations](deployment.md#database-migrations)). How to write a migration and how to run the tests on Postgres and S3 is for contributors: [CONTRIBUTING: database migrations](https://github.com/separecms/separe/blob/main/CONTRIBUTING.md#database-migrations) and [Tests and database engines](https://github.com/separecms/separe/blob/main/CONTRIBUTING.md#tests-and-database-engines).
