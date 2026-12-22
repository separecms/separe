// Text on its way into someone else's format. Text from activity (labels, names) is user-written: each kind neutralizes
// the markup that would ping or link (Slack's <!channel>, Google Chat's <users/all>, Discord's @everyone, Teams' links).

/** Slack's three control characters, and Google Chat's card text (a small HTML subset). */
export const htmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** Google Chat's plain text has no escapes: angle brackets (links, <users/all>) become look-alikes. */
export const chatEsc = (s: string) => s.replace(/</g, '‹').replace(/>/g, '›')
/** Markdown links and images in Teams and Discord text: the brackets become look-alikes. */
export const mdEsc = (s: string) => s.replace(/\[/g, '［').replace(/\]/g, '］')
export const OPEN = 'Open in Separe'
