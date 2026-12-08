// SEO insights Studio module: the document panel (search performance and link suggestions) and the Search insights
// page. Plain browser ES modules: React and @separecms/studio come from the Studio's import map (no build step, no JSX).
import { defineStudioPlugin } from '@separecms/studio'
import { InsightsPanel } from './panel.js'
import { InsightsTool } from './page.js'
import { NAME, TOOL } from './ui.js'
import { SearchInsightsWidget } from './widget.js'

export default defineStudioPlugin({
  name: NAME,
  documentPanels: [{ name: 'insights', title: 'SEO insights', icon: 'TrendingUp', component: InsightsPanel }],
  // TES-517 (C1): a tab of the SEO page (its own sidebar entry in Insights when the SEO plugin is off).
  tools: [{ name: TOOL, title: 'Search insights', icon: 'TrendingUp', section: 'insights', parent: 'seo/seo', component: InsightsTool }],
  // TES-518: search performance on the project dashboard (the data comes from the dashboardWidgets of index.js).
  dashboardWidgets: [{ name: 'search', scope: 'project', icon: 'TrendingUp', link: { tool: TOOL }, component: SearchInsightsWidget }],
})
