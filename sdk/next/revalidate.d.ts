export interface RevalidateHandlerOptions {
  /** HMAC secret of the Separe webhook, or a function returning it at request time. */
  secret: string | (() => string | undefined)
  /** Extra tags to revalidate for a webhook body, e.g. `(b) => [\`post:${b.slug}\`]`. */
  tags?: (body: any) => string[] | Promise<string[]>
  /** The project the webhook belongs to. Default: the delivery's `separe-project-id` header. */
  projectId?: string
  /** Replaces the `separe:<projectId>` part of the built-in tags. Must match `defineLive({ tagPrefix })`. Default: none. */
  tagPrefix?: string
  /** Defaults to `revalidateTag` from `next/cache`. */
  revalidateTag?: (tag: string, profile: string) => unknown
  /** Maximum signature age in seconds. Default 300. */
  toleranceSec?: number
}

export declare function createRevalidateHandler(options: RevalidateHandlerOptions): (request: Request) => Promise<Response>

/** Route handler using `process.env.SEPARE_WEBHOOK_SECRET`. */
export declare const POST: (request: Request) => Promise<Response>

