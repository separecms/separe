// The Demo site's SEO texts, so the SEO plugin's site audit on a fresh demo shows a believable,
// strong result: meta titles of a good width, meta descriptions of 120–156 characters and a focus keyphrase per page,
// post, topic and category, in English and (where the content is translated) German. A few pages keep honest suggestions on
// purpose: three topics have no SEO texts yet, the front pages use the site's title template, and some slugs do not
// contain their keyphrase. The longer copy the analysis reads lives with the pages (./demo-pages.ts) and posts.

type Text = Record<string, string>
/** The `seo` value of a field-level type (pages, topics, categories): every text per language. */
export interface PageSeo { metaTitle?: Text; metaDescription: Text; focusKeyphrase: Text; jsonLd?: Record<string, unknown>[] }

/**
 * TES-589: the opening on *Open positions* as `JobPosting` JSON-LD (the SEO plugin's preset). The dates follow the seed
 * time, so the posting never shows as expired in the site audit.
 */
const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10)
const JOB_POSTING = {
  _key: 'content-designer', _type: 'seoJsonLd', preset: 'JobPosting', name: 'Content designer (remote)',
  description: 'Write and edit page copy, build content models with our developers and review the drafts our agents write. Remote, within two hours of Central European time.',
  datePosted: day(-7), validThrough: day(60), employmentType: ['FULL_TIME'], remote: true, country: 'SK',
  salaryMin: 3800, priceCurrency: 'EUR', salaryUnit: 'MONTH', directApply: true, identifier: 'DEMO-JOB-1',
}

/**
 * TES-558: the field notebook (a main-site page) as a `ProductGroup` with variants and its rating (the SEO plugin's
 * preset). The page's text states the sizes, colours, prices and the rating, so the markup matches what readers see.
 */
const FIELD_NOTEBOOK = {
  _key: 'field-notebook', _type: 'seoJsonLd', preset: 'ProductGroup', productGroupID: 'FN', brand: 'Separe Demo', priceCurrency: 'EUR',
  variesBy: ['size', 'color'], ratingValue: 4.7, ratingCount: 23, bestRating: 5,
  variants: [
    { _key: 'a5-navy', _type: 'seoProductVariant', name: 'Field notebook, A5, navy', sku: 'FN-A5-NAVY', size: 'A5', color: 'navy', price: 18, availability: 'InStock' },
    { _key: 'a5-sand', _type: 'seoProductVariant', name: 'Field notebook, A5, sand', sku: 'FN-A5-SAND', size: 'A5', color: 'sand', price: 18, availability: 'InStock' },
    { _key: 'a6-navy', _type: 'seoProductVariant', name: 'Field notebook, A6, navy', sku: 'FN-A6-NAVY', size: 'A6', color: 'navy', price: 12, availability: 'OutOfStock' },
  ],
}

const L = (en: string, de?: string): Text => (de ? { en, de } : { en })
const seo = (title: Text | null, description: Text, keyphrase: Text): PageSeo => ({ ...(title ? { metaTitle: title } : {}), metaDescription: description, focusKeyphrase: keyphrase })

/**
 * The pages' SEO, by page id. The two front pages have no meta title: their title is the site name and tagline
 * (`{siteName} · {tagline}`), which is what search engines show for a homepage.
 */
export const PAGE_SEO: Record<string, PageSeo> = {
  home: seo(null,
    L('Separe Demo shows structured content at work: pages built from sections, a blog in two languages, forms, media and agents that draft for people.',
      'Die Separe Demo zeigt strukturierte Inhalte in Aktion: Seiten aus Sektionen, ein Blog in zwei Sprachen, Formulare, Medien und Agenten mit Entwürfen.'),
    L('structured content', 'strukturierte Inhalte')),
  about: seo(L('About us: the web studio behind the Separe Demo', 'Über uns: das Webstudio hinter der Separe Demo'),
    L('We are a web studio in Bratislava that builds websites on structured content, and writes, reviews and publishes them with people and AI agents.',
      'Wir sind ein Webstudio in Bratislava. Wir bauen Websites auf strukturierten Inhalten und schreiben, prüfen und veröffentlichen sie mit KI-Agenten.'),
    L('web studio', 'Webstudio')),
  team: seo(L('Our team: writers, designers and developers', 'Unser Team: Autorinnen, Designer und Entwickler'),
    L('Meet the team behind the Separe Demo: writers, designers, developers and translators, in Bratislava and remote across Central Europe.',
      'Lernen Sie das Team hinter der Separe Demo kennen: Autorinnen, Designer, Entwickler und Übersetzerinnen, in Bratislava und remote in Mitteleuropa.'),
    L('team', 'Team')),
  careers: seo(L('Careers at Separe: content, design and code jobs'),
    L('Careers at a small web studio: remote or in Bratislava, four focus days a week, a learning budget and a hiring process that takes three weeks.'),
    L('careers')),
  'open-positions': { ...seo(L('Open positions: content designer (remote)'),
    L('Our open positions: we are hiring a content designer to write, model and review content with our team, remote in Central European time.'),
    L('open positions')), jsonLd: [JOB_POSTING] },
  services: seo(L('Services: web design, content strategy and metrology'),
    L('Our services: web design on structured content, content strategy, consultations and a calibration lab, with fixed prices for the common cases.'),
    L('web design services')),
  'web-design': seo(L('Web design on structured content · Separe Demo'),
    L('Web design for the people who edit the site: a library of accessible sections your editors use to build pages that stay fast and on brand.'),
    L('web design')),
  'content-strategy': seo(L('Content strategy: a plan your team can keep up'),
    L('A content strategy in four weeks: an audit, a content model, a style guide and a publishing plan your editors can keep up long after the launch.'),
    L('content strategy')),
  consultation: seo(L('Book a consultation about your website'),
    L('Book a free thirty-minute consultation about your website, shop or integration, online or at our office in Bratislava, in English or German.'),
    L('consultation')),
  metrology: seo(L('Metrology lab: calibration with a certificate'),
    L('Our metrology lab calibrates torque wrenches, pressure gauges, calipers and thermometers, with a traceable certificate in one or five working days.'),
    L('metrology')),
  'field-notebook': { ...seo(L('Field notebook: dotted pages for workshops'),
    L('The Separe field notebook: 120 dotted pages for workshop notes and content models, in A5 and A6, in navy or sand, from €12 with free delivery.'),
    L('field notebook')), jsonLd: [FIELD_NOTEBOOK] },
  legal: seo(L('Legal notice and company details · Separe Demo'),
    L('The legal notice of the Separe Demo: who runs the site, how to reach us and where to find the privacy policy and the terms of use of the demo.'),
    L('legal notice')),
  privacy: seo(L('Privacy policy: what we store and for how long'),
    L('Our privacy policy in plain words: we keep only what a form asks for, delete it after 12 months and remove it sooner whenever you ask us to.'),
    L('privacy policy')),
  terms: seo(L('Terms of use for the Separe Demo and Journal'),
    L('The terms of use of the Separe Demo and the Separe Journal: the content is sample text, the prices are invented and the demo is reset often.'),
    L('terms of use')),
  'home-blog': seo(null,
    L('The Separe Journal writes about structured content, AI agents and websites that stay fast and easy to edit, with guides, stories and a podcast.',
      'Das Separe Journal schreibt über strukturierte Inhalte, KI-Agenten und schnelle Websites, mit Anleitungen, Geschichten und einem eigenen Podcast.'),
    L('Separe Journal', 'Separe Journal')),
}

/**
 * The topics' descriptions (the topic page's lead) and SEO texts, by slug. Hosting, Branding and Usability testing
 * have a description but no SEO texts yet: the audit lists them with honest suggestions.
 */
export const TOPIC_SEO: Record<string, { description: string; seo?: PageSeo }> = {
  technology: { description: 'How the websites are built: frameworks, CSS, accessibility, hosting and AI.',
    seo: seo(L('Technology: how we build fast, structured websites'), L('Articles on the technology behind our websites: Next.js, CSS, accessibility, hosting and the AI that helps editors draft and translate.'), L('technology')) },
  'web-development': { description: 'Guides for fast, accessible websites, with code you can copy.',
    seo: seo(L('Web development guides for fast, accessible sites'), L('Web development guides from our team: Next.js, CSS and accessibility, with code you can copy and the reasons behind each choice.'), L('web development')) },
  nextjs: { description: 'Building websites with Next.js on a headless CMS.',
    seo: seo(L('Next.js guides: building sites on a headless CMS'), L('How we build websites with Next.js on a headless CMS: data fetching, cache tags, draft mode, images and routing in several languages.'), L('Next.js')) },
  css: { description: 'Layout, type and motion in CSS, for pages that are easy to read.',
    seo: seo(L('CSS for readable websites: layout, type and motion'), L('CSS articles from our studio: line length, type scales, layout and motion that respects reduced-motion settings, with examples to reuse.'), L('CSS')) },
  accessibility: { description: 'Websites that work for every visitor, and how editors keep them that way.',
    seo: seo(L('Accessibility: websites that work for every visitor'), L('Accessibility in practice: alt texts, captions, contrast, keyboards and screen readers, and how editors keep a site accessible after launch.'), L('accessibility')) },
  ai: { description: 'What AI does well in content work, and where people stay in charge.',
    seo: seo(L('AI in content work: agents, models and their limits'), L('How AI fits into content work: what agents and language models do well, where people stay in charge, and how every AI change stays reviewable.'), L('AI')) },
  agents: { description: 'Agents that draft, translate and check content, and the people who approve it.',
    seo: seo(L('AI agents for editors: drafts, reviews and approvals'), L('AI agents that draft, translate and check content over MCP, and the reviews and permissions that keep a person in charge of what goes live.'), L('AI agents')) },
  'language-models': { description: 'Prompts, costs and checks for model-written text.',
    seo: seo(L('Language models: what they write well, and what not'), L('Notes on language models in editorial work: prompts, costs, privacy, and the checks we run before model-written text reaches a published page.'), L('language models')) },
  hosting: { description: 'Where and how the websites run: servers, caches and backups.' },
  design: { description: 'Type, layout, brands and research for content websites.',
    seo: seo(L('Design for content websites: type, layout and brand'), L('Design articles about type, layout, branding and UX research, for teams who want a website that looks good and stays easy to edit.'), L('design')) },
  typography: { description: 'Readable type for long articles: measure, line height and scale.',
    seo: seo(L('Typography for the web: readable type and scales'), L('Typography for long articles on the web: a comfortable measure, a calm line height and a type scale, with the CSS that sets them.'), L('typography')) },
  'ux-design': { description: 'Research, flows and forms that visitors understand at first sight.',
    seo: seo(L('UX design: research, flows and forms that work'), L('UX design notes from our projects: research with real visitors, simple flows and forms people finish, and what to measure after the launch.'), L('UX design')) },
  'usability-testing': { description: 'Watching real people use a website, and what to fix first.' },
  branding: { description: 'Brands that stay recognizable across every page and language.' },
  'content-strategy': { description: 'Plans, models and audits for teams that publish every week.',
    seo: seo(L('Content strategy articles: plans, models and audits'), L('Content strategy articles from our editors: audits, content models, style guides and publishing plans that a small team can keep up.'), L('content strategy articles')) },
  seo: { description: 'Titles, structure and links that help people find a page.',
    seo: seo(L('SEO for content teams: titles, structure and links'), L('SEO for content teams: titles and descriptions, headings, internal links and structured data, written for people first and search engines second.'), L('SEO')) },
  'structured-data': { description: 'JSON-LD that describes a page to search engines and AI answers.',
    seo: seo(L('Structured data: JSON-LD for search and AI answers'), L('Structured data in practice: the JSON-LD types we use for articles, FAQs and organizations, and how they show in search results and AI answers.'), L('structured data')) },
  'editorial-workflow': { description: 'Drafts, reviews, releases and schedules: how a team publishes.',
    seo: seo(L('Editorial workflow: drafts, reviews and releases'), L('Our editorial workflow: drafts that save themselves, reviews by a second person, releases that ship together and schedules for the next morning.'), L('editorial workflow')) },
  localization: { description: 'Websites in several languages, with translators in the Studio.',
    seo: seo(L('Localization: websites in several languages'), L('Localization for websites: field-level and document-level translations, fallbacks, a shared glossary and translators who work in the Studio.'), L('localization')) },
}

/**
 * The categories' descriptions (the lead of the category page, /categories/{slug}) and SEO texts, by category id, in
 * English and German: the top-level categories, then the subcategories (seed.ts DEMO_SUBCATEGORIES). Every category page
 * lists the posts of its category (a parent's also those of its subcategories), so each has its own title and description.
 */
export const CATEGORY_SEO: Record<string, { description: Text; seo: PageSeo }> = {
  news: { description: L('Studio news, event reports and what changed on our websites.', 'Neuigkeiten aus dem Studio, Berichte von Veranstaltungen und Änderungen an unseren Websites.'),
    seo: seo(L('News from the studio: Content Summit and updates', 'Neuigkeiten aus dem Studio: Content Summit und mehr'),
      L('News from the studio behind the Separe Demo: Content Summit in Bratislava, what our content audits found and what changed on our websites.',
        'Neuigkeiten aus dem Studio hinter der Separe Demo: der Content Summit in Bratislava, unsere Content-Audits und Änderungen an den Websites.'),
      L('news', 'Neuigkeiten')) },
  guides: { description: L('Step-by-step guides for editors and developers, with examples to copy.', 'Schritt-für-Schritt-Anleitungen für Redaktion und Entwicklung, mit Beispielen zum Übernehmen.'),
    seo: seo(L('Guides for editors: agents, type, video and reviews', 'Anleitungen für Redaktionen: Agenten, Schrift, Video'),
      L('Step-by-step guides from our editors and developers: connect an AI agent, set readable type, add video to a fast site and review every post.',
        'Anleitungen unserer Redaktion und Entwickler: einen KI-Agenten verbinden, lesbare Schrift setzen, Video einbinden und jeden Beitrag prüfen.'),
      L('guides', 'Anleitungen')) },
  podcast: { description: L('Separe Sessions: short episodes about structured content and the people who make websites.', 'Separe Sessions: kurze Folgen über strukturierte Inhalte und die Menschen, die Websites machen.'),
    seo: seo(L('Separe Sessions: the podcast on structured content', 'Separe Sessions: der Podcast über strukturierte Inhalte'),
      L('Separe Sessions is our podcast on structured content: short episodes on content models, AI agents and the people who keep websites up to date.',
        'Separe Sessions ist unser Podcast über strukturierte Inhalte: kurze Folgen über Content-Modelle, KI-Agenten und die Menschen hinter Websites.'),
      L('podcast', 'Podcast')) },
  events: { description: L('Reports from the events we run and visit, starting with Content Summit 2026 in Bratislava.', 'Berichte von Veranstaltungen, die wir ausrichten oder besuchen, zuerst vom Content Summit 2026 in Bratislava.'),
    seo: seo(L('Events: Content Summit 2026 and our meetups', 'Veranstaltungen: Content Summit 2026 und Treffen'),
      L('Event reports from the Separe Journal: Content Summit 2026 in Bratislava, live from the main hall, the venue in pictures and what editors asked.',
        'Berichte von unseren Veranstaltungen: der Content Summit 2026 in Bratislava live aus dem Saal, der Veranstaltungsort in Bildern und Fragen der Redaktionen.'),
      L('event reports', 'Veranstaltungen')) },
  writing: { description: L('Guides for editors: reviews, plain words, alt texts and the habits that make a text easy to read.', 'Anleitungen für die Redaktion: Korrekturlesen, klare Sprache, Alt-Texte und Gewohnheiten für gut lesbare Texte.'),
    seo: seo(L('Writing guides for editors: reviews and plain words', 'Schreibanleitungen: Korrektur und klare Sprache'),
      L('Writing guides from our editors: how we review every post, plain words for expert readers and an alt text checklist that makes every image useful.',
        'Schreibanleitungen unserer Redaktion: wie wir jeden Beitrag prüfen, klare Sprache für Fachleute und eine Checkliste für Alt-Texte zu jedem Bild.'),
      L('writing guides', 'Schreibanleitungen')) },
  development: { description: L('Guides for developers: readable type in CSS, video on a fast site and an AI agent over MCP.', 'Anleitungen für die Entwicklung: lesbare Schrift mit CSS, Video auf einer schnellen Website und ein KI-Agent über MCP.'),
    seo: seo(L('Development guides: CSS, video and AI agents', 'Anleitungen für Entwickler: CSS, Video und KI-Agenten'),
      L('Development guides with code to copy: readable type for long articles in CSS, video that keeps a website fast and an AI agent connected over MCP.',
        'Anleitungen für Entwickler mit Code zum Übernehmen: lesbare Schrift für lange Artikel, Video auf schnellen Websites und ein KI-Agent über MCP.'),
      L('development guides', 'Anleitungen für Entwickler')) },
}

/** The posts' SEO texts (one language per post), by document id. */
export const POST_SEO: Record<string, { metaTitle: string; metaDescription: string; focusKeyphrase: string }> = {
  'hello-world': { metaTitle: 'Hello world: the first post on our headless CMS',
    metaDescription: 'The first post of the Separe Demo: what a headless CMS changes, how one post reaches two websites and where to start in the Studio.', focusKeyphrase: 'headless CMS' },
  'hello-world--de': { metaTitle: 'Hallo Welt: der erste Beitrag in unserem Headless CMS',
    metaDescription: 'Der erste Beitrag der Separe Demo: was ein Headless CMS ändert, wie ein Beitrag auf zwei Websites erscheint und wo Sie im Studio anfangen.', focusKeyphrase: 'Headless CMS' },
  'connect-an-agent': { metaTitle: 'Connect an AI agent to Separe in two commands',
    metaDescription: 'Connect an AI agent to Separe over MCP: create a token, run one command, and review the drafts the agent writes before anything goes live.', focusKeyphrase: 'AI agent' },
  'type-for-long-articles': { metaTitle: 'Readable type for long articles: measure and scale',
    metaDescription: 'Readable type for long articles in a few CSS rules: a line length of 60 to 75 characters, a calm line height and one consistent type scale.', focusKeyphrase: 'readable type' },
  'summit-venue-photo-story': { metaTitle: 'Scouting the summit venue · Separe Journal',
    metaDescription: 'A day at the summit venue of Content Summit 2026 in Bratislava, in pictures: the main hall, the workshop rooms, the Old Town and the trip after.', focusKeyphrase: 'summit venue' },
  'video-on-a-fast-website': { metaTitle: 'Video on a fast website · Separe Journal',
    metaDescription: 'Add video to a fast website without slowing it down: a poster image, preload set to metadata, no autoplay, and captions for every visitor.', focusKeyphrase: 'fast website' },
  // TES-492: the team's posts (src/cli/seed/people.ts).
  'how-we-review-posts': { metaTitle: 'How we review every post before it goes live',
    metaDescription: 'How our second reader reviews every post in fifteen minutes: facts with sources, headings that tell the story, plain words and the small details.', focusKeyphrase: 'review' },
  'plain-words-for-experts': { metaTitle: 'Plain words for expert readers: four habits',
    metaDescription: 'Plain words help expert readers too: lead with the answer, one idea per sentence, one name for each thing and an example before the explanation.', focusKeyphrase: 'plain words' },
  'first-content-audit': { metaTitle: 'What our first content audit found',
    metaDescription: 'We read all 214 pages of a client\'s website in one week. What the content audit found, and the three changes the client made first.', focusKeyphrase: 'content audit' },
  // TES-560: the Demo agent's post that Mira reviewed (src/cli/seed/showcase.ts).
  'how-we-label-ai-writing': { metaTitle: 'How we label AI-assisted writing on the Journal',
    metaDescription: 'An agent drafts, an editor reviews, and every post says which of the two wrote it: how we label AI-assisted writing and why readers should know.', focusKeyphrase: 'AI-assisted writing' },
  'separe-sessions-1': { metaTitle: 'Separe Sessions 1: the content model in plain words',
    metaDescription: 'Podcast: what a content model is, why fields beat pages, and why AI agents need a content model to write drafts that people can trust.', focusKeyphrase: 'content model' },
}

/**
 * TES-483: the author pages' SEO texts (/authors/{slug}), by author id: a title, a description and the author's name
 * as the keyphrase, in English and German.
 */
export const AUTHOR_SEO: Record<string, PageSeo> = {
  'ada-lovelace': seo(L('Ada Lovelace: editor of the Separe Journal', 'Ada Lovelace: Redakteurin beim Separe Journal'),
    L('Ada Lovelace is an editor of the Separe Journal. She writes about engines, ideas and the ways structured content keeps a website easy to change.',
      'Ada Lovelace ist Redakteurin des Separe Journals. Sie schreibt über Maschinen, Ideen und darüber, wie strukturierte Inhalte Websites wandelbar halten.'),
    L('Ada Lovelace', 'Ada Lovelace')),
  'mira-novak': seo(L('Mira Novak: managing editor of the Separe Journal', 'Mira Novak: Chefin vom Dienst beim Separe Journal'),
    L('Mira Novak is the managing editor of the Separe Journal. She plans every issue and edits each post before it goes out. Read her posts and photo stories.',
      'Mira Novak ist Chefin vom Dienst des Separe Journals. Sie plant jede Ausgabe und redigiert jeden Beitrag vor der Veröffentlichung. Hier ihre Beiträge.'),
    L('Mira Novak', 'Mira Novak')),
  'leo-park': seo(L('Leo Park: writer and podcast host at the Separe Demo', 'Leo Park: Autor und Podcast-Host beim Separe Journal'),
    L('Leo Park writes guides for the Separe Journal and hosts the Separe Sessions podcast. Find his guides on agents, websites and structured content here.',
      'Leo Park schreibt Anleitungen für das Separe Journal und moderiert den Podcast Separe Sessions. Hier finden Sie seine Beiträge über Agenten und Websites.'),
    L('Leo Park', 'Leo Park')),
  'sam-okafor': seo(L('Sam Okafor: developer at the Separe Demo', 'Sam Okafor: Entwickler beim Separe Journal'),
    L('Sam Okafor is a developer at the studio behind the Separe Demo. He builds the websites and their integrations, and writes about Next.js and performance.',
      'Sam Okafor ist Entwickler im Studio hinter der Separe Demo. Er baut die Websites und ihre Integrationen und schreibt über Next.js und Performance.'),
    L('Sam Okafor', 'Sam Okafor')),
  'lena-brandt': seo(L('Lena Brandt: translator at the Separe Demo', 'Lena Brandt: Übersetzerin beim Separe Journal'),
    L('Lena Brandt translates the Separe Demo and the Separe Journal into German and keeps the glossary. Read what she writes about translating websites.',
      'Lena Brandt übersetzt die Separe Demo und das Separe Journal ins Deutsche und pflegt das Glossar. Lesen Sie, was sie über das Übersetzen schreibt.'),
    L('Lena Brandt', 'Lena Brandt')),
  'amara-mensah': seo(L('Amara Mensah: editor of the Separe Journal', 'Amara Mensah: Redakteurin beim Separe Journal'),
    L('Amara Mensah is an editor of the Separe Journal in London. She edits the guides and runs the review rota. Read her posts on reviews and workflow.',
      'Amara Mensah ist Redakteurin des Separe Journals in London. Sie redigiert die Anleitungen und plant die Reviews. Hier ihre Beiträge zum Workflow.'),
    L('Amara Mensah', 'Amara Mensah')),
  'kenji-watanabe': seo(L('Kenji Watanabe: senior editor of the Separe Journal', 'Kenji Watanabe: Leitender Redakteur beim Separe Journal'),
    L('Kenji Watanabe is a senior editor of the Separe Journal in Prague. He turns expert knowledge into plain words. Read his posts on writing and style.',
      'Kenji Watanabe ist leitender Redakteur des Separe Journals in Prag. Er macht aus Expertenwissen klare Worte. Hier seine Beiträge über Sprache und Stil.'),
    L('Kenji Watanabe', 'Kenji Watanabe')),
  'sofia-herrera': seo(L('Sofía Herrera: writer of the Separe Journal', 'Sofía Herrera: Autorin beim Separe Journal'),
    L('Sofía Herrera writes for the Separe Journal about content audits and the people who keep websites up to date. Read her posts and what she found.',
      'Sofía Herrera schreibt für das Separe Journal über Content-Audits und die Menschen, die Websites aktuell halten. Hier finden Sie ihre Beiträge.'),
    L('Sofía Herrera', 'Sofía Herrera')),
  'anna-schmid': seo(L('Anna Schmid: translator at the Separe Demo', 'Anna Schmid: Übersetzerin beim Separe Journal'),
    L('Anna Schmid translates the Separe Journal into German from Vienna. Her page lists the posts she worked on and what she shares about herself.',
      'Anna Schmid übersetzt das Separe Journal von Wien aus ins Deutsche. Ihre Seite zeigt die Beiträge, an denen sie gearbeitet hat, und ihr Profil.'),
    L('Anna Schmid', 'Anna Schmid')),
  'grace-hopper': seo(L('Grace Hopper: workshop lead at the Separe Demo', 'Grace Hopper: Workshop-Leiterin beim Separe Journal'),
    L('Grace Hopper runs the workshops of the studio behind the Separe Demo and the hands-on track of Content Summit. Read what she writes and teaches.',
      'Grace Hopper leitet die Workshops des Studios hinter der Separe Demo und den Praxisteil des Content Summit. Lesen Sie, was sie schreibt und lehrt.'),
    L('Grace Hopper', 'Grace Hopper')),
}

/**
 * TES-810: the policies' SEO texts (/legal/{slug}), by id. The policies are written in English; the German site shows
 * them in English, and its SEO texts say so.
 */
export const POLICY_SEO: Record<string, PageSeo> = {
  'privacy-policy': seo(L('Personal data in the Separe Demo: our privacy policy', 'Personenbezogene Daten: Datenschutz der Separe Demo'),
    L('Our privacy policy explains which personal data the Separe Demo keeps from its forms, why we keep it, for how long, and how to have it deleted.',
      'Welche personenbezogene Daten die Separe Demo aus ihren Formularen speichert, warum, wie lange und wie Sie die Löschung verlangen (auf Englisch).'),
    L('personal data', 'personenbezogene Daten')),
  'terms-of-use': seo(L('Terms of use for the sample content of the Separe Demo', 'Nutzungsbedingungen für die Beispielinhalte der Demo'),
    L('The terms of use for the Separe Demo websites: you may read, share and link to our sample content, but you may not present it as your own work.',
      'Die Nutzungsbedingungen der Separe Demo: Sie dürfen unsere Beispielinhalte lesen, teilen und verlinken, aber nicht als eigene ausgeben (auf Englisch).'),
    L('sample content', 'Beispielinhalte')),
  'cookie-policy': seo(L('Cookie policy: the one cookie the Separe Demo sets', 'Cookie-Richtlinie: das eine Cookie der Separe Demo'),
    L('The Separe Demo sets no tracking cookies. This cookie policy lists the one session cookie editors get in draft mode, and when it is removed again.',
      'Die Separe Demo setzt keine Tracking-Cookies. Die Cookie-Richtlinie nennt das eine Sitzungscookie für den Entwurfsmodus der Redaktion (auf Englisch).'),
    L('cookie policy', 'Cookie-Richtlinie')),
}
