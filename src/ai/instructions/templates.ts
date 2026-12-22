// TES-944: ready-made instructions (the gallery behind "New instruction" at every level). Picking one fills the editor;
// what is saved is an ordinary instruction the person owns and edits, with no link back to the template.
//
// Each text works as it is, says itself when it applies ("When you write about a product: …") and names no model,
// brand or language. `prefer` names document types: in a project that has one of them the draft applies to those types
// only; elsewhere it is always on.
import type { App } from '../../server/context.ts'
import type { Activation, AppliesTo } from './model.ts'

export interface InstructionTemplate {
  id: string
  title: string
  /** One sentence for the gallery card. */
  description: string
  /** An icon name for the card. */
  icon: string
  body: string
  prefer?: string[]
}

export const INSTRUCTION_TEMPLATES: InstructionTemplate[] = [
  {
    id: 'tone-of-voice', title: 'Tone of voice', icon: 'megaphone', description: 'How you sound: who you speak to, how formal you are, what you never say.',
    body: `- Speak to the reader directly, as one competent person to another. Friendly, calm, never pushy.
- Write "we" for us and "you" for the reader. In a language with a formal and an informal "you", use the one the existing content uses, and never mix them.
- Explain a technical term the first time it appears.
- Joke rarely, and never about the reader, competitors or a problem someone has.
- Admit limits. If something is not possible or not known, say so and offer the next step.`,
  },
  {
    id: 'plain-language', title: 'Plain language', icon: 'text', description: 'Short sentences, common words and one idea at a time, so that everyone understands.',
    body: `- One idea per sentence, one topic per paragraph. Aim for sentences under 20 words.
- Use the everyday word. Keep a technical term only when the reader needs it, and explain it once.
- Say who does what: "We check the application", not "The application is checked".
- Put the answer or the most important fact first, the background after it.
- Turn steps into a numbered list and three or more parallel items into a bulleted list.
- Write out an abbreviation the first time.`,
  },
  {
    id: 'seo-basics', title: 'SEO basics', icon: 'search', description: 'Titles, descriptions, headings and links that search engines and readers understand.',
    body: `- An SEO title says what the page is about, in at most 60 characters, with the main topic first. Each page has its own.
- An SEO description is one or two full sentences, 120 to 155 characters, on what the reader finds on the page. It promises nothing the page does not have.
- Use the words people search with where they fit the sentence. Never repeat a keyword for its own sake.
- Headings describe the section below them and follow in order, without skipping a level.
- A link's text says where it leads, never "click here".
- A slug is short, lower-case, with hyphens and without dates or filler words.`,
  },
  {
    id: 'product-texts', title: 'Product texts', icon: 'shopping-bag', description: 'Descriptions that help people decide: what it is, who it is for, exact facts.', prefer: ['product', 'products', 'service', 'item'],
    body: `When you write about a product or a service:
- Start with what it is and who it is for, in one or two sentences.
- Turn a feature into what it does for the buyer: "8,000 mAh, about two days of use", not "a powerful battery".
- Take sizes, materials, compatibility, prices and delivery only from the document. When a value is missing, leave it out and say in your answer that it is missing.
- Write numbers with their units, in the form the other products use.
- Say what it is not suitable for when the document says so.
- Make no health, safety or environmental claim, and no comparison with a competitor, that the document does not contain.`,
  },
  {
    id: 'news-and-press', title: 'News and press', icon: 'newspaper', description: 'News and press releases: the facts first, sources named, quotes untouched.', prefer: ['news', 'newsItem', 'article', 'press', 'pressRelease', 'post'],
    body: `When you write news or a press release:
- The first paragraph answers who, what, when and where. The reason and the background follow, the least important last.
- The headline states the news as a sentence with a verb. No teasers, no questions.
- Write in the third person and in the past tense for what happened. Give full dates, not "yesterday" or "recently".
- Name the source of every claim that is not our own.
- Copy a quotation word for word with the speaker's name and role. Never write, shorten or improve one.
- Keep opinion out of the text, unless it is quoted.`,
  },
  {
    id: 'translation', title: 'Translation', icon: 'languages', description: 'Translations that read as if written in the language, with names and numbers kept.',
    body: `When you translate:
- Translate the meaning, not the words. The result reads as if it was first written in the target language.
- Keep the tone, the level of formality and the length close to the source.
- Add nothing, leave nothing out and correct nothing in silence. Point out an error in the source in your answer.
- Keep brand and product names, code, links and placeholders as they are.
- Write dates, numbers, currency signs and quotation marks the way the target language does. Do not convert currencies or units.
- Use the same term for the same thing in the whole text, and the glossary's term where there is one.`,
  },
  {
    id: 'accessibility', title: 'Accessibility and alt texts', icon: 'accessibility', description: 'Alt texts, link texts and headings that work with a screen reader.',
    body: `- An alt text says what matters about the image in this place, in one sentence of at most 125 characters. Do not start with "Image of".
- If the image has text on it that the page does not repeat, the alt text contains it. For a chart, say what it shows.
- An image that is only decoration has an empty alt text.
- Do not guess who is in a photo, or a person's age, origin or health.
- A link's text makes sense on its own, without the sentence around it.
- Never refer to something only by its colour or position ("the green button on the right").
- Do not write whole words or sentences in capital letters.`,
  },
  {
    id: 'legal-caution', title: 'Legal caution', icon: 'scale', description: 'No promises or advice nobody approved; legal texts stay as they are.',
    body: `- Do not change the wording of terms, privacy notices, contracts, warranties, warnings or other legal text. Propose the change and say that a person has to check it.
- Give no legal, medical, tax or investment advice. Describe what we offer and name who can advise.
- Promise no result, deadline, price or availability that the document does not state.
- Do not use "guaranteed", "the best", "100%", "risk-free" or the same in any other language without the proof in the document.
- Do not write about a named private person unless the document already does. Never add personal data.
- When you are not sure that a claim is allowed, leave it out and say so in your answer.`,
  },
]

export interface InstructionTemplateView extends Omit<InstructionTemplate, 'prefer'> { activation: Activation; appliesTo: AppliesTo }

/** The gallery as a level sees it: in a project, a template for some types applies to the ones the project has. */
export function instructionTemplates(app: App, projectId: string | null): InstructionTemplateView[] {
  const types = projectId ? new Set(app.schemas.get(projectId).documentTypes().map((t) => t.name)) : null
  return INSTRUCTION_TEMPLATES.map(({ prefer, ...t }) => {
    const found = types ? (prefer ?? []).filter((x) => types.has(x)) : []
    return { ...t, activation: found.length ? 'auto' : 'always', appliesTo: found.length ? { types: found } : {} }
  })
}
