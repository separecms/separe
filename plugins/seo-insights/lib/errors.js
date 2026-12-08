// Machine-readable errors with a next step. They carry the PluginError brand, so routes answer
// `{ error: { code, message, details, hint } }` with the status and MCP tools an `isError` result, without importing
// separe/schema here (the lib modules run in plain Node tests too).

export class InsightsError extends Error {
  constructor(status, code, message, { hint, details } = {}) {
    super(message)
    this.name = 'PluginError'
    this.status = status
    this.code = code
    if (hint) this.hint = hint
    if (details !== undefined) this.details = details
  }
  toJSON() { return { code: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}), ...(this.details !== undefined ? { details: this.details } : {}) } }
}
Object.defineProperty(InsightsError.prototype, Symbol.for('separe.pluginError'), { value: true })

export const fail = (status, code, message, opts = {}) => new InsightsError(status, code, message, opts)

export const SETUP = 'docs/guides/seo-insights.md#connect-google-search-console'

export const notConnected = () => fail(409, 'seo_insights_not_connected', 'Google Search Console is not connected for this project', {
  hint: `An instance admin pastes a Google service account key in Server admin › Modules & plugins › SEO insights › Configure (steps: ${SETUP})`,
})

/** A plain `{ code, message, hint }` for status records (never the stack). */
export const describe = (e) => ({
  code: typeof e?.code === 'string' ? e.code : 'seo_insights_sync_failed',
  message: String(e?.message ?? e).slice(0, 500),
  ...(e?.hint ? { hint: String(e.hint) } : {}),
})
