Summary:
- Allowed addresses: an instance admin can let people sign in and use the Studio only from chosen IP addresses, such as the office and its VPN. Off by default.

### Added
- **Allowed addresses** (Server admin › Allowed addresses). A list of IPv4 and IPv6 addresses and ranges, with notes. While it is on, every session, every way to sign in and every live screen is refused from any other address (`403 address_not_allowed`), for everybody, instance admins included. Websites, forms, media, preview links and webhooks stay open. Tokens and agents can be limited too, with a second switch.
  - **No accidental lock-out:** a change that leaves out your own address is refused, as is turning it on while the proxy in front is unknown. The Studio names administrators whose recent sign-ins would be refused.
  - **The way back in**, on the server: `separe-server instance off allowed_addresses`. A running server picks it up within seconds.
  - **A refused person** sees their address and **Try again**, stays signed in and keeps unsaved work while the tab is open.
  - Refusals are in the security log, changes in the activity log. Agents and tokens can neither read nor change the list.
- `GET` and `PATCH /v1/instance/allowed-addresses`, and `POST /v1/instance/allowed-addresses/test`.

### Changed
- `separe-server instance` lists the allowed addresses with the modules and sign-in methods; `--json` has them in `access`.
