"""Compare two suite reports run by run, on DECODED content. Read-only.

    python_embeded/python.exe -s tools/test-suite/compare_runs.py <old report.json> <new report.json>

A report is a `library-sweep-latest.json` (the library's in server/data, a
speciality's in server/data/specialities/<key>, or a scratch --data-dir's) or an
archive in tools/test-suite/results. Each run id present in both is printed as

  SAME     every output decodes to the same pixels / frames / samples / text
  CHANGED  what differs, with a size of the difference (PSNR in dB for pictures
           and frames, the largest sample difference for sound)
  NEW      only in the new report;  GONE  only in the old one
  FAIL     the new run failed;      MISSING  an output file is no longer on disk

WHY DECODED. An MP3's bytes differ at every run while its samples do not, and an
EXR's bytes differ by the file name it embeds (2026-12-10). Bytes are compared
only for kinds with nothing to decode here (3D, splats, binaries): a changed
mesh is reported as such and must be looked at (render it), never judged here.

Outputs are paired in order within each (kind, extension), because ComfyUI
releases reorder a card's outputs (0.47.1) without changing them.

Check the tool before trusting a silent answer: a report against itself must
print only SAME, and a doctored copy (two outputs swapped) must print CHANGED.

Uses ComfyUI's python_embeded (PIL, numpy, cv2, av). Exit code 0 whatever the
verdict; 2 on bad arguments.
"""
import json
import os
import sys

os.environ.setdefault('OPENCV_IO_ENABLE_OPENEXR', '1')   # before cv2 is imported

DECODED_IMAGE = {'.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'}
VIDEO = {'.mp4', '.webm', '.mkv', '.mov', '.avi', '.gif'}
AUDIO = {'.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a'}


def usage():
    print(__doc__.strip().split('\n\n')[0], file=sys.stderr)
    sys.exit(2)


def psnr(a, b):
    import numpy as np
    d = (a.astype(np.float64) - b.astype(np.float64)) ** 2
    mse = d.mean()
    top = 65535.0 if a.dtype.kind in 'iu' and a.dtype.itemsize > 1 else 255.0
    return float('inf') if mse == 0 else 10 * np.log10((top ** 2) / mse)


def load_image(path):
    import numpy as np
    from PIL import Image
    with Image.open(path) as im:
        # A 16-bit height map: as RGB every value over 255 becomes 255, and two
        # different maps came out the same.
        if im.mode[0] in 'IF':
            return np.asarray(im)
        return np.asarray(im.convert('RGBA' if 'A' in im.getbands() else 'RGB'))


def load_exr(path):
    import cv2
    return cv2.imread(path, cv2.IMREAD_UNCHANGED)


def video_frames(path):
    import cv2
    cap = cv2.VideoCapture(path)
    try:
        while True:
            ok, f = cap.read()
            if not ok:
                return
            yield f
    finally:
        cap.release()


def audio_samples(path):
    """Every audio stream's samples as one float array, or None when there is no audio."""
    import av
    import numpy as np
    parts = []
    with av.open(path) as c:
        if not c.streams.audio:
            return None
        for frame in c.decode(audio=0):
            parts.append(frame.to_ndarray().astype(np.float64).reshape(-1))
    return np.concatenate(parts) if parts else np.zeros(0)




def cmp_audio(pa, pb):
    import numpy as np
    a, b = audio_samples(pa), audio_samples(pb)
    if a is None and b is None:
        return None
    if (a is None) != (b is None):
        return 'sound added or removed'
    if a.shape != b.shape:
        return f'sound {a.size} → {b.size} samples'
    if np.array_equal(a, b):
        return None
    peak = max(np.abs(a).max(), np.abs(b).max(), 1e-12)
    return f'sound differs (largest sample difference {np.abs(a - b).max() / peak:.3g} of the peak)'


def cmp_files(ext, pa, pb, kind):
    """None when the decoded content is the same, else a short description."""
    import numpy as np
    if kind == 'text':
        return None   # compared before, from the report
    if ext == '.exr':
        a, b = load_exr(pa), load_exr(pb)
        if a is None or b is None:
            return 'EXR unreadable here'
        if a.shape != b.shape:
            return f'size {a.shape} → {b.shape}'
        if np.array_equal(a, b):
            return None
        return f'EXR pixels differ (largest {float(np.abs(a.astype(np.float64) - b).max()):.3g})'
    if ext in DECODED_IMAGE:
        a, b = load_image(pa), load_image(pb)
        if a.shape != b.shape:
            return f'size {a.shape[1]}×{a.shape[0]} → {b.shape[1]}×{b.shape[0]}'
        if np.array_equal(a, b):
            return None
        return f'pixels differ (PSNR {psnr(a, b):.1f} dB)'
    if ext in VIDEO:
        n = differ = 0
        worst = float('inf')
        fa, fb = video_frames(pa), video_frames(pb)
        extra = None
        while True:
            x, y = next(fa, None), next(fb, None)
            if x is None or y is None:
                if (x is None) != (y is None):
                    rest = 1 + sum(1 for _ in (fb if x is None else fa))
                    extra = f'{"new" if x is None else "old"} has {rest} more frames'
                break
            n += 1
            if x.shape != y.shape:
                return f'frame size {x.shape[1]}×{x.shape[0]} → {y.shape[1]}×{y.shape[0]}'
            if not np.array_equal(x, y):
                differ += 1
                worst = min(worst, psnr(x, y))
        parts = []
        if extra:
            parts.append(extra)
        if differ:
            parts.append(f'{differ} of {n} frames differ (worst PSNR {worst:.1f} dB)')
        snd = cmp_audio(pa, pb)
        if snd:
            parts.append(snd)
        return '; '.join(parts) or None
    if ext in AUDIO:
        return cmp_audio(pa, pb)
    # 3D, splats, SVG, JSON, binaries: bytes.
    with open(pa, 'rb') as f:
        A = f.read()
    with open(pb, 'rb') as f:
        B = f.read()
    if A == B:
        return None
    what = 'mesh' if kind in ('model3d', 'splat') else kind or 'file'
    return f'{what} bytes differ ({len(A):,} → {len(B):,}; look at it)'


REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def comfy_root():
    """ComfyUI's folder from the repo's config.json (relative there, so no drive letter)."""
    try:
        with open(os.path.join(REPO, 'config.json'), encoding='utf-8') as f:
            root = (json.load(f).get('comfy_ui') or {}).get('root_path') or ''
    except Exception:
        return None
    return os.path.normpath(os.path.join(REPO, root)) if root else None


COMFY = comfy_root()


def resolve(p):
    """A live report holds absolute paths; an archive (archive_report.cjs) holds them
    relative to ComfyUI's folder ('output/…'), or to the repo."""
    if not p:
        return p
    if os.path.isabs(p):
        return p
    for base in (COMFY, REPO):
        if base:
            q = os.path.normpath(os.path.join(base, p))
            if os.path.isfile(q):
                return q
    return p


def groups(outputs):
    g = {}
    for o in outputs or []:
        name = o.get('path') or o.get('file') or ''
        ext = os.path.splitext(name)[1].lower()
        g.setdefault((o.get('kind'), ext), []).append(o)
    return g


def compare_run(old, new):
    """→ (verdict, [details])"""
    if not new.get('ok'):
        return 'FAIL', [str(new.get('error') or '')[:160]]
    ga, gb = groups(old.get('outputs')), groups(new.get('outputs'))
    details = []
    missing = []
    for key in sorted(set(ga) | set(gb), key=str):
        kind, ext = key
        la, lb = ga.get(key, []), gb.get(key, [])
        if len(la) != len(lb):
            details.append(f'{len(la)} → {len(lb)} {kind} {ext or ""} outputs'.replace('  ', ' '))
        for i, (a, b) in enumerate(zip(la, lb)):
            label = f'{kind}{ext and " " + ext}#{i + 1}'
            if kind == 'text' or (not a.get('path') and 'text' in a):
                if (a.get('text') or '') != (b.get('text') or ''):
                    details.append(f'{label}: text differs')
                continue
            pa, pb = resolve(a.get('path')), resolve(b.get('path'))
            gone = [p for p in (pa, pb) if not p or not os.path.isfile(p)]
            if gone:
                missing.extend(gone)
                continue
            if os.path.normcase(os.path.abspath(pa)) == os.path.normcase(os.path.abspath(pb)):
                continue
            try:
                d = cmp_files(ext, pa, pb, kind)
            except Exception as e:   # one odd file must not end the comparison
                d = f'could not compare ({type(e).__name__}: {e})'
            if d:
                details.append(f'{label}: {d}')
    if missing:
        return 'MISSING', details + [f'not on disk: {os.path.basename(p or "?")}' for p in missing]
    return ('CHANGED' if details else 'SAME'), details


def main(argv):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    if len(argv) != 2 or any(a.startswith('-') for a in argv):
        usage()
    reports = []
    for p in argv:
        try:
            with open(p, encoding='utf-8') as f:
                reports.append(json.load(f))
        except Exception as e:
            print(f'cannot read {p}: {e}', file=sys.stderr)
            sys.exit(2)
    old = {r['id']: r for r in reports[0].get('results', []) if r.get('id')}
    new = {r['id']: r for r in reports[1].get('results', []) if r.get('id')}
    tally = {}
    lines = []
    for rid in sorted(set(old) | set(new)):
        if rid not in new:
            v, d = 'GONE', []
        elif rid not in old:
            v, d = ('FAIL', [str(new[rid].get('error') or '')[:160]]) if not new[rid].get('ok') else ('NEW', [])
        else:
            v, d = compare_run(old[rid], new[rid])
        tally[v] = tally.get(v, 0) + 1
        lines.append(f'{v:<8} {rid}' + (f': {"; ".join(d)}' if d else ''))
        print(lines[-1], flush=True)
    print('\n' + ', '.join(f'{n} {v}' for v, n in sorted(tally.items())))


if __name__ == '__main__':
    main(sys.argv[1:])
