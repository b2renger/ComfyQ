"""Turn the results of the suite `standard` into the files of tools/test-suite/standard.

usage (ComfyUI's python: it needs Pillow, numpy and PyAV):
  python -I standard_files.py <library-sweep-latest.json> [blender.exe]

The report of a `sources-<key>` suite, the source pictures of a speciality, becomes one JPEG a row.
Takes what the report holds and leaves the other files alone, so the steps of the README can be
run one after the other. Pictures become JPEG and say in their EXIF that they are AI-generated and
by what; films and sounds say it in their `comment`. Look at every file before committing it."""
import json, os, subprocess, sys
import av
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), 'standard')
sys.path.insert(0, os.path.dirname(HERE))
from derive_input import image_op, frame_of

FLUX, LTX, ACE, TRELLIS = 'FLUX.2 Klein 9B', 'LTX 2.5', 'ACE Music v1 Flash', 'TRELLIS.2 Turbo'
label = lambda model: f'AI-generated with {model}, for the tests of ComfyQ'
at = lambda name: os.path.join(OUT, name)

def exif(model):
    ex = Image.Exif(); ex[0x010E] = label(model); ex[0x0131] = 'ComfyQ'      # description, software
    return ex

def jpg(img, name, model, quality=92):
    img.convert('RGB').save(at(name), quality=quality, subsampling=0, optimize=True, exif=exif(model))

def film(src, name, model, crf=20, peak=0.4):
    """The film with its sound, H.264 small enough for git. A sound too low to hear is raised:
    a card that keeps it would look as if it had lost it."""
    with av.open(src) as i:
        top = max((float(abs(f.to_ndarray()).max()) for f in i.decode(audio=0)), default=0) if i.streams.audio else 0
    gain = peak / top if 0 < top < 0.1 else 1
    with av.open(src) as i, av.open(at(name), 'w', options={'movflags': '+faststart'}) as o:
        o.metadata['comment'] = label(model)
        v = i.streams.video[0]; vo = o.add_stream('libx264', rate=v.average_rate)
        vo.width, vo.height, vo.pix_fmt, vo.options = v.width, v.height, 'yuv420p', {'crf': str(crf), 'preset': 'slow'}
        ao = o.add_stream('aac', rate=48000, bit_rate=128000) if i.streams.audio else None
        res = av.AudioResampler(format='fltp', layout='stereo', rate=48000)
        for f in i.decode(*([v] + list(i.streams.audio[:1]))):
            if isinstance(f, av.VideoFrame):
                f.pict_type = 0
                for p in vo.encode(f): o.mux(p)
            else:
                for r in res.resample(f):
                    if gain != 1:
                        q = av.AudioFrame.from_ndarray(r.to_ndarray() * gain, format='fltp', layout='stereo'); q.sample_rate, q.pts, q.time_base = r.sample_rate, r.pts, r.time_base; r = q
                    for p in ao.encode(r): o.mux(p)
        for p in vo.encode(): o.mux(p)
        if ao:
            for r in res.resample(None):
                for p in ao.encode(r): o.mux(p)
            for p in ao.encode(): o.mux(p)

def sound(src, name, model, layout, rate, bits):
    with av.open(src) as i, av.open(at(name), 'w') as o:
        o.metadata['comment'] = label(model)
        ao = o.add_stream('libmp3lame', rate=rate, layout=layout, bit_rate=bits)
        res = av.AudioResampler(format='s16p', layout=layout, rate=rate)
        for f in i.decode(i.streams.audio[0]):
            for r in res.resample(f):
                for p in ao.encode(r): o.mux(p)
        for r in res.resample(None):
            for p in ao.encode(r): o.mux(p)
        for p in ao.encode(): o.mux(p)

def main(report, blender=None):
    got = {}
    rep = json.load(open(report, encoding='utf-8'))
    if str(rep['suite'].get('name') if isinstance(rep['suite'], dict) else rep['suite']).startswith('sources-'):
        for r in rep['results']:
            for o in (r.get('outputs') or [])[:1]:
                n = r['id'].split('@')[-1] + '.jpg'; jpg(Image.open(o['path']), n, FLUX, 88); print(f'{os.path.getsize(at(n)) / 1e6:6.2f} MB  {n}')
        return
    for r in rep['results']:
        for o in (r.get('outputs') or [])[:1]: got[r['id'].split('@')[-1] if not r['id'].startswith('3d_') else 'chair3d'] = o['path']
    made = set(got)
    for n in ('person', 'portrait', 'room', 'chair', 'cat', 'glass', 'drawing', 'style', 'texture', 'poster',
              'room-evening', 'dancer-look', 'layout-look', 'pose-1', 'pose-2', 'pose-3', 'pose-4'):
        if n in got: jpg(Image.open(got[n]), f'{n}.jpg', FLUX)
    for n in ('dancer', 'actor', 'clip', 'talk'):
        if n in got: film(got[n], f'{n}.mp4', LTX)
    if 'speaker' in got: sound(got['speaker'], 'voice.mp3', LTX, 'mono', 44100, 96000)
    if 'song' in got: sound(got['song'], 'song.mp3', ACE, 'stereo', 44100, 128000)
    # Made from another file of the set.
    if 'actor' in made:
        for n, f in EXPRESSIONS.items(): jpg(frame_of(at('actor.mp4'), f), f'{n}.jpg', LTX)
    if 'cat' in made:
        img = Image.open(at('cat.jpg'))
        for op in ({'op': 'scale', 'factor': 0.27}, {'op': 'blur', 'radius': 0.8}, {'op': 'noise', 'sigma': 6, 'seed': 1}): img = image_op(img, op, None)
        jpg(img, 'damaged.jpg', FLUX, 28)
    if {'room', 'chair'} & made and all(os.path.exists(at(f)) for f in ('room.jpg', 'chair.jpg', 'person.jpg', 'portrait.jpg')):
        room, chair = Image.open(at('room.jpg')), Image.open(at('chair.jpg'))
        # The hole is the empty wall on the right: the mask of the inpainting cards.
        image_op(room, {'op': 'transparent', 'shape': 'rect', 'box': [0.76, 0.2, 0.97, 0.62]}, None).save(at('room-hole.webp'), quality=92, method=6, exif=exif(FLUX))
        jpg(image_op(room, {'op': 'composite', 'overlay': at('chair.jpg'), 'box': [0.66, 0.5, 0.96, 0.99], 'key': 150, 'feather': 1.5}, None), 'room-composite.jpg', FLUX)
        sheet = Image.new('RGB', (1344, 768))                               # panels edge to edge, no words
        cover = lambda im, w, h: (lambda k: im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS))(max(w / im.width, h / im.height))
        for name, x, y, w, h in (('person', 0, 0, 384, 768), ('portrait', 384, 0, 384, 384), ('chair', 384, 384, 384, 384), ('room', 768, 0, 576, 768)):
            im = cover(Image.open(at(f'{name}.jpg')).convert('RGB'), w, h); l, t = (im.width - w) // 2, (im.height - h) // 2
            sheet.paste(im.crop((l, t, l + w, t + h)), (x, y))
        jpg(sheet, 'sheet.jpg', FLUX)
    if 'chair3d' in got:
        with open(got['chair3d'], 'rb') as i, open(at('chair.glb'), 'wb') as o: o.write(i.read())
    if blender and os.path.exists(at('chair.glb')):
        subprocess.run([blender, '-b', '--factory-startup', '-P', os.path.join(HERE, 'chair_views.py'), '--', at('chair.glb'), OUT, str(TURN)], check=True)
        for n in ('chair-front', 'chair-left', 'chair-back', 'chair-right', 'chair-clay'):
            jpg(Image.open(at(f'{n}.jpg')), f'{n}.jpg', TRELLIS)
    total = 0
    for f in sorted(os.listdir(OUT)):
        total += os.path.getsize(at(f)); print(f'{os.path.getsize(at(f)) / 1e6:6.2f} MB  {f}')
    print(f'{total / 1e6:6.2f} MB  in all')

# Chosen by looking: the frames of actor.mp4 that hold a clear expression, and how far to turn
# chair.glb so that its front faces the camera.
EXPRESSIONS = {'expression-1': 53, 'expression-2': 188}
TURN = 0

if __name__ == '__main__':
    main(*sys.argv[1:3])
