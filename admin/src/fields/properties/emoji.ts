// 0.54 (TES-443): the page icon picker's emoji, grouped, with search words. A curated set (no dependency): the icons
// people pick for pages, not the whole Unicode list. Any emoji can still be pasted into the picker's search box.

export interface EmojiGroup { name: string; items: [emoji: string, words: string][] }

export const EMOJI: EmojiGroup[] = [
  { name: 'Documents', items: [
    ['📄', 'page document file'], ['📝', 'memo note write'], ['📌', 'pin pinned'], ['📎', 'clip attachment'], ['📚', 'books library docs'],
    ['📖', 'book read guide'], ['📓', 'notebook journal'], ['📒', 'ledger notebook'], ['🗂️', 'index dividers folders'], ['📁', 'folder'],
    ['📂', 'open folder'], ['🗃️', 'card file box archive'], ['🗄️', 'cabinet archive'], ['📋', 'clipboard checklist'], ['📑', 'bookmark tabs'],
    ['🔖', 'bookmark tag'], ['🏷️', 'label tag'], ['📰', 'newspaper news'], ['🗞️', 'rolled newspaper press'], ['✉️', 'envelope email mail'],
    ['📮', 'postbox mail'], ['📦', 'package box shipping'], ['🧾', 'receipt invoice'], ['📜', 'scroll policy'], ['📃', 'curl page'],
  ] },
  { name: 'Work', items: [
    ['💡', 'idea light bulb'], ['🎯', 'target goal'], ['🚀', 'rocket launch ship'], ['📈', 'chart up growth'], ['📉', 'chart down'],
    ['📊', 'bar chart stats report'], ['🗓️', 'calendar plan schedule'], ['📅', 'date calendar'], ['⏰', 'alarm clock deadline'], ['⏳', 'hourglass waiting'],
    ['✅', 'check done task'], ['☑️', 'checkbox todo'], ['❗', 'important exclamation'], ['❓', 'question faq'], ['⚠️', 'warning caution'],
    ['🔥', 'fire hot urgent'], ['⭐', 'star favourite'], ['🏆', 'trophy win award'], ['🧭', 'compass direction strategy'], ['🗺️', 'map roadmap'],
    ['🧩', 'puzzle piece integration'], ['🔧', 'wrench tool settings'], ['⚙️', 'gear settings config'], ['🛠️', 'tools build'], ['🔒', 'lock security private'],
    ['🔑', 'key access'], ['🧪', 'test experiment lab'], ['🐛', 'bug issue'], ['🤝', 'handshake deal partner'], ['💼', 'briefcase business'],
    ['💰', 'money budget'], ['💳', 'card payment billing'], ['🛒', 'cart shop commerce'], ['📣', 'megaphone announcement marketing'], ['📢', 'loudspeaker news'],
    ['🎓', 'graduation learn course'], ['🧠', 'brain think knowledge'], ['🔍', 'search magnifier research'], ['🔗', 'link chain'], ['📍', 'location pin place'],
  ] },
  { name: 'People', items: [
    ['👋', 'wave hello welcome'], ['🙌', 'hands celebrate'], ['👍', 'thumbs up ok'], ['👏', 'clap applause'], ['🙏', 'thanks please'],
    ['💪', 'strong muscle'], ['👀', 'eyes look review'], ['🧑‍💻', 'developer coder'], ['👩‍🎨', 'artist designer'], ['🧑‍🏫', 'teacher'],
    ['👥', 'team people group'], ['🧑‍🤝‍🧑', 'together people'], ['😀', 'smile happy'], ['😎', 'cool sunglasses'], ['🤔', 'thinking hmm'],
    ['🥳', 'party celebrate'], ['😴', 'sleep tired'], ['🤖', 'robot ai bot agent'], ['👻', 'ghost'], ['❤️', 'heart love'],
  ] },
  { name: 'Nature', items: [
    ['🌱', 'seedling grow start'], ['🌿', 'herb leaf'], ['🍀', 'clover luck'], ['🌳', 'tree'], ['🌲', 'evergreen tree'],
    ['🌵', 'cactus'], ['🌸', 'blossom flower'], ['🌻', 'sunflower'], ['🍁', 'maple autumn'], ['🌊', 'wave ocean sea'],
    ['⛰️', 'mountain'], ['🏔️', 'snow mountain'], ['🌋', 'volcano'], ['☀️', 'sun weather'], ['🌙', 'moon night'],
    ['⭐', 'star'], ['🌈', 'rainbow'], ['⚡', 'lightning fast'], ['❄️', 'snow winter'], ['🌍', 'earth globe world'],
    ['🐶', 'dog'], ['🐱', 'cat'], ['🦊', 'fox'], ['🐻', 'bear'], ['🐼', 'panda'],
    ['🦉', 'owl wise'], ['🐝', 'bee busy'], ['🦋', 'butterfly'], ['🐢', 'turtle slow'], ['🐙', 'octopus'],
  ] },
  { name: 'Food', items: [
    ['☕', 'coffee'], ['🍵', 'tea'], ['🍎', 'apple'], ['🍋', 'lemon'], ['🍓', 'strawberry'],
    ['🥑', 'avocado'], ['🍕', 'pizza'], ['🍔', 'burger'], ['🌮', 'taco'], ['🍣', 'sushi'],
    ['🍰', 'cake'], ['🍪', 'cookie'], ['🍩', 'donut'], ['🍿', 'popcorn'], ['🍷', 'wine'],
  ] },
  { name: 'Places', items: [
    ['🏠', 'home house'], ['🏢', 'office building company'], ['🏬', 'store shop mall'], ['🏫', 'school'], ['🏥', 'hospital health'],
    ['🏛️', 'classical building institution'], ['🏰', 'castle'], ['⛪', 'church'], ['🏝️', 'island holiday'], ['🏖️', 'beach'],
    ['🏕️', 'camping'], ['🗽', 'statue liberty'], ['🗼', 'tower'], ['✈️', 'plane travel flight'], ['🚗', 'car'],
    ['🚲', 'bicycle bike'], ['🚆', 'train'], ['⛵', 'sailboat'], ['🛰️', 'satellite'], ['🌆', 'city'],
  ] },
  { name: 'Objects', items: [
    ['💻', 'laptop computer'], ['🖥️', 'desktop computer'], ['📱', 'phone mobile'], ['⌨️', 'keyboard'], ['🖱️', 'mouse'],
    ['🖨️', 'printer'], ['📷', 'camera photo'], ['🎥', 'video camera film'], ['🎬', 'clapper film movie'], ['🎙️', 'microphone podcast'],
    ['🎧', 'headphones audio music'], ['🎵', 'music note'], ['🎨', 'palette art design'], ['🖌️', 'paintbrush'], ['✏️', 'pencil edit'],
    ['🖊️', 'pen'], ['📐', 'triangle ruler'], ['📏', 'ruler measure'], ['🔔', 'bell notification'], ['🎁', 'gift present'],
    ['🎉', 'party popper celebrate'], ['🎈', 'balloon'], ['🕹️', 'joystick game'], ['🎲', 'dice game'], ['♟️', 'chess strategy'],
    ['🧲', 'magnet'], ['🔋', 'battery'], ['💎', 'gem diamond'], ['🪴', 'potted plant'], ['🕯️', 'candle'],
  ] },
  { name: 'Symbols', items: [
    ['✨', 'sparkles new magic'], ['💬', 'speech chat comment'], ['💭', 'thought'], ['🗨️', 'speech left'], ['ℹ️', 'information info'],
    ['🔴', 'red circle'], ['🟠', 'orange circle'], ['🟡', 'yellow circle'], ['🟢', 'green circle'], ['🔵', 'blue circle'],
    ['🟣', 'purple circle'], ['⚫', 'black circle'], ['⚪', 'white circle'], ['🔶', 'orange diamond'], ['🔷', 'blue diamond'],
    ['➕', 'plus add'], ['➖', 'minus'], ['✖️', 'multiply'], ['♻️', 'recycle'], ['🔁', 'repeat'],
    ['🆕', 'new'], ['🆗', 'ok'], ['🔝', 'top'], ['💯', 'hundred'], ['🚧', 'construction wip'],
  ] },
]

/** Every emoji of the picker, once (for "Random"). */
export const ALL_EMOJI = [...new Set(EMOJI.flatMap((g) => g.items.map(([e]) => e)))]
