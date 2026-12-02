"""Inputs of the quality audit that need a known answer (run once per assets folder).

Background removal is scored against a TRUE matte. A studio photo of a cane chair on a
near-white backdrop is keyed (distance from the backdrop colour, soft edge), which gives
an exact alpha including the holes of the caning; the chair is then pasted onto two busy
photos. Each composite is written beside its ground truth:

  <assets>/quality-audit/seg_chair_<name>.png      what the cards are given
  <assets>/quality-audit/seg_chair_<name>.gt.png   the true matte (L, 255 = chair)

Run with ComfyUI's python (PIL, numpy):
  <python> -I tools/test-suite/quality-audit/make_inputs.py <assets folder>      (exactly one argument)
It refuses to overwrite a file that exists, so a published audit keeps its inputs.
"""
import os
import sys

import numpy as np
from PIL import Image

if len(sys.argv) != 2 or sys.argv[1].startswith('-'):
    sys.exit('usage: make_inputs.py <assets folder>')
ASSETS = sys.argv[1]
OUT = os.path.join(ASSETS, 'quality-audit')
CHAIR = '6504516c0115ed9b83b2d82e1d94c4ec.webp'          # cane chair, studio, near-white backdrop
BACKGROUNDS = {                                          # busy scenes the chair is pasted onto
    'grass': 'PXL_20240628_084900307.jpg',
    'towers': 'PXL_20240628_084840181.jpg',
}
SIZE = 1536


def key_alpha(rgb):
    """Alpha from the distance to the backdrop colour (median of the border)."""
    a = np.asarray(rgb, dtype=np.float32)
    border = np.concatenate([a[:8].reshape(-1, 3), a[-8:].reshape(-1, 3), a[:, :8].reshape(-1, 3), a[:, -8:].reshape(-1, 3)])
    bg = np.median(border, axis=0)
    dist = np.abs(a - bg).max(axis=2)
    # below 28 is backdrop (light floor shadow included), above 60 is chair; soft in between
    return np.clip((dist - 28.0) / (60.0 - 28.0), 0.0, 1.0)


def main():
    os.makedirs(OUT, exist_ok=True)
    chair = Image.open(os.path.join(ASSETS, CHAIR)).convert('RGB')
    alpha = key_alpha(chair)
    ys, xs = np.where(alpha > 0.05)
    box = (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)
    chair = chair.crop(box)
    alpha = Image.fromarray((alpha[box[1]:box[3], box[0]:box[2]] * 255).astype(np.uint8), 'L')
    for name, bg_file in BACKGROUNDS.items():
        comp_p = os.path.join(OUT, f'seg_chair_{name}.png')
        gt_p = os.path.join(OUT, f'seg_chair_{name}.gt.png')
        if os.path.exists(comp_p) or os.path.exists(gt_p):
            print('exists, kept:', comp_p)
            continue
        bg = Image.open(os.path.join(ASSETS, bg_file)).convert('RGB')
        s = min(bg.size)
        bg = bg.crop(((bg.width - s) // 2, (bg.height - s) // 2, (bg.width + s) // 2, (bg.height + s) // 2)).resize((SIZE, SIZE), Image.LANCZOS)
        h = int(SIZE * 0.72)
        w = round(chair.width * h / chair.height)
        c, al = chair.resize((w, h), Image.LANCZOS), alpha.resize((w, h), Image.LANCZOS)
        x, y = (SIZE - w) // 2, SIZE - h - SIZE // 16
        bg.paste(c, (x, y), al)
        gt = Image.new('L', (SIZE, SIZE), 0)
        gt.paste(al, (x, y))
        bg.save(comp_p)
        gt.save(gt_p)
        print('wrote', comp_p, 'and', gt_p)


main()
