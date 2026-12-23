// Colours of a card: reading any CSS colour a theme may hold (hex, rgb(), hsl(), a name), and which text can be read on
// which ground. The renderer draws an unknown name as black, so the settings page reports one (isColour()).

const NAMES = new Map(`
aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000 blanchedalmond:ffebcd
blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed
cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9
darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f
darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969
dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700
goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0
khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff
lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa
lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6
magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371
mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1
moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 orchid:da70d6
palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd
powderblue:b0e0e6 purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460
seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa
springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff
whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32
`.trim().split(/\s+/).map((x) => x.split(':')))

const channel = (v, max = 255) => Math.min(max, Math.max(0, v))

/** A CSS colour as `[red, green, blue]` (0 to 255), or null when it is none. Transparency is left out. */
export function parseColour(value) {
  let c = String(value ?? '').trim().toLowerCase()
  if (NAMES.has(c)) c = `#${NAMES.get(c)}`
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(c)?.[1]
  if (hex) return (hex.length < 6 ? [...hex].map((x) => x + x) : hex.match(/../g)).slice(0, 3).map((x) => parseInt(x, 16))
  const call = /^(rgb|hsl)a?\((.+)\)$/.exec(c)
  if (!call) return null
  const parts = call[2].split(/[\s,/]+/).filter(Boolean)
  const n = parts.slice(0, 3).map((x) => parseFloat(x))
  if (n.length < 3 || n.some((x) => !Number.isFinite(x))) return null
  if (call[1] === 'rgb') return n.map((x, i) => Math.round(channel(parts[i].endsWith('%') ? x * 2.55 : x)))
  const [h, s, l] = [((n[0] % 360) + 360) % 360, channel(n[1], 100) / 100, channel(n[2], 100) / 100]
  const f = (k0) => { const k = (k0 + h / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))) }
  return [f(0), f(8), f(4)]
}

export const isColour = (value) => String(value ?? '').trim().toLowerCase() === 'transparent' || parseColour(value) !== null

/** WCAG relative luminance (0 black, 1 white). */
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The WCAG contrast of two colours (1 to 21), or null when one is no colour. */
export function contrast(a, b) {
  const [x, y] = [parseColour(a), parseColour(b)]
  if (!x || !y) return null
  const [hi, lo] = [luminance(x), luminance(y)].sort((m, n) => n - m)
  return (hi + 0.05) / (lo + 0.05)
}

/** A colour that needs light things on it. */
export function isDark(value) {
  const c = parseColour(value)
  return !!c && 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] < 128
}

/** What large text needs to be read (WCAG 2.2 AA): text on a card is 20 px bold or larger. */
const LARGE_TEXT = 3

/**
 * The text colour for a ground: the first of `wanted` that can be read on it, else black or white, whichever is
 * clearer. A ground that is no known colour keeps the first one.
 */
export function readableOn(ground, wanted) {
  if (!parseColour(ground)) return wanted[0]
  const fits = wanted.find((c) => (contrast(ground, c) ?? 0) >= LARGE_TEXT)
  return fits ?? (contrast(ground, '#ffffff') >= contrast(ground, '#111827') ? '#ffffff' : '#111827')
}
