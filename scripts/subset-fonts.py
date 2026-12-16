#!/usr/bin/env python3
"""
分享圖卡用的中文字型子集（計畫 PR 9）。只在要更新字型時手動跑，輸出 commit 進 repo，部署時不需要下載。

字集：ASCII、常用標點與全形符號、Big5 常用字（第一字面 A440–C67E，約 5,400 字）、
再加上目前所有帳戶名稱用到的字（test/fixtures 的商品頁）。
來源：https://github.com/notofonts/noto-cjk Sans/SubsetOTF/TC（SIL Open Font License 1.1）。

用法：pip install fonttools && python3 scripts/subset-fonts.py <放 NotoSansTC-Regular.otf、-Bold.otf 的資料夾>
"""
import glob
import os
import re
import sys

from fontTools import subset

src = sys.argv[1]
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = os.path.join(root, 'assets', 'fonts')

chars = set(chr(c) for c in range(0x20, 0x7F))
chars |= set('，。、：；？！「」『』（）《》〈〉【】…—－／｜・％＋＝～\u3000＄＃＆＊')
chars |= set(chr(c) for c in range(0xFF01, 0xFF5F))  # 全形英數符號
for hi in range(0xA4, 0xC7):
    for lo in list(range(0x40, 0x7F)) + list(range(0xA1, 0xFF)):
        if (hi, lo) > (0xC6, 0x7E):
            continue
        try:
            chars.add(bytes([hi, lo]).decode('big5'))
        except UnicodeDecodeError:
            pass
for f in glob.glob(os.path.join(root, 'test', 'fixtures', '*.html')):
    text = open(f, encoding='utf-8', errors='ignore').read()
    chars |= set(re.findall('[\u3400-\u9fff\uf900-\ufaff]', text))

for w in ('Regular', 'Bold'):
    opts = subset.Options()
    opts.layout_features = ['*']
    opts.name_IDs = ['*']
    opts.notdef_outline = True
    font = subset.load_font(os.path.join(src, f'NotoSansTC-{w}.otf'), opts)
    s = subset.Subsetter(opts)
    s.populate(text=''.join(sorted(chars)))
    s.subset(font)
    dst = os.path.join(out, f'NotoSansTC-{w}-subset.otf')
    subset.save_font(font, dst, opts)
    print(dst, os.path.getsize(dst), 'bytes,', len(chars), 'chars')
