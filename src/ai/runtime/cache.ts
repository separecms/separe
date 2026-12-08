// TES-551 (M3, design §9.1): the prefix version of a model call: a hash of what a provider can cache across requests,
// the stable system segments and the tool definitions (names, descriptions and schemas, in the order sent). It goes
// into ai_calls.details.prefixVersion with every call of the assistant and of agent runs, next to the cached input
// tokens the provider reported (ai_calls.tokens_cached). Settings › AI › Activity shows the cache-hit ratio per agent
// (cached ÷ input tokens) and how many prefix versions a period had: a sudden drop with a new prefix version means an
// always-on instruction, the content model or a tool description changed.
import { createHash } from 'node:crypto'
import type { ChatTool, SystemSegment } from '../provider.ts'

/** 16 hex characters of SHA-256 over the stable system segments and the tool definitions. */
export function prefixVersionOf(system: readonly SystemSegment[], tools: readonly ChatTool[]): string {
  const stable = system.filter((s) => s.cache === 'stable').map((s) => s.text)
  return createHash('sha256').update(JSON.stringify([stable, tools])).digest('hex').slice(0, 16)
}
