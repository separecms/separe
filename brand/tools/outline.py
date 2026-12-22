#!/usr/bin/env python3
"""Outline the wordmark and the og-image's two lines to SVG path data (brand/wordmarks.json), so no brand asset depends on
an installed font. Run only when the wordmark spec changes:

    python3 brand/tools/outline.py <fonts-dir> [spec ...]

With spec names, only those specs are outlined and merged into the existing wordmarks.json (the rest stay as they are).

<fonts-dir> holds funnel-display.ttf (Funnel Display variable) and funnel-sans.ttf (Funnel Sans variable), both by
NORD ID under the SIL Open Font License 1.1, from Google Fonts (the google/fonts repository, ofl/funneldisplay and
ofl/funnelsans). The OFL permits outlining a font into a logo; no font file ships with the logo.
Needs fontTools (pip install fonttools). With `shape`, the font's own kerning comes from HarfBuzz's hb-shape
(brew install harfbuzz) and `tracking` is added on top."""
import json, sys, os, subprocess
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

FONTS = sys.argv[1]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'wordmarks.json')

# text, font file, axis location, tracking (em/1000), shape (the font's kerning via hb-shape), extra per-pair kerning
# (em/1000), split accents into their own paths
SPECS = {
    # The wordmark (Cobalt Room): Funnel Display ExtraBold, lowercase, no accents, tracked -0.045 em like the website.
    'wordmark': dict(text='separe', font='funnel-display.ttf', axes={'wght': 800}, tracking=-45, shape=True, kern={}),
    # The og/social image: the claim (Funnel Display Bold) and the category line under it (Funnel Sans Medium).
    'tagline': dict(text='For what you publish. And what you don’t.', font='funnel-display.ttf',
                    axes={'wght': 700}, tracking=-20, shape=True, kern={}),
    'category': dict(text='The open-source content platform and headless CMS for teams and AI agents', font='funnel-sans.ttf',
                     axes={'wght': 500}, tracking=-5, shape=True, kern={}),
}


def shaped_advances(spec):
    """The font's advances with its own kerning (GPOS), one per character, in font units."""
    var = ','.join(f'{k}={v}' for k, v in spec['axes'].items())
    res = subprocess.run(['hb-shape', f'--variations={var}', '--output-format=json', os.path.join(FONTS, spec['font']),
                          spec['text']], check=True, capture_output=True, text=True)
    glyphs = json.loads(res.stdout)
    if len(glyphs) != len(spec['text']):
        sys.exit(f"{spec['text']!r}: hb-shape returned {len(glyphs)} glyphs for {len(spec['text'])} characters (a ligature?)")
    return [g['ax'] for g in glyphs]


def outline(spec):
    font = TTFont(os.path.join(FONTS, spec['font']))
    if 'fvar' in font:
        axes = {a.axisTag: spec['axes'][a.axisTag] for a in font['fvar'].axes if a.axisTag in spec['axes']}
        font = instantiateVariableFont(font, axes)
    upm = font['head'].unitsPerEm
    s = 100 / upm  # 100 units per em
    cmap = font.getBestCmap()
    gs = font.getGlyphSet()
    glyf = font['glyf'] if 'glyf' in font else None
    hmtx = font['hmtx']
    paths, x = [], 0.0
    text = spec['text']
    shaped = shaped_advances(spec) if spec.get('shape') else None

    def draw(name, dx, dy=0):
        pen = SVGPathPen(gs)
        gs[name].draw(TransformPen(pen, (s, 0, 0, -s, dx, -dy * s)))
        return pen.getCommands()

    for i, ch in enumerate(text):
        name = cmap[ord(ch)]
        g = glyf[name] if glyf else None
        if spec.get('split_accents') and g is not None and g.isComposite():
            for comp in g.components:
                base, off = comp.glyphName, (comp.x, comp.y)
                pen = SVGPathPen(gs)
                gs[base].draw(TransformPen(pen, (s, 0, 0, -s, x + off[0] * s, -off[1] * s)))
                role = 'accent' if hmtx[base][0] == 0 or 'comb' in base or 'acute' in base else 'letter'
                paths.append({'d': pen.getCommands(), 'role': role})
        else:
            d = draw(name, x)
            if d:
                paths.append({'d': d, 'role': 'letter'})
        x += (shaped[i] if shaped else hmtx[name][0]) * s + spec['tracking'] / 10
        if i + 1 < len(text):
            x += spec.get('kern', {}).get(ch + text[i + 1], 0) / 10
    os2 = font['OS/2']
    return {'text': text, 'paths': paths, 'advance': round(x - spec['tracking'] / 10, 2),
            'xHeight': round(os2.sxHeight * s, 2), 'capHeight': round(os2.sCapHeight * s, 2),
            'font': spec['font'], 'axes': spec['axes']}


only = sys.argv[2:]
unknown = [k for k in only if k not in SPECS]
if unknown:
    sys.exit(f'unknown spec(s): {unknown}; known: {list(SPECS)}')
if only:
    with open(OUT) as f:
        out = json.load(f)
    out.update({k: outline(SPECS[k]) for k in only})
else:
    out = {k: outline(v) for k, v in SPECS.items()}
with open(OUT, 'w') as f:
    json.dump(out, f, indent=1)
print('wrote', OUT, {k: out[k]['advance'] for k in (only or out)})
