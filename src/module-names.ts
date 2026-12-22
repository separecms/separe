// The names of the optional modules (src/modules.ts has what each one is and how it is switched). Import-free: the Studio
// takes ModuleName from here (`@separecms/module-names`), so a new module is named once.
export const MODULES = ['ai', 'agents', 'forms', 'automations', 'notifications', 'digests', 'firewall', 'translation', 'analytics', 'profiles', 'comments', 'discussions', 'notes', 'feeds', 'chat'] as const
export type ModuleName = (typeof MODULES)[number]
