# Brand

The Separe brand: **Cobalt Room** (direction C, chosen by the owner on 2026-11-13 on the website prototype and applied to the product, the Studio and the CLI, on 2026-11-14). It replaced the earlier wine-and-brass "Booth" direction. Every asset is generated from one geometry and one palette in [`brand/build.mjs`](build.mjs) (`node brand/build.mjs`), so the Studio, the CLI, the docs and the icons never drift apart. `test/brand.test.ts` checks that the Studio theme, the CLI palette and the terminal logo match [`tokens.json`](tokens.json) and that the Studio's key colour pairs pass WCAG AA.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="lockup-on-dark.svg">
    <img src="lockup.svg" height="72" alt="separe">
  </picture>
</p>

## Concept

A *séparé* is a separate room: the private booth of a café, the corner where your party sits apart. In Cobalt Room the room is a field of colour and the mark is its doorway.

- **The arch** is the doorway into your own space, self-hosted and closed to the street.
- **The table** is the content, where people and their agents sit together.
- **One colour.** The mark is drawn in a single ink: cobalt on white, white on cobalt or on dark. The contrast between the field and the doorway does the work the old second colour did.
- **White, chalk and ink, with one saturated cobalt.** Cobalt is rare on purpose: primary actions, links, focus, the active item and the mark. Everything else stays white, chalk, slate and ink.

The name is written **Separe** in running text and `separe` in code, the CLI, npm, URLs and the wordmark. The wordmark has no accents.

## Construction

The mark sits on a 32-unit grid. Change `ARCH` or `MARK` in `brand/build.mjs` and run `node brand/build.mjs`; never redraw it by hand.

| Part | Geometry |
|---|---|
| Arch | One 6-unit band with round caps. Centre line: legs at x 7 and 25 standing on y 25, an arc of radius 9 centred on (16, 16): `M7 25V16a9 9 0 0 1 18 0v9` |
| Table | A disc of radius 4 at (16, 20), set low between the legs. This was the 16 px favicon hint of the old mark; it is now the master drawing, so one geometry holds from a 16 px tab to a billboard (at 16 px it snaps to a 4 × 4 pixel disc with a 1-pixel gap to each leg) |
| Ink box | 4 to 28 on both axes (24 units), so 4 units of the 32-unit square stay empty on every side |
| App icon | The white mark at 62 % of a 7.2-radius squircle of flat cobalt `#2B3FD8` |
| Avatar | The white mark at 0.8 scale on a full-bleed cobalt square, so the ink keeps 20 % padding on every side |
| Wordmark | `separe` in Funnel Display ExtraBold (800), lowercase, tracked −0.045 em on top of the font's own kerning, outlined to paths |
| Lockup | The wordmark's x-height is 0.56 of the mark's 24-unit ink height, centred on the mark; the wordmark starts 8 units after the mark's ink. The mark is cobalt and the wordmark ink on light; both are white on dark |
| Terminal mark | `terminalMark()` rasterises the geometry onto a 12 × 12 grid over the ink box, drawn with half blocks in six lines: the band is three cells, the table four, the gap between them one, so the art is exact (`tokens.json` `terminal.mark`, `sdk/cli/tty.ts` `LOGO`) |

**Clear space:** half the mark's width (16 units) on every side of the mark or the lockup. **Minimum sizes:** 16 px for the mark, a 16 px mark for the lockup, 72 px width for the wordmark alone.

## Colours

| Token | Hex | Role |
|---|---|---|
| `cobalt-600` Cobalt | `#2B3FD8` | The mark, primary buttons, links, focus rings, the active item's text on light; the field (og image, app icon) |
| `cobalt-800` | `#1A2896` | Cobalt text on haze: the active navigation item (light) |
| `cobalt-900` Deep cobalt | `#141E6B` | The field's gradient end, hover, print |
| `cobalt-100` Haze | `#E5E9FF` | The active navigation item and hover tints (light); secondary text on the field |
| `sky-300` Sky | `#AFC0FF` | Brand, links, focus and primary actions on dark surfaces and dark terminals |
| `ink-950` Ink | `#0D1026` | Text; terminals |
| `slate-600` Slate | `#545A70` | Muted text |
| `slate-200` Line | `#E0E3EE` | Borders |
| `chalk-50` Chalk | `#F4F5F9` | Muted surfaces |
| `white` | `#FFFFFF` | Page; the mark on the field and on dark |

Status colours (light / dark): success `#0F7B47` / `#6FCF97`, warning `#9A5800` / `#F0B65A`, danger `#C8261C` / `#F2867A`. Dark surfaces stay neutral near-black, as before the rebrand (without the warm tint): background `#111113`, cards `#19191C`, sidebar `#141416`; cobalt appears only as the accent (sky `#AFC0FF` for actions, links and focus, a quiet cobalt tint `#1D2350` for the active item). The full Studio token set (shadcn names) for both themes, with the measured contrast of every key pair, is in [`tokens.json`](tokens.json); the Studio's copy is `admin/src/index.css`.

**The Calm look** (the Studio's second look, `html[data-calm]`) derives every neutral and tint from three inputs per theme, base, ink and accent, plus one contrast value: light base `#FFFFFF`, ink `#0D1026`, accent `#2B3FD8`; dark base `#111113`, ink `#EDEDF0`, accent `#AFC0FF`, sidebar base `#0C0C0E`. Each step (`surface-1` to `surface-3`, `line-1`, `line-2`, `text-2`, `text-3`, `accent-tint`, `accent-text`) is ink or accent mixed into the base in OKLab (greys stay neutral; an OKLCH mix gives two near-greys a hue), with one share at standard contrast and another at high contrast (`STUDIO_CALM` and `CALM_STEPS` in `build.mjs`; `CALM_DARK` has the dark theme's own shares, since a dark step needs more to show). Each surface, line and the accent tint stands out from the page at least as much as Classic's matching token (`CALM_NONTEXT`). `tokens.json` `calm` has the values of all four modes and their measured pairs; `test/brand.test.ts` checks that `index.css` uses the same inputs and shares and that every pair passes.

**In the Studio** cobalt marks identity, primary actions, links, focus rings and the active navigation item (cobalt text on haze); the mark is cobalt. In dark mode cobalt itself is too dark for text and focus (2.6 : 1 on the background), so those use sky with deep-cobalt text on sky buttons, and the mark turns white. Do not paint surfaces, headings or icons cobalt; status colours keep their own meaning.

### Contrast

WCAG 2.2: 4.5 : 1 for text, 3 : 1 for UI components and focus indicators. Measured by `brand/build.mjs` (all pairs in `tokens.json`) and checked by `test/brand.test.ts`.

| Pair | Light | Dark | Needs |
|---|---|---|---|
| Text on background | `#0D1026` on `#FFFFFF` 18.76 | `#EDEDF0` on `#111113` 16.14 | 4.5 |
| Text on card | 18.76 | `#EDEDF0` on `#19191C` 15.01 | 4.5 |
| Muted text on background / muted / card | `#545A70`: 6.83 / 6.27 / 6.83 | `#A3A3AD`: 7.54 / 6.26 / 7.02 | 4.5 |
| Primary button text | `#FFFFFF` on `#2B3FD8` 7.49 | `#0C1440` on `#AFC0FF` 9.92 | 4.5 |
| Brand and links on background | `#2B3FD8` 7.49 | `#AFC0FF` 10.6 | 4.5 |
| Active item (accent) | `#1A2896` on `#E5E9FF` 9.75 | `#DCE3FF` on `#1D2350` 11.7 | 4.5 |
| Sidebar text | `#0D1026` on `#F7F8FC` 17.68 | `#EEF0FA` on `#0D1130` 16.21 | 4.5 |
| Danger, success, warning on background | 5.60, 5.32, 5.57 | 7.73, 10.08, 10.53 | 4.5 |
| Focus ring on background / sidebar | `#2B3FD8` 7.49 / 7.05 | `#AFC0FF` 10.6 / 10.34 | 3 |
| Mark on background | cobalt 7.49 | white 18.86 | 3 |
| On the field | white on cobalt 7.49, haze on cobalt 6.21 | | 4.5 |
| Dark terminal | sky on ink `#0D1026` 10.55 | | 4.5 |

Focus in the Studio: a focused control's border turns `--ring` at full strength (the pairs above) with a 3 px halo of the same colour at 50 % around it. Input borders (`#CBD0E0` / `#333A68`) are decorative boundaries; fields are identified by their labels.

## Typography

| Use | Typeface | Licence |
|---|---|---|
| Wordmark (outlined), Studio page titles (`h1`), docs and marketing headings | [Funnel Display](https://fonts.google.com/specimen/Funnel+Display) 600 to 800 (the wordmark 800) | SIL Open Font License 1.1 (NORD ID) |
| Studio interface and running text | [Inter](https://rsms.me/inter/) (the Studio bundles it through `@fontsource-variable/inter`) | SIL Open Font License 1.1 (Rasmus Andersson) |
| Website running text | [Funnel Sans](https://fonts.google.com/specimen/Funnel+Sans) 400 to 700 | SIL Open Font License 1.1 (NORD ID) |
| Code, tokens, IDs, terminals | [DM Mono](https://fonts.google.com/specimen/DM+Mono) 400 and 500 | SIL Open Font License 1.1 (Colophon Foundry) |

**Why the Studio keeps Inter.** Funnel Sans was compared with Inter at Studio densities (13 px tables, 14 px forms): it reads well, but its x-height is 0.50 em against Inter's 0.55, so the same size reads about 8 % smaller in dense tables, and it covers Latin only, while Studio content is often Cyrillic, Greek or Vietnamese. Inter stays the interface face; Funnel Display carries the brand in the wordmark and the page titles, and DM Mono in code. Funnel Display and DM Mono are self-hosted in the Studio build (`admin/src/fonts/`, Latin and Latin Extended subsets as WOFF2, with their OFL texts); other scripts fall back to Inter and the platform's monospace. No font is loaded from a CDN.

The wordmark and the og-image's claim and category line are outlined into [`wordmarks.json`](wordmarks.json) by [`tools/outline.py`](tools/outline.py) (fontTools and HarfBuzz's `hb-shape` for the font's kerning; run only when the text changes: `python3 brand/tools/outline.py <fonts-dir> [spec]`, with `funnel-display.ttf` and `funnel-sans.ttf` from the Google Fonts repository), so no font file ships with the logo; the OFL allows outlining a font into a logo.

## Icons

[Lucide](https://lucide.dev) at a 1.75 px stroke (the Studio default of 2 px also works), with round caps and joins that match the round-capped arch. Icons stay in the foreground or muted ink; cobalt only marks the active item and the AI accent.

## Command line

Both CLIs use the same palette (`sdk/cli/tty.ts`, mirrored from `ANSI` in `build.mjs`): truecolor when `COLORTERM` is `truecolor` or `24bit` (or `FORCE_COLOR=3`), the nearest xterm-256 colour on a 256-colour terminal, and these ANSI 16 codes otherwise. Dark terminals get sky, because cobalt is 2.8 : 1 on black; a light terminal background (`COLORFGBG` ending in 7 or 15) switches to the cobalt set. `NO_COLOR`, `--no-color`, `TERM=dumb`, `FORCE_COLOR=0` and output that is not a terminal turn colour off; `FORCE_COLOR=1..3` forces it, but never into JSON (`--json`).

| Role | ANSI 16 | 256 (dark / light) | Truecolor (dark / light) | Use |
|---|---|---|---|---|
| brand | 94 | 147 / 26 | `#AFC0FF` / `#2B3FD8` | The logo, `?` prompts, step numbers, URLs, command names in help |
| accent | 34 | 69 / 17 | `#6E80F5` / `#141E6B` | The setup token in `init` |
| success | 32 | 78 / 29 | `#6FCF97` / `#0F7B47` | ✓ ✔ |
| warning | 33 | 215 / 94 | `#F0B65A` / `#9A5800` | ! |
| error | 31 | 210 / 160 | `#F2867A` / `#C8261C` | ✖ |
| muted | 90 | 146 / 59 | `#A3A9C6` / `#545A70` | – (skipped), `hint:`, versions |

On a terminal (never in piped output, with `TERM=dumb` or with `--json`), `separe` with no arguments, `separe help` and `separe init` open with the six-line logo in the brand colour; `doctor`, `login`, `serve`, `dev` and `npm create separe` with a two-line one, hinted by hand like a favicon:

```text
    ▄▄████▄▄
   ███▀▀▀▀███
  ███      ███   Separe 0.38.0
  ███ ▄██▄ ███   For what you publish. And what you don't.
  ███ ▀██▀ ███   Open-source content platform and headless CMS
  ███      ███

  ▄▀▀▀▄  Separe 0.38.0
  █ ● █  doctor · hosted mode
```

The CLI screenshots in the docs (`docs/images/cli-*.webp`) are made by `node scripts/cli-screenshots.mjs` in an ink terminal frame with DM Mono.

## Files

| File | Use |
|---|---|
| [`mark.svg`](mark.svg), [`mark-on-dark.svg`](mark-on-dark.svg) | Cobalt on light, white on dark and on cobalt |
| [`mark-adaptive.svg`](mark-adaptive.svg) | Follows the viewer's colour scheme (README, embeds) |
| [`mark-mono.svg`](mark-mono.svg) | Black: print, embossing, single-ink use |
| [`favicon.svg`](favicon.svg), `favicon-16.png`, `favicon-32.png`, `favicon.ico` | The mark for browser tabs (the SVG is adaptive) |
| [`app-icon.svg`](app-icon.svg), `app-icon-512.png` | Home screens, PWA, anywhere the mark sits on a busy background |
| [`avatar.svg`](avatar.svg), `avatar-512.png`, `avatar-1024.png` | Full-bleed square avatar for the GitHub organization and other social profiles that round and frame the picture themselves |
| [`wordmark.svg`](wordmark.svg), [`wordmark-on-dark.svg`](wordmark-on-dark.svg) | separe alone |
| [`lockup.svg`](lockup.svg), [`lockup-on-dark.svg`](lockup-on-dark.svg) | Mark and wordmark together |
| [`og-image.png`](og-image.png) (and `.svg`) | 1200 × 630 social card: the white lockup, the claim and the category line on the cobalt field. Use it as the repository's social preview |
| [`x-banner.png`](x-banner.png) | 3000 × 1000 header for X (twice the 1500 × 500 it asks for): the lockup, the claim, the category line and a Studio screenshot on the cobalt field, the bottom left left empty for the profile picture. Source [`tools/x-banner.html`](tools/x-banner.html), rendered by `node brand/tools/x-banner.mjs` |
| [`tokens.json`](tokens.json) | Palette, Studio tokens for both themes, mark inks, CLI roles, the terminal mark and the contrast audit |
| `admin/public/brand/` | The Studio's favicon, mark SVGs, `apple-touch-icon.png`, `icon-192.png` and `icon-512.png` |
| `admin/src/components/app/brand-geometry.ts` | The mark and wordmark geometry the Studio draws inline (`Brand.tsx`), so the logo follows the theme |
| `admin/src/fonts/` | Funnel Display and DM Mono for the Studio (WOFF2 subsets and their OFL licences) |
| `sdk/cli/brand-page.ts` | The small branded HTML page of the CLI's browser sign-in and the server's OAuth errors |

![App icon](app-icon-512.png)

## Do and don't

- **Do** use the cobalt mark on white or chalk, the white mark on cobalt, deep cobalt or ink, and the app icon on photos and busy backgrounds.
- **Do** keep the round caps, the 6-unit band and the low-set table: together they keep the mark from reading as a generic arch or home icon.
- **Do** write the product name as Separe in text and `separe` in the wordmark.
- **Don't** rotate, stretch, outline, add shadows or gradients to the mark, give the table a second colour, or redraw the wordmark in a live font.
- **Don't** set text in cobalt on dark surfaces or in sky on white; use sky on dark and cobalt on light.
- **Don't** use decorative dots in labels, chips, badges or headings; a dot is a status indicator only (live, saving, unread).
- **Don't** add accents to the wordmark, code, package names, commands, URLs or file names.
