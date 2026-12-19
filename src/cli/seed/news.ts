// TES-558: structured data per vertical in the Demo site. Two Journal stories from the day of Content Summit 2026: a
// members' briefing marked up as a paywalled NewsArticle with two authors, and the summit's live blog as a
// LiveBlogPosting with its updates. Their dates follow the seed time, so both are in the Google News sitemap for two
// days after a reset. The field notebook on the main site (./demo-pages.ts) is the ProductGroup with variants.

type Img = Record<string, unknown>

/** The stories' ids, for publishing and the tests. */
export const NEWS_POSTS = ['summit-members-briefing', 'live-content-summit-2026'] as const

/** The demo's paywalled-section class: the Next.js example wraps the members-only part of a story in it. */
export const DEMO_PAYWALL_SELECTOR = '.paywall'

/** The SEO plugin's structured-data settings of the demo: posts are news, and paywalled parts carry the class above. */
export const DEMO_NEWS_OPTIONS = { news: { types: ['post'], publicationName: 'Separe Journal' }, paywallSelector: DEMO_PAYWALL_SELECTOR }

const hoursAgo = (h: number, now: number) => new Date(now - h * 3_600_000).toISOString()

export function newsPosts(m: { img: (key: string, extra?: Record<string, unknown>) => Img; now?: number }): { id: string; attributes: Record<string, unknown> }[] {
  const now = m.now ?? Date.now()
  return [
    { id: 'summit-members-briefing', attributes: {
      title: 'Members\' briefing: what editors asked at the summit', slug: 'summit-members-briefing', publishedAt: hoursAgo(6, now),
      author: [{ person: 'mira-novak', role: 'author' }, { person: 'kenji-watanabe', role: 'author' }],
      categories: ['events'], topics: ['editorial-workflow', 'agents'], tags: ['content summit', 'briefing'], _sites: ['main', 'blog'],
      mainImage: m.img('workshop', { alt: 'A workshop table from above: three laptops, sticky notes and coffee cups' }),
      excerpt: 'The questions editors brought to the summit workshops, and the answers we gave. The full briefing is for Journal members.',
      // TES-558: the story is for members. The first two sections are free; the website wraps the rest in .paywall.
      isAccessibleForFree: false,
      body: [
        'Editors filled both workshop rooms at Content Summit 2026, and the summit workshops ran out of chairs before ten. We collected the questions editors asked and grouped them for this briefing. ' +
          'The first part is free to read. The full briefing, with the answers from our editors and the checklists we handed out, is for Journal members.',
        '## The three questions every room asked\n\nFirst, who reviews what an agent writes before it goes live. Second, how a team keeps one style across several websites and languages. ' +
          'Third, how much of the search markup an editor has to fill in by hand. Every workshop came back to these three, whatever its topic was.',
        '## For members: our answers\n\nOn review: every agent writes drafts, and a person publishes them. The workshop showed the approval queue and the history of each change, so an editor sees who wrote what and when. ' +
          'On style: one style guide per organization, with rules per website where they differ, and the agents read the same guide as the editors. ' +
          'On search markup: the editors at the summit workshops fill in almost nothing by hand. The page type decides which structured data a page gets, and the SEO analysis names the one field that is missing.',
        '## The checklists\n\nMembers get the two checklists from the workshops: the review checklist for agent drafts, and the launch checklist for a new language. ' +
          'Both are one page long, and both are the ones our editors use every week. We will send the slides from the summit workshops to members by Friday.',
      ],
      seo: {
        metaTitle: 'Members\' briefing from the summit workshops',
        metaDescription: 'What editors asked at the Content Summit 2026 workshops: reviewing agent drafts, one style across websites and how much search markup to fill in.',
        focusKeyphrase: 'summit workshops',
        jsonLd: [{ _key: 'news', _type: 'seoJsonLd', preset: 'NewsArticle' }],
      },
    } },
    { id: 'live-content-summit-2026', attributes: {
      title: 'Live: Content Summit 2026 in Bratislava', slug: 'live-content-summit-2026', publishedAt: hoursAgo(5, now),
      author: [{ person: 'leo-park', role: 'author' }, { person: 'sam-okafor', role: 'photos' }],
      categories: ['events'], topics: ['editorial-workflow'], tags: ['content summit', 'live'], _sites: ['main', 'blog'],
      mainImage: m.img('hall', { alt: 'The main hall from the back: a lit screen above the stage and rows of seats' }),
      excerpt: 'Follow Content Summit 2026 as it happens: the talks, the workshops and what people asked, updated through the day.',
      isAccessibleForFree: true,
      // TES-558: the live updates, newest last as editors add them; the website lists them newest first.
      liveUpdates: [
        { _key: 'u1', _type: 'liveUpdate', time: hoursAgo(5, now), headline: 'Doors open', text: 'The main hall is full ten minutes before the first talk. Coffee is in the foyer.' },
        { _key: 'u2', _type: 'liveUpdate', time: hoursAgo(4, now), headline: 'Keynote: structured content at work', text: 'Ada Lovelace opens with three websites that run on one content model, and the editors who keep them up to date.' },
        { _key: 'u3', _type: 'liveUpdate', time: hoursAgo(2.5, now), headline: 'Workshops are full', text: 'Both workshop rooms are full. The review checklist for agent drafts is the most requested handout.' },
        { _key: 'u4', _type: 'liveUpdate', time: hoursAgo(1, now), headline: 'Panel: one style, many languages', text: 'Lena Brandt and Anna Schmid on glossaries, review rotas and when a translation needs a person.' },
      ],
      body: [
        'Content Summit 2026 is on today in Bratislava, and this page follows it live. The newest update is at the top. We add the talks, the workshops and the best questions from the hall as they happen.',
        '## The programme\n\nThe Content Summit runs in the main hall all day, with two workshop rooms upstairs. The morning is about structured content and editorial workflow; ' +
          'the afternoon about agents that draft, people who review and websites in several languages. The hands-on track is led by Grace Hopper.',
        '## How to follow\n\nThis live blog updates through the day. The talks are recorded, and the slides go to the speakers\' pages after the summit. ' +
          'Questions for the panels can go to the Journal team at the info desk in the foyer, or to journal@example.com.',
        '## Before the summit\n\nWe scouted the venue three weeks ago: the main hall, the workshop rooms and the Old Town around them. The pictures are in our [photo story](/blog/scouting-the-summit-venue). ' +
          'The programme, the speakers and the tickets are on the [summit page](/events/content-summit-2026). The Content Summit ends with a reception at seven.',
      ],
      seo: {
        metaTitle: 'Live: Content Summit 2026 in Bratislava',
        metaDescription: 'The Content Summit 2026 live blog: talks, workshops and questions from the hall in Bratislava, updated through the day by the Journal team.',
        focusKeyphrase: 'Content Summit',
        jsonLd: [{ _key: 'live', _type: 'seoJsonLd', preset: 'LiveBlogPosting', coverageStartTime: hoursAgo(5, now) }],
      },
    } },
  ]
}
