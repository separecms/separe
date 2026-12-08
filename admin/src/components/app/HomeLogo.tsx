// 2026-11-23: the logo in the top bars (organization pages and projects) is the way one level up. For someone in several
// organizations it opens All organizations (TES-624: the superadmin too, on a server with several); with one, that
// organization's home (/projects), which the Projects link opens too. Clicking it on the page it leads to scrolls back to
// the top, so the click always does something.
import type { MouseEvent } from 'react'
import { Link, useLocation } from 'react-router'
import { BrandMark } from '@/components/app/Brand'
import { ALL_ORGANIZATIONS_PATH, showOrgSwitcher, useOrganizations } from '@/lib/organizations'

/** The page a person's home is: the organization home (/projects resolves to it) or one of its own URLs. */
const isOrgHome = (path: string) => path === '/projects' || /^\/organizations\/[^/]+\/?$/.test(path)

/** Where the logo leads for this person: All organizations with several organizations, else the organization home. */
export function useHomeTarget(): { to: string; label: string; here: (path: string) => boolean } {
  const orgs = useOrganizations()
  const all = orgs.supported && showOrgSwitcher(orgs.orgs)
  return all
    ? { to: ALL_ORGANIZATIONS_PATH, label: 'All organizations', here: (p) => p === ALL_ORGANIZATIONS_PATH || p === `${ALL_ORGANIZATIONS_PATH}/` }
    : { to: '/projects', label: 'Projects', here: isOrgHome }
}

export function HomeLogo({ className }: { className?: string }) {
  const target = useHomeTarget()
  const { pathname } = useLocation()
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!target.here(pathname) || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
    e.preventDefault()
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' })
  }
  return (
    <Link to={target.to} onClick={onClick} className={className} aria-label={target.label} title={target.label} data-testid="home-logo">
      <BrandMark />
    </Link>
  )
}
