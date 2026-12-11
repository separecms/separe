Summary:
- The OAuth consent screen has **Not you? Sign out** (it comes back to the same request after you sign in), says when an unverified app registered itself, and preselects the choice you allowed an app last time.
- Password fields on the sign-in pages have a show-password button.
- In the demo, Preview and Presentation open the event and the policies on the Next.js example's own pages.

### Added

- **Not you? Sign out** on the OAuth consent screen, under the account the app acts as (and on its *No projects yet* page). It signs you out; after you sign in again, the same consent request opens again. The return address goes through the sign-in page's usual checks.
- An unverified app on the consent screen says when it registered itself, such as *Registered itself 3 minutes ago*. `GET /v1/oauth/requests/:id` documents its `client` object, with `registeredAt`.
- The consent screen remembers, per app and in this browser, the preset you allowed last (**Read only**, **Drafts, reviewed by a person** or **Drafts and publishing**) and preselects it the next time the app asks. Nothing is sent until you choose **Allow access**, and the answer is the one a click on the preset sends. **Custom** is not remembered.
- A show-password button (an eye, **Show password** / **Hide password**, `aria-pressed`) inside the password fields of sign-in, reset password, accept invite and the setup wizard. It follows the field in the Tab order and leaves the field's label alone.
- The demo's URL patterns for the event (`fieldShowcase`, `/events/{slug}`) and the policies (`policy`, `/legal/{slug}`): the routes of the Next.js example. Preview, Presentation and the main site's sitemap find their pages; the Journal leaves the event out of its sitemap.

### Changed

- The end-to-end tests sign in with two-factor authentication for real: a person turns it on through the API with a code computed in the test (RFC 6238), then signs in through the sign-in page with a wrong code, the right code and later a recovery code.
