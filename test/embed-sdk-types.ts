// TES-388: type check of separe/embed and separe/embed/react (npm run typecheck); not a test file, never executed.
import { embedCard, embedCardHTML, embedOriginal, enableEmbedConsent, expandProviders, forgetEmbedConsent, EMBED_FIELDS, type EmbedValue } from '../sdk/embed.js'
import { SocialEmbed, type SocialEmbedProps } from '../sdk/embed-react.js'

const value: EmbedValue = { _type: 'embed', url: 'https://x.com/separe/status/1', provider: 'x', text: 'Hi', authorHandle: 'separe', publishedAt: '2026-11-14T00:00:00Z', postId: '1' }
const html: string = embedCardHTML(value, { thumbnail: (u) => `/img?u=${encodeURIComponent(u)}`, labels: { load: (n) => `Load ${n}` } })
const card = embedCard(value)
const kind: 'video' | 'audio' | 'social' | 'link' | undefined = card?.kind
const o = embedOriginal(value)
const src: string | undefined = o?.type === 'iframe' ? o.src : o?.script
const stop: () => void = enableEmbedConsent({ remember: true })
forgetEmbedConsent('x')
const providers: string[] = expandProviders(['social'])
const query = `*[_type == "post"]{ social{${EMBED_FIELDS}} }`
const props: SocialEmbedProps = { value, consent: true, remember: true, thumbnail: false, labels: { notice: (n) => n } }
const el = SocialEmbed(props)
// @ts-expect-error url is required
const missing: EmbedValue = { provider: 'x' }
void [html, kind, src, stop, providers, query, el, missing]
