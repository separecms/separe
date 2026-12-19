Summary:
- The demo has a person for every role and access case (both organizations, an organization administrator without a project role, agent tokens and an OAuth grant acting for people), and a tested role matrix checks what each of them sees and may do over HTTP, MCP and in the Studio.
- Security: an organization's member list shows account status to administrators only, and no emails to agents acting for other members.

### Added

- Demo: Freya Nilsson of Acme Agency is a contributor in the Demo site too (a person in both organizations). Mira, Leo and Priya have personal agent tokens (*Claude Code*), and Freya connected *Claude* with OAuth.
- The role matrix (`test/role-matrix.ts`): for each demo person, their role and permissions per project, the screens and sidebar tools, the areas they may open and change, whom they see (member lists, emails, account details, the organization) and whom they may mention, and what their agents may do. `test/role-matrix.test.ts` checks it over HTTP and MCP; `e2e/tests/role-matrix.spec.ts` signs in as each person.
- Docs: [Access control › Who sees whom](docs/guides/access-control.md#who-sees-whom).

### Fixed

- The member export paragraph of the members guide listed account details (status, last sign-in, two-factor) that only project admins get.

### Security

- `GET /v1/organizations/:oid/members` gives the account status (and two-factor) to administrators only, and no emails to an agent acting for someone who is not an administrator, as a project's member list does. A search with `q` matches only what the caller sees.
