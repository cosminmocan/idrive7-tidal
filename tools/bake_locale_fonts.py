#!/usr/bin/env python3
"""bake_locale_fonts.py - the glyphs the app's languages (and its titles) need, added to the kit's font atlases.

    uv run python tools/bake_locale_fonts.py latin <Ubuntu[wdth,wght].ttf>
    uv run python tools/bake_locale_fonts.py chinese <NotoSansSC.ttf>

latin: kit/runtime/fonts/{label,bold,light,num}.json with LATIN after the glyphs they have. Every glyph there already
must come out as it is (same pixels' place, same advance), else nothing is written: the font file is another version.
Ubuntu 24.04's package fonts-ubuntu has the file the kit was baked from.

chinese: kit/runtime/fonts/cjk.json, two sizes, from Noto Sans SC (OFL, kit/runtime/fonts/OFL-NotoSansSC.txt; the
file is checked by its SHA-256, https://github.com/google/fonts/tree/main/ofl/notosanssc):
  40 px  the characters of locales/zh-CN.json: the app's own words
  24 px  GB 2312's first level, the 3755 most used characters, and kana: titles, artists, lyrics
fonts.js takes the 40 px atlas when it has every character of a text, else the 24 px one.

The renderer keeps one copy of an atlas for all apps by family, size and cacheKey: the key is the content's hash.
Needs Pillow with raqm (pyproject.toml). The atlases are committed: a build needs neither Pillow nor the fonts.
"""
import hashlib
import importlib.util
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
FONTS = os.path.join(ROOT, 'kit', 'runtime', 'fonts')
NOTO_SHA256 = 'a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da'
# Latin-1's letters, Romanian's own, Spanish's opening marks (apps/cmocan_tidal/text.js KEEP: the same list)
LATIN = ''.join(chr(c) for c in range(0xc0, 0x100) if c not in (0xd7, 0xf7)) + 'ĂăȘșȚț¿¡'
KANA = ''.join(chr(c) for c in list(range(0x3041, 0x3097)) + list(range(0x30a1, 0x30fd)))
CJK_MARKS = '、。《》「」『』【】〈〉・ー！（），：；？～々'


def baker(font):
    spec = importlib.util.spec_from_file_location('bake_fonts', os.path.join(ROOT, 'kit', 'tools', 'bake_fonts.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    m.FONTDIR = os.path.dirname(os.path.abspath(font))
    return m


def write(name, source, sizes):
    key = hashlib.sha256(json.dumps(sizes, separators=(',', ':')).encode()).hexdigest()[:16]
    out = os.path.join(FONTS, name + '.json')
    with open(out, 'w', encoding='utf-8', newline='\n') as f:
        json.dump({'family': name, 'source': source, 'cacheKey': key, 'sizes': sizes}, f, ensure_ascii=False, separators=(',', ':'))
    print('%s: %s, %d KiB' % (name, ', '.join('%d px: %d glyphs, %d rows' % (a['size'], len(a['glyphs']), a['atlasH']) for a in sizes), os.path.getsize(out) // 1024))


def latin(font):
    b = baker(font)
    done = []
    for name in ('label', 'bold', 'light', 'num'):
        _, var, sizes = b.FAMILIES[name]
        before = json.load(open(os.path.join(FONTS, name + '.json'), encoding='utf-8'))['sizes']
        baked = []
        for (size, charset), old in zip(sizes, before, strict=False):
            a = b.bake(os.path.basename(font), var, size, charset + LATIN if charset == b.TEXT else charset)
            for code, g in old['glyphs'].items():
                if a['glyphs'].get(int(code)) != g:
                    raise SystemExit('%s %d: %r is not as it was; nothing written' % (name, size, chr(int(code))))
            baked.append(a)
        done.append((name, os.path.basename(font), baked))
    for d in done:
        write(*d)


def level1():
    """GB 2312's rows 16 to 55"""
    out = []
    for hi in range(0xb0, 0xd8):
        for lo in range(0xa1, 0xff):
            try:
                out.append(bytes((hi, lo)).decode('gb2312'))
            except UnicodeDecodeError:
                pass
    return ''.join(out)


def chinese(font):
    if hashlib.sha256(open(font, 'rb').read()).hexdigest() != NOTO_SHA256:
        raise SystemExit('not the Noto Sans SC this was made for (SHA-256)')
    b = baker(font)
    words = json.load(open(os.path.join(ROOT, 'apps', 'cmocan_tidal', 'locales', 'zh-CN.json'), encoding='utf-8'))['words']
    own = ''.join(sorted(set(''.join(words.values())) - set(b.TEXT + LATIN)))
    name = os.path.basename(font)
    sizes = [b.bake(name, (400,), 24, ''.join(dict.fromkeys(b.TEXT + LATIN + CJK_MARKS + KANA + level1() + own))),
             b.bake(name, (400,), 40, b.TEXT + LATIN + own)]
    write('cjk', 'Noto Sans SC (OFL-1.1)', sizes)


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] not in ('latin', 'chinese'):
        raise SystemExit(__doc__)
    {'latin': latin, 'chinese': chinese}[sys.argv[1]](sys.argv[2])
