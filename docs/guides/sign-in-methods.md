---
updated: 2026-12-24
---

# Sign-in methods

Choose how people sign in to the Studio: with a password, with a link sent by email (a magic link), or with links only.

**On this page**

- [The methods](#the-methods)
- [Turn on the magic link](#turn-on-the-magic-link)
- [Sign in with a link](#sign-in-with-a-link)
- [Sign in with links only](#sign-in-with-links-only)
- [Recovery](#recovery)
- [Invitations](#invitations)
- [Passwords while password sign-in is off](#passwords-while-password-sign-in-is-off)
- [Security of a sign-in link](#security-of-a-sign-in-link)
- [For agents](#for-agents)
- [Why only the server decides](#why-only-the-server-decides)

## The methods

Open **Server admin › Sign-in methods** (under Security). It lists each method with a switch:

- **Email and password.** On by default. People sign in with their address and password. Forgot password sends a reset link.
- **Magic link.** Off by default. People enter their address and get a sign-in link by email.

An organization can also connect its own provider, such as Google Workspace or Microsoft Entra ID: [Single sign-on](single-sign-on.md). The page lists those connections under **Single sign-on**.

At least one of the two stays on. The setting is for the whole server: organizations and projects use the same methods.

The first instance admin of a new server always signs up with a password. The magic link can be turned on afterwards, and password sign-in off after that.

## Turn on the magic link

1. Set up email in **Server admin › Email** (SMTP or an email provider). See [Email](../self-hosting/email.md).
2. Open **Server admin › Sign-in methods** and turn **Magic link** on.

The sign-in page then shows **Email me a sign-in link** under the password form.

The magic link is a sign-in method, not a [module](../self-hosting/modules.md#not-modules). Its one switch is on this page, and turning it off asks first. On the server, `separe-server instance on magic_link` and `separe-server instance off magic_link` switch it.

While it is off, links sent earlier stop working, and the link routes (`POST /v1/auth/magic-link` and `POST /v1/auth/magic-link/verify`) answer `403 magic_link_disabled` with a hint to sign in with the password. It cannot be turned off while password sign-in is off (`409 sign_in_lockout`).

While the server has no email transport (only the server log), the method says **Cannot be used** and the sign-in page offers no link. On a development server, the dev inbox works: it prints each sign-in link to the server log.

## Sign in with a link

1. On the sign-in page, choose **Email me a sign-in link**.
2. Enter your address. Tick **Remember me** to stay signed in on this device.
3. Open the email **in the same browser** and choose **Sign in**.

The page says the same thing whether or not an account has that address, so nobody can find out who has an account.

- The link works once, for 15 minutes.
- It works only in the browser where you asked for it. Opened anywhere else, it says so and is not used up.
- With two-factor authentication on, you enter a code next.
- "Remember me" and the session timeouts are the same as for a password sign-in ([Sessions](access-control/accounts.md#sessions-remember-me-and-timeouts)).
- A new link does not cancel an earlier one. Signing in with one ends the others.

## Sign in with links only

Turn **Email and password** off to sign everyone in with links. Separe allows it only when nobody can be locked out. The page lists the checks:

1. **Magic link can be used.** It is on, and its links can leave the server (the next check). While email stays on the server, the method shows **Cannot be used**.
2. **Email leaves the server.** SMTP or an email provider. The dev inbox and the server log keep mail on the server.
3. **A test email was delivered.** Send one through the saved settings in **Server admin › Email** after the last change there, and check that it arrived. A dry run or an organization's test does not count.
4. **Your address is verified.** Sign in once with a link sent to your address. **Send me a sign-in link** on the page sends one.

Then switch **Email and password** off and confirm it's you (your password, a two-factor code or a confirmation link).

Until every check is met, turning password sign-in off is refused (`409 sign_in_lockout`) and nothing changes.

While sign-in is by link only:

- The sign-in page shows only the link form.
- The magic link cannot be turned off. Turn password sign-in on first.
- **Server admin › Email** cannot switch to the dev inbox or the server log, and saves a change only after checking it (`verify: true`).

## Recovery

If email stops working while sign-in is by link only, nobody gets a link. The sign-in page then tells everyone how an administrator gets back in. Run this on the server:

```bash
separe-server instance on password
```

With Docker:

```bash
cd /opt/separe
sudo docker compose exec separe separe-server instance on password
```

Password sign-in works again at once, with the passwords people had. Then fix **Server admin › Email** and turn password sign-in off again if you want. See [the CLI reference](../reference/cli/server.md#instance).

When every instance admin joined without a password, print a one-time link that sets one, also on the server:

```bash
separe-server users reset-link admin@example.com
```

Open the link, choose a password, and sign in. The link works once, for 24 hours ([users reset-link](../reference/cli/server.md#users-reset-link)).

## Invitations

With the magic link on, a person who accepts an invitation may leave the password empty. They sign in with links from then on. With password sign-in off, the invitation asks for no password.

For an address that already has an account:

- The invitation asks the person to sign in first, with a link or a password. It never sets a password for an existing account and never signs anyone in as one.
- An account without a password that cannot sign in, because sign-in links are off, uses **Forgot password?**.
- Adding an existing account to a project or an organization adds it, password or not.

## Passwords while password sign-in is off

- Stored passwords are kept but do not sign anyone in. Turning password sign-in on again makes them work as before.
- Password resets are off. Reset links sent earlier are refused while it is off.
- New passwords cannot be set.
- A password still confirms sensitive changes, such as turning on two-factor authentication ([Confirm it's you](../self-hosting/security.md#step-up-confirmation)). An account without a password confirms them with a link sent by email, or within 10 minutes of signing in.

## Security of a sign-in link

- **Bound to the browser.** Asking for a link sets a random value in an `HttpOnly` cookie. The link works only with it, so a forwarded link, or one a mail scanner opens, signs nobody in.
- **Nothing happens on opening.** The link opens a page with a **Sign in** button. Mail scanners that follow links do not sign anyone in.
- **Not in logs.** The token is in the part of the address after `#`, which browsers never send to the server. The email log never keeps the message, and debug transcripts and logs replace the link with `[redacted]`.
- **Rate limits.**
  - Per address and network: 5 requests in 15 minutes, 20 a day.
  - Per network: 20 requests in 15 minutes, 100 a day. An IPv6 /64 counts as one network.
  - Per address: at most 10 emails an hour, 30 a day. Past that the page answers the same and sends nothing, except in a browser that signed in to the account here before.
  - The counts are kept in the database and include addresses without an account. Someone elsewhere cannot use up your allowance.
- **Single use, 15 minutes.** A link also stops working when the account is disabled, its address changes, or its password is reset. It works only for the exact address it went to.
- **Never stored in clear text.** The email log keeps a copy with the link redacted from the start, and a link that could not be sent is not retried: ask for a new one.
- **Two-factor authentication** is still asked after the link when the account has it. People who sign in with links only can turn it on too, and a [two-factor policy](access-control/accounts.md#two-factor-authentication-required-by-policy) covers them like everyone else: they confirm the setup with an emailed link.
- **Activity.** `auth.magic_link_sent` when a link goes out, `auth.login` with method `magic_link` (or `magic_link+totp`) when it is used, and `auth.login_failed` for a link used in another browser or too late. See [the sign-in history](../reference/http-api/accounts.md#sign-in-history).

More: [Security](../self-hosting/security.md#sign-in-links).

## For agents

An instance admin's agent reads the methods with `get_settings` (`scope: "instance"`, `section: "signin"`). Changing them is Studio only: agents get `403 studio_only` with the Studio screen in `details.url` ([Agent boundaries](../reference/permissions.md#agent-boundaries)).

Over HTTP, in a Studio session ([HTTP API](../reference/http-api/accounts.md#sign-in-methods)):

```http
GET   /v1/instance/sign-in-methods
PATCH /v1/instance/sign-in-methods
```

Agents never ask for or use a sign-in link. They connect with OAuth or a token. The sign-in link routes refuse tokens, agent credentials and MCP calls.

## Why only the server decides

Signing in comes before Separe knows which organizations and projects a person belongs to. So the sign-in methods have no organization or project switch. A module switch that names `magic_link`, at any level, gets `400 not_a_module` with a hint to this page.
