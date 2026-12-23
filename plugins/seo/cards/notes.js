// What a card leaves out or puts in place of something, in words for the person who looks at it: the Share image tab,
// ?json=1 of the preview and seo_card_preview show the list.
import { cardFonts } from './draw.js'
import { wordsOf } from './render.js'
import { fontForScript } from './text.js'

const NAMES = { title: 'title', subtitle: 'subtitle', eyebrow: 'eyebrow', date: 'date', 'site.name': 'site name', 'site.host': 'website address', 'type.title': 'name of the type' }
const list = (chars) => (chars.length > 12 ? `${chars.slice(0, 12).join(' ')} …` : chars.join(' '))

/** The notes of a planned card: `[{ path, code, message, hint?, characters? }]`, about the values its template shows. */
export async function cardNotes(ctx, plan) {
  const { heading, body, uploads } = await cardFonts(ctx, plan)
  const { left } = wordsOf({ ...plan.values, 'theme.headingFont': heading, 'theme.bodyFont': body }, { uploads })
  const template = JSON.stringify(plan.template.def.root)
  const shown = (k) => new RegExp(`\\{\\{\\s*${k.replace('.', '\\.')}\\s*\\}\\}`).test(template)
  const instead = plan.values['site.name'] ? 'the name of the website' : 'the name of the type'
  const notes = []
  if (!plan.hasTitle && shown('title')) notes.push({ path: 'title', code: 'no_title', message: `This document has no title, so the card shows ${instead}.`, hint: 'Write a title, or name the field with options.og.title on the type' })
  for (const [k, { emoji, missing, text }] of Object.entries(left)) {
    if (!shown(k)) continue
    const end = k === 'title' && !text ? ` Nothing else is left of it, so the card shows ${instead}.` : ''
    if (emoji.length) notes.push({ path: k, code: 'emoji_left_out', message: `The ${NAMES[k]} has emoji, which a card cannot draw: ${list(emoji)}. The card leaves them out.${missing.length ? '' : end}`, characters: emoji })
    if (missing.length) {
      const f = fontForScript(missing.join(''))
      notes.push({
        path: k, code: 'characters_left_out', characters: missing,
        message: `The fonts of this card have no ${missing.length === 1 ? 'character' : 'characters'} ${list(missing)} (in the ${NAMES[k]}). The card leaves ${missing.length === 1 ? 'it' : 'them'} out.${end}`,
        hint: f ? `Install a font with ${f.script} letters, such as ${f.font}, and choose it as the heading and body font (Share images, or seo_card_font)` : 'Choose a font that has them (Share images, or seo_card_font)',
      })
    }
  }
  return notes
}
