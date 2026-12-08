import type { LiveEventProof } from './live-core.js'
/** See `revalidateSepareTags` in `separe/next/live` (re-exported there). */
export declare function revalidateSepareTags(tags: string[], proof?: { events: LiveEventProof[] }): Promise<{ revalidated: string[]; throttled?: boolean; rejected?: number }>
