// TES-700: Server admin › Client details. The server's settings are the cap: the areas it records (TES-888: off by
// default, the one switch of each), the most identifying IP mode and the longest retention any organization or project
// may choose. Agents use get_settings /
// update_settings { scope: "instance", section: "clientDetails" }.
import { PageHeader } from '@/components/app/layout'
import { ClientDetailsSettings } from '@/components/client-details/ClientDetailsSettings'

export function ClientDetailsPanel() {
  return (
    <>
      <PageHeader title="Client details" description="What Separe records about the browser or app behind a form submission, an activity entry, a session or a token's use: browser, system, device type, country and a shortened or hashed IP address. These settings apply to the whole server and limit every organization and project." />
      <ClientDetailsSettings path="/v1/instance/client-details" />
    </>
  )
}
