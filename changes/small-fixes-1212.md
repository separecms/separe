Summary:
- A damaged image upload (a file cut short, a broken PNG) is refused with `422 invalid_image` and a hint on every upload path, instead of `500 internal_error`.
- Sign in: a wrong two-factor code empties the field and keeps the cursor in it; Tab goes from the password to **Forgot password?**, past the show-password button.
- Demo: the event page is on the main site only, so the Journal's SEO audit leaves it out; the policies have SEO titles and descriptions.

### Fixed

- **A damaged image is a 4xx, not a 500.** An image whose bytes do not decode (cut short, damaged) is refused with `422 invalid_image`, "The file is not a readable image", the decoder's message in `details.reason` and the hint to export it again or upload another file. Every upload path answers it: `POST …/assets/images/:dataset`, MCP `upload_asset`, `separe media upload`, imports, replacing a file and a file's thumbnail (`PUT …/assets/:dataset/:id/thumbnail`). Nothing is stored. The same bytes uploaded as a file are stored as they are. In the Studio the upload toast shows the message and the hint.
- **Two-factor sign-in:** after a wrong authenticator or recovery code, the code field is emptied, marked invalid and focused again, ready for the next code.
- **Demo SEO audit:** the Journal's audit listed the event page (*Content Summit 2026*, `/events/{slug}`), which exists only on the main site. The field showcase type is site scoped now and the event is on the main site only, so the Journal neither routes it nor lists it in its sitemap or SEO audit.

### Changed

- **Show password** is out of the Tab order: Tab goes from the password field to **Forgot password?**. The button stays a named toggle (`aria-pressed`) for a click, a tap and screen readers.
- **Demo policies have an SEO field:** the privacy policy, the terms of use and the cookie policy carry the SEO field of the other page types, with an SEO title, a description and a focus keyphrase in English and German. The Next.js example reads the metadata of `/legal/[slug]` from it, like every other page. The SEO audit of each demo site is at least 80% good again.
