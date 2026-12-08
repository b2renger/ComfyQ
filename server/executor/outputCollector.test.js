const assert = require('assert');

// Which of a node's UI strings is a RESULT and which is plumbing.
//
// Every fixture below is a real payload shape from the 2026-10-07 library sweep,
// not an invented one — the sweep is what proved seven production bundles were
// publishing a tile reading "3" or "1x512x512" to students beside the picture.

const { collectFromHistory } = require('./outputCollector');

let pass = 0;
const ok = (what, cond) => { assert.ok(cond, what); pass++; console.log(`  ok  ${what}`); };

const img = (nodeId, filename) => ({ [nodeId]: { images: [{ filename, subfolder: '', type: 'output' }] } });
const texts = (nodeId, arr) => ({ [nodeId]: { text: arr } });
const kinds = (out) => out.map(o => o.kind);
const textsOf = (out) => out.filter(o => o.kind === 'text').map(o => o.text);

console.log('\nplumbing beside a real file is dropped');
// image_edit_bernini_r_image_editing — node 76:57:1 taps a combo's line index.
ok('a bare number next to an image', textsOf(collectFromHistory(
    { outputs: { ...img('31', 'x.png'), ...texts('76:57:1', ['3']) } })).length === 0);
ok('the image itself is still collected', kinds(collectFromHistory(
    { outputs: { ...img('31', 'x.png'), ...texts('76:57:1', ['3']) } })).includes('image'));
// video_liveportrait_image2video — two tensor shapes previewed.
ok('a tensor shape next to a video', textsOf(collectFromHistory(
    { outputs: { ...img('182', 'v.mp4'), ...texts('78', ['1x512x512']), ...texts('182b', ['128x1024x1024']) } })).length === 0);
// audio_stable_audio_3_medium — a sample count.
ok('a sample count next to audio', textsOf(collectFromHistory(
    { outputs: { ...img('60', 'a.flac'), ...texts('52:42', ['150']) } })).length === 0);

console.log('\na real answer is never dropped');
const caption = 'This is a digital rendering of a vibrant red sports car parked on an asphalt road.';
ok('a caption that is the only output', textsOf(collectFromHistory(
    { outputs: texts('4', [caption]) }))[0] === caption);
// ★ The safety net that makes the rule safe without knowing the workflow: when text
// is all there is, it is the result whatever it looks like.
ok('a one-word answer that is the only output survives',
    textsOf(collectFromHistory({ outputs: texts('4', ['yes']) }))[0] === 'yes');
ok('a bare number that is the only output survives',
    textsOf(collectFromHistory({ outputs: texts('4', ['42']) }))[0] === '42');
// A prose caption alongside a picture is a legitimate pairing (a describe-and-draw
// graph), so prose is kept even when files are present.
ok('prose is kept beside an image', textsOf(collectFromHistory(
    { outputs: { ...img('9', 'x.png'), ...texts('4', [caption]) } }))[0] === caption);
ok('a multi-line caption counts as prose', textsOf(collectFromHistory(
    { outputs: { ...img('9', 'x.png'), ...texts('4', ['line one\nline two']) } })).length === 1);

console.log('\nthe pre-existing rules still hold');
ok('an empty string is never an output',
    collectFromHistory({ outputs: texts('4', ['', '   ']) }).length === 0);
ok('a filename already served as media is not re-emitted as text',
    textsOf(collectFromHistory({ outputs: { ...img('9', 'x.png'), ...texts('9b', ['x.png']) } })).length === 0);
ok('no outputs at all yields nothing', collectFromHistory({ outputs: {} }).length === 0);
ok('a missing history entry yields nothing', collectFromHistory(null).length === 0);

// An extra lane's ComfyUI has its own --temp-directory, so its temp files live
// under .comfyq-lanes/<id>/temp. Resolved against the install's temp, a lane's
// temp result read as size 0 and served as a broken tile.
{
    const path = require('path');
    const { resolveOutputPath } = require('./outputCollector');
    const rec = { type: 'temp', subfolder: '', filename: 'p.png' };
    const root = path.resolve('/comfy');
    const lane = path.resolve('/q/.comfyq-lanes/edit');
    ok('a primary temp record resolves under the install',
        resolveOutputPath(rec, { root_path: root, output_dir: path.join(root, 'output') }) === path.join(root, 'temp', 'p.png'));
    ok('a lane temp record resolves under the lane',
        resolveOutputPath(rec, { root_path: root, output_dir: path.join(root, 'output'), temp_dir: lane }) === path.join(lane, 'temp', 'p.png'));
    ok('an output record is unaffected by the lane temp dir',
        resolveOutputPath({ ...rec, type: 'output' }, { root_path: root, output_dir: path.join(root, 'output'), temp_dir: lane }) === path.join(root, 'output', 'p.png'));
}

console.log('\na card\'s hiddenOutputNodes are previews, not results');
{
    // video_ltx2_5_systms_face_expressions: SYSTMS Face Bank (9941, inside the
    // graph) reports the face it cropped as a temp picture beside the video.
    const history = { outputs: {
        '4852': { images: [{ filename: 'v.mp4', subfolder: 'video', type: 'output' }], animated: [true] },
        '9941': { images: [{ filename: 'systms_pose_bank_323cfabe_000.png', subfolder: '', type: 'temp' }] },
    } };
    ok('without the meta field the preview is collected (what the field exists for)',
        collectFromHistory(history).length === 2);
    const out = collectFromHistory(history, null, { hiddenNodes: ['9941'] });
    ok('with it only the video is left', out.length === 1 && out[0].nodeId === '4852');
    ok('a numeric id matches too', collectFromHistory(history, null, { hiddenNodes: [9941] }).length === 1);
    // A hidden node's text no longer counts as a file beside a caption.
    const t = collectFromHistory({ outputs: { ...img('9', 'pose.png'), ...texts('4', ['3']) } }, null, { hiddenNodes: ['9'] });
    ok('text left alone once the hidden picture is skipped is kept as the answer', textsOf(t)[0] === '3');
}

console.log(`\noutputCollector: all ${pass} checks passed`);
