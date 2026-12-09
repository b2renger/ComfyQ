// node server/workers/guidePreview.test.js
// The guide preview is the card's own graph cut down to what draws the guide,
// built from the booked values by the worker's own materialize step.
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { buildGuidePreviewGraph, ancestors } = require('./guidePreview');
const { LocalComfyUIWorker } = require('./localComfyUIWorker');

let n = 0;
const ok = (what, cond) => { assert.ok(cond, what); n++; console.log('  ok ', what); };
const W = path.resolve(__dirname, '../../workflows');
const load = id => ({
    api: JSON.parse(fs.readFileSync(path.join(W, id, id + '.api.json'), 'utf8')),
    meta: JSON.parse(fs.readFileSync(path.join(W, id, id + '.meta.json'), 'utf8')),
});
const materializeFor = (meta, paramValues) => wf =>
    LocalComfyUIWorker.prototype._materializeWorkflow.call({}, wf, { paramValues, exposedParameters: meta.exposedParameters, inputs: [], filenamePrefix: 'never_used' });

console.log('typed keyframes card');
{
    const { api, meta } = load('video_ltx2_5_systms_face_keyframes');
    ok('the card declares a guide preview', meta.guidePreview && meta.guidePreview.node === '9943');
    const values = { loadimage_image_2004: 'comfyq_session__1_2__face.png', facekeyframestext_keyframes_9960: 'smile: 0 0, 1 1', primitivefloat_value_9920: 3 };
    const g = buildGuidePreviewGraph({ apiWorkflow: api, exposedParameters: meta.exposedParameters, paramValues: values, preview: meta.guidePreview, prefix: 'guide_previews/p1', materialize: materializeFor(meta, values) });
    const classes = Object.values(g).map(x => x.class_type);
    ok('keeps the drawing, the rig, the keyframes and Sapiens2', ['SystmsPoseDrawSapiens2', 'SystmsPoseFaceRig', 'FaceKeyframesText', 'Sapiens2Loader', 'SystmsPoseAttachHead'].every(c => classes.includes(c)));
    ok('drops the video model (no UNETLoader, no sampler, no card SaveVideo)', !classes.includes('UNETLoader') && !classes.includes('SamplerCustomAdvanced') && !g['4852']);
    ok('the booked keyframes and portrait are in it', g['9960'].inputs.keyframes === 'smile: 0 0, 1 1' && g['2004'].inputs.image === 'comfyq_session__1_2__face.png');
    ok('the booked length reaches the frame count', g['9920'].inputs.value === 3);
    ok('the portrait is wired behind the dots in the preview only', JSON.stringify(g['9943'].inputs.preview_bg) === '["2004",0]' && api['9943'].inputs.preview_bg === undefined);
    const save = Object.values(g).find(x => x.class_type === 'SaveVideo');
    const create = Object.values(g).find(x => x.class_type === 'CreateVideo');
    ok('saves the overlay output under the given prefix', save.inputs.filename_prefix === 'guide_previews/p1' && create.inputs.images[0] === '9943' && create.inputs.images[1] === 1);
    ok('every link points inside the preview graph', Object.values(g).every(x => Object.values(x.inputs).every(v => !(Array.isArray(v) && v.length === 2 && typeof v[1] === 'number') || g[v[0]])));
}

console.log('expression pictures card: an empty slot is unlinked as in a job');
{
    const { api, meta } = load('video_ltx2_5_systms_face_morph');
    const values = { loadimage_image_2004: 'p.png', loadimage_image_9981: 'a.png', loadimage_image_9982: 'b.png' };
    const g = buildGuidePreviewGraph({ apiWorkflow: api, exposedParameters: meta.exposedParameters, paramValues: values, preview: meta.guidePreview, prefix: 'x', materialize: materializeFor(meta, values) });
    ok('slots 3 and 4 are gone, slots 1 and 2 stay', !g['9983'] && !g['9984'] && g['9981'] && g['9982']);
    ok('the Face Bank no longer names them', !('expression_images.image_3' in g['9941'].inputs) && !('expression_images.image_4' in g['9941'].inputs));
}

console.log('text draft: the Ming-Image card, cut at Gemma\'s layer lines');
{
    const { buildTextDraftGraph } = require('./guidePreview');
    const { api, meta } = load('image_edit_ming_image_0_2_design_layer');
    ok('the card declares a text draft that fills the description box', meta.textDraft && meta.textDraft.fillParam === 'primitivestringmultiline_value_21' && meta.exposedParameters.some(p => p.key === meta.textDraft.fillParam));
    const values = { loadimage_image_1: 'poster.png', primitivestring_value_20: '4' };
    const g = buildTextDraftGraph({ apiWorkflow: api, exposedParameters: meta.exposedParameters, paramValues: values, draft: meta.textDraft, materialize: materializeFor(meta, values) });
    const classes = Object.values(g).map(x => x.class_type);
    ok('keeps the picture, Gemma and the line extraction', ['LoadImage', 'CLIPLoader', 'TextGenerate', 'RegexExtract'].every(c => classes.includes(c)));
    ok('drops Ming (no UNETLoader, no sampler, no SaveImage)', !classes.includes('UNETLoader') && !classes.includes('SamplerCustomAdvanced') && !classes.includes('SaveImage'));
    ok('the chosen number of layers reaches Gemma\'s instruction', g['20'].inputs.value === '4' && g['1'].inputs.image === 'poster.png');
    const prev = Object.values(g).find(x => x.class_type === 'PreviewAny');
    ok('a PreviewAny reports the extracted lines', prev && prev.inputs.source[0] === '45');
}

console.log('refusals');
{
    const { api, meta } = load('video_ltx2_5_systms_face_keyframes');
    assert.throws(() => buildGuidePreviewGraph({ apiWorkflow: api, exposedParameters: meta.exposedParameters, preview: null, materialize: x => x }), /no guide preview/); n++;
    assert.throws(() => buildGuidePreviewGraph({ apiWorkflow: api, exposedParameters: meta.exposedParameters, preview: { node: '1' }, materialize: x => x }), /not in this card/); n++;
    console.log('  ok  a card without a preview, or a node not in the graph, is refused');
    ok('ancestors of a node with no inputs is itself', ancestors({ a: { inputs: {} } }, 'a').size === 1);
}
console.log(`guidePreview: all ${n} checks passed`);
