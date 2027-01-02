---
updated: 2027-01-02
---

# Single sign-on

People open an organization with the account they already have at work: Google Workspace, Microsoft Entra ID, Okta or another OpenID Connect provider. Each organization connects its own provider.

**On this page**

- [What you need](#what-you-need)
- [Set it up](#set-it-up)
- [Google Workspace](#google-workspace)
- [Microsoft Entra ID](#microsoft-entra-id)
- [Okta](#okta)
- [Another provider](#another-provider)
- [Verify a domain](#verify-a-domain)
- [Who may join](#who-may-join)
- [The first sign-in of an existing account](#the-first-sign-in-of-an-existing-account)
- [An address your provider does not vouch for](#an-address-your-provider-does-not-vouch-for)
- [What such a sign-in opens](#what-such-a-sign-in-opens)
- [Require single sign-on](#require-single-sign-on)
- [Change the provider later](#change-the-provider-later)
- [When somebody leaves](#when-somebody-leaves)
- [When something does not work](#when-something-does-not-work)
- [Locked out](#locked-out)
- [What it does not do](#what-it-does-not-do)
- [For agents](#for-agents)

## What you need

- The role **Administrator** in the organization.
- Somebody who may register an app at your provider.
- Somebody who may add a DNS record to the domain of your email addresses. Without public DNS, an instance admin confirms the domain.
- A [secret key](../self-hosting/install-and-configure.md) on the server, which encrypts the client secret. New installs have one.

The settings of the providers below follow their documentation. Separe was tested against a stand-in provider, not with a live tenant of Google, Microsoft or Okta. The [test](#set-it-up) shows whether yours works before anybody depends on it.

## Set it up

Open **Organization settings › Single sign-on**. The page has four steps and says which one is next.

1. **Connect your provider.** Choose it, follow the steps on the page, and enter what it gives you. **Save and check** asks the provider at once whether the address is right.
2. **Verify your domain.** Only addresses at a verified domain can sign in. See [Verify a domain](#verify-a-domain).
3. **Test the sign-in.** You go to the provider, sign in and come back. The page shows who the provider sent, in plain words. Nobody else notices, and no account changes.
4. **Turn it on.** People then see **Continue with single sign-on** on the sign-in page. A password or a link by email works as before.

A test counts for 24 hours, for the person who did it, and for exactly the settings that were tested.

The provider needs one address from Separe, the **redirect address**. It is on the page with a copy button. Every organization has its own, with its ID at the end:

```text
https://cms.example.com/v1/auth/sso/callback/org_…
```

Enter exactly this address at the provider: no wildcard, and not the address of another organization. It tells Separe whose provider an answer comes from.

To start from a portal of your company, link to the **sign-in address**. It is in step 4 once single sign-on is on. Separe does not accept a sign-in that the provider started by itself.

## Google Workspace

1. Open the **Google Cloud console** with an administrator account of your company, and choose or create a project.
2. Under **Google Auth Platform › Audience**, choose the user type **Internal**.
3. Under **Clients**, create a client of the type **Web application**.
4. Add the redirect address under **Authorized redirect URIs**.
5. Copy the client ID and the client secret. Google shows the secret only once.
6. In Separe, choose **Google Workspace** and enter both.

Only accounts of a Google Workspace whose domain you verified get in. A personal Google account is refused, also when its address is at your domain.

## Microsoft Entra ID

1. Open the **Microsoft Entra admin center**, then **App registrations › New registration**.
2. Choose accounts in this organizational directory only (single tenant).
3. As redirect address, choose **Web** and enter the redirect address.
4. On **Overview**, copy the **Application (client) ID** and the **Directory (tenant) ID**.
5. Under **Certificates & secrets**, make a client secret and copy its **Value**, not its ID. Note when it expires.
6. In Separe, choose **Microsoft Entra ID** and enter the three values.

The shared addresses of Microsoft (`common`, `organizations`, `consumers`) are refused: with them, any Microsoft account could sign in. 

Which address counts:

- **Members of your tenant:** their user name (`preferred_username`). Microsoft allows only domains that your tenant verified there, and only administrators change it. Verify the same domain in Separe.
- **Guests:** Separe takes no address of a guest for granted. They [confirm it once](#an-address-your-provider-does-not-vouch-for). Add the optional claim `acct` to the ID token too (**Token configuration**, then **Add optional claim**): it says plainly who is a guest. Without it, Separe knows guests by their user name and their home tenant.
- **The address in the profile** (`email`) proves nothing at Microsoft. It counts at once only with the optional claim `xms_edov` in the ID token. Add it under **Token configuration** when your people's user names are at another domain than their email addresses.

## Okta

1. In the **Okta Admin Console**, open **Applications › Create App Integration**.
2. Choose **OIDC - OpenID Connect** and **Web Application**.
3. Enter the redirect address under **Sign-in redirect URIs**.
4. Under **Assignments**, choose who may use it.
5. Copy the client ID and the client secret.
6. In Separe, choose **Okta** and enter them with the address of your Okta organization:

```text
https://company.okta.com
```

## Another provider

Any provider that speaks OpenID Connect with the authorization code flow, such as Keycloak or Auth0.

1. Register a confidential web application with the redirect address.
2. Allow the scopes `openid`, `email` and `profile`.
3. In Separe, choose **Other** and enter the issuer address, the client ID and the client secret.

Separe reads the rest from the provider:

```text
<issuer address>/.well-known/openid-configuration
```

The address starts with `https://`, and the ID tokens are signed with an asymmetric algorithm (RS, PS, ES or EdDSA). A provider on a private network works only where Separe itself runs on a private address.

## Verify a domain

1. Enter the domain of your email addresses, such as `company.com`.
2. Add the TXT record that the page shows, where your domain is managed.
3. Choose **Check now**. A new record can take up to an hour to show.

```text
Name    _separe-sso.company.com
Value   separe-sso=…
```

- A subdomain is a domain of its own: `company.com` does not cover `eu.company.com`.
- A domain belongs to one organization per server.
- Public mail domains, such as `gmail.com`, are refused.
- Separe checks the record once. Remove the domain here when it is no longer yours.

**Without public DNS:** an instance admin confirms the domain in **Server admin › Sign-in methods › Single sign-on**. It is in the activity log who did.

## Who may join

Under **New people** you choose what happens when somebody signs in who is not in the organization:

- **Only invited people** (the default). Everybody else is refused.
- **Everybody your provider lets in.** They join as **Member** or **Developer**, and get a role in the projects you choose. Nobody becomes an administrator this way.

Somebody who was removed from the organization does not come back by signing in. Invite them to let them in again.

## The first sign-in of an existing account

Separe recognizes a person by the ID the provider gives them, never by the email address.

At the first sign-in, an account with the same address may exist already:

- **It belongs to this organization only,** is no instance admin and has no two-factor authentication, and your provider vouches for the address: it is connected, and the person gets an email about it.
- **Any other account:** the person signs in the old way once and confirms the connection. Otherwise the provider of one organization could take over an account in another.

People see and disconnect their provider in **Account › Security**. Administrators disconnect somebody under **People who use it**.

## An address your provider does not vouch for

A provider says with the claim `email_verified` that an address belongs to the person. Google always does, Okta and most others do. Microsoft has [rules of its own](#microsoft-entra-id).

Without it, Separe asks for one proof at the first sign-in:

- **An account that is in use:** the person signs in the old way once.
- **A new person, or an invitation that nobody opened:** Separe sends a link to the address. The person opens it within 15 minutes, in the same browser.

Later sign-ins ask nothing, because Separe then knows the person by the ID of the provider.

The [test](#set-it-up) says whether your provider vouches for addresses. When it does not, and the server cannot send email, new people are refused. Two ways to solve it:

- Let the provider send `email_verified` with the value `true` in the ID token.
- Ask whoever runs the server to set up email sending in **Server admin › Email**.

At most 5 links an hour and 10 a day go to one address. One person of the provider gets at most 2 an hour and 4 a day.

## What such a sign-in opens

A session that came from the provider opens **that organization only**. Other organizations of the person, personal account changes and Server admin need a sign-in of their own. The same holds for what the session creates: an agent token or a connected app made in it reaches no further.

Of the server, such a session reads one thing: which modules exist and which are on, for **Modules & plugins** of the organization. It changes none of the server's.

In such a session **Account** leaves out what is about the whole person: **AI**, **Chat accounts**, **Digests** under Notifications and the sign-in history. Their addresses say so and have **Sign in another way**, which brings the person back to the page. **Security** has the same button in place of the password form, and of the two-factor setup for somebody who is also in another organization.

For one company on its own server, an instance admin can choose **Opens the whole account** in **Server admin › Sign-in methods**. Whoever controls the provider can then open everything its people can open on the server. Server admin still asks for the person's own second factor in Separe.

**Two-factor.** Tick **Your provider asks for a second factor** when it does so for everybody. A [two-factor rule](access-control/accounts.md#two-factor-authentication-required-by-policy) of the organization then counts as met.

**How long it lasts.** People sign in at the provider again after 30 days, or what you set (1 to 90).

## Require single sign-on

Then the organization opens only after a sign-in at your provider, in the Studio and over the API.

**Require it** needs four things, and the page shows what is missing:

- Single sign-on is on.
- A domain is verified.
- You tested it with your own account in the last 24 hours.
- An **emergency administrator** is chosen: an administrator with a password, or a link by email, and two-factor authentication.

What changes for people and agents:

- Your own session ends for this organization when you did not sign in with single sign-on. You continue at your provider.
- Members with a password still sign in with it. The organization stays closed until they continue with single sign-on.
- Emergency administrators get in the old way, with their second factor. Each use is in the activity log and mailed to the administrators.
- Personal agent tokens and connected apps work in the organization only while the last sign-in of their person at the provider is younger than the days you set.
- Project and organization tokens go on working: they belong to no person.
- The assistant outside projects is closed for members in a session that does not open this organization, with its older conversations: they can be about everything of the person. In a project it works as before.

The last emergency administrator cannot turn off their two-factor authentication or leave.

## Change the provider later

Change the settings in step 1. They wait as a draft, and people sign in with the current ones until you tested the new ones and chose **Use the new settings**.

With another provider, or another app at most providers, everybody connects their account again at the next sign-in. A new client secret changes nothing for people.

Separe never sends a stored secret to another address: enter the secret again when the issuer changes.

**An expired client secret** stops every sign-in. Make a new one at the provider before the old one ends, save it, test it and use it.

## When somebody leaves

1. Block them at your provider. They cannot sign in there from that moment.
2. Remove them from **Organization settings › Members**. Their sessions and agents lose the organization at once.

With only the first step, a session they already have stays open until it ends, at the latest after the days you set. The provider does not tell Separe that somebody left.

What else to know:

- **Without Require,** personal agent tokens and connected apps made in a single sign-on session work until somebody revokes them, or until the person is removed. Blocking the person at the provider does not end them.
- **Digests** by email go on until the person is removed from the organization.
- **People who were removed before the server was upgraded to a version with single sign-on** are not remembered as removed. With **Everybody your provider lets in**, they come back when your provider still signs them in. Block them there first.

## When something does not work

The person sees a short reason and a **reference**. An administrator finds the same reference with the full reason in **Organization settings › Sign-ins** and in the activity log.

- **"You cannot sign in this way yet":** the person is not invited, was removed, or has an address at another domain.
- **The provider does not say that the address belongs to the person:** see [An address your provider does not vouch for](#an-address-your-provider-does-not-vouch-for).
- **The provider refused the client secret:** it is wrong or has expired. Make a new one.
- **The provider refused the code:** the redirect address at the provider is not exactly the one Separe shows for this organization.
- **Separe could not reach the provider:** open the settings address from the network of the server.

```bash
curl https://id.company.com/.well-known/openid-configuration
```

- **The ID token has expired:** the clock of the server is wrong.
- **No email address:** allow the scope `email` for the app, or add the claim.
- **"Started in another browser" or "took too long":** start again. A sign-in lasts 10 minutes and stays in one browser.

On the server, the check `single_sign_on` tells whether the stored secret opens and the provider answers:

```bash
separe-server doctor
```

## Locked out

When the provider fails and no emergency administrator can sign in, turn single sign-on off:

1. An instance admin does it in **Server admin › Sign-in methods**: **Stop requiring it** or **Turn off**.
2. Or on the server, with the slug or the ID of the organization:

```bash
separe-server organizations sso
separe-server organizations sso off acme
```

The settings stay. The administrators get an email. People without a password set one with **Forgot password?**, or sign in with a link by email.

## What it does not do

- No SAML, and no SCIM: accounts are not created or removed from the provider's side.
- Groups of the provider do not become roles.
- One provider per organization.
- Signing out of Separe does not sign you out at the provider, and the other way round.

## For agents

Agents read the state, never a secret, and change nothing. Changes answer `403 studio_only` with the page in `details.url`.

```json
{ "scope": "organization", "organizationId": "org_…", "section": "sso" }
```

That is the input of `get_settings`. An instance admin's agent reads all connections with `scope: "instance"`.

An agent that gets `403 sso_required` cannot fix it: ask its person to sign in at the provider once more.

Reference: [HTTP API](../reference/http-api/organizations.md#single-sign-on), [permissions](../reference/permissions.md#single-sign-on), [security](../self-hosting/security.md#single-sign-on).
