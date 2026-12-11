Summary:
- The Next.js example renders all of the demo again: every field of the event, the product page's variants and rating, the *How did we do?* page and a Legal column in the footer.
- The example's byline, AI disclosure, social posts, galleries and labels have a cleaner look in light and dark, at every width.

### Added

- **Event page:** *Why attend*, amenities, audience, sponsors and seats in the facts, the organiser, the call to action, related posts and pages, topics, the contact email and website, the SEO title and description, and the call-to-action label on the hero button.
- **Product page:** *Field notebook* lists the variants (size, colour, SKU, price, stock) and the rating from its `ProductGroup` structured data.
- **`/survey`:** *How did we do?*, the contact form under the third heading the seed's submissions name.
- **Footer:** the top-level pages the menu leaves out (*Field notebook*) and a Legal column with the *Legal* page and the policies.
- **What this demo shows (`/demo`):** the product page, legal pages and policies, news, live blog and paywall, AI disclosure, mentions, layout blocks, custom feeds, search and the survey.
- `test/demo-showcase.test.ts` checks that the example has a route for every contact page the seed's submissions name.

### Changed

- The post byline shows the authors' portraits together, the credits and the dates on their own line; the AI disclosure has an **AI** tag.
- Social posts are cards with the author, the date and the link; gallery captions stay on the image inside an article; a four-image mosaic leaves no gap.
- Labels with two facts use a hairline between them instead of a dot. Topic pills show a colour bar only for a topic with a colour.
- `lib/separe.types.ts` covers the new and changed queries (`npm run typegen`, checked by `test/query-typegen.test.ts`).

### Fixed

- `/legal/privacy` and `/legal/terms` (pages of the page tree) answered 404: the policy route now hands a slug that is not a policy to the CMS route.
- A subtopic without its own colour takes its parent's on the topic pills.
- `/demo` counted sixteen section types and eight Journal posts; it now says seventeen, and eight posts on the Demo site and eleven on the Journal.
- Switching the language logged *Encountered a script tag while rendering React component* and dropped the dark theme: the theme script is in the server's HTML only, and on the client a layout effect sets the theme (`components/ThemeBoot.tsx`).
