// The error format of the GraphQL API: { errors: [{ message, locations?, extensions: { code, hint, details } }] }, with
// the HTTP status of the error. The HTTP error handler writes it, so a refusal from any layer (a rate limit, a missing
// project, the module's switch) reads the same to a GraphQL client.
import type { SepareError } from '../lib/errors.ts'

/** The query address, without `/schema` (which answers like every other route). */
export const GRAPHQL_PATH = /^\/p\/[^/]+\/[^/]+\/data\/graphql\/[^/]+\/?$/

export function errorBody(path: string, err: SepareError): object {
  if (!GRAPHQL_PATH.test(path)) return err.toJSON()
  const list = (err.details as { errors?: unknown } | undefined)?.errors
  const extensions = { code: err.code, ...(err.hint ? { hint: err.hint } : {}) }
  if (Array.isArray(list) && list.length) return { errors: list.map((e) => ({ ...(e as { message: string }), extensions })) }
  return { errors: [{ message: err.message, extensions: { ...extensions, ...(err.details !== undefined ? { details: err.details } : {}) } }] }
}
