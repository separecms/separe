# Starting points

A model to start from for each common kind of project. Take what the request needs and leave out the rest. Fields named here are the ones people forget or argue about; titles, addresses and texts go without saying. How to write the types: [content-model](content-model.md).

## Company or marketing website

- `page` "Page", pages that nest, with a page builder: hero, text, features, quote, logos, call to action, questions and answers.
- `caseStudy` "Case study": customer, what was done, the result in numbers (a list of value and label), quote, images.
- `person` "Person" for the team page: role, photo, order.
- `siteSettings`, one of a kind: name, description, logo, contact, social links.
- Navigation: the Menus plugin when it is available, not a type of your own.
- A contact form: [forms](forms.md).
- Products or services get a type of their own when there are more than about five, or when something points to them.

First steps: the home page with three or four sections, one inner page, the settings. Ask who designs the website: its sections decide the kinds.

## Blog, magazine or news

- `article` "Article": summary, cover, text, authors, one main section, topics, publishing dates.
- `person` "Author": photo, about, links.
- Section, a taxonomy (flat); topic, a taxonomy (flat or nested). Sections are few and appear in the menu, topics are many.
- Series: a type only when they publish series.
- Newsletters, corrections, embargo: when they ask.

Settings that fit: addresses such as `/news/{slug}`, feeds, the calendar for planned articles. Two or three sample articles show the lists.

## Documentation or a help centre

- `docPage` "Page", pages that nest: text with code, tables and notes; a short summary; related pages.
- `releaseNote` "Release note": version, date, text, pages it changed.
- Product or version, a taxonomy, when there is more than one.
- Review date and an owner, so pages do not grow old unseen ([Content review](../../../docs/guides/content-review.md)).
- "Was this page helpful?" is a form that points to the page.

The tree is the navigation: agree on five to eight top pages before you write any. Guide: [Knowledge base](../../../docs/guides/knowledge-base.md).

## Internal wiki or handbook

- `wikiPage` "Page", pages to write in, private: owner, status, topics.
- `meeting` "Meeting" or `project` "Project" as collections of their own when they want tables and boards of them, with people, a date and a status.
- Everything private, or a private dataset (a person sets that up or confirms it) when nothing in the project is for a website.

First steps: a start page that says where things are, one page per team, a template of the page they write most. Guide: [Notion-style pages](../../../docs/guides/notion-style-pages.md).

## Careers

- `jobPosting` "Job": department, place, remote or not, kind of contract, salary range, closing date, contact, text.
- `department` and `location` as documents when they have pages, else choices.
- An application form with a private file and a reference to the job.

Closing dates want an automation that takes the job offline. Fields for job search engines: [Careers](../../../docs/guides/careers.md).

## Content around a shop

The shop keeps price, stock and orders; Separe keeps the story ([who owns what](../../../docs/guides/commerce-content.md#who-owns-what-the-shop-a-pim-and-the-cms)).

- `product` "Product": the handle or SKU of the shop (unique, required), story, images, size guide, materials.
- `collection`, `lookbook`, `sizeGuide` as they need them.
- Never a price or stock field "for now": it is wrong the day after.

## Property listings

- `listing` "Listing": offer (sale, rent), kind, price or price on request, areas, place on the map, energy certificate, images, agent, status.
- `agent` and `office`; district as a taxonomy or as documents with pages.
- A viewing request form that points to the listing.

The full model with its checks: [Real estate](../../../docs/guides/real-estate.md).

## Events

- `event` "Event": starts and ends (date and time), place, summary, text, speakers, price in words, link to tickets, status (planned, sold out, cancelled).
- `venue` when places come back; `person` for speakers.
- Kind of event, a taxonomy.
- Registration: a form with a reference to the event, when tickets are not sold elsewhere.

Lists show what comes next: `*[_type == "event" && startsAt > now()] | order(startsAt asc)`.

## Restaurant, studio, practice and other small businesses

- `siteSettings`: address, map point, opening hours (a list of day, from, to), phone, booking link.
- What they offer: `dish` with section, price and allergens; `service` with duration and price; `project` with images.
- `page` for the rest, with few sections.
- `notice` "Notice" with from and until, for holidays and changed hours.

Prices belong here when the website is the only place that shows them.

## None of these

Ask what one entry is called and what people do with it. Build that one type well, with two real entries, and show it before you build the next.

## Before you say it is done

- Every type with a page has a title, an address with a pattern for it, and the SEO field where the plugin is on: [languages-and-addresses](languages-and-addresses.md).
- Every list on the website has a field to sort by.
- Everything with personal data that readers must not see is private.
- There is one place for each fact.
