// TES-293: signed Separe webhooks for any framework with Web Request/Response (no framework import).

/**
 * Verify `separe-signature` (`t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>`) against the raw body.
 * Rejects timestamps more than `toleranceSec` (default 300) away from now. Several `v1=` values are accepted (rotation).
 */
export declare function verifySepareSignature(
  rawBody: string | Uint8Array | ArrayBuffer,
  header: string | null | undefined,
  secret: string,
  toleranceSec?: number,
  nowSec?: number,
): Promise<boolean>

/** Constant-time string comparison (length is not secret). */
export declare function timingSafeEqualString(a: string, b: string): boolean

/** The webhook body: whatever the webhook's projection returns (include `_id` and `_type`). */
export interface WebhookBody { _id?: string; _type?: string; [key: string]: unknown }

/**
 * Cache tags a webhook body touches. `tagPrefix` is the project's root tag `separe:<projectId>` (or your own prefix):
 * `<prefix>:untyped` always, `<prefix>:type:<_type>`, `<prefix>:doc:<_id>`, `<prefix>:routes` when URLs changed,
 * `<prefix>:dictionary` / `<prefix>:redirects` for those documents. Throws without a prefix.
 */
export declare function webhookTags(body: unknown, tagPrefix: string): string[]

export interface ReadWebhookOptions {
  /** The webhook's secret (Settings › API › Webhooks), or a function returning it at request time. */
  secret: string | undefined | (() => string | undefined)
  /** The project the webhook belongs to. Default: the delivery's `separe-project-id` header. Tags start with `separe:<projectId>`. */
  projectId?: string
  /** Replaces the `separe:<projectId>` part of the built-in tags. Default: `separe:<projectId>` (as the query API's `cacheTags`). */
  tagPrefix?: string
  /** Maximum signature age in seconds. Default 300. */
  toleranceSec?: number
  /** Extra tags for a body, e.g. `(b) => [\`post:${b.slug}\`]`. */
  tags?: (body: any) => string[] | Promise<string[]>
}

export type WebhookResult =
  | { ok: true; body: WebhookBody; /** The project id the tags were built from (null when `tagPrefix` was given and no id was known). */ projectId: string | null; tags: string[] }
  | {
      ok: false
      status: 400 | 401 | 500
      code: 'missing_secret' | 'invalid_signature' | 'invalid_json' | 'missing_project_id'
      /** A JSON error response (`{ error: { code, message, hint } }`) to return as is. */
      response: Response
    }

/**
 * Verify a webhook delivery and work out the cache tags it touches. Pass the webhook secret, or options.
 * Reads the request body; do not read it before.
 */
export declare function readWebhook(request: Request, secret: string | undefined | ReadWebhookOptions): Promise<WebhookResult>
