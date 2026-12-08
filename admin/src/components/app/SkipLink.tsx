// WS-D 0.12: keyboard users jump past the top bar and navigation straight to the page (WCAG 2.4.1).
export function SkipLink({ target = 'main' }: { target?: string }) {
  return (
    <a href={`#${target}`} onClick={(e) => { e.preventDefault(); const el = document.getElementById(target); el?.focus(); el?.scrollIntoView({ block: 'start' }) }}
      className="sr-only rounded-md bg-background px-3 py-2 text-sm font-medium shadow-md ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100]">
      Skip to content
    </a>
  )
}
