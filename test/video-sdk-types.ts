// TES-391: type check of separe/video, the video serializers and <Video> with typegen's interfaces (npm run typecheck);
// not a test file, never executed. Generated types are interfaces without index signatures, as typegen writes them.
import type { VideoValue } from '../sdk/video.js'
import { htmlSerializers, markdownSerializers, videoBlockToHTML, videoBlockToMarkdown, withOptions } from '../sdk/portable-text-blocks.js'
import type { VideoProps } from '../sdk/react.js'

interface Reference<T extends string = string> { _type: 'reference'; _ref: string; _weak?: boolean; __to?: T }
interface SepareImage { _type?: 'image'; asset: Reference<'separe.imageAsset'>; crop?: { top: number; bottom: number; left: number; right: number }; alt?: string }
interface SepareEmbed { _type?: 'embed'; url: string; provider?: string; title?: string; thumbnailUrl?: string; width?: number; height?: number; authorName?: string }
interface SepareVideoTrack { _key: string; _type?: 'videoTrack'; kind: 'subtitles' | 'captions' | 'descriptions' | 'chapters'; lang: string; label?: string; asset: Reference<'separe.fileAsset'>; default?: boolean }
interface SepareVideo { _type?: 'video'; asset?: Reference<'separe.fileAsset'>; url?: string; provider?: 'youtube' | 'vimeo' | 'mux' | 'hls' | 'url'; embed?: SepareEmbed; poster?: SepareImage; duration?: number; tracks?: SepareVideoTrack[]; alt?: string; description?: string }

declare const generated: SepareVideo & { _type: 'video'; _key: string }
const value: VideoValue = generated
const props: VideoProps = { value: generated, options: { apiHost: 'https://cms.example.com', projectId: 'p1', dataset: 'production' } }
const html: string = videoBlockToHTML(generated, { apiHost: 'https://cms.example.com', projectId: 'p1', dataset: 'production' })
const md: string = videoBlockToMarkdown(value)
const bound = withOptions(htmlSerializers, { apiHost: 'https://cms.example.com', projectId: 'p1', dataset: 'production', lines: true })
const out: string = bound.video(generated) + markdownSerializers.video(generated)
export { props, html, md, out }
