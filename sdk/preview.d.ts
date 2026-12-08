// TES-009: draft-mode secrets and short-lived tokens from the Studio (Web Crypto; any runtime).
export interface PreviewTokenPayload { projectId: string; dataset: string; exp: number }
export declare function verifyPreviewToken(token: unknown, secret: string, options?: { projectId?: string; dataset?: string; now?: number }): Promise<PreviewTokenPayload | null>
/** The preview secret itself, or a valid token signed with it. */
export declare function verifyPreviewSecret(given: unknown, secret: string, options?: { projectId?: string; dataset?: string; now?: number }): Promise<boolean>
export declare const PREVIEW_PERSPECTIVE_RE: RegExp
export declare const PREVIEW_PERSPECTIVE_COOKIE: 'separe-preview-perspective'

// TES-294: draft mode on Web Request/Response (Astro, SvelteKit, Nuxt, React Router, Hono…). Next.js: separe/next.

/** A preview perspective: `drafts`, `published`, `raw`, `release:<id>` or a release stack such as `<id>,drafts`. */
export type PreviewPerspective = 'published' | 'drafts' | 'raw' | `release:${string}` | `${string},${string}`

export interface DraftState {
  enabled: boolean
  /** `published` when draft mode is off; otherwise the perspective chosen in the Studio (default `drafts`). Pass it to `client.fetch` as is. */
  perspective: PreviewPerspective
}

export interface EnableDraftModeOptions {
  /** The project's preview secret (Settings › Websites). Also signs the draft cookie. */
  secret: string | undefined
  /** Only accept Studio tokens of this project. */
  projectId?: string
  /** Only accept Studio tokens for this dataset, so a token for `staging` cannot open production drafts. */
  dataset?: string
  /** Where to go when the request has no valid `redirect`. Default `/`. */
  fallback?: string
  /** Lifetime of the draft cookie in seconds. Default 28800 (8 hours). */
  maxAge?: number
  /** For tests: the current time in milliseconds. */
  now?: number
}

/** Name of the signed draft cookie: `separe-draft`. */
export declare const DRAFT_COOKIE: 'separe-draft'
/** Default lifetime of the draft cookie in seconds (8 hours). */
export declare const DRAFT_MAX_AGE: number

/** The enable route: verify the Studio token (or secret), set the signed cookies, redirect (303 after POST, else 307). 401 JSON on a bad secret. */
export declare function enableDraftMode(request: Request, options: EnableDraftModeOptions): Promise<Response>
/** The disable route: clear the cookies and redirect. */
export declare function disableDraftMode(request: Request, options?: { fallback?: string }): Promise<Response>
/** Draft mode for this request, from the signed cookie. Only the `Cookie` header is read. */
export declare function readDraftMode(
  request: { headers: { get(name: string): string | null } } | string,
  secret: string | undefined | { secret: string | undefined; now?: number },
): Promise<DraftState>
/** A same-origin relative path, or `fallback` (default `/`). Refuses `//host`, `/\host` and control characters. */
export declare function safeRedirect(path: unknown, fallback?: string): string
/** `drafts` for anything that is not a valid perspective; a bare release id becomes `release:<id>`. */
export declare function normalizePreviewPerspective(value: unknown): PreviewPerspective
