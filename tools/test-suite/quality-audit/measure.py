"""Measure a quality-audit run: objective numbers per test and card, from the outputs on disk.

  <python> -I tools/test-suite/quality-audit/measure.py <repo root> <report.json> <assets folder> <out.json>
  (exactly four arguments; run with ComfyUI's python: numpy, PIL, PyAV, scikit-image)

Reads tests.json (define.py) and the audit's report (run-suite.cjs quality-audit --data-dir ...).
Nothing here judges taste: each number answers one question the test asks, and says how it
was measured. Higher is better unless the name says otherwise.

  count     Gemma 4's reading of the picture against the counts asked for (0-4)
  text      Gemma 4's transcription against the exact lines (similarity 0-1, exact lines n/3)
  colour    Gemma says the frame is red (0/1) + how much the backdrop changed (lower is better)
  crates    Gemma says the crates are gone (0/1) + how much of the rest changed (lower is better)
  structure edge-map correlation between the input and the result (layout kept, 0-1)
  reference PSNR and SSIM against the sharp original the input was shrunk from (faithfulness), and
            the detail ratio (edge energy against the original: < 1 softer, > 1 sharper or invented)
  matte     IoU and mean alpha error against the true matte
  restyle   layout kept per frame (edge correlation with the source), closeness of colours to the
            style picture (histogram intersection 0-1), flicker relative to the source (lower is better)
  cuts      seconds between each asked cut and the nearest detected one, extra cuts, sound level
  sign      Gemma reads the sign (0/1) + sound level
"""
import difflib
import json
import os
import re
import sys

import av
import numpy as np
from PIL import Image
from skimage.metrics import peak_signal_noise_ratio, structural_similarity

if len(sys.argv) != 5 or any(a.startswith('-') for a in sys.argv[1:]):
    sys.exit('usage: measure.py <repo root> <report.json> <assets folder> <out.json>')
REPO, REPORT, ASSETS, OUT = sys.argv[1:]
spec = json.load(open(os.path.join(REPO, 'tools', 'test-suite', 'quality-audit', 'tests.json'), encoding='utf8'))
report = json.load(open(REPORT, encoding='utf8'))
rows = {r['id']: r for r in report.get('results', [])}


# ------------------------------------------------------------------ helpers
def outputs(row, kind):
    return [o for o in (row or {}).get('outputs', []) if o.get('kind') == kind and o.get('path')]


def text_of(row):
    t = [o.get('text', '') for o in (row or {}).get('outputs', []) if o.get('kind') == 'text']
    return '\n'.join(t).strip()


ARGS = {'crop': ['box'], 'scale': ['factor'], 'jpeg': ['quality'], 'frame': ['index'], 'vscale': ['factor'],
        'blur': ['radius'], 'noise': ['sigma', 'seed'], 'trim': ['start', 'duration']}
_inputs = {}


def test_input(test):
    """The file a test's cards were given, rebuilt from the test's own recipe.

    ★ Not the report's sourcePath: the sweep names a derived input after its card and
    setting only, so a card given two derived inputs in one run (e2 and e3) leaves both
    rows pointing at the last one written. The recipe is rebuilt with the suite's own
    derive_input.py, so the bytes are the ones the cards received."""
    specs = test.get('input')
    if not specs:
        return None
    if specs in _inputs:
        return _inputs[specs]
    parts = [p.strip() for p in specs.split('|')]
    src = os.path.join(ASSETS, parts[0].replace('file:', '', 1))
    if len(parts) == 1:
        _inputs[specs] = src
        return src
    ops = []
    for p in parts[1:]:
        m = re.match(r'(\w+)\((.*)\)$', p)
        name, raw = m.group(1), [x.strip() for x in m.group(2).split(',') if x.strip()]
        vals = [float(x) for x in raw]
        if name == 'crop':
            ops.append({'op': 'crop', 'box': vals})
        else:
            ops.append({'op': name, **{k: v for k, v in zip(ARGS.get(name, []), vals)}})
    video = any(o['op'] in ('vscale', 'trim', 'vblur', 'mute', 'encode') for o in ops)
    dest = os.path.join(os.path.dirname(OUT), 'inputs', f'{test["id"]}{".mp4" if video else ".png"}')
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    if not os.path.exists(dest):
        import subprocess
        tool = os.path.join(REPO, 'tools', 'test-suite', 'derive_input.py')
        r = subprocess.run([sys.executable, '-I', tool], input=json.dumps({'src': src, 'dest': dest, 'ops': ops, 'assets': ASSETS}),
                           capture_output=True, text=True)
        if not os.path.exists(dest):
            raise RuntimeError(f'could not rebuild the input of {test["id"]}: {r.stdout} {r.stderr}')
    _inputs[specs] = dest
    return dest


def gray(img, size=None):
    im = img.convert('L')
    if size:
        im = im.resize(size, Image.LANCZOS)
    return np.asarray(im, dtype=np.float32) / 255.0


def edges(a):
    gy, gx = np.gradient(a)
    return np.hypot(gx, gy)


def corr(a, b):
    a, b = a - a.mean(), b - b.mean()
    d = np.sqrt((a * a).sum() * (b * b).sum())
    return float((a * b).sum() / d) if d else 0.0


def edge_corr(img_a, img_b, side=512):
    a = gray(img_a, (side, round(side * img_a.height / img_a.width)))
    b = gray(img_b, a.shape[::-1])
    return corr(edges(a), edges(b))


def hist(img, bins=8):
    a = np.asarray(img.convert('RGB').resize((256, 256)), dtype=np.int32) // (256 // bins)
    h = np.bincount(((a[..., 0] * bins + a[..., 1]) * bins + a[..., 2]).ravel(), minlength=bins ** 3).astype(np.float64)
    return h / h.sum()


def video_frames(path, n=12, side=320):
    with av.open(path) as c:
        total = c.streams.video[0].frames or 0
    want = set(np.linspace(0, max(total - 1, 0), n).astype(int)) if total else None
    frames, i = [], 0
    with av.open(path) as c:
        for f in c.decode(video=0):
            if want is None or i in want:
                im = f.to_image()
                frames.append(im.resize((side, round(side * im.height / im.width))))
            i += 1
    if want is None and len(frames) > n:
        idx = np.linspace(0, len(frames) - 1, n).astype(int)
        frames = [frames[j] for j in idx]
    return frames


def all_frame_diffs(path, side=160):
    prev, d, times = None, [], []
    with av.open(path) as c:
        for f in c.decode(video=0):
            a = np.asarray(f.to_image().resize((side, side * 9 // 16)), dtype=np.float32)
            if prev is not None:
                d.append(float(np.abs(a - prev).mean())); times.append(float(f.time))
            prev = a
    return d, times


def sound_rms(path):
    try:
        with av.open(path) as c:
            aus = [s for s in c.streams if s.type == 'audio']
            if not aus:
                return None
            chunks = []
            for fr in c.decode(aus[0]):
                x = fr.to_ndarray().astype(np.float32)
                chunks.append(x.reshape(-1, len(fr.layout.channels)).mean(1) if fr.format.is_packed else x.mean(0))
        x = np.concatenate(chunks)
        if np.abs(x).max() > 2:
            x = x / 32768.0
        return round(float(np.sqrt(np.mean(x * x))), 4)
    except Exception:
        return None


def letters(s):
    return re.sub(r'[^a-z]', '', s.lower())


# ------------------------------------------------------------------ scorers
WORDS = {'zero': 0, 'none': 0, 'no': 0, 'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5, 'six': 6, 'seven': 7,
         'eight': 8, 'nine': 9, 'ten': 10}


def number_in(line):
    m = re.search(r'\b(\d+)\b', line)
    if m:
        return int(m.group(1))
    for w in re.findall(r'[a-z]+', line.lower()):
        if w in WORDS:
            return WORDS[w]
    return None


def score_count(test, run, judge):
    """Gemma answers four questions, one per line, numbered or not, digits or words."""
    t = text_of(judge)
    lines = [re.sub(r'^\s*\d[.)]\s*', '', l).strip() for l in t.splitlines() if l.strip()]
    lines += [''] * (4 - len(lines))
    e = test['score']['expect']
    got = {'apples': number_in(lines[0]), 'pears': number_in(lines[1]), 'mug': lines[2].lower(),
           'pencil': 'yes' if 'yes' in lines[3].lower() else ('no' if 'no' in lines[3].lower() else lines[3].lower())}
    pts = sum([got['apples'] == e['apples'], got['pears'] == e['pears'], e['mug'] in got['mug'], got['pencil'] == e['pencil']])
    return {'score': f'{pts}/4 (Gemma read {got["apples"]} apples, {got["pears"]} pears, a {got["mug"] or "?"} mug, pencil {got["pencil"] or "?"})',
            'value': pts / 4, 'read': got, 'gemma': t}


def score_text(test, run, judge):
    t = text_of(judge)
    got = [l.strip(' "\'*-') for l in t.splitlines() if l.strip()]
    exact, sims = 0, []
    for want in test['score']['expect']:
        best = max((difflib.SequenceMatcher(None, want, g).ratio() for g in got), default=0.0)
        sims.append(best)
        exact += any(g == want for g in got)
    return {'score': f'{exact}/{len(test["score"]["expect"])} exact', 'value': round(float(np.mean(sims)), 3),
            'similarity': round(float(np.mean(sims)), 3), 'gemma': t}


def score_preserve(test, run, judge):
    out = outputs(run, 'image')
    src = test_input(test)
    if not out or not src:
        return None
    a = Image.open(src).convert('RGB')
    b = Image.open(out[0]['path']).convert('RGB').resize(a.size, Image.LANCZOS)
    A, B = np.asarray(a, dtype=np.float32), np.asarray(b, dtype=np.float32)
    res = {'layout': round(edge_corr(a, b), 3)}
    ans = text_of(judge).lower()
    if test['score'].get('ask') == 'colour':
        bg = A.min(axis=2) > 225                                       # the white backdrop
        res['backdrop_change'] = round(float(np.abs(A - B)[bg].mean()), 2)
        res['did_it'] = int('red' in ans)
        res['score'] = ('red' if res['did_it'] else 'not red') + f', backdrop changed {res["backdrop_change"]}'
        res['value'] = res['did_it'] * (1 - min(res['backdrop_change'], 40) / 40)
    elif test['score'].get('ask') == 'crates':
        res['change'] = round(float(np.abs(A - B).mean()), 2)
        res['did_it'] = int(ans.startswith('no') or re.search(r'\bno\b', ans) is not None)
        res['score'] = ('crates gone' if res['did_it'] else 'crates still there') + f', picture changed {res["change"]}'
        res['value'] = res['did_it'] * (1 - min(res['change'], 40) / 40)
    res['gemma'] = text_of(judge)
    return res


def score_structure(test, run, judge):
    out, src = outputs(run, 'image'), test_input(test)
    if not out or not src:
        return None
    a = Image.open(src).convert('RGB')
    b = Image.open(out[0]['path']).convert('RGB')
    v = edge_corr(a, b)
    change = float(np.abs(np.asarray(a.resize((512, 512)), dtype=np.float32) - np.asarray(b.resize((512, 512)), dtype=np.float32)).mean())
    # ★ No single value: a card that barely restyles keeps the layout best. Both numbers are
    # shown and the judge decides (checked by eye on 2026-12-01: Bernini-R 0.85 had hardly painted).
    return {'score': f'layout kept {v:.2f}, picture changed {change:.1f}', 'value': None, 'layout': round(v, 3),
            'change': round(change, 1)}


def score_reference(test, run, judge):
    out = outputs(run, 'image')
    if not out:
        return None
    src = Image.open(os.path.join(ASSETS, test['score']['source'])).convert('RGB')
    w, h = src.size
    x0, y0, x1, y1 = test['score']['box']
    gt = src.crop((round(x0 * w), round(y0 * h), round(x1 * w), round(y1 * h)))
    res = Image.open(out[0]['path']).convert('RGB')
    native = res.size
    res = res.resize(gt.size, Image.LANCZOS)
    g = np.asarray(gt.convert('L'), dtype=np.float32)
    r = np.asarray(res.convert('L'), dtype=np.float32)
    psnr = peak_signal_noise_ratio(g, r, data_range=255)
    ssim = structural_similarity(g, r, data_range=255)
    # how much fine detail, against the original: < 1 softer, > 1 sharper than the original (invented)
    detail = float(edges(r / 255.0).mean() / max(edges(g / 255.0).mean(), 1e-6))
    return {'score': f'PSNR {psnr:.2f} dB, SSIM {ssim:.3f}, detail x{detail:.2f}', 'value': round(float(ssim), 4),
            'psnr': round(float(psnr), 2), 'ssim': round(float(ssim), 4), 'detail_vs_original': round(detail, 2),
            'native_size': list(native), 'compared_at': list(gt.size)}


def alpha_of(run):
    for o in outputs(run, 'image'):
        im = Image.open(o['path'])
        if im.mode in ('RGBA', 'LA'):
            a = np.asarray(im.getchannel('A'), dtype=np.float32) / 255.0
            if 0.01 < a.mean() < 0.99:
                return im.getchannel('A'), o
    return None, None


def score_matte(test, run, judge):
    gt_img = Image.open(os.path.join(ASSETS, test['score']['gt'])).convert('L')
    a, o = alpha_of(run)
    if a is None:
        return {'score': 'no cut-out found', 'value': 0.0}
    a = np.asarray(a.resize(gt_img.size, Image.LANCZOS), dtype=np.float32) / 255.0
    g = np.asarray(gt_img, dtype=np.float32) / 255.0
    inter = ((a > 0.5) & (g > 0.5)).sum()
    union = ((a > 0.5) | (g > 0.5)).sum()
    iou = inter / union if union else 0.0
    mae = float(np.abs(a - g).mean())
    return {'score': f'IoU {iou:.3f}, alpha error {mae:.4f}', 'value': round(float(iou), 4), 'iou': round(float(iou), 4),
            'alpha_error': round(mae, 4), 'from': o.get('file')}


def score_restyle(test, run, judge):
    out = outputs(run, 'video')
    if not out:
        return None
    vid = test_input(test)
    fo = video_frames(out[0]['path'])
    fs = video_frames(vid) if vid else []
    n = min(len(fo), len(fs))
    layout = float(np.mean([edge_corr(fs[i], fo[i], 320) for i in range(n)])) if n else None
    style_pic = test.get('style', '').replace('file:', '').split(' | ')[0]
    sh = hist(Image.open(os.path.join(ASSETS, style_pic))) if style_pic else None
    colour = float(np.mean([np.minimum(hist(f), sh).sum() for f in fo])) if sh is not None else None
    do, _ = all_frame_diffs(out[0]['path'])
    ds, _ = all_frame_diffs(vid) if vid else ([], [])
    flicker = (float(np.median(do)) / float(np.median(ds))) if ds and np.median(ds) > 0 else None
    res = {'layout': round(layout, 3) if layout is not None else None, 'style_colour': round(colour, 3) if colour is not None else None,
           'flicker_vs_source': round(flicker, 2) if flicker is not None else None}
    res['score'] = f'layout {res["layout"]}, style colours {res["style_colour"]}, flicker x{res["flicker_vs_source"]}'
    res['value'] = None          # as for the picture restyle: numbers to read, not a ranking
    return res


def score_cuts(test, run, judge):
    out = outputs(run, 'video')
    if not out:
        return None
    d, times = all_frame_diffs(out[0]['path'])
    med = float(np.median(d)) if d else 0
    cuts = []
    for x, t in sorted(zip(d, times), key=lambda p: p[1]):
        if med > 0 and x > 4 * med and x > 8 and (not cuts or t - cuts[-1] > 0.25):
            cuts.append(round(t, 2))
    errs = [min((abs(c - want) for c in cuts), default=None) for want in test['score']['expect']]
    extra = max(0, len(cuts) - len(test['score']['expect']))
    miss = sum(1 for e in errs if e is None or e > 0.5)
    dur = times[-1] if times else 0
    rms = sound_rms(out[0]['path'])
    value = (len(errs) - miss) / len(errs) - 0.1 * extra
    return {'score': f'cuts at {cuts} (asked {test["score"]["expect"]}), sound {rms}', 'value': round(max(0.0, value), 3),
            'cuts': cuts, 'cut_errors': [round(e, 2) if e is not None else None for e in errs], 'extra_cuts': extra,
            'duration': round(dur, 2), 'sound_rms': rms}


def score_sign(test, run, judge):
    out = outputs(run, 'video')
    ans = text_of(judge)
    ok = letters(test['score']['expect']) in letters(ans)
    rms = sound_rms(out[0]['path']) if out else None
    return {'score': f'sign read as "{ans[:40]}", sound {rms}', 'value': 1.0 if ok else 0.0, 'gemma': ans, 'sound_rms': rms}


SCORERS = {'count': score_count, 'text': score_text, 'preserve': score_preserve, 'structure': score_structure,
           'reference': score_reference, 'matte': score_matte, 'restyle': score_restyle, 'cuts': score_cuts,
           'sign': score_sign}

# ------------------------------------------------------------------ run
result = {'report': os.path.basename(REPORT), 'finishedAt': report.get('finishedAt'), 'tests': []}
for test in spec['tests']:
    tr = {k: test.get(k) for k in ('group', 'id', 'title', 'look', 'prompt', 'input', 'style')}
    tr['measure'] = (test.get('score') or {}).get('kind')
    tr['cards'] = {}
    for card, ref in test['runs'].items():
        run = rows.get(ref['run'])
        judge = rows.get(ref.get('judge')) if ref.get('judge') else None
        entry = {'run': ref['run'], 'ok': bool(run and run.get('ok')), 'error': (run or {}).get('error'),
                 'media': [{'kind': o['kind'], 'file': o.get('file'), 'path': o['path']}
                           for o in (run or {}).get('outputs', []) if o.get('kind') in ('image', 'video', 'audio') and o.get('path')],
                 'input': test_input(test),
                 'seconds': (run or {}).get('wallSec'), 'vram_gb': (run or {}).get('vramPeakGb')}
        kind = tr['measure']
        if run and run.get('ok') and kind in SCORERS:
            try:
                entry['metrics'] = SCORERS[kind](test, run, judge)
            except Exception as ex:                                   # a measure that fails says so
                entry['metrics'] = {'score': f'not measured: {type(ex).__name__}: {ex}', 'value': None}
        tr['cards'][card] = entry
    result['tests'].append(tr)
    print(test['id'], ', '.join(f'{c.split("_", 1)[1][:22]}={(e.get("metrics") or {}).get("score", "-")}' for c, e in tr['cards'].items())[:400])
json.dump(result, open(OUT, 'w', encoding='utf8'), ensure_ascii=False, indent=1)
print('wrote', OUT)
