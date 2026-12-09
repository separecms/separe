## A calmer OAuth consent screen

Summary:
- Changed: **The screen that asks you to connect an app reads as one card.** Each permission says what it allows first, with its scope code after it, and the risky ones say why in words (such as "Makes changes live").

### Changed

- Agent consent: the app's name and your account head the card, with a title that wraps evenly for short and very long names. One compact notice says whether the app is verified and, on its own line, where you return afterwards.
- Agent consent: projects are one group: All my projects, or a plain checklist grouped by organization with your role there. "Pick at least one project" sits next to the organization it is about, the organization stays in view while a long list scrolls inside the group, and the permissions stay on screen while you choose.
- Agent consent: permissions are one list with the recommendation (drafts only) as part of the group. Publishing, schema changes, admin and the other powerful permissions carry a warning word, not only a colour. "Ask me before admin changes" sits under the admin permission.
- Agent consent: Deny and Allow access are full-size buttons of equal width; the groups are labelled for screen readers; the answered, missing-request and no-projects pages offer a way back to the Studio.
- The page an unknown or misconfigured app lands on (`/oauth/authorize`) is titled "This app cannot connect" and says what to do before the detail for the app's developer.

### Fixed

- Agent consent: a long list of projects or datasets no longer makes the page taller than its content.
