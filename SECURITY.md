# Security policy

Separe stores content, credentials and uploaded files, and exposes an API to AI agents, so security reports are taken seriously. This page explains how to report a vulnerability and which versions receive fixes.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

- Use GitHub's private vulnerability reporting: **Security → Report a vulnerability** on the repository, or
- email [separe@separe.dev](mailto:separe@separe.dev) with "Security" in the subject.

Include:

- the affected version or commit,
- a description of the issue and its impact,
- steps to reproduce or a proof of concept,
- whether the issue is already public.

What to expect:

| Step | Target |
|---|---|
| Acknowledgement of your report | within 3 working days |
| First assessment (confirmed or not, severity) | within 10 working days |
| Fix or mitigation for confirmed high-severity issues | as soon as possible, usually within 30 days |

We will keep you informed, agree on a disclosure date with you, and credit you in the changelog unless you prefer otherwise.

## Supported versions

Separe is pre-1.0. Security fixes are made on the latest minor release only.

| Version | Supported |
|---|---|
| The latest release | ✓ |
| Older releases | – (upgrade to the latest release) |

The [changelog](CHANGELOG.md) names the latest release, and each security fix is listed there under **Security**.

## Threat model

Separe is built to be run by an agency or an operator for several clients on one instance. The model below says who is trusted with what; a way for a principal to go beyond its row is a vulnerability.

### Assets

Content (drafts and published), **private documents** (form submissions with personal data) and their files, user accounts (password hashes, sessions, TOTP secrets), API and OAuth tokens, secrets at rest (backup credentials, plugin secret options, webhook secrets, `SEPARE_SECRET_KEY`), the server host (files, environment, internal network) and availability.

### Principals and trust

| Principal | Trusted with | Must never |
|---|---|---|
| Anonymous visitor / website | Published documents of public datasets, public asset URLs, public form endpoints | Read drafts, private types or private datasets; learn whether a private document exists; exhaust the server with one request |
| Write-only form token (`content:create`) | Creating documents of its listed private types | Read anything, choose ids, update or delete |
| API token / agent (MCP) | Its permissions on its datasets and types in **one project**; private types only when granted (`privateTypes`) | Exceed its creator's rights, read form submissions without a grant, act on another project, reach private networks, run code on the server |
| OAuth client (MCP) | What the approving user granted on the consent screen, intersected with that user's current role | Get `admin`, outlive the user's access, be used outside `/mcp` |
| Custom-role member | Its permissions on its datasets and document types | Read documents outside its read scope directly or indirectly (drafts, counts, exports, resources) |
| Viewer / editor | The built-in role's permissions in its projects | Change members, tokens, settings or the schema (editors), or anything in other projects |
| Project admin | Everything inside its project, including webhooks and backups to external services | Read or change other projects, read server files or environment variables, use the server's SSH keys or internal network, become instance admin, gain an organization role beyond the organization's default role |
| Organization member / developer | Reading its organization, its usage and the people it shares projects with; developers also create projects and transfer projects in | See the organization's other people, change members, settings or tokens, or reach anything of another organization |
| Organization administrator | Every project of its organization, its members, organization tokens, modules and plugin switches; transferring projects out | Reach another organization (projects, people, tokens, audit entries, usage), learn which addresses have accounts on the instance, add people without their consent, set quotas, lift a suspension, become superadmin |
| Organization token (`tsg_…`) / agent credential scoped to an organization | Its role in the projects of its organization | Act in another organization, create or revoke organization tokens, grant or take away the administrator role, outlive the instance-admin status that gave it the instance scope |
| Instance admin (superadmin) / operator | The whole instance, the server configuration, plugins and backup infrastructure | – (trusted) |
| Plugin | Full server access (installed by the operator) | – (trusted code; review before installing) |

### Trust boundaries

1. **Browser ↔ server:** session cookie (same origin only, CSRF token), bearer tokens, CORS list, Studio CSP, sandboxed assets.
2. **Organization ↔ organization:** organizations are separate tenants. Every project lookup goes through the project's organization (`Identity.access`), organization routes answer `404 organization_not_found` to outsiders whether the organization exists or not, joining an organization needs the person's consent (an accepted invitation) unless the superadmin adds them, and a suspended organization is read-only on every write path (HTTP, MCP, plugin routes, schedules). A regression test walks every route and MCP tool across the boundary.
3. **Project ↔ project:** every route, tool and store query is scoped by project id; tokens belong to one project.
4. **Server ↔ network:** outbound requests to user-entered URLs go through the private-address guard.
5. **Server ↔ host:** data from requests and archives never becomes a file path outside the data directory or site repository; host-reaching backup settings are operator-only.
6. **Content ↔ agent:** agent output is untrusted (prompt injection); agents draft, humans publish, every agent write is tagged and reviewable.

### Out of scope

Attacks that need the instance operator's access (server shell, config file, plugins, environment), a compromised browser or device of a legitimate user, denial of service by volume (use a proxy or CDN rate limit), and the documented [known limitations](docs/self-hosting/security.md#known-limitations).

## Scope

In scope: the server (`src/`), the Studio (`admin/`), the SDK (`sdk/`), the Docker image and the documented configuration.

Known limitations that are documented and tracked are not vulnerabilities in themselves, for example public asset URLs of documents in private datasets (TES-022). See [docs/self-hosting/security.md](docs/self-hosting/security.md#known-limitations). Reports that show a practical impact beyond what is documented are welcome.

## Hardening

Recommendations for running Separe safely are in the [Security guide](docs/self-hosting/security.md#recommendations) and the [Deployment guide](docs/self-hosting/deployment.md#production-checklist).
