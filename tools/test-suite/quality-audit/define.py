"""The quality audit, defined once: cards that do the same job, given the same tests.

Writes two files from the definitions below:
  tools/test-suite/quality-audit.suite.csv     the runs (a suite table: run-suite.cjs quality-audit)
  tools/test-suite/quality-audit/tests.json    groups, tests, the expected answers the scorer uses

  python tools/test-suite/quality-audit/define.py <repo root>      (exactly one argument)

Every card runs at its own defaults except the input, the prompt (written the way that
card's prompting guide asks, the content the same), a fixed seed, and the aspect ratio
where a card would otherwise make a different shape. Gemma 4 (describe cards) reads the
results back where a test has an objective answer (text, counts, a colour, a sign).
"""
import csv
import io
import json
import os
import sys

if len(sys.argv) != 2 or sys.argv[1].startswith('-'):
    sys.exit('usage: define.py <repo root>')
REPO = sys.argv[1]

# --------------------------------------------------------------------------- prompts
P1 = ("A close-up photograph of an elderly potter's hands shaping a wet clay bowl on a spinning wheel: both hands "
      "and all ten fingers clearly visible, wet grey clay on her knuckles, her face in soft focus behind, warm window "
      "light from the left, natural skin texture with fine creases.")
P2 = ("A top-down photograph of a plain white table with exactly three red apples on the left side, exactly two green "
      "pears on the right side, one blue ceramic mug in the centre, and one yellow pencil lying horizontally above the "
      "mug. Soft daylight, nothing else on the table.")
P3_TEXT = ['OPEN STUDIO', 'Friday 14 March, 18:00', 'Atelier 3B — all welcome']
P3 = ("A minimalist poster on off-white paper. At the top, the headline 'OPEN STUDIO' in large black bold capitals. "
      "In the middle, a single red circle. At the bottom, two lines of smaller black text: 'Friday 14 March, 18:00' and "
      "'Atelier 3B — all welcome'.")
P3_IDEOGRAM = json.dumps({
    "high_level_description": "A minimalist poster on off-white paper: a bold black headline at the top, a single red circle in the middle, two lines of small black text at the bottom.",
    "style_description": {"aesthetics": "Minimalist Swiss poster, generous white space, flat colours.",
                          "lighting": "Flat, even graphic lighting.", "medium": "graphic_design",
                          "color_palette": ["#F4F1EA", "#1A1A1A", "#D6312B"]},
    "compositional_deconstruction": {
        "background": "Plain off-white paper.",
        "elements": [
            {"type": "text", "bbox": [60, 80, 220, 920], "text": "OPEN STUDIO", "desc": "Large black bold capitals", "color_palette": ["#1A1A1A"]},
            {"type": "obj", "bbox": [330, 330, 670, 670], "desc": "A single flat red circle", "color_palette": ["#D6312B"]},
            {"type": "text", "bbox": [780, 80, 840, 920], "text": "Friday 14 March, 18:00", "desc": "Small black text", "color_palette": ["#1A1A1A"]},
            {"type": "text", "bbox": [860, 80, 920, 920], "text": "Atelier 3B — all welcome", "desc": "Small black text", "color_palette": ["#1A1A1A"]},
        ]}}, ensure_ascii=False, indent=2)

T2I_CARDS = ['image_flux2_klein_9b_t2i', 'image_flux3_klein_distilled_t2i', 'image_flux3_klein_t2i',
             'image_qwen_image_2_1_t2i', 'image_qwen_image_2_1_t2i_fix', 'image_p_h3_t2i',
             'image_krea2_turbo_t2i_lora', 'image_moss_image_t2i']

# picture edits: the same request, in each card's own reference syntax
EDIT_CARDS = {
    'image_edit_bernini_r_image_editing': '',
    'image_edit_flux2_klein_9b_image_edit': '',
    'image_edit_flux3_klein_distilled_image_edit': '<ref_image_0>',
    'image_edit_flux3_klein_image_edit': '<ref_image_0>',
    'image_p_h3_image_edit': '',
    'image_qwen_image_2_1_image_edit': '<image1>',
}
CHAIR = 'file:6504516c0115ed9b83b2d82e1d94c4ec.webp'
MAQUETTE = 'file:PXL_20240628_084847386.jpg | scale(0.5)'
CAT = 'file:Mariette1.jpg | scale(0.5)'
EDITS = [
    ('e1', 'Local change, everything else kept', CHAIR, '1:1 (Square)',
     'Paint the wooden frame of the chair {ref} bright red. Keep the cane seat and back, the white background, the '
     'shadows and the lighting exactly the same.',
     'Only the wooden frame turns red; the cane, the background and the light do not move.'),
    ('e2', 'Remove objects', MAQUETTE, '4:3 (Standard)',
     'Remove the small wooden crates from the grass {ref} and fill the grass where they stood. Keep the figurines, the '
     'stage, the building and everything else exactly the same.',
     'The crates are gone and the grass is filled convincingly; every figurine stays.'),
    ('e3', 'Restyle, layout kept', CAT, '1:1 (Square)',
     'Turn {ref} into a loose watercolour painting on paper. Keep the composition, the cat\'s pose and every object in '
     'its place.',
     'A real watercolour look, with the cat, the plant and the door where they were.'),
]

# picture upscale: a sharp crop is shrunk 4x and JPEG-damaged; the result is compared with the crop
UPSCALE_CARDS = ['utility_kandinsky_sr_image_upscale', 'utility_pid_image_upscale', 'utility_seedvr2_4k_upscale',
                 'utility_seedvr2_7b_int8_image_upscale', 'utility_qwen_2511_unblur_upscale']
UPSCALES = [
    ('u1', 'Fur', 'Mariette1.jpg', [0.203704, 0.203704, 0.796296, 0.796296],
     'Single hairs, whiskers and the eye; no invented texture on the tiles.'),
    ('u2', 'Fine model detail', 'PXL_20240628_084847386.jpg', [0.249020, 0.166667, 0.750980, 0.833333],
     'Figurines\' faces and hands, the crates, the stage edges; no smearing, no invented shapes.'),
]

# background removal: two inputs with a TRUE matte (make_inputs.py), two real photos judged by eye
SEG_CARDS = {'utility_rmbg3_remove_background': None, 'utility_image_segment_wevisone_vl': 'query_11'}
SEGS = [
    ('s1', 'Chair on grass (true matte)', 'file:quality-audit/seg_chair_grass.png', 'chair', 'quality-audit/seg_chair_grass.gt.png',
     'The holes in the caning are see-through; legs and armrests complete; no grass kept.'),
    ('s2', 'Chair on scale model (true matte)', 'file:quality-audit/seg_chair_towers.png', 'chair', 'quality-audit/seg_chair_towers.gt.png',
     'The same chair in front of a busier background.'),
    ('s3', 'Glass vase', 'file:withered_hydrangeas_still_life_vintage_lit.png', 'flowers in a glass vase', None,
     'Glass and water see-through, petals and leaves kept.'),
    ('s4', 'Long fur', 'file:Mariette1.jpg | scale(0.5)', 'cat', None,
     'Every whisker and the fur edge, no floor tiles kept.'),
]

# text to video
T2V_CARDS = {
    'video_ltx2_5_t2v': 'ltx', 'video_minimax_h3_t2v_turbo': 'h3', 'video_minimax_h3_t2v_2k': 'h3',
    'video_fastvideo_fasth3_t2v': 'h3', 'video_pika_h3_flex_t2v': 'h3',
}
V1_CUTS = [2.0, 3.5]
V1 = {
    'ltx': ("Live-action film footage in three shots. A wide shot of a young cyclist in a yellow raincoat riding along a "
            "canal at sunrise, mist on the water. At two seconds, a hard cut to a low close-up of the bicycle's front wheel "
            "splashing through a puddle on the cobblestones. At three and a half seconds, a hard cut to a medium shot of the "
            "cyclist stopping in front of a small bakery and smiling at the camera. Tyres hiss on wet stone, birds sing, and "
            "a bicycle bell rings at the end."),
    'h3': ("integrated_multimodal_description: [Shot 1] Live-action, cinematic 35mm look, normal real-time speed. A wide "
           "shot of a young cyclist in a yellow raincoat riding along a canal at sunrise, mist on the water. [Shot 2] At "
           "00:02.000, the camera cuts to a low close-up of the bicycle's front wheel splashing through a puddle on the "
           "cobblestones. [Shot 3] At 00:03.500, the camera cuts to a medium shot of the cyclist stopping in front of a "
           "small bakery and smiling at the camera.\n\noverall_soundscape: Tyres hissing on wet stone, birdsong over the "
           "canal, a splash, and a bright bicycle bell at the end.\n\nnon_diegetic_music: N/A"),
}
V2_SIGN = 'ARCHIVES'
V2 = {
    'ltx': ("Live-action film footage. A medium close-up of a librarian in her fifties with grey hair and round glasses, "
            "standing in front of a wooden door with a brass sign that reads \"ARCHIVES\". She looks into the camera and "
            "says clearly: \"The archive opens at nine.\" Then she smiles. Quiet room tone and a clock ticking."),
    'h3': ("integrated_multimodal_description: [Shot 1] Live-action, cinematic, normal real-time speed. A medium close-up "
           "of a librarian in her fifties with grey hair and round glasses, standing in front of a wooden door with a brass "
           "sign that reads \"ARCHIVES\". The librarian with a calm, clear voice (S1) looks into the camera and says: "
           "<d>[English] The archive opens at nine.</d> Then she smiles.\n\noverall_soundscape: Quiet room tone and a clock "
           "ticking.\n\nnon_diegetic_music: N/A"),
}

# video restyle from a style picture
R_CARDS = ['video_edit_ltx2_3_restyle_iclora', 'video_edit_ltx2_5_restyle_iclora',
           'video_edit_minimax_h3_style_transfer', 'video_edit_wan_idv2v_restyle_hires']
RESTYLES = [
    ('r1', 'Crayon drawing', 'file:idv2v_demo_source.mp4', 'file:naive_drawing.png',
     "children's crayon drawing style: flat bright colours, thick uneven outlines, no shading, simple shapes",
     'The crayon look holds on every frame, the dancer and the moves stay readable, no flicker.'),
    ('r2', 'Claymation', 'file:3044160-uhd_3840_2160_24fps_5_1.mp4 | vscale(0.25)', 'file:01-portrait_remix.png',
     'claymation style: plasticine figure and set, soft rounded shapes, visible fingerprints in the clay, warm studio light',
     'A plasticine look on the dancer and the set, same moves, no flicker.'),
]

# --------------------------------------------------------------------------- rows
COLS = ['id', 'workflow', 'stage', 'caption', 'keepRuntime', 'prompt', 'image', 'image2', 'video', 'seed',
        'aspect_ratio_37', 'resolutionselector_aspect_ratio_13', 'resolutionselector_aspect_ratio_143', 'query_11']
rows, tests, judges = [], [], []


def row(rid, wf, stage, look, **kw):
    r = {'id': rid, 'workflow': wf, 'stage': stage, 'caption': look, 'keepRuntime': 'yes'}
    r.update({k: v for k, v in kw.items() if v is not None})
    rows.append(r)
    return rid


def short(card):
    """A card as a variant name (lower-case letters, digits and -), unique per card; a run id
    is at most 80 characters, so the card's type prefix is dropped."""
    for p in ('image_edit_', 'video_edit_', 'image_', 'video_', 'utility_'):
        if card.startswith(p):
            card = card[len(p):]
            break
    return card.replace('_', '-')


# 1. text -> picture
G = 'Text to picture'
T = [('p1', 'Hands, close-up photo', P1, 'Ten fingers in the right places, believable skin and clay; no extra or fused fingers.', None),
     ('p2', 'Counting and placement', P2, 'Exactly 3 red apples left, 2 green pears right, a blue mug centre, a yellow pencil above it.',
      {'kind': 'count', 'expect': {'apples': 3, 'pears': 2, 'mug': 'blue', 'pencil': 'yes'}}),
     ('p3', 'Exact text', P3, 'Every word as written, including the comma, the colon and the dash.',
      {'kind': 'text', 'expect': P3_TEXT})]
for tid, title, prompt, look, score in T:
    cards = list(T2I_CARDS) + (['image_ideogram4_t2i'] if tid == 'p3' else [])
    test = {'group': G, 'id': tid, 'title': title, 'look': look, 'prompt': prompt, 'score': score, 'runs': {}}
    for c in cards:
        rid = f'{c}@qa-{tid}'
        p = P3_IDEOGRAM if c == 'image_ideogram4_t2i' else prompt
        row(rid, c, f'1 {G}', look, prompt=p, seed='7', aspect_ratio_37='1:1 (Square)' if c == 'image_ideogram4_t2i' else None)
        test['runs'][c] = {'run': rid}
    tests.append(test)

# 2. picture edits
G = 'Edit a picture by words'
for tid, title, src, aspect, req, look in EDITS:
    test = {'group': G, 'id': tid, 'title': title, 'look': look, 'prompt': req.format(ref='').replace('  ', ' '),
            'input': src, 'score': {'kind': 'preserve' if tid != 'e3' else 'structure'}, 'runs': {}}
    if tid == 'e1':
        test['score']['ask'] = 'colour'
    if tid == 'e2':
        test['score']['ask'] = 'crates'
    for c, ref in EDIT_CARDS.items():
        rid = f'{c}@qa-{tid}'
        p = req.format(ref=ref).replace('  ', ' ').replace(' .', '.')
        if not ref:
            p = p.replace('the chair  bright', 'the chair bright')
        row(rid, c, f'2 {G}', look, prompt=p, image=src, seed='7',
            resolutionselector_aspect_ratio_13=aspect if c == 'image_qwen_image_2_1_image_edit' else None)
        test['runs'][c] = {'run': rid}
    tests.append(test)

# 3. picture upscale
G = 'Enlarge and restore a picture'
for tid, title, src, box, look in UPSCALES:
    spec = f'file:{src} | crop({", ".join(str(v) for v in box)}) | scale(0.25) | jpeg(75)'
    test = {'group': G, 'id': tid, 'title': title, 'look': look, 'input': spec,
            'score': {'kind': 'reference', 'source': src, 'box': box}, 'runs': {}}
    for c in UPSCALE_CARDS:
        rid = f'{c}@qa-{tid}'
        row(rid, c, f'3 {G}', look, image=spec)
        test['runs'][c] = {'run': rid}
    tests.append(test)

# 4. background removal
G = 'Remove the background'
for tid, title, src, query, gt, look in SEGS:
    test = {'group': G, 'id': tid, 'title': title, 'look': look, 'input': src,
            'score': {'kind': 'matte', 'gt': gt} if gt else None, 'runs': {}}
    for c, qkey in SEG_CARDS.items():
        rid = f'{c}@qa-{tid}'
        row(rid, c, f'4 {G}', look, image=src, query_11=query if qkey else None)
        test['runs'][c] = {'run': rid}
    tests.append(test)

# 5. video restyle from a style picture (Wan ID-V2V is given the first frame restyled after the same picture)
G = 'Restyle a video after a style picture'
for tid, title, video, style, words, look in RESTYLES:
    frame = row(f'image_edit_flux2_klein_9b_image_edit_ref@qa-{tid}-frame', 'image_edit_flux2_klein_9b_image_edit_ref',
                f'5 {G}', 'The first frame for the ID-V2V card, repainted after the style picture.',
                prompt=f'Repaint the first picture in the style of the second picture, {words}. Keep the person, the pose and the layout of the first picture.',
                image=f'{video.split(" | ")[0]} | frame(0)' + (' | scale(0.25)' if 'vscale' in video else ''), image2=style, seed='42')
    test = {'group': G, 'id': tid, 'title': title, 'look': look, 'input': video, 'style': style,
            'score': {'kind': 'restyle'}, 'runs': {}}
    for c in R_CARDS:
        rid = f'{c}@qa-{tid}'
        if c == 'video_edit_minimax_h3_style_transfer':
            p = f'Re-render this video in the style of <Picture 1>: {words}.'
        elif c == 'video_edit_wan_idv2v_restyle_hires':
            p = f'A young woman dancing, rendered in {words}.'
        else:
            p = f'Make it {words}.'
        row(rid, c, f'5 {G}', look, prompt=p, video=video,
            image=frame if c == 'video_edit_wan_idv2v_restyle_hires' else style, seed='42')
        test['runs'][c] = {'run': rid}
    tests.append(test)

# 6. text -> video
G = 'Text to video'
for tid, title, prompts, look, score in [
        ('v1', 'Three shots, timed cuts', V1, 'Cuts near 2.0 s and 3.5 s, the same cyclist in each shot, the sounds asked for.',
         {'kind': 'cuts', 'expect': V1_CUTS}),
        ('v2', 'Speech and a sign', V2, 'The line spoken and in sync with her lips; the sign reads ARCHIVES.',
         {'kind': 'sign', 'expect': V2_SIGN})]:
    test = {'group': G, 'id': tid, 'title': title, 'look': look, 'prompt': prompts['ltx'], 'score': score, 'runs': {}}
    for c, fam in T2V_CARDS.items():
        rid = f'{c}@qa-{tid}'
        row(rid, c, f'6 {G}', look, prompt=prompts[fam], seed='7',
            resolutionselector_aspect_ratio_143='16:9 (Widescreen)' if c == 'video_fastvideo_fasth3_t2v' else None)
        test['runs'][c] = {'run': rid}
    tests.append(test)

# 7. Gemma reads the results back (last, so its model loads once)
ASK = {
    'count': 'Look at the picture and answer on four lines, nothing else: 1. the number of red apples, 2. the number of green pears, 3. the colour of the mug, 4. yes or no: is there a yellow pencil?',
    'text': 'Copy every piece of text visible in this picture exactly as written, one line per line of text, keeping capitals, accents and punctuation. Write nothing else.',
    'colour': 'What colour is the wooden frame of the chair? Answer with one colour word.',
    'crates': 'Are there small wooden crates or boxes standing on the grass? Answer yes or no, then how many.',
    'sign': 'What word is written on the sign on the door? Answer with the word only.',
}
for test in tests:
    sc = test.get('score') or {}
    kind = sc.get('ask') or (sc.get('kind') if sc.get('kind') in ('count', 'text', 'sign') else None)
    if not kind:
        continue
    for c, r in test['runs'].items():
        video = kind == 'sign'
        judge_card = 'describe_gemma4_video_description' if video else 'describe_gemma4_image_description'
        jid = f'{judge_card}@qa-{test["id"]}-{short(c)}'
        row(jid, judge_card, '7 Read back by Gemma 4', f'Gemma reads {test["id"]} of {c}.', prompt=ASK[kind],
            video=r['run'] if video else None, image=None if video else r['run'], seed='1')
        r['judge'] = jid
        sc['question'] = ASK[kind]

# --------------------------------------------------------------------------- write
ids = [r['id'] for r in rows]
assert len(ids) == len(set(ids)), 'duplicate run ids'
# Within a stage, a card's runs go together so its models load once (stable: the first
# appearance of a card sets its place, so a prepared input stays above its reader).
first = {}
for i, r in enumerate(rows):
    first.setdefault((r['stage'], r['workflow']), i)
stage_order = {s: i for i, s in reversed(list(enumerate(r['stage'] for r in rows)))}
rows.sort(key=lambda r: (stage_order[r['stage']], first[(r['stage'], r['workflow'])]))
pos = {r['id']: i for i, r in enumerate(rows)}
for r in rows:
    for col in ('image', 'image2', 'video'):
        ref = r.get(col)
        if ref and ref in pos:
            assert pos[ref] < pos[r['id']], f'{r["id"]} reads {ref}, which would run after it'
buf = io.StringIO()
w = csv.writer(buf, lineterminator='\r\n')
w.writerow(COLS)
for r in rows:
    w.writerow([r.get(c, '') for c in COLS])
suite = os.path.join(REPO, 'tools', 'test-suite', 'quality-audit.suite.csv')
open(suite, 'w', encoding='utf8', newline='').write(buf.getvalue())
spec = {'about': 'Quality audit: cards that do the same job, given the same tests (define.py writes this file).',
        'groups': sorted({t['group'] for t in tests}, key=lambda g: [t['group'] for t in tests].index(g)),
        'tests': tests}
json.dump(spec, open(os.path.join(REPO, 'tools', 'test-suite', 'quality-audit', 'tests.json'), 'w', encoding='utf8'),
          ensure_ascii=False, indent=1)
print(f'{len(rows)} runs ({sum(1 for r in rows if r["workflow"].startswith("describe_"))} read-backs) in {len(tests)} tests')
