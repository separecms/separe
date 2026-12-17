// The site's icons, drawn like separe.dev's: interface icons on a 16-unit grid, and the feature icons a page builder
// section picks by name (the `icon` list of separe.sections.ts) on a 20-unit grid, 1.6 stroke, round caps.
const UI = {
  arrow: <path d="M3 8h9.5M8.5 4l4 4-4 4" />,
  check: <path d="M3.25 8.5l3 3 6.5-7" />,
  sun: <><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" /></>,
  moon: <path d="M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85z" />,
  menu: <path d="M2.5 5h11M2.5 11h11" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  chevron: <path d="M4.5 6.5L8 10l3.5-3.5" />,
  download: <path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10" />,
  external: <path d="M6.5 3.5h-3v9h9v-3M9 3h4v4M13 3L7.5 8.5" />,
  play: <path d="M5 3.5v9l7-4.5z" />,
  headphones: <path d="M2.5 11V8.5a5.5 5.5 0 0 1 11 0V11M2.5 10h2v3.5h-2zM11.5 10h2v3.5h-2z" />,
  images: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 11l3.5-3.5 3 3 2-2L14 12" /></>,
} as const
export type UiIcon = keyof typeof UI

export function Icon({ name, className }: { name: UiIcon; className?: string }) {
  return (
    <svg className={className ? `ico ${className}` : 'ico'} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {UI[name]}
    </svg>
  )
}

const FEATURE: Record<string, React.ReactNode> = {
  layers: <path d="M10 3l7 4-7 4-7-4zM3 11l7 4 7-4M3 14.5L10 18l7-3.5" />,
  bot: <><rect x="4" y="7" width="12" height="9" rx="2.5" /><path d="M10 4v3M7.5 11.5h.01M12.5 11.5h.01M2.5 11v2M17.5 11v2" /></>,
  git: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="15" r="2" /><circle cx="14" cy="8" r="2" /><path d="M6 7v6M14 10c0 3-4 3-6.5 4" /></>,
  globe: <><circle cx="10" cy="10" r="7" /><path d="M3 10h14M10 3c2.2 2.2 2.2 11.8 0 14M10 3c-2.2 2.2-2.2 11.8 0 14" /></>,
  languages: <><path d="M3 5h8M7 3v2M5 5c0 3 2 5 5 6M9.5 5c-.5 3-2.5 5.5-6 6.5" /><path d="M11 17l3-7 3 7M12 15h4" /></>,
  image: <><rect x="3" y="4" width="14" height="12" rx="2" /><circle cx="7.5" cy="8.5" r="1.5" /><path d="M3 14l4-4 3 3 2-2 5 5" /></>,
  shield: <path d="M10 3l6 2.5v4.5c0 3.5-2.5 6-6 7-3.5-1-6-3.5-6-7V5.5zM7.5 10l2 2 3.5-3.5" />,
  zap: <path d="M11 2.5L4.5 11h5L9 17.5 15.5 9h-5z" />,
  search: <><circle cx="9" cy="9" r="5" /><path d="M13 13l4 4" /></>,
  clock: <><circle cx="10" cy="10" r="7" /><path d="M10 6v4l2.5 2" /></>,
  users: <><circle cx="7.5" cy="7" r="2.5" /><path d="M3 16c0-2.5 2-4.5 4.5-4.5S12 13.5 12 16" /><path d="M13 4.6a2.5 2.5 0 0 1 0 4.8M14.5 11.7C16 12.3 17 14 17 16" /></>,
  chart: <path d="M3 17h14M5.5 14V9M10 14V5M14.5 14v-3" />,
  mic: <><rect x="7.5" y="2.5" width="5" height="9" rx="2.5" /><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" /></>,
  video: <><rect x="2.5" y="5" width="11" height="10" rx="2" /><path d="M13.5 9l4-2.5v7l-4-2.5" /></>,
  'map-pin': <><path d="M10 17.5s5.5-5 5.5-9.5a5.5 5.5 0 0 0-11 0c0 4.5 5.5 9.5 5.5 9.5z" /><circle cx="10" cy="8" r="2" /></>,
  code: <path d="M7 5L3 10l4 5M13 5l4 5-4 5" />,
  mail: <><rect x="2.5" y="4.5" width="15" height="11" rx="2" /><path d="M3 5.5l7 5.5 7-5.5" /></>,
  calendar: <><rect x="3" y="4.5" width="14" height="12.5" rx="2" /><path d="M3 8.5h14M7 2.5v4M13 2.5v4" /></>,
  gauge: <><path d="M3.5 14a7 7 0 1 1 13 0" /><path d="M10 13l3.5-4.5" /><circle cx="10" cy="13" r="1" /></>,
  wrench: <path d="M12.5 3.5a3.5 3.5 0 0 0-3.4 4.4L3.5 13.5a1.4 1.4 0 0 0 2 2l5.6-5.6a3.5 3.5 0 0 0 4.4-3.4l-2 .9-1.6-1.6.9-2z" />,
  pen: <><path d="M12.5 4.5l3 3L8 15l-4 1 1-4z" /><path d="M11 6l3 3" /></>,
  heart: <path d="M10 16.5S3.5 12.5 3.5 8A3.5 3.5 0 0 1 10 6a3.5 3.5 0 0 1 6.5 2c0 4.5-6.5 8.5-6.5 8.5z" />,
  coffee: <><path d="M4 7h10v4.5a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z" /><path d="M14 8.5h1a2 2 0 0 1 0 4h-1M7 2.5v2M10 2.5v2" /></>,
  laptop: <><rect x="4" y="4" width="12" height="8.5" rx="1.5" /><path d="M2 15.5h16" /></>,
  book: <path d="M3 4.5c2.5-1 5-1 7 .5v11c-2-1.5-4.5-1.5-7-.5zM17 4.5c-2.5-1-5-1-7 .5v11c2-1.5 4.5-1.5 7-.5z" />,
  check: <><circle cx="10" cy="10" r="7" /><path d="M7 10.2l2 2 4-4.4" /></>,
}

/** A feature icon in its haze well; unknown names fall back to a check. */
export function FeatureIcon({ name }: { name?: string | null }) {
  return (
    <span className="well" aria-hidden="true">
      <svg viewBox="0 0 20 20">{FEATURE[name ?? ''] ?? FEATURE.check}</svg>
    </span>
  )
}
