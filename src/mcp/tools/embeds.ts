// WS-G (TES-179): embed resolution, address search and stale-embed refresh for agents. Each tool runs the HTTP route
// in-process, so the SSRF guard, caches and per-project / per-caller rate limits are the Studio's.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { str, int, strs, bool } from './_api.ts'

registerToolProvider((tc): Tool[] => {
  const p = (path: string) => `/v1/projects/${tc.project.id}${path}`
  return [
    {
      name: 'resolve_embed', toolset: 'content', untrustedOutput: true, egress: true, title: 'Resolve embed URL', group: 'content.write', perm: 'content:write',
      annotations: { title: 'Resolve embed URL', ...ANN.read, openWorldHint: true },
      description: 'Resolve a media or social post URL to the value an `embed` field stores. Video and audio: YouTube, Vimeo, Spotify, SoundCloud. Social posts: X, Instagram, Facebook, TikTok, Threads, Bluesky, LinkedIn, Pinterest, Reddit, Mastodon (any instance). Any other page is read for oEmbed/OpenGraph. ' +
        'Returns { embed: { _type: "embed", url, provider, title, text, authorName, authorHandle, authorUrl, publishedAt, thumbnailUrl, thumbnailWidth, thumbnailHeight, postId, html, width, height, fetchedAt }, cached }: social posts carry a snapshot (author, text excerpt, date) that websites show as a card without third-party scripts. ' +
        'thumbnailUrl is hosted by the provider; store it as returned (with thumbnailWidth and thumbnailHeight), never copy it into the media library: the embed refresh (call_api POST /v1/projects/<project>/embeds/refresh) replaces it. Answers are cached for a day; fresh: true asks the provider again. ' +
        'Put the returned `embed` into the field with create_document or edit_document. Pass the field\'s `providers` option to enforce it ("social" stands for every network). ' +
        'Instagram and Facebook use the Meta app token of the "embeds" settings section (get_settings) when one is set; error embed_token_required means Meta wants one. ' +
        'Instagram, Facebook, Threads and TikTok answer without author, text or thumbnail: their snapshot is the post id plus the handle in the URL. ' +
        'Error embed_not_embeddable: the post does not exist, is private or its author turned off embedding (ask for another link). ' +
        'When a network refuses the server, the answer has partial: true and warning.code embed_provider_refused: the embed is a link card (post id, handle) that websites still show and load on click; save it, the embed refresh fills it in later. Private and internal addresses are refused. Nothing is saved.',
      inputSchema: toolHelpers.obj({ url: str('The page, media or post URL (http or https)'), providers: strs('Allowed providers (the field\'s options.providers), e.g. ["youtube","vimeo"] or ["social"]'),
        fresh: bool('Ask the provider again instead of the cached answer (to refresh one embed)') }, ['url']),
      run: (a) => callApi(tc.app, tc.access.principal, { method: 'POST', path: p('/embed/resolve'), body: { url: a.url, ...(a.providers ? { providers: a.providers } : {}), ...(a.fresh === true ? { fresh: true } : {}) } }),
    },
    {
      name: 'geocode_address', toolset: 'content', untrustedOutput: true, egress: true, title: 'Find coordinates for an address', group: 'content.read', perm: 'content:read',
      annotations: { title: 'Find coordinates for an address', ...ANN.read, openWorldHint: true },
      description: 'Address search for `geopoint` fields (OpenStreetMap Nominatim, or the geocoder set in Server admin › Site address › Address search). Returns up to `limit` results { lat, lng, address, type }. ' +
        'Write the chosen one as { "_type": "geopoint", "lat": …, "lng": … } (fields with options.geometry other than "point" store GeoJSON: [lng, lat]). Nothing is saved; the server paces requests (about one per second) and caches results.',
      inputSchema: toolHelpers.obj({ q: str('Address or place, e.g. "Hlavné námestie, Bratislava"'), limit: int('Results (1–10, default 5)', { minimum: 1, maximum: 10 }), lang: str('Preferred result language, e.g. "sk" or "en-GB"') }, ['q']),
      run: (a) => callApi(tc.app, tc.access.principal, { method: 'GET', path: '/v1/geocode', query: { q: a.q, limit: a.limit, lang: a.lang } }),
    },
  ]
})
