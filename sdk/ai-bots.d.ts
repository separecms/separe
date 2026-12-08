// TES-331: types for the shared AI bot catalogue (sdk/ai-bots.js).
export type AiCategory = 'ai-training' | 'ai-search' | 'ai-data-provider' | 'ai-undocumented' | 'ai-unclassified' | 'ai-assistant' | 'ai-agent' | 'ai-coding-agent'
/** The effect of blocking: `training` (out of future models), `search` (out of AI search citations), `user` (a person asked). */
export type AiGroup = 'training' | 'search' | 'user'
export type AiListName = 'ai-training' | 'ai-search' | 'ai-assistants'
export interface AiBot { token: string; vendor: string; category: AiCategory; ua?: string[]; robotsOnly?: boolean; note?: string; docs?: string }
export declare const AI_BOTS_VERSION: string
export declare const AI_CATEGORIES: Record<AiCategory, { group: AiGroup; list: AiListName; title: string }>
export declare const AI_GROUPS: AiGroup[]
export declare const AI_BOTS: AiBot[]
export declare function groupOf(category: string): AiGroup
export declare function listOf(category: string): AiListName
export declare function botsOf(group: AiGroup): AiBot[]
export declare function tokensOf(group: AiGroup): string[]
export declare function userAgentsOf(groupOrList: AiGroup | AiListName): string[]
export declare function classifyAiBot(ua: string | null | undefined): { token: string; vendor: string; category: AiCategory; group: AiGroup } | null
