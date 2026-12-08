// Server admin › Modules & plugins › <plugin> (/instance/plugins/:name, PluginDetailsPage): Install, Uninstall, the server
// switch, the README, what it adds and its health. modules-ui: the list of plugins is the Plugins tab of Server admin ›
// Modules & plugins (ModulesPage.tsx); /instance/plugins without a name opens that tab (/instance/modules?tab=plugins).
import { Navigate, useParams } from 'react-router'
import { PluginDetailsPage } from './PluginDetailsPage'

export function PluginsPanel() {
  const { name } = useParams()
  if (name) return <PluginDetailsPage name={name} />
  return <Navigate to="/instance/modules?tab=plugins" replace />
}
