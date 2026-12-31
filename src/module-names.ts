// The switches of the optional modules (src/modules.ts has what each one is and how it is switched). Import-free: the Studio
// takes ModuleName from here (`@separecms/module-names`), so a new module is named once.
// A name with a dot is a part of a module (`<module>.<part>`): it has a switch of its own inside the module's.
export const MODULES = ['ai', 'agents', 'craft', 'forms', 'automations', 'notifications', 'firewall', 'translation', 'analytics', 'profiles',
  'workspace', 'workspace.comments', 'workspace.discussions', 'workspace.notes', 'feeds', 'graphql', 'mcp_servers'] as const
export type ModuleName = (typeof MODULES)[number]
