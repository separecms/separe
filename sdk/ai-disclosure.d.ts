// TES-560: types for the AI disclosure helper (sdk/ai-disclosure.js).
/** The `_ai` stamp Separe keeps on every document an AI agent wrote or changed. */
export interface AiStamp {
  /** generated: an AI agent created the document; assisted: an AI agent changed a document a person created. */
  generated: 'generated' | 'assisted'
  /** The last AI write (ISO time). */
  writtenAt: string
  /** The first human review after that write; absent when no person reviewed it yet. */
  reviewedAt?: string
  /** How it was reviewed: a person edited it, published it, marked it reviewed, or approved the AI's change. */
  review?: 'edit' | 'publish' | 'mark' | 'approval'
}
export interface AiDisclosureText {
  generated?: string
  assisted?: string
  generatedText?: string
  assistedText?: string
  /** `{date}` is replaced with the review date. */
  reviewedText?: string
  unreviewedText?: string
}
export interface AiDisclosureOptions {
  /** "always" (default): every AI-written or AI-changed text; "unreviewed": only text no person reviewed. */
  when?: 'always' | 'unreviewed'
  /** For the review date. Default "en". */
  locale?: string
  timeZone?: string
  text?: AiDisclosureText
}
export interface AiDisclosure {
  generated: 'generated' | 'assisted'
  reviewed: boolean
  reviewedAt: string | null
  writtenAt: string
  /** A short badge: "AI-generated" or "AI-assisted". */
  label: string
  /** A sentence for under the text. */
  text: string
  /** The schema.org IPTC digital source type. */
  digitalSourceType: string
}
export declare const AI_SOURCE_TYPES: { generated: string; assisted: string }
export declare function aiStamp(ai: unknown): AiStamp | null
export declare function isAiReviewed(ai: unknown): boolean
export declare function aiDigitalSourceType(ai: unknown): string | null
export declare function aiDisclosure(ai: unknown, opts?: AiDisclosureOptions): AiDisclosure | null
export declare function aiJsonLd(ai: unknown): { digitalSourceType?: string }
