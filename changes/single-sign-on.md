Summary:
- Single sign-on: an organization lets people in with their account at Google Workspace, Microsoft Entra ID, Okta or another OpenID Connect provider, and can require it. Off until an administrator sets it up.

### Added
- **Single sign-on** (Organization settings › Single sign-on), with OpenID Connect. Four steps lead through the setup: the provider, a domain (a TXT record), a test sign-in that says in plain words what came back, and turning it on.
  - **Who joins:** only invited people, or everybody the provider lets in, with a role and projects you choose. Somebody you removed stays out until you invite them again.
  - **Whose account:** the provider's own ID counts, never the email address. An existing account that is also in other organizations, has two-factor authentication or administers the server is connected only after its owner signs in the old way and confirms. When the provider does not say that an address is verified, a new person first opens a link sent to it.
  - **What it opens:** that organization only, for the session and for every token or app connected in it. An instance admin can let one company's provider open the whole account.
  - **Require it:** the organization then opens only after a sign-in at the provider. Personal agent tokens and connected apps work only while that sign-in is recent (30 days by default, 1 to 90). Emergency administrators keep their own way in.
  - **No accidental lock-out:** turning it on and requiring it need a test by the person who does it. Changed settings wait as a draft until they are tested.
- **Continue with single sign-on** on the sign-in page, and Account › Security lists the providers that sign you in.
- **Server admin › Sign-in methods** lists the single sign-on of every organization, confirms a domain without DNS and turns it off.
- **The way back in**, on the server: `separe-server organizations sso off <organization>`. `separe-server doctor` has the check `single_sign_on`.
- **Agents** read the state with `get_settings` (section `sso`, scope `organization` or `instance`). Every change is a person's.
- Routes under `/v1/auth/sso`, `/v1/organizations/:oid/sso` and `/v1/instance/sso`, and 14 error codes.
- The server package depends on `oauth4webapi` (MIT, no dependencies of its own). It is loaded when somebody uses single sign-on.

Google Workspace, Microsoft Entra ID and Okta were tested against a stand-in provider, not with a live tenant.
