// TES-472: the one-line summaries (collapsed rows, lists, item titles) and type checks of field types whose inputs load
// on demand (registry.tsx). They live here, apart from the inputs, so the form's own chunk does not pull the inputs in.
import { embedProvider } from '@separecms/embed' // TES-388: one provider table
import { kindOf } from '@/lib/schema'
import type { SchemaDef } from '@/lib/types'

// ---------------------------------------------------------------- video (TES-386)

export type VideoProvider = 'youtube' | 'vimeo' | 'mux' | 'hls' | 'url'
export const VIDEO_PROVIDERS: VideoProvider[] = ['youtube', 'vimeo', 'mux', 'hls', 'url']
export const VIDEO_PROVIDER_TITLE: Record<VideoProvider | 'upload', string> = { youtube: 'YouTube', vimeo: 'Vimeo', mux: 'Mux', hls: 'HLS', url: 'Video URL', upload: 'Upload' }

/** Same rules as the server (src/schema/fields/types/video.ts videoProvider). */
export function videoProvider(raw: string): VideoProvider | null {
  let u: URL
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const p = embedProvider(u.href)
  if (p === 'youtube') return 'youtube'
  if (p === 'vimeo') return 'vimeo'
  if (u.hostname.toLowerCase() === 'stream.mux.com') return 'mux'
  if (/\.m3u8$/i.test(u.pathname)) return 'hls'
  return 'url'
}

/** Seconds as m:ss or h:mm:ss; empty when unknown. */
export const duration = (s?: number) => {
  if (typeof s !== 'number' || !Number.isFinite(s)) return ''
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export const videoSummary = (v: any) => (!v || (!v.asset && !v.url) ? '' : [v.alt || v.embed?.title || (v.url ? VIDEO_PROVIDER_TITLE[videoProvider(v.url) ?? 'url'] : 'Video'), duration(v.duration)].filter(Boolean).join(' · '))

// ---------------------------------------------------------------- audio (audio-field)

/** 75 → "1:15", 3725 → "1:02:05"; "--:--" when unknown (the audio player's clock). */
export function clock(s: number | undefined | null): string {
  if (typeof s !== 'number' || !Number.isFinite(s) || s < 0) return '--:--'
  const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}
export const audioSummary = (v: any) => (!v?.asset ? '' : [v.title || 'Audio', typeof v.duration === 'number' ? clock(v.duration) : ''].filter(Boolean).join(' · '))

// ---------------------------------------------------------------- code (TES-351)

/** Common languages when the field lists none (the names @sanity/code-input stores). */
export const CODE_LANGUAGES: { title: string; value: string }[] = [
  { title: 'Plain text', value: 'text' }, { title: 'TypeScript', value: 'typescript' }, { title: 'JavaScript', value: 'javascript' },
  { title: 'TSX', value: 'tsx' }, { title: 'JSX', value: 'jsx' }, { title: 'JSON', value: 'json' }, { title: 'HTML', value: 'html' },
  { title: 'CSS', value: 'css' }, { title: 'SCSS', value: 'scss' }, { title: 'Shell', value: 'sh' }, { title: 'Python', value: 'python' },
  { title: 'PHP', value: 'php' }, { title: 'Ruby', value: 'ruby' }, { title: 'Go', value: 'go' }, { title: 'Rust', value: 'rust' },
  { title: 'Java', value: 'java' }, { title: 'Kotlin', value: 'kotlin' }, { title: 'Swift', value: 'swift' }, { title: 'C#', value: 'csharp' },
  { title: 'C++', value: 'cpp' }, { title: 'C', value: 'c' }, { title: 'SQL', value: 'sql' }, { title: 'GROQ', value: 'groq' },
  { title: 'GraphQL', value: 'graphql' }, { title: 'YAML', value: 'yaml' }, { title: 'Markdown', value: 'markdown' }, { title: 'XML', value: 'xml' },
  { title: 'Diff', value: 'diff' }, { title: 'Dockerfile', value: 'dockerfile' },
]
export const languageTitle = (value?: string) => (value ? CODE_LANGUAGES.find((l) => l.value === value)?.title ?? value : '')

// ---------------------------------------------------------------- country (TES-445)

/** True for an array whose only member is the `country` field type (rendered as the multi-select), not an object type of that name. */
export const isCountryArray = (f: any, schema?: SchemaDef) => f?.type === 'array' && Array.isArray(f.of) && f.of.length === 1 && kindOf(f.of[0], schema) === 'country'
