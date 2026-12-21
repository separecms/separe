---
updated: 2026-12-21
---

# Backup targets

A backup target is where snapshots are stored. This page lists the target kinds and their settings. Project snapshots and [server backups](../self-hosting/server-backups.md) use the same kinds, with the same fields and rules.

To set up backups, restore or move a project, read the guide [Backups and migration](../self-hosting/backups-and-migration.md) instead.

Every target stores the same layout: `snapshots/<id>/…` and content-addressed `blobs/…`. So snapshots can be copied between targets and restored on any server that can reach the target.

- [Common settings](#common-settings)
- [Local directory](#local-directory)
- [S3-compatible storage](#s3-compatible-storage) (AWS S3, Cloudflare R2, Backblaze B2, MinIO, DigitalOcean Spaces, Wasabi, Hetzner Object Storage, Google Cloud Storage)
- [SFTP](#sftp) (Hetzner Storage Box, Synology or QNAP NAS, any SSH server), with [host key verification](#host-key-verification)
- [FTP / FTPS](#ftp--ftps)
- [How the network targets run](#how-the-network-targets-run): rclone, credentials, named errors
- [rclone (advanced)](#rclone-advanced) (Azure Blob, Google Drive, Dropbox, OneDrive and 70+ more)
- [rclone recipes](#rclone-recipes): [WebDAV](#webdav-nextcloud-owncloud-synology) (Nextcloud, ownCloud, Synology), [SMB](#smb-windows-share-nas) (Windows shares, NAS), Azure Blob, plain HTTP
- [Another Separe instance](#another-separe-instance)
- [Comparison](#comparison)
- [See also](#see-also)

## Common settings

Create a target in one of three ways:

- **The Studio**: **Settings › Data › Backups › Add target** (project snapshots), **Organization settings › Backups › Policy › Add target** ([all projects of an organization](../guides/organization-backups.md)) or **Server admin › Backups › Settings › Add target** (server backups). All open the same dialog.
- **The API**: `POST /v1/projects/:pid/backup/targets`, or `POST /v1/organizations/:oid/backups/targets` for an organization.
- **The CLI**:
  1. Add the target. Pass the config inline, or from a file with `--config @target.json`:

     ```bash
     npx separe-server backup targets add --name <name> --kind <kind> \
       --config '<json>' [--encrypt]
     ```

  2. Test it:

     ```bash
     npx separe-server backup targets test <name>
     ```

A target has a name, a kind, an `encrypt` flag and a kind-specific `config`:

```json
{
  "name": "offsite", "kind": "s3", "encrypt": false,
  "config": { "...": "kind-specific fields below" }
}
```

The kinds are `local`, `s3`, `sftp`, `ftp`, `rclone` and `separe`.

> [!IMPORTANT]
> On a shared instance a project admin is a tenant. Settings that reach the server itself are for **instance admins** and the CLI:
> - `local` directories. Project admins may use them only under `SEPARE_BACKUP_ROOTS/<projectId>/…`.
> - `rclone` targets. They use the server's rclone remotes and the SSH keys those reference.
> - the SFTP `keyFile` field (a key file on the server).
> - `env:` credential references.
>
> A project admin who sets one gets `403 instance_admin_required`, or `403 path_not_allowed` for a directory outside their root. `GET /backup/kinds` marks the operator-only kinds with `operatorOnly: true`.
>
> Project targets that connect to a host (S3, SFTP, FTP, Separe) must resolve to public addresses:
> - HTTP-based ones do not follow redirects.
> - A private host answers `400 private_address` when it is saved (IP addresses and `localhost`) or when it is used (names that resolve to one).
> - Set `SEPARE_ALLOW_PRIVATE_NETWORK=1` to allow private addresses, for example MinIO or a NAS on the internal network.
> - [Server backups](../self-hosting/server-backups.md) are configured by instance admins and may always reach the local network.
>
> See [Security: backups](../self-hosting/security.md#backups-and-data-ops).

### Secrets and encryption

- **Secret fields** (marked "secret" below): encrypted at rest with AES-256-GCM using `SEPARE_SECRET_KEY`. Without that key, Separe refuses to store them (`400 secret_key_missing`). Use an environment reference such as `"env:AWS_SECRET_ACCESS_KEY"` instead. Secrets are never returned by the API. When editing, leave a secret empty to keep it.
- **`encrypt`**: encrypt every object before upload (AES-256-GCM). It uses `SEPARE_SECRET_KEY`, or `passphrase` if set. Not available for `separe` targets.
- **`passphrase`** (secret): optional key for `encrypt`, at least 16 characters (`400 weak_passphrase`). Losing it, or `SEPARE_SECRET_KEY`, makes the snapshots unreadable.

How the key is made:

- **With a passphrase**, objects start with `TSENC2`. The key comes from scrypt (N = 2^15, r = 8, p = 1) with a random salt, as for [server backups](../self-hosting/server-backups.md). Guessing a passphrase costs work for every guess. The salt and the parameters are in each object's header, so any server with the passphrase can restore.
- **With `SEPARE_SECRET_KEY`**, objects start with `TSENC1`. The key comes from HKDF-SHA256. The secret key is long and random, so there is nothing to guess and no work factor is needed.
- **Objects that start with `TSENC1` and were written with a passphrase** restore as before. New objects of such a target use `TSENC2`.
- **A wrong key or passphrase** fails with `snapshot_decrypt_failed`.

### Testing a target

Every kind supports **Test** (`POST …/backup/targets/:id/test`). It writes, reads back, lists and deletes a probe object under `.separe-test/`, and reports how long that took.

The answer is `{ ok, message, ms }`. A failure also names its cause in `code` and the next step in `hint`, for example `target_auth_failed`. The codes are listed under [Named errors](#named-errors). An SFTP target without a confirmed host key answers `host_key_unconfirmed` with the fingerprint: see [Host key verification](#host-key-verification).

### The built-in target

The built-in target `local` always exists. It stores snapshots under `data/snapshots/<projectId>/`.

### One prefix per project

A target of an [organization](../guides/organization-backups.md) adds `projects/<projectId>` to its prefix for each project by itself. For a project's own target:

Use one target prefix (or bucket or folder) per project. Blob pruning considers every snapshot manifest under the prefix, so sharing a prefix is safe, but listings get slower.

## Local directory

```json
{ "name": "nas", "kind": "local", "config": { "path": "/mnt/backups/separe/my-site" } }
```

| Field | Required | Notes |
|---|---|---|
| `path` | yes | Absolute path on the server. Created if missing. |

Who may use which directory:

- Instance admins may use any directory outside the data directory. When `SEPARE_BACKUP_ROOTS` is set, it must be inside one of its entries.
- Project admins may use only `<root>/<projectId>/…` below a `SEPARE_BACKUP_ROOTS` entry.

Gotchas:

- The directory must be writable by the server user.
- A second disk or a NAS mount protects against disk failure. It does not protect against losing the machine. Combine it with an offsite target.

## S3-compatible storage

```json
{
  "name": "offsite", "kind": "s3",
  "config": {
    "endpoint": "https://s3.eu-central-1.amazonaws.com", "region": "eu-central-1",
    "bucket": "acme-backups", "prefix": "separe/my-site",
    "accessKeyId": "AKIA…", "secretAccessKey": "env:AWS_SECRET_ACCESS_KEY"
  }
}
```

| Field | Required | Notes |
|---|---|---|
| `bucket` | yes | |
| `accessKeyId` | yes | Plain text or `env:NAME`. |
| `secretAccessKey` | yes | Secret. |
| `sessionToken` | | Secret. Only for temporary STS credentials. |
| `endpoint` | | See below. |
| `region` | | Default `us-east-1`. Use `auto` for R2 and GCS. |
| `prefix` | | Folder inside the bucket. |
| `forcePathStyle` | | See below. |

- **`endpoint`** defaults to `https://s3.<region>.amazonaws.com`, or `https://s3.amazonaws.com` for us-east-1.
- **`forcePathStyle`** uses `https://host/bucket/key` instead of `https://bucket.host/key`. It is used automatically for IP addresses, `localhost` and bucket names with dots.

Requests are signed with AWS Signature Version 4, without an SDK. Objects over 64 MB use multipart upload (16 MB parts, three in parallel). A failed upload is aborted, so no orphaned parts are billed.

**Permissions** (AWS IAM policy for the prefix):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::acme-backups",
      "Condition": { "StringLike": { "s3:prefix": ["separe/my-site/*"] } }
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"
      ],
      "Resource": "arn:aws:s3:::acme-backups/separe/my-site/*"
    }
  ]
}
```

### Providers

- **AWS S3**
  - `endpoint`: leave it empty, or `https://s3.<region>.amazonaws.com`.
  - `region`: the bucket's region. It must match the bucket, otherwise S3 answers `AuthorizationHeaderMalformed`.
  - Consider Object Lock or versioning for ransomware protection.
- **Cloudflare R2**
  - `endpoint`: `https://<account id>.r2.cloudflarestorage.com`.
  - `region`: `auto`.
  - Create an R2 API token with "Object Read & Write" for the bucket. There are no egress fees, so restores are free.
- **Backblaze B2**
  - `endpoint`: `https://s3.<region>.backblazeb2.com`, for example `s3.eu-central-003…`.
  - `region`: the region part, for example `eu-central-003`.
  - Use an application key restricted to the bucket.
  - B2 keeps old versions of overwritten files by default. Set a lifecycle rule to "keep only the last version".
- **MinIO**
  - `endpoint`: for example `http://minio.internal:9000`.
  - `region`: `us-east-1`, or your configured region.
  - Set `forcePathStyle: true` unless MinIO runs with virtual-host domains.
- **DigitalOcean Spaces**
  - `endpoint`: `https://<region>.digitaloceanspaces.com`.
  - `region`: for example `fra1`.
  - Spaces keys are per team. Prefer a dedicated Space for backups.
- **Wasabi**
  - `endpoint`: `https://s3.<region>.wasabisys.com`.
  - `region`: for example `eu-central-1`.
  - Wasabi bills a 90-day minimum per object. Set retention so snapshots are not deleted before that.
- **Google Cloud Storage**
  - `endpoint`: `https://storage.googleapis.com`.
  - `region`: `auto`.
  - It uses the XML interoperability API. Create an **HMAC key** for a service account (Settings → Interoperability) and grant it Storage Object Admin on the bucket.

## SFTP

An SSH server: a Hetzner Storage Box, a Synology or QNAP NAS, a Linux server. Sign in with a password or a private key.

```json
{
  "name": "storagebox", "kind": "sftp",
  "config": {
    "host": "u12345.your-storagebox.de", "port": 23,
    "user": "u12345", "password": "…", "path": "backups/my-site"
  }
}
```

| Field | Required | Notes |
|---|---|---|
| `host` | yes | Host name or IP address. IPv6 in brackets. |
| `port` | | Default `22`. |
| `user` | yes | |
| `auth` | | `password` (default) or `key`. |
| `password` | for `password` | Secret. |
| `privateKey` | for `key` | Secret. The whole private key file. |
| `keyPassphrase` | | Secret. Only for an encrypted PEM key. |
| `keyFile` | | Instance admins only. A key file on the server instead of `privateKey`. |
| `hostKey` | | The pinned host key or its fingerprint. See below. |
| `path` | | Folder for the backups. Created when missing. |

- **`path`** is relative to the login directory. A leading `/` makes it absolute; a leading `~/` is the same as none.
- **`privateKey`**: paste an unencrypted key made for backups. Separe stores it encrypted with `SEPARE_SECRET_KEY`. Create one:

  ```bash
  ssh-keygen -t ed25519 -N "" -f separe-backup
  ```

  Put `separe-backup.pub` into `~/.ssh/authorized_keys` on the server. Keys encrypted in the OpenSSH format are refused with `400 ssh_key_unsupported`: rclone cannot read them. An encrypted RSA or ECDSA key in PEM format works with `keyPassphrase`.

**Hetzner Storage Box.**

- Host: `uXXXXX.your-storagebox.de`. User: `uXXXXX`, or `uXXXXX-subN` for a sub-account.
- Port: `23`. Turn on **SSH support** for the Storage Box (or the sub-account) in Hetzner's console first.
- A key: add it on port 23 with `ssh-copy-id`, or upload `authorized_keys` into `.ssh/` of the Storage Box.
- Path: a folder in the Storage Box, for example `backups/my-site`.

```json
{
  "name": "storagebox", "kind": "sftp",
  "config": {
    "host": "u12345.your-storagebox.de", "port": 23, "user": "u12345",
    "auth": "key", "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----\n…",
    "path": "backups/my-site"
  }
}
```

**Synology NAS.**

- Turn on SFTP: Control Panel › File Services › FTP › SFTP.
- Give the user write access to a shared folder, for example `backups`.
- Path: the shared folder and a folder in it, for example `backups/separe`.
- A NAS on the local network is a private address: use it from [server backups](../self-hosting/server-backups.md), or set `SEPARE_ALLOW_PRIVATE_NETWORK=1` for project targets.

rclone's SFTP backend speaks SFTP itself, so `openssh-client` is not needed and an `internal-sftp` chroot works.

### Host key verification

A pinned host key proves that each connection reaches the same server. Without one, someone in the network path could receive the backups.

1. Leave `hostKey` empty and run **Test**. Nothing is sent: the test answers `409 host_key_unconfirmed` with the key the server presents:

   ```json
   {
     "ok": false,
     "code": "host_key_unconfirmed",
     "message": "Confirm the host key of u12345.your-storagebox.de:23: ED25519 SHA256:…",
     "details": {
       "fingerprint": "SHA256:…", "keyType": "ssh-ed25519",
       "hostKey": "ssh-ed25519 AAAA…"
     }
   }
   ```

2. Compare the fingerprint with the one your provider publishes. For your own server:

   ```bash
   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   ```

3. If it matches, save `details.hostKey` as the target's `hostKey`. The Studio's **Trust this key** button does that. Then test again.

You can also set `hostKey` up front, to either of these:

- the public key line, as this command prints it:

  ```bash
  ssh-keyscan -p 23 u12345.your-storagebox.de
  ```

- its fingerprint, `SHA256:…`. Separe then finds the key with that fingerprint at each connection.

Every connection after that is verified by rclone against the pinned key. A different key fails with `502 host_key_mismatch`. If the server was reinstalled or its key rotated, clear `hostKey`, test, and confirm the new fingerprint. Otherwise treat it as an attack and do not continue.

## FTP / FTPS

An FTP server: a NAS, web hosting space, a Hetzner Storage Box. Encrypted with TLS (FTPS) by default.

To add one in the Studio:

1. Open **Settings › Data › Backups › Add target** (project snapshots), or **Server admin › Backups** (server backups).
2. Pick **FTP / FTPS**.
3. Enter the host, the user and the password. Leave **Encryption** at `explicit` unless your server needs another.
4. Click **Test**. It writes, reads and deletes a small file.

You never configure rclone for FTP: Separe runs it for you ([How the network targets run](#how-the-network-targets-run)). The same over the API or the CLI:

```json
{
  "name": "nas-ftp", "kind": "ftp",
  "config": {
    "host": "ftp.example.com", "user": "backup", "password": "…",
    "tls": "explicit", "path": "separe/my-site"
  }
}
```

| Field | Required | Notes |
|---|---|---|
| `host` | yes | |
| `tls` | | `explicit` (default), `implicit` or `none`. |
| `port` | | Default `21`, or `990` with `implicit`. |
| `user` | yes | |
| `password` | yes | Secret. |
| `selfSigned` | | Accept a self-signed certificate. |
| `path` | | Relative to the login directory. Created when missing. |

- **`tls: explicit`** is FTPS on port 21 (`AUTH TLS`). Most servers and NAS devices support it.
- **`tls: implicit`** is FTPS on port 990.
- **`tls: none`** is plain FTP. It sends the password and every backup unencrypted. Use it only inside a network you trust, and turn on `encrypt`. The Studio shows a warning.
- **`selfSigned`** accepts a certificate no public authority signed, as NAS devices often have. The connection stays encrypted, but the server is not verified. Without it such a server fails with `target_tls_error`.

## How the network targets run

SFTP and FTP run [rclone](https://rclone.org).

- The Docker image includes it (version 1.75.2).
- On other installs, install rclone and make sure it is on the server's `PATH`.
- `separe-server doctor` checks it (check `rclone`).
- Without it these targets fail with `503 rclone_missing`.

For each call Separe defines a temporary rclone remote in the environment of that one rclone process:

- No config file is written.
- Passwords go into the environment, never onto the command line, where every user of the host could read them. They are obscured as rclone requires; the stored copy stays encrypted with `SEPARE_SECRET_KEY`.
- The server's own `RCLONE_*` variables, rclone config file and ssh-agent are not used.
- The SFTP host key is written to a temporary `known_hosts` file, removed after the call.

### Named errors

A failed test or backup names its cause. The `hint` says what to check.

- `target_auth_failed`: wrong user name, password or key.
- `target_connection_refused`: nothing listens on that host and port.
- `target_timeout`: no answer; a firewall or a wrong port.
- `target_host_not_found`: the host name does not resolve.
- `target_permission_denied`: the user may not write to `path`.
- `target_tls_error`: certificate or TLS mode problem (FTPS, or an rclone remote over HTTPS).
- `target_share_not_found`: the share of an [SMB rclone remote](#smb-windows-share-nas) does not exist.
- `target_connection_failed`: no SSH server on that port.
- `host_key_unconfirmed`, `host_key_mismatch`: see [Host key verification](#host-key-verification).
- `rclone_missing`: rclone is not installed.
- `ssh_key_invalid`, `ssh_key_unsupported`: the pasted private key is not a key, or an encrypted OpenSSH key.

## rclone (advanced)

For any other storage rclone supports: WebDAV, SMB, Azure Blob, Google Drive, Dropbox, OneDrive, pCloud, Mega, SharePoint, Jottacloud and 70+ more. You configure the remote on the server.

```json
{
  "name": "gdrive", "kind": "rclone",
  "config": { "remote": "gdrive:Backups/separe", "configFile": "/etc/separe/rclone.conf" }
}
```

| Field | Required | Notes |
|---|---|---|
| `remote` | yes | `name:path` of a remote configured with `rclone config`. |
| `configFile` | | Default: rclone's own default, `~/.config/rclone/rclone.conf` of the server user. |

Only instance admins can add `rclone` targets.

Separe runs `rclone copyto`, `lsf -R` and `deletefile` with argument arrays. Credentials live in rclone's config file, not in Separe. Protect that file (`chmod 600`), or use `rclone config` encryption with `RCLONE_CONFIG_PASS` in the server environment.

Gotchas:

- OAuth-based remotes (Drive, Dropbox, OneDrive) need the token refreshed by rclone. This happens automatically as long as the config file is writable.
- Google Drive allows duplicate file names. Separe always writes the same key, so this is harmless, but avoid editing the folder by hand.
- On slow links, raise rclone's retries in the server environment. rclone reads its flags from `RCLONE_*` variables, for example `RCLONE_RETRIES=10` (`rclone` targets only; the typed kinds ignore the server's `RCLONE_*` variables).

## rclone recipes

For storage without its own kind:

1. Configure the remote once on the server. Run the recipe's `rclone config create` command as the user the server runs as. It writes the remote without prompts; `rclone config` does the same with prompts.
2. Check the remote:

   ```bash
   rclone lsd <name>:
   ```

3. Add an `rclone` target with `"remote": "<name>:<path>"`. If the remote is in another config file, point `configFile` at it.
4. Use **Test** in Separe.

A recipe serves server backups, and project snapshots that an instance admin sets up. A project admin without that help uses SFTP, FTP or S3.

> [!TIP]
> `rclone config create` puts the password on the command line, where the shell history keeps it. Run `rclone config` without arguments to type it at a prompt instead.

### WebDAV (Nextcloud, ownCloud, Synology)

1. Create the remote. `vendor` is `nextcloud`, `owncloud`, `sharepoint`, `fastmail` or `other`:

   ```bash
   rclone config create nextcloud webdav \
     url=https://cloud.example.com/remote.php/dav/files/alice/ \
     vendor=nextcloud user=alice pass=APP_PASSWORD --obscure
   ```

2. Add the target:

   ```json
   { "name": "nextcloud", "kind": "rclone", "config": { "remote": "nextcloud:Backups/separe" } }
   ```

- **Nextcloud**: the address is in Files › Settings (bottom left) › WebDAV. Use an app password: Settings › Security › Devices & sessions.
- **Synology**: install the WebDAV Server package. The address is `https://<nas>:5006/`, and the remote path starts with a shared folder. SFTP or SMB on the NAS work too.
- Large uploads may hit the web server's body limit. Raise `client_max_body_size` (nginx) or `LimitRequestBody` (Apache).

### SMB (Windows share, NAS)

A Windows or Samba share on a NAS (Synology, QNAP, TrueNAS) or a Windows server.

1. Create the remote. `domain` defaults to `WORKGROUP`, and `port` to `445`:

   ```bash
   rclone config create nas smb host=nas.example.lan \
     user=separe pass=PASSWORD domain=WORKGROUP --obscure
   ```

2. Add the target. The remote path starts with the share (`backups`), then the folder inside it:

   ```json
   { "name": "nas", "kind": "rclone", "config": { "remote": "nas:backups/separe/my-site" } }
   ```

SMB is meant for a local network. Never expose port 445 to the internet. A share that does not exist fails with `target_share_not_found`.

### Azure Blob Storage

```bash
# With a container SAS URL (permissions racwdl):
rclone config create azure azureblob \
  sas_url='https://acct.blob.core.windows.net/backups?sv=…&sp=racwdl&sig=…'
# Or with the account key:
rclone config create azure azureblob account=acct key=ACCOUNT_KEY
```

```json
{ "name": "azure", "kind": "rclone", "config": { "remote": "azure:backups/my-site" } }
```

- With a SAS URL, the remote path starts inside the container (`azure:my-site`).
- With an account key, it starts with the container (`azure:backups/my-site`).
- SAS tokens expire (`se=`). A stored access policy on the container lets you extend one without touching the server.
- Immutable storage policies make deletes fail, so retention reports errors.

### Plain HTTP

There is no generic "HTTP PUT" kind. Pick what the endpoint actually is.

**An upload endpoint that accepts `PUT`, `DELETE` and `PROPFIND`.** For example nginx with `dav_methods PUT DELETE MKCOL` and `dav_ext`, or Apache `mod_dav`. Use the [WebDAV recipe](#webdav-nextcloud-owncloud-synology) with `vendor=other`.

**An S3 gateway** (MinIO, Garage, SeaweedFS, a CDN's S3 API). Use the `s3` target kind.

**A one-off upload to a presigned URL** (S3, R2, GCS, Azure). No target is needed:

```bash
npx separe-server dataset export --put "<presigned PUT URL>"
```

**A read-only HTTP mirror** of a target folder. rclone's `http` backend can read it, but it cannot be written, so it is not a target. Copy snapshots back into a local target and restore from there:

```bash
rclone config create mirror http url=https://backups.example.com/separe/
rclone copy mirror:snapshots/<id> …
```

## Another Separe instance

```json
{
  "name": "production", "kind": "separe",
  "config": {
    "url": "https://cms.example.com", "projectId": "liveprod",
    "token": "env:PROD_SEPARE_TOKEN"
  }
}
```

| Field | Required | Notes |
|---|---|---|
| `url` | yes | The remote server's base URL. |
| `projectId` | yes | The remote project. It may differ from the local id. |
| `token` | yes | Secret. A remote API token with the **admin** permission. The test reports a token without it. |

This kind is for project snapshots only, not for server backups.

Snapshots are stored in the remote project's own snapshot store through `/v1/projects/:pid/backup/store/*`. So the remote can list and restore them itself.

To push a snapshot and restore it on the remote in one step, use this target ([Backups and migration](../self-hosting/backups-and-migration.md)):

```bash
npx separe-server backup send --target production
```

Encryption is not available here, because the remote has to read the snapshot. Use HTTPS.

## Comparison

| Kind | Incremental assets | Listing / rescan / pruning | Large files | Needs on the server |
|---|---|---|---|---|
| `local` | yes | yes | copy | – |
| `s3` | yes | yes | multipart > 64 MB | – |
| `sftp`, `ftp` | yes | yes | handled by rclone | `rclone` (in the Docker image) |
| `rclone` | yes | yes | handled by rclone | `rclone` and a configured remote |
| `separe` | yes | yes | streamed > 64 MB | remote admin token |

## See also

- [Backups and migration](../self-hosting/backups-and-migration.md)
