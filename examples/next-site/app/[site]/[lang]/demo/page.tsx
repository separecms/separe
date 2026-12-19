// /demo: what this website shows of Separe, with a link to where each feature appears on the site and to the Studio
// screen behind it. The list follows the demo seed (docs/getting-started/demo.md, "What the demo shows"); keep the two
// in sync. English only: it explains the demo rather than being part of it.
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { appSwitcher, languageOf, siteById } from '@/lib/i18n'
import { dataset, projectId, studioUrl } from '@/lib/separe'
import { SiteHeader } from '@/components/SiteHeader'

type Item = { title: string; text: string; site?: [label: string, path: string, site?: 'main' | 'blog'][]; studio?: [label: string, path: string][] }

const SECTIONS: { title: string; items: Item[] }[] = [
  { title: 'Pages and the page builder', items: [
    { title: 'Seventeen section types', text: 'The page builder has heroes (centered, split, background image, video background), features with icons, stats, a timeline or steps, FAQ, a team grid, a location with a map, rich text, media and text (image or video), a gallery (mosaic or carousel), a video, an audio player, an embed, a logo strip, testimonials, pricing and calls to action. Each has a preview, its variants and presets in the Studio\'s section picker. The Journal\'s front page has the audio player and the embed (a link card).',
      site: [['Home', '/'], ['About', '/about'], ['Services', '/services'], ['Careers', '/about/careers'], ['The Journal', '/', 'blog']], studio: [['Home page', 'content/page/home'], ['Journal front page', 'content/page/home-blog'], ['Schema', 'schema']] },
    { title: 'Home', text: 'A split hero with a product shot, a logo strip, six features with icons, media and text, the stats on a cobalt band, three steps, testimonials and a call to action. A rich text section is hidden and a "Holiday offer" shows only in December 2026; separe::visible() leaves both out.',
      site: [['Home', '/']], studio: [['Home page', 'content/page/home']] },
    { title: 'A section and a block from a plugin', text: 'The example plugin Blocks kit adds a pricing table section and a call to action block, each with a preview in the Studio. Content strategy has the pricing table, and "Connect an AI agent" ends with the call to action. The site renders both with the plugin\'s own React components, through blockComponents() and <Sections> from separe/react.',
      site: [['Content strategy', '/services/content-strategy'], ['Connect an AI agent', '/blog/connect-an-ai-agent', 'blog']], studio: [['Content strategy', 'content/page/content-strategy'], ['Blocks kit', 'settings/plugins/blocks-kit']] },
    { title: 'Every page uses sections', text: 'About has stats, a timeline, a video beside text, values and a quote; Team a centered hero, the team from the author profiles and the office on a map; Careers opens with a video behind the headline (still for visitors who prefer less motion), then steps, a mosaic and FAQ; Services a feature grid, pricing with a PDF price list, a testimonial and FAQ (with FAQ structured data); its pages add steps, a carousel, a location and more pricing.',
      site: [['Team', '/about/team'], ['Web design', '/services/web-design'], ['Metrology', '/services/metrology'], ['Content strategy', '/services/content-strategy']], studio: [['Pages', 'content/page']] },
    { title: 'Page tree', text: 'Pages nest, and the URL follows the parents: About › Careers › Open positions is /about/careers/open-positions. Each page shows its breadcrumbs (separe::ancestors) and its subpages.',
      site: [['Open positions', '/about/careers/open-positions'], ['Services', '/services']], studio: [['Pages', 'content/page']] },
    { title: 'A product page', text: 'Field notebook is a ProductGroup in its structured data: three variants by size and colour, each with its SKU, price and stock, and a rating of 4.7 from 23 ratings. The page lists the variants and the rating from the same values search engines read.',
      site: [['Field notebook', '/field-notebook']], studio: [['Field notebook', 'content/page/field-notebook']] },
    { title: 'Legal pages and policies', text: 'Legal is a page; the privacy policy, terms of use and cookie policy are documents of a locked type, each with a version and the date it takes effect. The footer links all of them.',
      site: [['Legal', '/legal'], ['Privacy policy', '/legal/privacy-policy']], studio: [['Policies', 'content/policy']] },
    { title: 'Featured image with a hotspot', text: 'About has a featured image whose hotspot keeps the focal point in the wide banner at every width.', site: [['About', '/about']], studio: [['About', 'content/page/about']] },
    { title: '404 page', text: 'An unknown URL answers 404 with a page in the visitor\'s language.', site: [['A missing page', '/this-page-does-not-exist']] },
  ] },
  { title: 'Blog', items: [
    { title: 'Archive with pages', text: 'The post archive lists the posts of the site, four per page, each with its primary category, topics and a tag for audio, video or photos. The Demo site has eight posts on two pages, the Journal eleven on three.', site: [['Blog', '/blog'], ['The Journal, page 2', '/blog/page/2', 'blog']], studio: [['Posts', 'content/post']] },
    { title: 'Media posts', text: 'A photo story with a mosaic and a carousel (each image with its crop and hotspot), a video guide with a video block, code, a table and an embed, and a podcast episode with the audio field, a cover and chapters.',
      site: [['Photo story', '/blog/scouting-the-summit-venue'], ['Video guide', '/blog/video-on-a-fast-website'], ['Podcast', '/blog/separe-sessions-1']], studio: [['The podcast post', 'content/post/separe-sessions-1']] },
    { title: 'Every article block', text: 'One post uses a callout, a gallery, an embed, code with highlighted lines and syntax colours, a table, a video and a divider.',
      site: [['Readable type for long articles', '/blog/readable-type-for-long-articles']], studio: [['The post', 'content/post/type-for-long-articles']] },
    { title: 'Primary category', text: '"Connect an AI agent" is in News and Development (under Guides); Development is starred as its primary category, shown above the title. It is on the Journal only.',
      site: [['Connect an AI agent', '/blog/connect-an-ai-agent', 'blog']], studio: [['The post', 'content/post/connect-an-agent']] },
    { title: 'Category pages', text: 'Categories are a two-level taxonomy: News › Events, Guides › Writing and Development, and Podcast. Each has a page with its description and posts; a parent\'s page also lists its subcategories\' posts and links the subcategories, and a subcategory\'s page has breadcrumbs. The categories above a post title and on the cards link to the most specific one. Each category has its own SEO tab: the page\'s title, description, canonical, hreflang and share card come from it, in English and German.',
      site: [['Guides', '/categories/guides'], ['Writing', '/categories/writing'], ['Neuigkeiten', '/de/categories/news']], studio: [['The category tree', 'content/category'], ['Writing', 'content/category/writing']] },
    { title: 'News, live blog and paywall', text: 'Two Journal posts from the day of Content Summit 2026: a members\' briefing marked as paywalled (NewsArticle; the members\' part is wrapped in .paywall), and a live blog (LiveBlogPosting) with its updates newest first. Both are in the Google News sitemap for two days after a reset.',
      site: [['Members\' briefing', '/blog/summit-members-briefing'], ['Live blog', '/blog/live-content-summit-2026'], ['news-sitemap.xml', '/news-sitemap.xml']], studio: [['The live blog', 'content/post/live-content-summit-2026']] },
    { title: 'AI disclosure', text: '"How we label AI-assisted writing" was written by the Demo agent and reviewed by Mira before it went live. The post shows the disclosure under the byline, with an AI tag.',
      site: [['The post', '/blog/how-we-label-ai-assisted-writing', 'blog']], studio: [['The post', 'content/post/how-we-label-ai-writing']] },
    { title: 'Mentions', text: '"Connect an AI agent" mentions the post "Hello world" and the author Sam Okafor in its text; the site links both.',
      site: [['Connect an AI agent', '/blog/connect-an-ai-agent', 'blog']] },
    { title: 'Corrections and updates', text: 'Posts keep a corrections log (options.corrections). "Hello world" lists a correction under the article, in English and in German, and the video guide an update. The SEO plugin adds the correction to the Article\'s structured data. Publish a change to a published post in the Studio: it asks what changed.',
      site: [['Hello world', '/blog/hello-world'], ['Hallo Welt', '/de/blog/hallo-welt'], ['Video guide', '/blog/video-on-a-fast-website']], studio: [['Hello world', 'content/post/hello-world']] },
    { title: 'Authors', text: 'Ten authors, the team: each post shows its author with portrait, role, bio and country (a taxonomy reference), and the Team page lists them.', site: [['Hello world', '/blog/hello-world'], ['Team', '/about/team']], studio: [['Authors', 'content/author']] },
    { title: 'Author pages and profiles', text: 'Each author has a page with their posts. Authors with an account show the public part of their profile: the picture, bio, links and custom fields they chose to share in the Studio (profile-> in GROQ). Guest authors show the author document.',
      site: [['Authors', '/authors'], ['Mira Novak', '/authors/mira-novak'], ['A guest author', '/authors/ada-lovelace']], studio: [['Profiles', 'settings/members/profiles'], ['Profile fields', 'schema/teamProfile']] },
    { title: 'Bylines', text: 'A post can have several authors and credits for photos and editing, in the order to show them. The photo story is co-authored by Mira Novak and Lena Brandt with photos by Sam Okafor: both author pages and feeds list it, and its structured data names both authors.',
      site: [['The co-authored post', '/blog/scouting-the-summit-venue'], ['Lena Brandt', '/authors/lena-brandt']], studio: [['The byline', 'content/post/summit-venue-photo-story']] },
    { title: 'Topics', text: 'A three-level taxonomy. A topic page lists the posts tagged with it or any topic below it (separe::descendants).', site: [['Topics', '/topics'], ['Design', '/topics/design']], studio: [['Topics', 'content/topic']] },
    { title: 'Scheduled and released content', text: 'Not on the site yet, on purpose: Leo\'s post publishes three days after the seed, and the "Winter edition" release (a post, a new Journal hero, an excerpt) goes live two weeks after it. Open either in draft mode to preview it.',
      studio: [['Releases', 'releases'], ['Scheduled post', 'content/post/questions-before-a-redesign']] },
  ] },
  { title: 'Languages and sites', items: [
    { title: 'Two sites, one project', text: 'Separe Demo (localhost:3000) and the Separe Journal (blog.localhost:3000, or ?site=blog) share the content; posts and pages are published per site.',
      site: [['The Journal', '/', 'blog']], studio: [['Websites', 'settings/websites']] },
    { title: 'Field-level translation', text: 'Pages and site settings keep each language in the same document: the home page, About and the menu are in German under /de.', site: [['German home', '/de'], ['Über uns', '/de/about']], studio: [['Languages & URLs', 'settings/languages/languages']] },
    { title: 'Document-level translation', text: '"Hello world" has a German translation with its own slug (/de/blog/hallo-welt). Posts without one show in English, marked EN.', site: [['Hallo Welt', '/de/blog/hallo-welt']], studio: [['Translations', 'translations']] },
    { title: 'Language switcher and hreflang', text: 'Every page links its translations in the header and in <link rel="alternate" hreflang>; the sitemap lists them too.', site: [['Sitemap', '/sitemap.xml']] },
    { title: 'Translated app route', text: 'The contact page is an app route; pathnames in the CMS make it /de/kontakt in German.', site: [['Kontakt', '/de/kontakt']], studio: [['Languages & URLs', 'settings/languages/languages']] },
    { title: 'UI dictionary', text: 'Menu labels and some UI strings come from the CMS dictionary, so editors change them without a deploy.', studio: [['Dictionary', 'translations/dictionary']] },
    { title: 'User guide', text: 'A translatable page tree as docs pages with a sidebar. German leaves out the Publishing branch, which is not translated yet. Page layout has the layout blocks: a breadcrumb, two columns, buttons, an equation and toggle headings.', site: [['User guide', '/guide'], ['Page layout', '/guide/page-layout'], ['Benutzerhandbuch', '/de/guide']], studio: [['User guide', 'content/guide']] },
  ] },
  { title: 'Forms', items: [
    { title: 'Seven website forms', text: 'Each is a private type defined in code (defineForm). The site checks the values with the same rules as the server, keeps a honeypot, stores the consent text and submits with a write-only token. Submissions land in Submissions. The contact form has three headings on three pages: Get in touch, Write to the editors on the Journal, and How did we do?',
      site: [['Contact', '/contact'], ['How did we do?', '/survey'], ['Consultation', '/services/consultation'], ['Metrology order', '/services/metrology'], ['Newsletter (footer)', '/'], ['Job application with a CV', '/about/careers/open-positions'], ['Event registration', '/events/content-summit-2026'], ['Quote request', '/services/web-design']],
      studio: [['Submissions', 'submissions'], ['Quote requests', 'submissions/quoteRequest']] },
  ] },
  { title: 'Media', items: [
    { title: 'Responsive images', text: 'Every image is resized and cropped by Separe (the next/image loader), with the editor\'s crop and hotspot and a blur placeholder. The seed draws them: flat illustrations, portraits and client logos (SVG), no downloads. With the demo photos (separe demo --photos), photos from Pexels take their place, with a gallery on About, a wide hero on Services and one photo in five formats on Web design.', site: [['Readable type', '/blog/readable-type-for-long-articles'], ['Photo story', '/blog/scouting-the-summit-venue'], ['Web design', '/services/web-design']], studio: [['Media library', 'media']] },
    { title: 'Audio', text: '"Hello world" has an audio version, the podcast episode a cover and chapters, the Journal\'s front page an audio section and the summit a jingle (audio fields; resolveAudio() from separe/audio). The seed synthesizes a short chime for all of them.',
      site: [['Podcast', '/blog/separe-sessions-1'], ['The Journal', '/', 'blog'], ['Content Summit 2026', '/events/content-summit-2026']], studio: [['Hello world', 'content/post/hello-world']] },
    { title: 'Video', text: 'A video beside text on About (with a poster from the media library), a video block in "Video on a fast website" and a video field on the summit page. The clip is a CC0 sample from MDN, played from there; with the demo media fetched it is an uploaded Pexels clip, and the video guide adds a portrait (9:16) one.',
      site: [['About', '/about'], ['Video guide', '/blog/video-on-a-fast-website']] },
    { title: 'Files and every field type', text: 'The Content Summit page renders the field showcase: speakers, the agenda, a video field, an audio field, an embed, a PDF programme (a file field), a gallery, social posts, code and a map. Services links the price list PDF from its pricing section.',
      site: [['Content Summit 2026', '/events/content-summit-2026']], studio: [['Field showcase', 'content/fieldShowcase/field-showcase']] },
  ] },
  { title: 'SEO and AI visibility', items: [
    { title: 'Meta, canonical URLs and share images', text: 'Titles, descriptions, canonical URLs, hreflang and Open Graph come from the SEO plugin, per language; share images are generated cards (Share images).', studio: [['SEO', 'plugins/seo/seo'], ['Share images', 'plugins/og/share-images']] },
    { title: 'Structured data', text: 'WebSite and Organization on the home page, BlogPosting on posts, a JobPosting on Open positions, a ProductGroup on Field notebook and FAQPage where a page has questions, in a JSON-LD script.', site: [['Home', '/'], ['Open positions', '/about/careers/open-positions'], ['Field notebook', '/field-notebook']] },
    { title: 'Sitemaps and robots', text: 'One sitemap per site with alternates per language; robots.txt with the AI crawler rules of the GEO plugin.', site: [['sitemap.xml', '/sitemap.xml'], ['robots.txt', '/robots.txt']] },
    { title: 'Feeds', text: 'RSS, Atom and JSON Feed of the posts (the blog feed carries the full text), the whole site, each topic and each author, with autodiscovery links in every page\'s head.',
      site: [['feed.xml', '/feed.xml'], ['The blog feed', '/blog/feed.xml'], ['JSON Feed', '/feed.json']], studio: [['Feeds', 'settings/feeds']] },
    { title: 'Custom feeds', text: 'Blog posts export: every post as JSON and CSV with its URL, date, authors, categories, tags, image and excerpt.', site: [['posts-export.json', '/feeds/posts-export.json'], ['posts-export.csv', '/feeds/posts-export.csv']], studio: [['Custom feeds', 'settings/feeds']] },
    { title: 'Search', text: 'The search page asks Separe\'s search (ranked by the text, typos forgiven) and filters the results by type.', site: [['Search', '/search?q=plain%20expret']] },
    { title: 'llms.txt and Markdown pages', text: 'The site\'s llms.txt from the GEO plugin, and every page as Markdown: add .md to its URL.', site: [['llms.txt', '/llms.txt'], ['A post as Markdown', '/blog/hello-world.md']], studio: [['AI visibility', 'plugins/geo/geo']] },
    { title: 'Redirects', text: 'Managed redirects apply before the page: /news goes to /blog, and the deleted 2025 checklist to "Readable type for long articles".', site: [['/news', '/news'], ['/blog/launch-checklist-2025', '/blog/launch-checklist-2025']], studio: [['Redirects', 'settings/languages/redirects']] },
  ] },
  { title: 'Editing', items: [
    { title: 'Draft mode and Presentation', text: 'Preview in the Studio opens the site in draft mode: unpublished changes, the perspective of a release, and outlines on every text and image that open the field in the Studio. Presentation shows the site next to the editor.',
      studio: [['Presentation', 'presentation']] },
    { title: 'Live updates', text: 'Publish a change in the Studio and open pages refresh by themselves; in draft mode, so do draft edits.', studio: [['Home page', 'content/page/home']] },
  ] },
]

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

export const metadata: Metadata = { title: 'What this demo shows', description: 'Every website feature of Separe on this site, with a link to where it appears and to its Studio screen.' }

export default async function DemoPage({ params }: { params: Promise<{ site: string; lang: string }> }) {
  const { site, lang } = await params
  if (!languageOf(site, lang)) notFound()
  const studio = `${studioUrl}/admin/p/${projectId}/${dataset}/`
  // Most features are on the main site; from the Journal those links go there.
  const href = (path: string, on: 'main' | 'blog' = 'main') => (on === site ? path : `${siteById(on)?.primaryOrigin ?? ''}${path}`)
  return (
    <>
      <SiteHeader site={site} lang={lang} switcher={appSwitcher(site, lang, '/demo')} />
      <main id="main" tabIndex={-1} className="demo" lang="en">
        <header className="page-head">
          <div className="wrap">
            <p className="eyebrow">The Separe Demo</p>
            <h1 className="h1">What this demo shows</h1>
            <p className="lead">This website is the Next.js example of the Separe repository, on the content of the demo project (<code>npm run demo</code>). Each feature links to where it appears on the site and to the Studio screen behind it.</p>
            <nav className="demo-nav" aria-label="Sections of this page">{SECTIONS.map((s) => <a key={s.title} href={`#${slug(s.title)}`}>{s.title}</a>)}</nav>
          </div>
        </header>
        {SECTIONS.map((s, i) => (
          <section key={s.title} id={slug(s.title)} className={i % 2 ? 'sec rails sec--alt' : 'sec rails'} aria-labelledby={`${slug(s.title)}-h`}>
            <div className="wrap">
              <div className="sec-head"><h2 id={`${slug(s.title)}-h`} className="h2">{s.title}</h2></div>
              <ul className="demo-list">
                {s.items.map((i) => (
                  <li key={i.title}>
                    <div className="demo-item">
                      <h3 className="h3">{i.title}</h3>
                      <p>{i.text}</p>
                      {(i.site || i.studio) && (
                        <ul className="demo-links">
                          {i.site?.map(([label, path, on]) => <li key={label}><Link href={href(path, on)}>{label}</Link></li>)}
                          {i.studio?.map(([label, path]) => <li key={label}><a href={studio + path} className="studio">Studio: {label}</a></li>)}
                        </ul>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ))}
        <section className="sec rails" aria-labelledby="private-h">
          <div className="wrap wrap--narrow">
            <h2 id="private-h" className="h2">What the site never reads</h2>
            <div className="prose" style={{ marginTop: 20 }}>
              <p>The demo also has private content: the <strong>Editorial handbook</strong> and the submissions of the seven forms. They live in the same public dataset, but private types are never served to anonymous readers or to the site&apos;s read token, and this app never queries them. The forms token can create submissions and read nothing, not even what it sent.</p>
            </div>
            <ul className="demo-links"><li><a className="studio" href={studio + 'content/handbook'}>Studio: Editorial handbook</a></li><li><a className="studio" href={studio + 'submissions'}>Studio: Submissions</a></li></ul>
          </div>
        </section>
      </main>
    </>
  )
}
