// A quick look at the control a card feeds its video model, before booking it.
//
// A card whose meta says `guidePreview: { node, output, fps }` can show the
// student the guide one node draws (SYSTMS-Pose's face dots over the portrait)
// without the expensive render after it. The graph is the CARD'S OWN graph, made
// from the booked values by the same steps a job takes (unlink empty slots,
// whenEmptySet, materialize), then cut down to what that node depends on and
// saved as a short video. So the preview cannot drift from the job: it is the
// first half of the job.
//
// `background` (optional) names the node whose picture the drawing node should
// draw over (Draw Sapiens2's `preview_bg`): the card's own graph leaves it
// unwired because the job only uses the dots, so it is wired here, in the
// preview's copy, never in the card.
const { unlinkEmptyMedia, applyWhenEmptySet } = require('./optionalMedia');

// Every node `nodeId` depends on, itself included.
function ancestors(wf, nodeId) {
    const keep = new Set();
    const stack = [String(nodeId)];
    while (stack.length) {
        const id = stack.pop();
        if (keep.has(id) || !wf[id]) continue;
        keep.add(id);
        for (const v of Object.values(wf[id].inputs || {})) {
            if (Array.isArray(v) && v.length === 2 && typeof v[1] === 'number') stack.push(String(v[0]));
        }
    }
    return keep;
}

/**
 * @param materialize (graph) -> graph   the worker's own _materializeWorkflow, bound
 * @returns the API graph to submit
 */
function buildGuidePreviewGraph({ apiWorkflow, exposedParameters = [], paramValues = {}, preview, prefix, materialize }) {
    if (!preview || preview.node == null) throw new Error('this card has no guide preview');
    const pruned = unlinkEmptyMedia({ apiWorkflow, exposedParameters, paramValues });
    const branched = applyWhenEmptySet({ apiWorkflow: pruned.workflow, exposedParameters, paramValues });
    const full = materialize(branched.workflow);
    const nodeId = String(preview.node);
    if (!full[nodeId]) throw new Error(`the guide node ${nodeId} is not in this card's graph`);
    if (preview.background != null) {
        if (!full[String(preview.background)]) throw new Error(`the background node ${preview.background} is not in this card's graph`);
        full[nodeId].inputs = { ...full[nodeId].inputs, [preview.backgroundInput || 'preview_bg']: [String(preview.background), 0] };
    }
    const keep = ancestors(full, nodeId);
    const wf = {};
    for (const id of keep) wf[id] = full[id];
    const ids = Object.keys(full).map(Number).filter(Number.isFinite);
    const a = String(Math.max(90000, ...ids) + 1), b = String(Number(a) + 1);
    wf[a] = { class_type: 'CreateVideo', inputs: { images: [nodeId, Number(preview.output) || 0], fps: Number(preview.fps) || 24, bit_depth: 'auto', color_space: 'sRGB', chroma_subsampling: 'auto', codec: 'none' } };
    wf[b] = { class_type: 'SaveVideo', inputs: { video: [a, 0], filename_prefix: prefix, format: 'auto', 'format.codec': 'auto', codec: 'auto' } };
    return wf;
}

/**
 * A draft of a text field from the card's own graph: the same steps, cut at the
 * node that writes the text (Gemma's layer lines, `meta.textDraft.node`), whose
 * output a PreviewAny reports. The booking form puts the answer in the field.
 */
function buildTextDraftGraph({ apiWorkflow, exposedParameters = [], paramValues = {}, draft, materialize }) {
    if (!draft || draft.node == null) throw new Error('this card has no text draft');
    const pruned = unlinkEmptyMedia({ apiWorkflow, exposedParameters, paramValues });
    const branched = applyWhenEmptySet({ apiWorkflow: pruned.workflow, exposedParameters, paramValues });
    const full = materialize(branched.workflow);
    const nodeId = String(draft.node);
    if (!full[nodeId]) throw new Error(`the draft node ${nodeId} is not in this card's graph`);
    const wf = {};
    for (const id of ancestors(full, nodeId)) wf[id] = full[id];
    const ids = Object.keys(full).map(Number).filter(Number.isFinite);
    wf[String(Math.max(90000, ...ids) + 1)] = { class_type: 'PreviewAny', inputs: { source: [nodeId, Number(draft.output) || 0] } };
    return wf;
}

module.exports = { buildGuidePreviewGraph, buildTextDraftGraph, ancestors };
