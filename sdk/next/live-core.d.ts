// TES-295: re-exported from separe/live.
export { startLive, liveTagsFor, proofOf, type LiveEventProof } from '../live.js'
/**
 * TES-283: tags proven by signed live events: valid signature for `secret` (the project's preview secret), at most 5
 * minutes old, not used before in this process. Tags are `separe:<projectId>:…` as Separe sends them, or with
 * `prefix` in place of `separe:<projectId>`. A restart proves the project's root tag `separe:<projectId>` (everything).
 */
export declare function verifiedLiveTags(events: unknown, secret: string, options?: { prefix?: string; now?: number }): Promise<Set<string>>
