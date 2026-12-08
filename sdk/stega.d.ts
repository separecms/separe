// TES-009: stega encoding and data-separe attributes for visual editing.

/** What a stega block or a data-separe attribute says about a value: the document field it came from. */
export interface SourcePayload {
  origin: 'separe'
  projectId: string
  dataset: string
  /** Document id (published id, never `drafts.`). */
  id: string
  type: string
  /** Field path inside the document: `title`, `title.en`, `body[_key=="a1"].children[_key=="s1"].text`. */
  path: string
  /** The CMS URL (`https://cms.example.com`), when the client was configured with one. */
  studioUrl?: string
}

/** `resultSourceMap` of a query response (`?resultSourceMap=true`). */
export interface ResultSourceMap {
  documents: { _id: string; _type: string }[]
  paths: string[]
  /** Result path (`$[0].title`) → indexes into `documents` and `paths`. */
  mappings: Record<string, { document: number; path: number }>
}

export interface StegaFilterContext {
  value: string
  resultPath: (string | number)[]
  sourcePath: string
  document: { _id: string; _type: string }
  filterDefault: (ctx: StegaFilterContext) => boolean
}

export interface StegaConfig {
  enabled?: boolean
  /** The CMS URL, so a click opens the right Studio (`https://cms.example.com`). */
  studioUrl?: string
  /** Which strings to encode (default: prose only; see defaultStegaFilter). */
  filter?: (ctx: StegaFilterContext) => boolean
  /** Also encode in the published perspective (the Next helpers set it in draft mode). */
  published?: boolean
}

export declare function stegaEncode(payload: Omit<SourcePayload, 'origin'>): string
export declare function stegaDecode(text: string): SourcePayload | null
export declare function stegaDecodeAll(text: string): SourcePayload[]
export declare function stegaSplit(text: string): { cleaned: string; encoded: string }
/** Remove stega from a string or any JSON value (copies objects and arrays). */
export declare function stegaClean<T>(value: T): T
export declare function formatResultPath(segs: (string | number)[]): string
export declare function defaultStegaFilter(ctx: Pick<StegaFilterContext, 'value' | 'resultPath' | 'sourcePath'>): boolean
export declare function stegaEncodeResult<T>(result: T, sourceMap: ResultSourceMap | null | undefined, options?: { projectId: string; dataset: string; studioUrl?: string; filter?: StegaConfig['filter'] }): T
export declare function encodeDataAttribute(payload: Omit<SourcePayload, 'origin'>): string
export declare function decodeDataAttribute(value: string | null | undefined): SourcePayload | null
/** `createDataAttribute({ projectId, dataset, studioUrl, id, type })('mainImage')` → the `data-separe` attribute value. */
export declare function createDataAttribute(base: Omit<SourcePayload, 'origin' | 'path'>): (path: string) => string
