// TES-825: Server admin pages made of former pages. Site address holds Search engines (TES-765) and Address search
// (TES-655) and Social embeds (TES-971); Sign-in methods holds Sessions (TES-429). Each part keeps its own form, Save and agent path (get_settings /
// update_settings, scope instance, sections searchEngines, geocode, embeds and sessions); its heading is an <h2> under the
// page's <h1>. Each part has its anchor (#<part>), and the ⌘K palette finds it.
import { useEffect, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { HeadingLevel } from '@/components/app/layout'
import { SiteAddressPanel } from './SiteAddressPage'
import { SearchEnginesPanel } from './SearchEnginesPage'
import { GeocodePanel } from './GeocodePage'
import { InstanceSocialEmbedPanel } from '../settings/SocialEmbedSettings'
import { SignInMethodsPanel } from './SignInMethodsPage'
import { SessionsPanel } from './SessionsPage'

/** A part of a page, reachable as #<id>: an <h2> block under a rule. Opened by its hash, it scrolls into view once drawn. */
export function PagePart({ id, children }: { id: string; children: ReactNode }) {
  const { hash } = useLocation()
  useEffect(() => {
    if (hash !== `#${id}`) return
    // The parts above load their data first; scroll again while the page settles.
    const timers = [50, 400, 1200].map((ms) => window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), ms))
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [hash, id])
  return (
    <section id={id} className="scroll-mt-20 space-y-6 border-t pt-8" data-testid={`admin-part-${id}`}>
      <HeadingLevel.Provider value={2}>{children}</HeadingLevel.Provider>
    </section>
  )
}

/** Server admin › Site address: the address, then what search engines may index, then the outside services every
 * project uses: the address search of map fields and the token of social embeds (TES-971). */
export function SitePanel() {
  return (
    <>
      <SiteAddressPanel />
      <PagePart id="search-engines"><SearchEnginesPanel /></PagePart>
      <PagePart id="address-search"><GeocodePanel /></PagePart>
      <PagePart id="social-embeds"><InstanceSocialEmbedPanel /></PagePart>
    </>
  )
}

/** Server admin › Sign-in methods: how people sign in, then how long they stay signed in. */
export function SignInPanel() {
  return (
    <>
      <SignInMethodsPanel />
      <PagePart id="sessions"><SessionsPanel /></PagePart>
    </>
  )
}
