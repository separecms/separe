// TES-723: the layout blocks of rich text in the Demo site: columns, a block equation, buttons, a breadcrumb and toggle
// headings. The guide (a public, translatable page tree, so the breadcrumb has a trail) takes the four block types in
// its body, and its page "Page layout" under "Editing content" uses each of them; the Next.js example renders it under
// /guide/page-layout. The handbook (private, Notion-style) offers the same blocks from "/".
import type { MemberDef } from '../../schema/types.ts'

/** The block members of the layout blocks (a toggle heading is a heading: every rich text has it). */
export const LAYOUT_BLOCKS: MemberDef[] = [{ type: 'columns' }, { type: 'equation' }, { type: 'button' }, { type: 'breadcrumb' }]

/** The guide page that shows them: [id, parent, order, title, summary] as in DEMO_GUIDE. English only. */
export const LAYOUT_GUIDE_PAGE: [string, string | null, number, string, string] = ['guide-page-layout', 'guide-editing', 20, 'Page layout',
  'Columns, buttons, equations and sections that fold: the layout blocks of rich text.']

/**
 * Its body, in Markdown: the server reads the breadcrumb line, the toggle headings (<details> with a heading as the
 * summary), the columns (<div class="columns">), the equation ($$) and the buttons ([button: Label](target)).
 */
export const LAYOUT_GUIDE_BODY = [
  '[breadcrumb]',
  'Rich text holds more than paragraphs. Put text side by side in columns, add a button, write an equation, or fold a section under its heading so readers open what they need.',
  '## Columns',
  '<div class="columns">',
  '<div class="column">',
  '',
  '### Draft',
  '',
  'Every change is saved as a draft at once. Nobody outside the team sees it.',
  '',
  '</div>',
  '<div class="column">',
  '',
  '### Published',
  '',
  'The website shows the published version until you publish the draft.',
  '',
  '</div>',
  '</div>',
  '',
  'Two to four columns sit side by side on wide screens and one below the other on phones.',
  '## Buttons',
  '[button: Read about drafts and history](doc:guide-drafts)',
  '[button outline: Open the Separe docs](https://separe.dev/docs)',
  '## Equations',
  'Reading time in minutes, for a text of *w* words read at 200 words a minute:',
  '$$',
  't = \\left\\lceil \\frac{w}{200} \\right\\rceil',
  '$$',
  '<details>',
  '<summary><h2>Sections that fold</h2></summary>',
  '',
  'A toggle heading folds everything below it up to the next heading of the same level. Readers see the heading and open the section when they need it.',
  '',
  '<details>',
  '<summary><h3>Does folded text still count for search?</h3></summary>',
  '',
  'Yes. The text is on the page, inside a details element, so search engines and the browser\'s find read it.',
  '',
  '</details>',
  '',
  '</details>',
].join('\n\n')
