## The security release email says what is fixed

Summary:
- Changed: The email about a security release lists what the release fixes.

### Changed
- **The security release email lists the fixes.** It shows the entries of the **Security** section of each new release, so an instance admin can tell from the email how urgent the upgrade is ([Security release](../reference/emails.md#security-release)). `notes.fixes` in `GET /v1/instance/updates` has the same lines.
