/**
 * An expected failure with a stable code and a next step. It carries the PluginError brand (plugin API 2) without
 * importing separe/schema, so the plugin loads from any folder: routes answer with the core error envelope and MCP
 * tools with an `isError` result, and the failure does not count against the plugin's health.
 */
export class SeoError extends Error {
  constructor(status, code, message, hint, details) { super(message); this.name = 'PluginError'; this.status = status; this.code = code; if (hint) this.hint = hint; if (details !== undefined) this.details = details }
}
Object.defineProperty(SeoError.prototype, Symbol.for('separe.pluginError'), { value: true })
