// App-shell extension points for Studio plugins: tool routes (listed in the project sidebar). TES-518: dashboard
// widgets of plugins are drawn by components/dashboard/plugin-widgets.tsx.

export const toolPath = (plugin: string, tool: string) => ['plugins', plugin, tool] as const

