// WS-T (TES-246): glossary matching and checks. The translator (the AI prompt, the agent's work) gets the terms as
// instructions; for every provider the result is checked: a glossary term in the source must appear as its preferred
// translation in the target, and a "do not translate" term must appear unchanged.
import type { GlossaryEntry, IssueOut } from './store.ts'

export interface GlossaryTerm { term: string; translation?: string; doNotTranslate: boolean; caseSensitive: boolean }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const termRe = (term: string, caseSensitive: boolean) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(term)}(?![\\p{L}\\p{N}])`, caseSensitive ? 'u' : 'iu')

/** Glossary entries for one language pair (terms with a translation into `target`, and "do not translate" terms). */
export function termsFor(entries: GlossaryEntry[], source: string, target: string): GlossaryTerm[] {
  return entries
    .filter((e) => e.sourceLocale === source && (e.doNotTranslate || e.translations[target]))
    .map((e) => ({ term: e.term, translation: e.doNotTranslate ? undefined : e.translations[target], doNotTranslate: e.doNotTranslate, caseSensitive: e.caseSensitive }))
}

/** Terms that occur in a source text. */
function termsIn(text: string, terms: GlossaryTerm[]): GlossaryTerm[] {
  return terms.filter((t) => termRe(t.term, t.caseSensitive).test(text))
}

/** Glossary issues of one translated segment. */
export function checkSegment(source: string, target: string, terms: GlossaryTerm[], segment?: string): IssueOut[] {
  const out: IssueOut[] = []
  for (const t of termsIn(source, terms)) {
    if (t.doNotTranslate) {
      if (!termRe(t.term, true).test(target)) out.push({ code: 'glossary_untranslatable_changed', term: t.term, segment, message: `"${t.term}" must stay untranslated: the translation does not contain "${t.term}" as whole words, with this case` })
    } else if (t.translation && !termRe(t.translation, t.caseSensitive).test(target)) {
      // TES-742: whole words as written; a declined or conjugated form (Czech "stupni" for "stupeň") is reported too.
      out.push({ code: 'glossary_term_missing', term: t.term, segment, message: `"${t.term}" should be translated as "${t.translation}": the translation does not contain "${t.translation}" as whole words. Terms match as written, so an inflected form is reported too; accept it if only the form differs` })
    }
  }
  return out
}

/** A short instruction block for providers that read prompts (LLM, agents). */
export function glossaryPrompt(terms: GlossaryTerm[]): string {
  if (!terms.length) return ''
  const dnt = terms.filter((t) => t.doNotTranslate).map((t) => t.term)
  const tr = terms.filter((t) => !t.doNotTranslate).map((t) => `${t.term} → ${t.translation}`)
  return [dnt.length ? `Never translate: ${dnt.join(', ')}.` : '', tr.length ? `Use these translations: ${tr.join('; ')}.` : ''].filter(Boolean).join(' ')
}
