// The Demo site's team as authors (the Studio's demo users write under their own names) and three
// media-heavy posts: a photo story with galleries (hotspots and crops), a video guide and a podcast episode with the
// audio field and chapters. Pictures come from ./images.ts (or TES-550 the demo media); the video is the demo's sample clip (an external
// URL, never fetched by the seed, or an uploaded Pexels clip); the audio is the synthesized chime (./audio.ts).
import { POST_SEO } from './seo.ts'

type Img = Record<string, unknown>

/** The authors besides Ada Lovelace (her profile is in src/cli/seed.ts). `face` is the portrait in ./images.ts. */
export const DEMO_AUTHORS: { id: string; name: string; role: string; face: string; country: string; bio: { en: string; de?: string } }[] = [
  { id: 'mira-novak', name: 'Mira Novak', role: 'Managing editor', face: 'mira', country: 'SK', bio: { en: 'Plans the Journal and edits every post before it goes out.', de: 'Plant das Journal und redigiert jeden Beitrag vor der Veröffentlichung.' } },
  { id: 'leo-park', name: 'Leo Park', role: 'Writer and podcast host', face: 'leo', country: 'CZ', bio: { en: 'Writes guides and hosts Separe Sessions.', de: 'Schreibt Anleitungen und moderiert Separe Sessions.' } },
  { id: 'sam-okafor', name: 'Sam Okafor', role: 'Developer', face: 'sam', country: 'AT', bio: { en: 'Builds the websites and the integrations behind them.', de: 'Baut die Websites und die Integrationen dahinter.' } },
  { id: 'lena-brandt', name: 'Lena Brandt', role: 'Translator', face: 'lena', country: 'DE', bio: { en: 'Translates the sites into German and keeps the glossary.', de: 'Übersetzt die Websites ins Deutsche und pflegt das Glossar.' } },
  // TES-492: more of the team writes (src/cli/seed/people.ts gives them logins and their posts).
  { id: 'amara-mensah', name: 'Amara Mensah', role: 'Editor', face: 'amara', country: 'GB', bio: { en: 'Edits the guides and runs the review rota from London.', de: 'Redigiert die Anleitungen und plant die Reviews, von London aus.' } },
  { id: 'kenji-watanabe', name: 'Kenji Watanabe', role: 'Senior editor', face: 'kenji', country: 'CZ', bio: { en: 'Turns expert knowledge into plain words, in Prague.', de: 'Macht aus Expertenwissen klare Worte, in Prag.' } },
  { id: 'sofia-herrera', name: 'Sofía Herrera', role: 'Writer', face: 'sofia', country: 'SK', bio: { en: 'Writes about content audits and the people who keep websites up to date.', de: 'Schreibt über Content-Audits und die Menschen, die Websites aktuell halten.' } },
  { id: 'anna-schmid', name: 'Anna Schmid', role: 'Translator', face: 'anna', country: 'AT', bio: { en: 'Translates the Journal into German from Vienna.', de: 'Übersetzt das Journal ins Deutsche, von Wien aus.' } },
  { id: 'grace-hopper', name: 'Grace Hopper', role: 'Workshop lead', face: 'grace', country: 'US', bio: { en: 'Runs the workshops and the Content Summit\'s hands-on track.', de: 'Leitet die Workshops und den Praxisteil des Content Summit.' } },
]

/**
 * TES-457: the podcast episode's transcript, stored as Transcribe writes it (text and timed segments, one per chapter of
 * the three-second chime), so the demo shows captions, transcript search and WebVTT without calling a model.
 */
export const DEMO_TRANSCRIPT = {
  _type: 'audioTranscript', lang: 'en',
  text: 'Welcome to Separe Sessions. A content model is what the editor fills in. Agents write drafts, and people publish them.',
  segments: [
    { _key: 's1', start: 0, end: 1, text: 'Welcome to Separe Sessions.' },
    { _key: 's2', start: 1, end: 2, text: 'A content model is what the editor fills in.' },
    { _key: 's3', start: 2, end: 3, text: 'Agents write drafts, and people publish them.' },
  ],
}

/** The posts' ids, for publishing and the tests. */
export const MEDIA_POSTS =['summit-venue-photo-story', 'video-on-a-fast-website', 'separe-sessions-1'] as const

export function mediaPosts(m: { img: (key: string, extra?: Record<string, unknown>) => Img; audio: (title: string, extra?: Record<string, unknown>) => Record<string, unknown>; clip: (extra?: Record<string, unknown>) => Record<string, unknown> }): { id: string; attributes: Record<string, unknown> }[] {
  // The alt goes through img(): a photo that replaces the drawn picture (TES-550) brings its own alt text instead.
  const photo = (key: string, alt: string, caption: string, extra: Record<string, unknown> = {}) => ({ ...m.img(key, { ...extra, alt }), _key: key, caption })
  return [
    { id: 'summit-venue-photo-story', attributes: {
      title: 'Scouting the summit venue: a photo story', slug: 'scouting-the-summit-venue', publishedAt: '2026-11-10T09:00:00Z',
      // TES-569: the co-authored post: two authors and a photos credit.
      author: [{ person: 'mira-novak', role: 'author' }, { person: 'lena-brandt', role: 'author' }, { person: 'sam-okafor', role: 'photos' }],
      categories: ['events'], topics: ['editorial-workflow', 'branding'], tags: ['content summit', 'bratislava', 'photos'], _sites: ['main', 'blog'],
      mainImage: m.img('hall', { alt: 'The main hall from the back: a lit screen above the stage and rows of seats', hotspot: { x: 0.5, y: 0.35, width: 0.7, height: 0.6 } }),
      excerpt: 'Three weeks before Content Summit 2026 we walked the venue, the Old Town around it and the trip after it. Here is what we saw.',
      body: [
        'Content Summit 2026 is on December 3 in Bratislava. Before we sent the programme to print, we spent a day at the summit venue and in the streets around it, with a camera and a sketchbook.',
        { _type: 'gallery', display: 'grid', images: [
          // The editor's crop and hotspot decide what each square shows: the castle, the gate, the screen. TES-685: the
          // body's gallery block has options.hotspot, so each image shows "Focal point and crop" in the Studio.
          photo('city', 'Bratislava at dusk: the castle on its hill, the bridge and the Danube', 'The city at dusk, from the river', { hotspot: { x: 0.52, y: 0.42, width: 0.5, height: 0.5 } }),
          photo('oldtown', 'Michael\'s Gate above a street of pastel houses', 'Michael\'s Gate, five minutes from the venue', { crop: { top: 0, bottom: 0.1, left: 0.15, right: 0.15 }, hotspot: { x: 0.5, y: 0.3, width: 0.4, height: 0.6 } }),
          photo('hall', 'The main hall: a lit screen above the stage and rows of seats', 'The main hall seats 250', { hotspot: { x: 0.5, y: 0.3, width: 0.6, height: 0.5 } }),
        ] },
        '## The hall\n\nThe main hall has one large screen and good sound. Talks run there all day; the workshops use the two rooms upstairs. ' +
          'We sat in the back row to check that the slides are readable from there, and moved the coffee to the foyer so the queue does not block the doors.',
        '## Around the summit venue\n\nThe venue is five minutes from Michael\'s Gate, so lunch is in the Old Town. We walked the route twice: once in daylight, and once after dark to time the walk to the evening reception. ' +
          'The [Visit Bratislava](https://www.visitbratislava.com/) guide lists more places to eat, if you stay for the weekend.',
        { ...m.img('workshop', { alt: 'A workshop table from above: three laptops, sticky notes and coffee cups' }), _type: 'inlineImage', caption: 'A workshop room, set up for twelve people' },
        '## After the summit\n\nSpeakers stay for a day in the High Tatras. Scroll through the trip we planned:',
        { _type: 'gallery', display: 'carousel', images: [
          photo('mountains', 'A still lake below snowy peaks in the High Tatras', 'The lake at the end of the walk'),
          photo('city', 'Bratislava at dusk from the river', 'Back in Bratislava for the evening', { crop: { top: 0.2, bottom: 0, left: 0, right: 0.3 } }),
          photo('oldtown', 'Michael\'s Gate in the Old Town', 'Dinner in the Old Town'),
        ] },
        '## What we changed after the visit\n\nThe visit changed three things in our plan. First, the workshops start at 10:00, not 9:30, because the rooms upstairs need half an hour to set up. Second, we print the room names large at the stairs, since the building has two entrances. Third, the reception moves to a café in the Old Town, which is closer to the hotels than the hall.',
        'We also met the technician who runs the hall. He asked for every talk as a PDF the day before, with videos as separate files, and a list of the speakers who need a microphone on a stand. We sent him the list the same evening, and he booked a rehearsal for the morning of the summit.',
        { _type: 'callout', tone: 'info', text: 'The pictures in this story are the demo\'s own: drawn by the seed, or Pexels photos once the demo media is fetched. The crops and hotspots stay the same.' },
        'The programme, the speakers and the tickets are on the [summit page](/events/content-summit-2026). See you in December.',
      ],
      // The post's own share picture instead of the drawn card (the Share image tab, Own picture).
      seo: { ...POST_SEO['summit-venue-photo-story'], ogImage: m.img('city', { alt: 'Bratislava at dusk: the castle on its hill, the bridge and the Danube' }) },
    } },
    { id: 'video-on-a-fast-website', attributes: {
      title: 'Video on a fast website', publishedAt: '2026-11-08T09:00:00Z',
      author: 'sam-okafor', categories: ['development'], topics: ['web-development', 'accessibility'], tags: ['video', 'performance'], _sites: ['main', 'blog'],
      mainImage: m.img('flower', { alt: 'A pink flower in close-up on a green background, the poster of the sample clip' }),
      excerpt: 'Posters, preload and captions: how to add video without slowing the page down.',
      body: [
        'A video is often the heaviest thing on a page, and one clip can undo the work that made a fast website fast. Three settings keep it light: a poster image, `preload="metadata"` and no autoplay.',
        m.clip({ poster: m.img('flower') }),
        '## The markup\n\nThe browser loads the poster and a few kilobytes of metadata, and the rest only when the visitor presses play. [MDN\'s video element reference](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/video) lists every attribute:',
        { _type: 'code', language: 'html', filename: 'video.html', highlightedLines: [1], code: '<video controls preload="metadata" poster="/images/flower-poster.jpg">\n  <source src="/files/flower.mp4" type="video/mp4">\n  <track kind="captions" src="/files/flower.en.vtt" srclang="en" label="English">\n</video>' },
        { _type: 'callout', tone: 'warning', text: 'Autoplay with sound is blocked by browsers, and autoplay without it still costs data. Let visitors choose.' },
        '## Which source to use',
        { _type: 'table', headerRow: true, caption: 'Where a video can come from in Separe', rows: [
          { cells: ['Source', 'Good for', 'Note'] }, { cells: ['Upload', 'Short clips', 'Served with range requests'] },
          { cells: ['A file URL', 'Clips on your CDN', 'Like the sample above'] }, { cells: ['YouTube or Vimeo', 'Long videos', 'A privacy-enhanced player'] },
        ] },
        'Uploads are the simplest for short clips. Separe serves them with range requests, so the browser can jump to any point without loading the whole file. A file URL on your own CDN works the same way, and a YouTube or Vimeo embed moves the bandwidth to them, at the cost of their player and their cookies.',
        '## Keep a fast website fast\n\nMeasure the page before and after you add a clip. The poster is an ordinary image, so give it the same care as any other: the right size, a modern format and alt text. A clip that adds a second to the load time is a clip most visitors never see. ' +
          'For long talks, link the recording instead of embedding it:',
        { _type: 'embed', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', provider: 'YouTube', title: 'A recorded talk on YouTube' },
        { _type: 'divider', style: 'line' },
        '## Captions and transcripts\n\nCaptions help everyone on a train with no headphones. Write them as a WebVTT file, upload it next to the clip and add it as a track to the video field. For a talk, publish the transcript too: search engines read it, and some visitors prefer reading to watching. For more, see the [Accessibility](/topics/accessibility) topic.',
        'Finally, check the result. Open the page on a slow connection with the browser\'s network panel open. Before anyone presses play, the clip should cost only the poster and a few kilobytes; if it costs more, look for autoplay, a missing poster or `preload="auto"`. Short loops without sound are the exception: they may autoplay muted, but they still need a poster.',
      ],
      seo: POST_SEO['video-on-a-fast-website'],
    } },
    { id: 'separe-sessions-1', attributes: {
      title: 'Separe Sessions 1: structured content in plain words', slug: 'separe-sessions-1', publishedAt: '2026-11-12T09:00:00Z',
      author: 'leo-park', categories: ['podcast'], topics: ['content-strategy', 'agents'], tags: ['podcast', 'content model'], _sites: ['main', 'blog'],
      mainImage: m.img('podcast', { alt: 'The Separe Sessions cover: sound waves under a white arch on cobalt' }),
      excerpt: 'The first episode of our podcast: what a content model is, and why agents need one. With show notes and chapters.',
      audio: m.audio('Separe Sessions 1: structured content in plain words', { cover: m.img('podcast'),
        description: 'In the demo a three-note chime stands in for the episode.',
        chapters: [{ _type: 'audioChapter', _key: 'c1', start: 0, title: 'Welcome' }, { _type: 'audioChapter', _key: 'c2', start: 1, title: 'What a content model is' }, { _type: 'audioChapter', _key: 'c3', start: 2, title: 'Agents and drafts' }],
        // TES-457: a stored transcript (as Transcribe writes it), so the demo shows captions, search and WebVTT without an AI call.
        transcript: DEMO_TRANSCRIPT }),
      body: [
        'Leo talks with Mira and Sam about the words we use every day: content model, schema, draft and release.',
        '## Show notes\n\n- **Welcome:** who we are and what the podcast is for\n- **What a content model is:** fields, not pages\n- **Agents and drafts:** why an agent writes drafts and a person publishes',
        { _type: 'callout', tone: 'success', text: 'New episodes come out every second Thursday. Subscribe in the footer to get them by email.' },
        '## From the transcript\n\n> A page is what the visitor sees. A content model is what the editor fills in, and the page is built from it.\n\n— Mira Novak, at 1:00',
        '## Why agents need a content model\n\nAn agent that writes into a finished page has to guess where the title ends and the price begins. With named fields, it does not guess. The schema checks every value before a person reviews the draft, so a mistake shows up as a validation error in the Studio, not on the website. ' +
          'That is why Sam calls the model "the contract between people, agents and the website".',
        'It also makes the agent\'s work easy to check. A reviewer sees a diff of fields, such as a changed price or a new alt text, instead of a page of HTML.',
        '## In the next episode\n\nLena joins us to talk about translation: what changes when a website speaks two languages, why some fields are translated and others are not, and how a glossary keeps product names the same everywhere. Meanwhile, read [Hello world](/blog/hello-world) and open its fields in the Studio, or send us a question for the next show through the [contact form](/contact). Questions we cannot answer on air get a reply by email.',
        '## Credits\n\nRecorded in our office in Bratislava. Music: the Separe chime, three notes generated by the demo seed. Edited by Mira Novak; the chapters and show notes by Leo Park, with an agent that drafted them first. Thanks for listening.',
      ],
      seo: POST_SEO['separe-sessions-1'],
    } },
  ]
}
