// TES-726: the protocol revisions the MCP server speaks, and what tells them apart per request.
//
// The server is dual-era (specification 2026-07-28, basic/versioning):
//   - modern: revision 2026-07-28. No handshake and no session: every request carries its protocol version and the
//     client's capabilities in `params._meta` (io.modelcontextprotocol/protocolVersion, …/clientCapabilities), every
//     result has a `resultType` and the server's identity in its `_meta`, list and read results carry cache hints
//     (`ttlMs`, `cacheScope`), and over HTTP the MCP-Protocol-Version, Mcp-Method and Mcp-Name headers must match the
//     body. `server/discover` replaces `initialize`.
//   - legacy: revisions 2025-11-25, 2025-06-18 and 2025-03-26 (the `initialize` handshake). Served as before: the
//     server never kept a session (no Mcp-Session-Id), so a legacy request works with or without a prior initialize.
//
// A request that carries io.modelcontextprotocol/protocolVersion in its _meta is served by that version; one without
// is legacy. Nothing about a request depends on an earlier one.
import { VERSION } from '../version.ts'

export const MODERN = '2026-07-28'
/** Handshake revisions, newest first (initialize negotiates among these). */
export const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'] as const
/** Every revision the server speaks, newest first (server/discover `supportedVersions`). */
export const SUPPORTED: readonly string[] = [MODERN, ...LEGACY]

/** The reserved `_meta` keys of 2026-07-28 (basic/index § _meta). */
export const META = {
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
  logLevel: 'io.modelcontextprotocol/logLevel',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
  subscriptionId: 'io.modelcontextprotocol/subscriptionId',
} as const

/** The error codes the specification reserves (-32020 to -32099; basic/index § Error codes). */
export const ERR = { headerMismatch: -32020, missingCapability: -32021, unsupportedVersion: -32022 } as const
/**
 * TES-728: Separe's own codes for 2026-07-28 requests, outside the JSON-RPC reserved range (-32768 to -32000) as
 * basic/index § Error codes asks of new implementations. The handshake revisions keep -32001 and -32003.
 */
export const OWN = { unauthorized: -31001, forbidden: -31003, tooManyConnections: -31029 } as const
/** The code of an authentication (401) or permission (403) refusal for a request of this era. */
/** TES-747: the hint of every 401 on /mcp (no token, an unknown or expired one). */
export const MCP_UNAUTHORIZED_HINT = 'Connect with OAuth (the client follows WWW-Authenticate), or send Authorization: Bearer <token>: a project token from Settings › API › Tokens or `separe-server tokens create --project <id> --role developer`'
export const refusalCode = (modern: boolean, kind: 'unauthorized' | 'forbidden') => (modern ? OWN[kind] : kind === 'unauthorized' ? -32001 : -32003)
/** The Tasks extension (modelcontextprotocol/ext-tasks, schema 2026-07-28). */
export const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks'
const LOG_LEVELS = new Set(['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency'])

/** The protocol of one request. */
export interface Era {
  modern: boolean
  /** The request's version; a legacy request without one says null. */
  version: string | null
  /** Modern: the client's capabilities for this request (never inferred from earlier requests). */
  clientCapabilities: Record<string, unknown>
}
export interface ProtocolError { code: number; message: string; data?: unknown; /** The HTTP status of a single request over HTTP. */ status: number }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const metaOf = (req: unknown): Record<string, unknown> | null => {
  const m = isObject(req) && isObject(req.params) ? req.params._meta : undefined
  return isObject(m) ? m : null
}
/** Does this message name a protocol version in its _meta (the modern shape)? */
export const declaresVersion = (req: unknown) => metaOf(req)?.[META.protocolVersion] !== undefined

/**
 * The era of a request, or the error that refuses it: a version the server does not speak (-32022, with the
 * supported list), a malformed _meta (-32602), or (over HTTP) an MCP-Protocol-Version header of the modern revision
 * on a request whose body names none (-32020).
 */
export function requestEra(req: unknown, headerVersion?: string | null): { era: Era } | { error: ProtocolError } {
  const meta = metaOf(req)
  const v = meta?.[META.protocolVersion]
  if (v === undefined) {
    if (headerVersion === MODERN) return { error: headerMismatch(`MCP-Protocol-Version is ${MODERN} but the request's params._meta has no "${META.protocolVersion}"`) }
    return { era: { modern: false, version: headerVersion && (LEGACY as readonly string[]).includes(headerVersion) ? headerVersion : null, clientCapabilities: {} } }
  }
  if (typeof v !== 'string' || !v) return { error: invalidMeta(`"${META.protocolVersion}" in params._meta must be a protocol version string`, META.protocolVersion) }
  if (!SUPPORTED.includes(v)) return { error: { code: ERR.unsupportedVersion, message: 'Unsupported protocol version', data: { supported: [...SUPPORTED], requested: v }, status: 400 } }
  // A handshake revision named per request is served like any legacy request.
  if (v !== MODERN) return { era: { modern: false, version: v, clientCapabilities: {} } }
  const caps = meta![META.clientCapabilities]
  if (!isObject(caps)) return { error: invalidMeta(`A ${MODERN} request carries "${META.clientCapabilities}" (an object, {} for none) in params._meta`, META.clientCapabilities) }
  const level = meta![META.logLevel]
  if (level !== undefined && (typeof level !== 'string' || !LOG_LEVELS.has(level))) return { error: invalidMeta(`"${META.logLevel}" must be one of ${[...LOG_LEVELS].join(', ')}`, META.logLevel) }
  return { era: { modern: true, version: MODERN, clientCapabilities: caps } }
}

const headerMismatch = (message: string): ProtocolError => ({ code: ERR.headerMismatch, message: `Header mismatch: ${message}`, status: 400 })
const invalidMeta = (message: string, field: string): ProtocolError => ({ code: -32602, message, data: { code: 'invalid_meta', field, hint: `Send params._meta with "${META.protocolVersion}": "${MODERN}" and "${META.clientCapabilities}": {} on every request` }, status: 400 })

/** The Mcp-Name source of a method (streamable-http § Standard Request Headers; the Tasks extension adds taskId). */
function nameSource(method: string, params: Record<string, unknown>): { field: string; value: unknown } | null {
  if (method === 'tools/call' || method === 'prompts/get') return { field: 'params.name', value: params.name }
  if (method === 'resources/read') return { field: 'params.uri', value: params.uri }
  if (method === 'tasks/get' || method === 'tasks/update' || method === 'tasks/cancel') return { field: 'params.taskId', value: params.taskId }
  return null
}
/** A header value as the client meant it: the Base64 sentinel `=?base64?…?=` decoded. null: not a valid header value. */
export function headerValue(raw: string): string | null {
  if (!/^[\t\x20-\x7e]*$/.test(raw)) return null
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(raw)
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : raw
}

/**
 * Over Streamable HTTP, a modern request's headers must mirror its body (streamable-http § Server Validation):
 * MCP-Protocol-Version, Mcp-Method on every request, and Mcp-Name for tools/call, prompts/get, resources/read and the
 * tasks methods. A missing, malformed or different header is 400 with -32020 (HeaderMismatch).
 */
export function checkHeaders(req: Record<string, unknown>, header: (name: string) => string | undefined): ProtocolError | null {
  const version = header('mcp-protocol-version')
  const meta = metaOf(req)!
  if (version === undefined) return headerMismatch('the MCP-Protocol-Version header is missing')
  if (version !== meta[META.protocolVersion]) return headerMismatch(`MCP-Protocol-Version header value '${version}' does not match the body value '${String(meta[META.protocolVersion])}'`)
  const method = String(req.method)
  const m = header('mcp-method')
  if (m === undefined) return headerMismatch('the Mcp-Method header is missing')
  if (m !== method) return headerMismatch(`Mcp-Method header value '${m}' does not match the body value '${method}'`)
  const src = nameSource(method, isObject(req.params) ? req.params : {})
  if (!src) return null
  const raw = header('mcp-name')
  if (raw === undefined) return headerMismatch(`the Mcp-Name header (${src.field}) is missing`)
  const name = headerValue(raw)
  if (name === null) return headerMismatch('the Mcp-Name header has characters a header may not carry; send =?base64?<UTF-8 in Base64>?=')
  if (typeof src.value !== 'string' || name !== src.value) return headerMismatch(`Mcp-Name header value '${raw}' does not match the body value (${src.field})`)
  return null
}

/** The server's identity in every modern result's _meta. */
export const serverInfo = () => ({ name: 'separe', version: VERSION })

/** Cache hints of the cacheable results (server/utilities/caching). Everything a credential lists is its own. */
export const CACHE = {
  discover: { ttlMs: 60_000, cacheScope: 'private' },
  toolsList: { ttlMs: 60_000, cacheScope: 'private' },
  promptsList: { ttlMs: 60_000, cacheScope: 'private' },
  resourcesList: { ttlMs: 30_000, cacheScope: 'private' },
  /** The templates are the same for everyone. */
  resourceTemplates: { ttlMs: 3_600_000, cacheScope: 'public' },
  /** Documents change at any time. */
  resourcesRead: { ttlMs: 0, cacheScope: 'private' },
} as const
export type CacheHint = { ttlMs: number; cacheScope: 'public' | 'private' }

/** A modern result: `resultType`, the server's identity in `_meta`, and the cache hints of a cacheable result. */
export function modernResult(result: Record<string, unknown>, o: { cache?: CacheHint; resultType?: string } = {}): Record<string, unknown> {
  const meta = isObject(result._meta) ? result._meta : {}
  return { ...result, resultType: o.resultType ?? 'complete', ...(o.cache ? { ttlMs: o.cache.ttlMs, cacheScope: o.cache.cacheScope } : {}), _meta: { ...meta, [META.serverInfo]: serverInfo() } }
}

/** Does the client declare the Tasks extension on this request? */
export const declaresTasks = (era: Era) => isObject(era.clientCapabilities.extensions) && isObject((era.clientCapabilities.extensions as Record<string, unknown>)[TASKS_EXTENSION])
/** -32021 for a request that needs the Tasks extension the client did not declare. */
export const tasksRequired = (what: string): ProtocolError => ({
  code: ERR.missingCapability, message: `${what} needs the ${TASKS_EXTENSION} extension in the request's client capabilities`, status: 400,
  data: { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } },
})

/**
 * A response stream that is over when it is sent (2026-07-28 subscriptions/listen: the acknowledgement, then the
 * graceful end). Not a live stream: nothing is held open.
 */
export function sseMessages(messages: unknown[]): Response {
  return new Response(messages.map((m) => `event: message\ndata: ${JSON.stringify(m)}\n\n`).join(''), {
    status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-store, no-transform', 'x-accel-buffering': 'no' },
  })
}

/** Methods of the handshake revisions that 2026-07-28 removed: a modern request gets -32601 for them. */
export const LEGACY_ONLY = new Set(['initialize', 'ping', 'logging/setLevel', 'resources/subscribe', 'resources/unsubscribe', 'tasks/result', 'tasks/list'])
