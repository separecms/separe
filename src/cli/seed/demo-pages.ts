// The sections of the Demo site's pages, built from the page builder in ./page-sections.ts. Home,
// About, Team and the Journal's front page are in English and German (field-level translation; German is the websites'
// /de); the other pages are English and fall back to it. examples/next-site renders every section type; its /demo page lists where each one is.
// The values reference the seed's generated pictures (./images.ts) through the helpers seed() passes in.

type Img = Record<string, unknown>
export interface PageMedia {
  /** A generated picture or portrait as an image value (alt from the media library unless given). */
  img: (key: string, extra?: Record<string, unknown>) => Img
  /** A fictional company's logo (SVG). */
  logo: (key: string) => Img
  /** The synthesized chime as an audio value. */
  audio: (title: string, extra?: Record<string, unknown>) => Record<string, unknown>
  /** The demo's CC0 clip as a video value (external URL, no network at seed time) with a poster. */
  clip: (extra?: Record<string, unknown>) => Record<string, unknown>
  /** A file value (the price list PDF). */
  file: (key: 'priceList') => Record<string, unknown>
}

// The demo's second language is German. A text in English and German (L), or English only.
const L = (en: string, de?: string): Record<string, string> => (de ? { en, de } : { en })
const cta = (href: string, en: string, de?: string) => ({ label: L(en, de), href })
const feature = (icon: string, title: Record<string, string>, text: Record<string, string>) => ({ _type: 'feature', icon, title, text })
const stat = (value: string, label: Record<string, string>, text?: Record<string, string>) => ({ _type: 'stat', value, label, ...(text ? { text } : {}) })
const step = (label: Record<string, string> | null, title: Record<string, string>, text?: Record<string, string>) => ({ _type: 'step', ...(label ? { label } : {}), title, ...(text ? { text } : {}) })
const q = (question: Record<string, string>, answer: Record<string, string>) => ({ _type: 'question', question, answer })
const ref = (id: string) => ({ _type: 'reference', _ref: id })

/** The office of the Demo site's team (Bratislava's Old Town), on the Team, Consultation and Metrology pages. */
const OFFICE = { address: 'Panská 12\n811 01 Bratislava, Slovakia', venue: { _type: 'geopoint', lat: 48.1430, lng: 17.1075, address: 'Panská 12, Bratislava', zoom: 16 } }

// The pages' longer copy (Markdown, stored as Portable Text): the text the SEO analysis reads, with
// the keyphrase of each page (./seo.ts) in its first paragraph and a subheading, and internal and outbound links.
const HOME_TEXT = L(
  '## Structured content, ready for every channel\n\n' +
  'Separe stores your website as structured content: fields and sections instead of finished pages. As a result, the same text can feed this site, the [Separe Journal](/blog), an app or an AI agent, and nobody copies it by hand.\n\n' +
  '## What you can try in this demo\n\n' +
  'This demo is the website of a small web studio. It has [services](/services) with pricing and forms, an [about page](/about) with the team, a blog in English and German, and a [user guide](/guide) for the people who edit it. Open the Studio next to it and change a heading: the preview shows it at once, and the website follows when you publish.\n\n' +
  'Agents work on the same content through the [Model Context Protocol](https://modelcontextprotocol.io). However, an agent never publishes on its own. It writes a draft, and a person reviews the change before it goes live. Every change keeps its author in the history.',
  '## Strukturierte Inhalte für jeden Kanal\n\n' +
  'Separe speichert Ihre Website als strukturierte Inhalte: Felder und Sektionen statt fertiger Seiten. Deshalb kann derselbe Text diese Website, das [Separe Journal](/de/blog), eine App oder einen KI-Agenten versorgen, ohne dass ihn jemand von Hand kopiert.\n\n' +
  '## Was Sie in dieser Demo ausprobieren können\n\n' +
  'Diese Demo ist die Website eines kleinen Webstudios. Sie hat [Leistungen](/de/services) mit Preisen und Formularen, eine Seite [über uns](/de/about) mit dem Team, einen Blog auf Englisch und Deutsch und ein [Benutzerhandbuch](/de/guide) für alle, die sie pflegen. Öffnen Sie daneben das Studio und ändern Sie eine Überschrift: Die Vorschau zeigt es sofort, und die Website folgt, sobald Sie veröffentlichen.\n\n' +
  'Agenten arbeiten über das [Model Context Protocol](https://modelcontextprotocol.io) mit denselben Inhalten. Ein Agent veröffentlicht aber nie selbst. Er schreibt einen Entwurf, und ein Mensch prüft die Änderung, bevor sie live geht. Jede Änderung behält ihre Autorin oder ihren Autor im Verlauf.')

/** About's first section in English; src/cli/seed/showcase.ts adds the German (ABOUT_TEXT_DE) with the page's German title. */
const ABOUT_TEXT = '## About Separe\n\n' +
  'We are a web studio in [Bratislava](https://en.wikipedia.org/wiki/Bratislava): writers, designers and developers who build websites on structured content. Separe is the content platform we use for that work, and this demo is our own website.\n\n' +
  '## How a small web studio works with agents\n\n' +
  'Since 2019 we have launched more than 120 websites, from local shops to a hotel group in five languages. Every project starts with the content, not the colours. First we read what a client has, then we model it, and only then do we design the pages.\n\n' +
  'Agents now draft much of the routine work: alt texts, translations, meta descriptions and first versions of product pages. Still, a person reads every change before it goes live, and the history keeps who did what. Meet the people on the [team page](/about/team), or see [what we offer](/services).\n\n' +
  'We are fourteen people in three countries, and we still work like a small studio: the person who plans your content model also trains your editors. There are no meetings on Wednesdays, and every email gets an answer within a working day.'
export const ABOUT_TEXT_DE = '## Über Separe\n\n' +
  'Wir sind ein Webstudio in [Bratislava](https://de.wikipedia.org/wiki/Bratislava): Autorinnen, Designer und Entwickler, die Websites auf strukturierten Inhalten bauen. Separe ist das Headless-CMS für Agenten, mit dem wir arbeiten, und diese Demo ist unsere eigene Website.\n\n' +
  '## Wie ein kleines Webstudio mit Agenten arbeitet\n\n' +
  'Seit 2019 haben wir mehr als 120 Websites gestartet, vom Laden um die Ecke bis zu einer Hotelgruppe in fünf Sprachen. Jedes Projekt beginnt mit den Inhalten, nicht mit den Farben. Zuerst lesen wir, was ein Kunde hat, dann modellieren wir es, und erst danach gestalten wir die Seiten.\n\n' +
  'Agenten entwerfen heute viel Routinearbeit: Alternativtexte, Übersetzungen, Meta-Beschreibungen und erste Fassungen von Produktseiten. Trotzdem liest ein Mensch jede Änderung, bevor sie live geht. Mehr über die Menschen auf der [Teamseite](/de/about/team) oder bei [unseren Leistungen](/de/services).\n\n' +
  'Wir sind vierzehn Menschen in drei Ländern und arbeiten trotzdem wie ein kleines Studio: Wer Ihr Inhaltsmodell plant, schult auch Ihre Redaktion. Mittwochs gibt es keine Meetings, und jede E-Mail bekommt innerhalb eines Arbeitstags eine Antwort.'

/** Web design's first section; the "Services rewrite" release (src/cli/seed/showcase.ts) changes its first sentence. */
export const WEB_DESIGN_TEXT = 'Fast, accessible sites built from structured content. Our web design starts with what your editors publish every week, not with a mood board.\n\n' +
  '## Web design for the people who edit the site\n\n' +
  'A website lives for years after the launch, and editors keep it alive. Therefore we design a library of sections with them: heroes, features, pricing, questions and forms, each with a few variants. Editors then put new pages together without a developer, and every page stays on brand.\n\n' +
  'Every section is accessible by default. We test it with a keyboard and a screen reader, check the contrast and keep pages fast on a slow phone. The [Web Content Accessibility Guidelines](https://www.w3.org/WAI/standards-guidelines/wcag/) are our checklist, and real content is our test data.\n\n' +
  '## What you get\n\n' +
  'A website, the Studio set up for your content, a library of sections with their variants and a short guide for your editors. You also get the source code in your own repository, so another team can take over if you ever want to. After the launch we stay for two weeks of support, or longer on a support plan.\n\n' +
  'Not sure where to start? [Book a consultation](/services/consultation), or read about our [content strategy](/services/content-strategy) work first.'

const CONTENT_STRATEGY_TEXT = 'A content model, a style guide and a publishing plan your team can keep up. That is what a content strategy should leave behind, long after the workshops are over.\n\n' +
  '## A content strategy in four weeks\n\n' +
  'First we audit what you have: every page, who reads it and who keeps it up to date. Next, in two half-day workshops with your editors, we agree on the content types, the voice and the job each page has to do. Finally, you get a publishing plan with dates, owners and a list of pages to keep, merge or retire.\n\n' +
  'The plan is measurable. We set up the reports with you, so you see which pages work and which ones nobody reads. For the method behind it, the [GOV.UK content design guide](https://www.gov.uk/guidance/content-design) is still the best free read. When the model is ready, our [web design](/services/web-design) team turns it into sections.\n\n' +
  '## Who takes part\n\n' +
  'Your editors, someone from marketing and a developer. The editors matter most: they know which pages people ask about and which ones nobody updates. A developer joins so that the content model is something the website can actually use. We keep the workshops small, with six people at most.'

const CONSULTATION_TEXT = 'Thirty minutes with our team about your website, shop or integration. Pick a topic and a date, and your consultation is booked.\n\n' +
  '## What we talk about\n\n' +
  'Bring one question and your screen. For example: should we move our blog to a headless CMS, how do we translate the shop, or can an agent write our product pages? We answer it, or tell you who can. There are no slides and no sales pitch.\n\n' +
  '## Who you talk to\n\n' +
  'Two people from the team, usually a developer and a writer or designer, picked for your question. They read your website before the call, so you do not need to explain it from the start. Write your question in the form below; one or two sentences are enough. We use it to pick the right people and to read up before we meet. Calls run on Tuesdays and Thursdays between 10:00 and 16:00, Central European time.\n\n' +
  'Afterwards you get a short summary by email with the next steps and links to read. The first consultation is free for new clients, online or at our office in the Old Town. If you prefer to read first, see our [services](/services) and the [web design](/services/web-design) process.'

const METROLOGY_TEXT = 'Calibration of torque wrenches, pressure gauges, calipers and thermometers, with a certificate for every instrument. Our metrology lab in Bratislava works for workshops, labs and factories.\n\n' +
  '## Certificates you can trace\n\n' +
  'Every certificate lists the reference standards we used, the measured values and the uncertainty, so an auditor can trace each result. Our own references are recalibrated every year, and the lab follows [ISO/IEC 17025](https://www.iso.org/ISO-IEC-17025-testing-and-calibration-laboratories.html).\n\n' +
  '## What a calibration includes\n\n' +
  'We check each instrument against our references at several points across its range, in both directions where it matters. If a torque wrench is out of tolerance, we adjust it and measure again, and the certificate shows the values before and after. For a pressure gauge or a thermometer, we tell you how far off it is, so you can decide whether to keep it.\n\n' +
  'Most workshops calibrate once a year; instruments in daily use or in safety-related work need it more often. Send our metrology team the list of your instruments, and we suggest a schedule.\n\n' +
  'Bring your instruments to the back entrance, or order a pick-up with the form below. The standard service takes five working days; express takes one. Questions about a special instrument? [Book a consultation](/services/consultation) first.'

const LEGAL_TEXT = 'The legal pages of the Separe Demo. This legal notice names who runs the site; the [privacy policy](/legal/privacy) and the [terms of use](/legal/terms) explain the rest.\n\n' +
  '## Who runs this site\n\n' +
  'Separe Demo s.r.o., a fictional company, Panská 12, 811 01 Bratislava, Slovakia. Email: hello@example.com. Company ID 00 000 000, VAT ID SK0000000000: sample numbers, like everything else on this site.\n\n' +
  '## Responsibility for content\n\n' +
  'We check our pages carefully. However, this is a demo: the companies, prices and people on it are invented, and the content changes whenever the demo is seeded again. We are not responsible for the websites we link to.'

const PRIVACY_TEXT = 'We collect only what a form asks for and keep it for 12 months. Ask us to delete it at any time. This privacy policy explains what that means in practice.\n\n' +
  '## What we collect\n\n' +
  'When you send a form, we store what you typed in it: usually your name, your email address and your message. A job application can also include a CV. We do not use tracking cookies, and the website statistics count visits without storing IP addresses. Submissions are stored on our own server in the European Union; we never sell them or share them with advertisers.\n\n' +
  '## Why, and for how long\n\n' +
  'We use your details only to answer you, to handle an order or to consider your application. The legal basis is your consent or a contract with you, under the [GDPR](https://gdpr-info.eu/). Form submissions are deleted after 12 months, job applications after six months.\n\n' +
  '## Your rights\n\n' +
  'You can ask what we store about you, have it corrected or deleted, and withdraw your consent at any time. Write to hello@example.com. If you think we handle your data wrongly, you can complain to the Slovak data protection authority. See also the [terms of use](/legal/terms).'

const TERMS_TEXT = 'The demo content is sample text. Do not rely on it. These terms of use apply to everyone who visits the Separe Demo or the [Separe Journal](/blog).\n\n' +
  '## Using the content\n\n' +
  'You may read, link to and quote the pages for your own projects. The pictures are drawn by the demo seed or come from [Pexels](https://www.pexels.com/license/), credited in the media library, and the sample video is a CC0 clip from [MDN](https://developer.mozilla.org/) or a Pexels clip. Prices, offers and people on this site are invented, so nothing here is an offer to sell.\n\n' +
  '## Forms and accounts\n\n' +
  'Do not send real personal data through the forms: the demo is reset often. We may change these terms when the demo changes. The [privacy policy](/legal/privacy) explains how we handle what you send.'

const OPEN_POSITIONS_TEXT = 'Open positions at Separe: we are hiring a content designer (remote, Central European time). Write to hello@example.com, or apply with the form below.\n\n' +
  '## Content designer (remote)\n\n' +
  'You shape how our clients\' websites speak. You write and edit page copy, build content models with our developers and set up the style guides that editors keep using after the launch. Moreover, you review the drafts our agents write and teach them each client\'s voice. In a typical week you might write a product page with a client, turn a workshop into a content model and review twenty pages an agent translated.\n\n' +
  'You are a good fit if you have written for the web for three years or more, like structure as much as words, and explain your choices in plain language. German is a plus, because many of our clients are in Austria and Germany.\n\n' +
  '## What we offer\n\n' +
  'A salary from €3,800 a month, four focus days a week and a learning budget of €1,500 a year. You can work from home or from our office in the Old Town, with a laptop of your choice. The hiring process takes about three weeks and includes a paid trial day. Read more on the [careers page](/about/careers), or meet the [team](/about/team) first.'

/** TES-558: the field notebook page (a ProductGroup in the SEO plugin's structured data). */
const FIELD_NOTEBOOK_TEXT = 'The Separe field notebook is the one we hand out at our workshops: 120 dotted pages for workshop notes, content models and the first sketch of a page. ' +
  'Readers rate the field notebook 4.7 out of 5, from 23 ratings.\n\n' +
  '## Sizes and colours\n\n' +
  'A5 in navy or sand costs €18. A6 in navy costs €12 and is sold out until January. Every field notebook has a stitched spine that lies flat, a ribbon and a pocket in the back cover for sticky notes.\n\n' +
  '## Why dotted pages\n\n' +
  'Dots guide a line without boxing it in. Moreover, they work for boxes and arrows as well as for handwriting, so one field notebook covers a content model in the morning and the meeting notes in the afternoon. ' +
  'The paper takes a fineliner without bleeding through, and the pages are numbered, so a sketch is easy to find again.\n\n' +
  '## Delivery\n\n' +
  'Delivery is free within the EU and takes three to five working days. Ask for a bulk price when you order twenty or more for a workshop. This is demo content: the notebook is a sample product.'

/**
 * TES-555: the Blocks kit pricing table (examples/plugins/blocks-kit) on Services › Content strategy, a section type from
 * a plugin. Its fields are not localized: the page shows it in English in every language.
 */
export const CONTENT_STRATEGY_PRICING = {
  _type: 'kitPricingTable', _key: 'content-strategy-pricing', variant: 'cards', currency: 'EUR',
  heading: 'Content strategy packages', intro: 'Start with an audit. Keep a strategist on call when the plan should keep up with your site.',
  plans: [
    { _type: 'kitPlan', _key: 'audit', name: 'Content audit', price: 1900, period: 'once', description: 'Two half-day workshops and a list of pages to keep, merge or retire.',
      features: ['Content inventory', 'Content model', 'Style guide'], buttonLabel: 'Request a quote', link: '/services#form-quoteRequest' },
    { _type: 'kitPlan', _key: 'retainer', name: 'Retainer', price: 900, period: 'month', description: 'A strategist for your editors, a few hours every week.', featured: true,
      features: ['Monthly report', 'Publishing plan', 'Editor training'], buttonLabel: 'Book a consultation', link: '/services/consultation' },
    { _type: 'kitPlan', _key: 'team', name: 'Several sites', period: 'year', description: 'One content model and style guide for a group of brands or clients.',
      features: ['Shared content model', 'Training per brand', 'A named contact'], buttonLabel: 'Talk to us', link: '/contact' },
  ],
}

/** The sections of every page the seed creates, by page id. `blocksKit`: with the Blocks kit section (the plugin is on). */
export function demoPageSections(m: PageMedia, logos: { key: string; name: string; url: string }[], opts: { blocksKit?: boolean } = {}): Record<string, Record<string, unknown>[]> {
  const logoItems = logos.map((l) => ({ _type: 'logo', _key: l.key, name: l.name, url: l.url, image: m.logo(l.key) }))
  return {
    home: [
      // Field-level translation: every text of the front page in English and German (/de).
      { _type: 'hero', variant: 'split', eyebrow: L('Content platform and headless CMS', 'Content-Plattform und Headless-CMS'),
        heading: L('Structured content for any website', 'Strukturierte Inhalte für jede Website'),
        subheading: L('Model your content once, write it with people and agents, and publish it to every site and language from one Studio.', 'Inhalte einmal modellieren, mit Menschen und Agenten schreiben und aus einem Studio auf jeder Website und in jeder Sprache veröffentlichen.'),
        image: m.img('studio'), cta: cta('/blog', 'Read the blog', 'Zum Blog'), secondary: cta('/demo', 'What this demo shows', 'Was diese Demo zeigt') },
      { _type: 'logoStrip', variant: 'row', heading: L('Teams in twelve countries publish with us', 'Teams in zwölf Ländern veröffentlichen mit uns'), logos: logoItems },
      { _type: 'features', variant: 'grid', eyebrow: L('What you get', 'Was Sie bekommen'), heading: L('Why Separe', 'Warum Separe'),
        intro: L('One content model for every website, and the tools your editors, developers and agents need around it.', 'Ein Inhaltsmodell für jede Website und die Werkzeuge, die Redaktion, Entwicklung und Agenten drumherum brauchen.'), items: [
          feature('layers', L('Dynamic schemas', 'Dynamische Schemas'), L('Change the content model at runtime.', 'Das Inhaltsmodell im laufenden Betrieb ändern.')),
          feature('bot', L('Agent ready', 'Bereit für Agenten'), L('MCP server and self-describing API.', 'MCP-Server und eine API, die sich selbst beschreibt.')),
          feature('code', L('Your database', 'Ihre Datenbank'), L('Store content in SQLite or Postgres, media on disk or in S3.', 'Inhalte in SQLite oder Postgres, Medien auf der Festplatte oder in S3.')),
          feature('languages', L('Every language', 'Jede Sprache'), L('Translate per field or per document, with fallbacks.', 'Pro Feld oder pro Dokument übersetzen, mit Rückfallsprache.')),
          feature('image', L('Media that fits', 'Passende Medien'), L('Crops, hotspots, video, audio and alt text in one library.', 'Zuschnitte, Fokuspunkte, Video, Audio und Alternativtext in einer Mediathek.')),
          feature('shield', L('Safe publishing', 'Sicher veröffentlichen'), L('Drafts, releases, history and a person who says yes.', 'Entwürfe, Releases, Verlauf und ein Mensch, der zustimmt.')),
        ] },
      { _type: 'mediaText', variant: 'image', eyebrow: L('The Studio', 'Das Studio'), heading: L('Write, preview and publish in one place', 'Schreiben, prüfen und veröffentlichen an einem Ort'),
        text: L('Editors fill in fields, not templates. The preview shows the page as visitors will see it, and every change waits as a draft until someone publishes it.', 'Die Redaktion füllt Felder aus, keine Vorlagen. Die Vorschau zeigt die Seite so, wie Besucher sie sehen, und jede Änderung wartet als Entwurf, bis jemand sie veröffentlicht.'),
        points: { en: ['Sections with previews and presets', 'Live preview and visual editing', 'Schedule pages, or whole releases'], de: ['Sektionen mit Vorschau und Vorlagen', 'Live-Vorschau und visuelles Bearbeiten', 'Seiten oder ganze Releases planen'] },
        image: m.img('pages'), cta: cta('/guide', 'Read the user guide', 'Zum Benutzerhandbuch') },
      { _type: 'stats', variant: 'band', eyebrow: L('This demo', 'Diese Demo'), heading: L('One project, two websites', 'Ein Projekt, zwei Websites'), items: [
        stat('2', L('Websites', 'Websites'), L('The Separe Demo and the Separe Journal share the content.', 'Die Separe Demo und das Separe Journal teilen sich die Inhalte.')),
        stat('2', L('Languages', 'Sprachen'), L('Two languages, with fallbacks.', 'Zwei Sprachen, mit Rückfallsprache.')),
        stat('7', L('Forms', 'Formulare'), L('Every submission lands in the Studio, private to the team.', 'Jede Einsendung landet im Studio, nur für das Team.')),
        stat('16', L('Section types', 'Sektionstypen'), L('From a hero to a pricing table.', 'Vom Hero bis zur Preistabelle.')),
      ] },
      { _type: 'features', variant: 'list', eyebrow: L('Three steps', 'Drei Schritte'), heading: L('How it works', 'So funktioniert es'), items: [
        { _type: 'feature', title: L('Model your content', 'Inhalte modellieren'), text: L('Define types in the Studio or let an agent do it.', 'Typen im Studio anlegen oder einen Agenten das erledigen lassen.') },
        { _type: 'feature', title: L('Write and publish', 'Schreiben und veröffentlichen'), text: L('Drafts autosave; publishing makes them live.', 'Entwürfe speichern sich selbst; mit dem Veröffentlichen gehen sie live.') },
        { _type: 'feature', title: L('Query from Next.js', 'Abfragen aus Next.js'), text: L('GROQ-lite with cache tags and webhooks.', 'GROQ-lite mit Cache-Tags und Webhooks.') },
      ] },
      // The front page's text (the SEO analysis reads Portable Text, not the sections' plain strings).
      { _type: 'richText', _key: 'home-text', content: HOME_TEXT },
      { _type: 'quotes', variant: 'grid', eyebrow: L('From our clients', 'Von unseren Kunden'), heading: L('What editors say', 'Was Redaktionen sagen'), items: [
        { _type: 'quote', text: L('We moved three brand sites into one project in a month. The editors noticed only that publishing got faster.', 'Wir haben drei Marken-Websites in einem Monat in ein Projekt umgezogen. Die Redaktion hat nur gemerkt, dass Veröffentlichen schneller geht.'), name: 'Petra Hudák', role: L('Head of content, Kestrel', 'Leiterin Content, Kestrel'), avatar: m.img('face-petra') },
        { _type: 'quote', text: L('Our agent drafts the product pages and a person approves them. Nothing goes live by accident.', 'Unser Agent entwirft die Produktseiten, ein Mensch gibt sie frei. Nichts geht aus Versehen live.'), name: 'Tomas Berger', role: L('Developer, Northwind', 'Entwickler, Northwind'), avatar: m.img('face-tomas') },
        { _type: 'quote', text: L('Translators work in the Studio next to the English text. We stopped emailing spreadsheets.', 'Übersetzer arbeiten im Studio direkt neben dem englischen Text. Tabellen per E-Mail gibt es nicht mehr.'), name: 'Nadia Okoro', role: L('Localization lead, Halcyon Hotels', 'Leiterin Lokalisierung, Halcyon Hotels'), avatar: m.img('face-nadia') },
      ] },
      // Hidden demo section: kept in the document, skipped by separe::visible().
      { _type: 'richText', _hidden: true, content: { en: '## Launch notes\n\nThis section is **hidden**. Show it again with the eye icon in the Studio.' } },
      { _type: 'callToAction', variant: 'banner', heading: L('Ready to build?', 'Bereit loszulegen?'), text: L('Seed a project, connect an agent and ship.', 'Projekt anlegen, Agenten verbinden und live gehen.'),
        primary: cta('/blog', 'Read the blog', 'Zum Blog'), secondary: { label: { en: 'GitHub' }, href: 'https://github.com' } },
      // Scheduled demo section: only visible during the window.
      { _type: 'callToAction', variant: 'card', heading: L('Holiday offer', 'Angebot zu den Feiertagen'), text: L('Shown only in December.', 'Nur im Dezember zu sehen.'), _visibleFrom: '2026-12-01T00:00:00Z', _visibleUntil: '2027-01-01T00:00:00Z' },
    ],
    about: [
      // src/cli/seed/showcase.ts adds the German text of this section (by its key) with the page's German title and SEO.
      { _type: 'richText', _key: 'about-text', content: { en: ABOUT_TEXT } },
      { _type: 'stats', variant: 'row', heading: L('The team in numbers', 'Das Team in Zahlen'), items: [
        stat('2019', L('Founded in Bratislava', 'Gegründet in Bratislava')),
        stat('14', L('People in three countries', 'Menschen in drei Ländern')),
        stat('120+', L('Websites launched', 'Gestartete Websites')),
        stat('9', L('Languages we publish in', 'Sprachen, in denen wir veröffentlichen')),
      ] },
      { _type: 'steps', variant: 'timeline', eyebrow: L('Since 2019', 'Seit 2019'), heading: L('Our story', 'Unsere Geschichte'), items: [
        step(L('2019'), L('A studio of three', 'Ein Studio zu dritt'), L('Ada, Mira and Sam build their first websites for local shops.', 'Ada, Mira und Sam bauen ihre ersten Websites für Läden in der Stadt.')),
        step(L('2021'), L('Our first multilingual site', 'Die erste mehrsprachige Website'), L('A hotel group in five languages, with one content model.', 'Eine Hotelgruppe in fünf Sprachen, mit einem Inhaltsmodell.')),
        step(L('2024'), L('Agents join the team', 'Agenten kommen ins Team'), L('Agents draft, people review. Every change keeps its history.', 'Agenten entwerfen, Menschen prüfen. Jede Änderung behält ihren Verlauf.')),
        step(L('2026'), L('Content Summit', 'Content Summit'), L('Our first conference, in Bratislava on December 3.', 'Unsere erste Konferenz, am 3. Dezember in Bratislava.')),
      ] },
      { _type: 'mediaText', variant: 'video', reverse: true, eyebrow: L('How we work', 'Wie wir arbeiten'), heading: L('We slow down before we build', 'Erst hinschauen, dann bauen'),
        text: L('A good website starts with looking closely: at the content you have, the people who keep it up to date and the visitors who read it.', 'Eine gute Website beginnt mit genauem Hinsehen: auf die Inhalte, die es gibt, die Menschen, die sie pflegen, und die Besucher, die sie lesen.'),
        points: { en: ['A content audit before the first sketch', 'Editors in every workshop', 'A launch plan your team can keep up'], de: ['Ein Inhalts-Audit vor der ersten Skizze', 'Die Redaktion in jedem Workshop', 'Ein Launch-Plan, den das Team schafft'] },
        image: m.img('flower'), clip: m.clip({ poster: m.img('flower') }) },
      { _type: 'features', variant: 'grid', heading: L('What we value', 'Was uns wichtig ist'), items: [
        feature('heart', L('Plain words', 'Einfache Worte'), L('We write so that anyone can read it.', 'Wir schreiben so, dass es alle lesen können.')),
        feature('users', L('Editors first', 'Die Redaktion zuerst'), L('A site is only as good as the people who keep it.', 'Eine Website ist so gut wie die Menschen, die sie pflegen.')),
        feature('clock', L('Time to think', 'Zeit zum Nachdenken'), L('No meetings on Wednesdays.', 'Mittwochs keine Meetings.')),
      ] },
      { _type: 'quotes', variant: 'single', items: [
        { _type: 'quote', text: L('Content is a product. Treat it like one, and the website follows.', 'Inhalt ist ein Produkt. Wer ihn so behandelt, bekommt die Website dazu.'), name: 'Ada Lovelace', role: L('Editor', 'Redakteurin'), avatar: m.img('face-ada') },
      ] },
      { _type: 'callToAction', variant: 'card', heading: L('Work with us', 'Arbeiten Sie mit uns'), text: L('We are hiring a content designer.', 'Wir suchen einen Content-Designer.'),
        primary: cta('/about/careers', 'See careers', 'Karriere'), secondary: cta('/about/team', 'Meet the team', 'Das Team') },
    ],
    team: [
      { _type: 'hero', variant: 'centered', eyebrow: L('About', 'Über uns'), heading: L('The people behind the work', 'Die Menschen hinter der Arbeit'),
        subheading: L('Writers, designers, developers and a translator, in Bratislava and remote across Central Europe. Agents draft; we decide.', 'Autorinnen, Designer, Entwickler und eine Übersetzerin, in Bratislava und remote in Mitteleuropa. Agenten entwerfen, wir entscheiden.') },
      { _type: 'team', variant: 'grid', heading: L('The team', 'Das Team'), people: ['ada-lovelace', 'mira-novak', 'amara-mensah', 'kenji-watanabe', 'leo-park', 'sofia-herrera', 'sam-okafor', 'lena-brandt', 'anna-schmid', 'grace-hopper'].map(ref) },
      { _type: 'location', eyebrow: L('Visit us', 'Besuchen Sie uns'), heading: L('Our office in the Old Town', 'Unser Büro in der Altstadt'), ...OFFICE,
        intro: L('Five minutes from Michael\'s Gate. Ring the bell on the second floor.', 'Fünf Minuten vom Michaelertor. Klingeln Sie im zweiten Stock.'),
        hours: L('Monday to Thursday, 9:00 to 17:00. Fridays by appointment.', 'Montag bis Donnerstag, 9:00 bis 17:00. Freitags nach Vereinbarung.'), image: m.img('oldtown'),
        cta: cta('/contact', 'Get in touch', 'Kontakt') },
    ],
    careers: [
      // The hero's video background: the CC0 clip behind the headline; its poster is what visitors who prefer less motion see.
      { _type: 'hero', variant: 'video', eyebrow: { en: 'Careers' }, heading: { en: 'Work that takes a closer look' },
        subheading: { en: 'We are a team of fourteen that writes, designs and builds websites. See the open positions below.' },
        image: m.img('flower'), clip: m.clip({ poster: m.img('flower') }), cta: cta('/about/careers/open-positions', 'See the open positions') },
      { _type: 'features', variant: 'grid', eyebrow: { en: 'Working here' }, heading: { en: 'Why people stay' }, items: [
        feature('globe', { en: 'Remote or in Bratislava' }, { en: 'Work from home in Central European time, or from the Old Town office.' }),
        feature('book', { en: 'A learning budget' }, { en: '€1,500 a year for books, courses and conferences.' }),
        feature('clock', { en: 'Four focus days' }, { en: 'Meetings on Mondays only; the rest of the week is for the work.' }),
        feature('laptop', { en: 'Good tools' }, { en: 'A laptop of your choice and the software you ask for.' }),
      ] },
      { _type: 'steps', variant: 'steps', heading: { en: 'How we hire' }, intro: { en: 'Three weeks from your first message to an offer, and an answer at every step.' }, items: [
        step({ en: 'Day 1' }, { en: 'Write to us' }, { en: 'Your CV or a link, and a few lines on why.' }),
        step({ en: 'Week 1' }, { en: 'A short call' }, { en: 'Thirty minutes with two people from the team.' }),
        step({ en: 'Week 2' }, { en: 'A paid trial day' }, { en: 'A real task, with us, paid at the full day rate.' }),
        step({ en: 'Week 3' }, { en: 'An offer' }, { en: 'Or honest feedback on why not.' }),
      ] },
      { _type: 'gallery', display: 'grid', images: [
        { ...m.img('workshop', { hotspot: { x: 0.45, y: 0.5, width: 0.8, height: 0.8 } }), _key: 'workshop', caption: 'Workshop day: three laptops and too many sticky notes' },
        { ...m.img('oldtown'), _key: 'oldtown', caption: 'The office, five minutes from Michael\'s Gate' },
        { ...m.img('hall', { crop: { top: 0.05, bottom: 0.25, left: 0.1, right: 0.1 } }), _key: 'hall', caption: 'Rehearsing for the Content Summit' },
        { ...m.img('mountains'), _key: 'mountains', caption: 'The team trip to the High Tatras' },
      ] },
      { _type: 'faq', variant: 'stacked', heading: { en: 'Questions about working here' }, items: [
        q({ en: 'Can I work fully remote?' }, { en: 'Yes, from anywhere within two hours of Central European time.' }),
        q({ en: 'Do you hire juniors?' }, { en: 'Once a year, in spring, with a mentor for the first six months.' }),
        q({ en: 'Which languages do I need?' }, { en: 'English for the team. German helps with our clients in Austria and Germany but is not required.' }),
      ] },
      { _type: 'callToAction', variant: 'banner', heading: { en: 'See the open positions' }, text: { en: 'One opening right now: a content designer.' }, primary: cta('/about/careers/open-positions', 'Open positions') },
    ],
    'open-positions': [
      { _type: 'richText', content: { en: OPEN_POSITIONS_TEXT } },
    ],
    // TES-558: the ProductGroup page: the variants, prices and rating its structured data states.
    'field-notebook': [
      { _type: 'richText', content: { en: FIELD_NOTEBOOK_TEXT } },
    ],
    services: [
      { _type: 'hero', variant: 'centered', eyebrow: { en: 'Services' }, heading: { en: 'Websites from the first sketch to the editorial workflow' },
        subheading: { en: 'We design and build websites on structured content, and set up the publishing your team will actually use.' },
        cta: cta('/services#form-quoteRequest', 'Request a quote'), secondary: cta('/services/consultation', 'Book a consultation') },
      { _type: 'features', variant: 'grid', heading: { en: 'What we do' }, items: [
        feature('pen', { en: 'Web design' }, { en: 'Fast, accessible sites built from structured content.' }),
        feature('search', { en: 'Content strategy' }, { en: 'A content model, a style guide and a publishing plan.' }),
        feature('calendar', { en: 'Consultations' }, { en: 'Thirty minutes about your website, shop or integration.' }),
        feature('gauge', { en: 'Metrology' }, { en: 'Calibration of torque wrenches, gauges, calipers and thermometers.' }),
      ] },
      { _type: 'pricing', eyebrow: { en: 'Packages' }, heading: { en: 'Pricing' }, intro: { en: 'Fixed prices for the common cases. Anything bigger starts with a consultation.' }, plans: [
        { _type: 'plan', name: { en: 'Starter site' }, price: '€2,900', unit: { en: 'one-off' }, text: { en: 'A company site of up to ten pages.' },
          features: { en: ['Design from our section library', 'English and one more language', 'Contact form and newsletter', 'Two weeks of support'] }, cta: cta('/services#form-quoteRequest', 'Ask for a quote') },
        { _type: 'plan', name: { en: 'Growth' }, price: '€7,500', unit: { en: 'one-off' }, text: { en: 'A site with a blog, a page builder and an editorial workflow.' }, featured: true,
          features: { en: ['A content model for your team', 'Up to five languages', 'Blog, topics and search', 'Training for your editors', 'Three months of support'] }, cta: cta('/services#form-quoteRequest', 'Ask for a quote') },
        { _type: 'plan', name: { en: 'Custom' }, price: 'From €12,000', text: { en: 'Several sites, integrations and agents that draft with your team.' },
          features: { en: ['Several sites in one project', 'Integrations and webhooks', 'Agent policies and approvals', 'A support plan'] }, cta: cta('/services/consultation', 'Book a consultation') },
      ], note: { en: 'Prices exclude VAT. Sample prices: this is demo content.' }, download: m.file('priceList') },
      { _type: 'quotes', variant: 'single', items: [
        { _type: 'quote', text: { en: 'They asked about our editors before they asked about colours. The site is still easy to run two years later.' }, name: 'Nadia Okoro', role: { en: 'Localization lead, Halcyon Hotels' }, avatar: m.img('face-nadia') },
      ] },
      { _type: 'faq', variant: 'split', eyebrow: { en: 'Before you ask' }, heading: { en: 'Questions about our services' }, items: [
        q({ en: 'How long does a website take?' }, { en: 'A starter site takes four to six weeks; a growth site eight to twelve.' }),
        q({ en: 'Can we edit the site ourselves?' }, { en: 'Yes. You get the Studio, a user guide and a training session for your editors.' }),
        q({ en: 'Do you host the site?' }, { en: 'We deploy to your hosting or ours. The content can live in a database or in your git repository.' }),
        q({ en: 'What about the metrology lab?' }, { en: 'It is a separate service with its own price list. See Metrology.' }),
      ] },
    ],
    'web-design': [
      // src/cli/seed/showcase.ts: the "Services rewrite" release changes this section's text (by its key).
      { _type: 'richText', _key: 'web-design-text', content: { en: WEB_DESIGN_TEXT } },
      { _type: 'mediaText', _key: 'lookbook', variant: 'image', heading: { en: 'Pages your editors assemble themselves' },
        text: { en: 'We design a library of sections for your brand. Editors put pages together from them, and every page stays on brand.' },
        points: { en: ['Sections with variants and presets', 'Accessible by default', 'Fast on a slow phone'] },
        // TES-573: a lookbook of the section library: each point on the picture links to a page that uses that section.
        image: { ...m.img('pages'), points: [
          { _type: 'imagePoint', _key: 'hero', x: 0.36, y: 0.25, ref: ref('home'), label: { en: 'A split hero, as on the home page' } },
          { _type: 'imagePoint', _key: 'cards', x: 0.5, y: 0.55, ref: ref('services'), label: { en: 'Feature cards, as on Services' } },
          { _type: 'imagePoint', _key: 'cta', x: 0.36, y: 0.79, ref: ref('careers'), label: { en: 'A call to action, as on Careers' } },
          { _type: 'imagePoint', _key: 'list', x: 0.76, y: 0.39, href: '/guide', label: { en: 'Editors pick sections from a list' } },
        ] } },
      { _type: 'steps', variant: 'steps', heading: { en: 'From sketch to launch' }, items: [
        step({ en: 'Weeks 1-2' }, { en: 'Content first' }, { en: 'An audit of what you have and a content model.' }),
        step({ en: 'Weeks 3-4' }, { en: 'Design' }, { en: 'Sections and pages, tested with real content.' }),
        step({ en: 'Weeks 5-8' }, { en: 'Build' }, { en: 'The site, the Studio and the forms.' }),
        step({ en: 'Week 9' }, { en: 'Launch' }, { en: 'Redirects, analytics and a training day.' }),
      ] },
      { _type: 'gallery', display: 'carousel', images: [
        { ...m.img('studio'), _key: 'studio', caption: 'The Studio next to the website' },
        { ...m.img('pages'), _key: 'pages', caption: 'A page built from sections' },
        { ...m.img('chart'), _key: 'chart', caption: 'Analytics after the launch' },
      ] },
    ],
    'content-strategy': [
      { _type: 'richText', content: { en: CONTENT_STRATEGY_TEXT } },
      { _type: 'stats', variant: 'row', heading: { en: 'What a content audit finds' }, intro: { en: 'Averages from our last twenty audits.' }, items: [
        stat('38 %', { en: 'Pages nobody visited in a year' }), stat('4', { en: 'Ways to write the same date' }), stat('11', { en: 'Days from draft to published' }),
      ] },
      ...(opts.blocksKit ? [CONTENT_STRATEGY_PRICING] : []),
      { _type: 'mediaText', variant: 'image', reverse: true, heading: { en: 'A plan you can measure' }, text: { en: 'We set up the reports with you, so you see which pages work and which ones to retire.' }, image: m.img('chart'), cta: cta('/services/consultation', 'Book a consultation') },
      { _type: 'faq', variant: 'stacked', heading: { en: 'Questions' }, items: [
        q({ en: 'What do we get?' }, { en: 'A content model, a style guide, a publishing plan and a list of pages to keep, merge or retire.' }),
        q({ en: 'Who takes part?' }, { en: 'Your editors, someone from marketing and a developer, for two half-day workshops.' }),
      ] },
    ],
    consultation: [
      { _type: 'richText', content: { en: CONSULTATION_TEXT } },
      { _type: 'mediaText', variant: 'image', heading: { en: 'Thirty minutes, no slides' }, text: { en: 'Bring a question and your screen. We answer it, or tell you who can.' },
        points: { en: ['Online or at our office', 'In English or German', 'A short summary by email afterwards'] }, image: m.img('workshop') },
      { _type: 'location', heading: { en: 'Or come to the office' }, ...OFFICE, hours: { en: 'Consultations on Tuesdays and Thursdays, 10:00 to 16:00.' } },
    ],
    metrology: [
      { _type: 'richText', content: { en: METROLOGY_TEXT } },
      { _type: 'features', variant: 'grid', heading: { en: 'What we calibrate' }, items: [
        feature('wrench', { en: 'Torque wrenches' }, { en: '1 to 1,000 N·m, both directions.' }),
        feature('gauge', { en: 'Pressure gauges' }, { en: 'Up to 700 bar, analogue and digital.' }),
        feature('check', { en: 'Calipers and micrometers' }, { en: 'Length up to 1 m.' }),
        feature('zap', { en: 'Thermometers' }, { en: '−40 to 650 °C, with probes.' }),
      ] },
      { _type: 'pricing', heading: { en: 'Calibration prices' }, plans: [
        { _type: 'plan', name: { en: 'Standard' }, price: '€38', unit: { en: 'per instrument' }, features: { en: ['Certificate in five working days', 'Pick-up in Bratislava'] }, cta: cta('/services/metrology#form-metrologyOrder', 'Order') },
        { _type: 'plan', name: { en: 'Express' }, price: '€59', unit: { en: 'per instrument' }, featured: true, features: { en: ['Certificate in one working day', 'Pick-up and delivery'] }, cta: cta('/services/metrology#form-metrologyOrder', 'Order') },
      ], note: { en: 'Volume prices from ten instruments. Sample prices: this is demo content.' } },
      { _type: 'location', heading: { en: 'Drop off your instruments' }, ...OFFICE, hours: { en: 'Monday to Friday, 8:00 to 15:00, at the back entrance.' } },
    ],
    // The legal pages' text (before, the one-line text of DEMO_PAGES).
    legal: [{ _type: 'richText', content: { en: LEGAL_TEXT } }],
    privacy: [{ _type: 'richText', content: { en: PRIVACY_TEXT } }],
    terms: [{ _type: 'richText', content: { en: TERMS_TEXT } }],
    'home-blog': [
      { _type: 'hero', heading: { en: 'The Separe Journal' }, subheading: L('Notes on content, agents and the web.', 'Notizen zu Inhalten, Agenten und dem Web.'), image: m.img('notebook'), cta: cta('/blog', 'Read the posts', 'Zu den Beiträgen') },
      { _type: 'podcast', eyebrow: L('Podcast', 'Podcast'), heading: L('Separe Sessions, episode 1', 'Separe Sessions, Folge 1'),
        text: L('Structured content in plain words: what a content model is, and why agents need one.', 'Strukturierte Inhalte, einfach erklärt: was ein Inhaltsmodell ist und warum Agenten eines brauchen.'),
        episode: m.audio('Separe Sessions 1: structured content in plain words', { cover: m.img('podcast'), chapters: [
          { _type: 'audioChapter', _key: 'c1', start: 0, title: 'Welcome' }, { _type: 'audioChapter', _key: 'c2', start: 1, title: 'What a content model is' }, { _type: 'audioChapter', _key: 'c3', start: 2, title: 'Agents and drafts' },
        ] }), cta: cta('/blog/separe-sessions-1', 'Show notes', 'Shownotes') },
      // TES-462: the embed section (the built-in embed type): a link to a page, shown as a card. Stored as the Studio
      // stores it after resolving the URL, so the seed fetches nothing.
      { _type: 'embed', url: 'https://www.w3.org/TR/WCAG22/', provider: 'w3.org', title: 'Web Content Accessibility Guidelines (WCAG) 2.2' },
      { _type: 'callToAction', variant: 'card', heading: L('Write for the Journal', 'Schreiben Sie für das Journal'), text: L('We publish guest posts about content, design and the web.', 'Wir veröffentlichen Gastbeiträge über Inhalte, Design und das Web.'), primary: cta('/contact', 'Pitch a post', 'Beitrag vorschlagen') },
    ],
  }
}
