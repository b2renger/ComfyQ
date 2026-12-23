// Turn raw ComfyUI execution errors into clearer, actionable messages for the
// student-facing failure reason. Falls back to the original message when nothing
// matches, so unknown errors are never hidden — they're just passed through.

// Detection-stage nodes for faces (LivePortrait cropper, InsightFace, MediaPipe).
// Deliberately NOT matching LivePortrait*Process*/*Composite* — those run AFTER a
// face is found, so an error there is more likely a real runtime fault we should
// surface verbatim, not a "no face" hint.
const FACE_NODE_RX = /cropper|insightface|mediapipe|facedetect|face_?align/i;
// ★ Whole words only, and the loose patterns ("0 faces", faces[0]) only on a face
// node: "surface not found", "Interface not found", "Mesh has 0 faces" and
// "requested 10000 faces" all used to read as "no face detected" (review of
// 2026-12-23). A 3D mesh's faces are never a person's.
const FACE_MSG_RX = /\bno faces?\b(?: (?:was |were )?(?:found|detected))?|\bfaces? (?:was |were )?(?:not|n['’]?t) (?:found|detected)\b|\bcould ?n['’]?t (?:find|detect) (?:a |any )?faces?\b|\bface detection fail/i;
const FACE_LOOSE_RX = /(?<![\d.])0 faces?\b|\bfaces?\[0\]/i;
const MESH_RX = /\bmesh|vert(?:ex|ices)|triangle|polygon|\.glb|\.obj|\.ply/i;
// Don't mask a genuine OOM as a face problem.
const MEMORY_RX = /out of memory|cuda error|oom|cannot allocate|insufficient memory/i;

// Sage attention is an OPT-IN speed flag (Admin -> ComfyUI backend ->
// Performance). It only supports certain attention head dimensions, so a model
// outside that set dies with a message that says nothing about the flag being
// the cause — and the flag is global, so it takes down whichever workflows in a
// batch happen to use such a model while others succeed.
const SAGE_RX = /sage ?attention|headdim should be in/i;
const SAGE_MESSAGE =
    'This model is not compatible with Sage attention, the optional speed-up. ' +
    'Turn "Use Sage attention" off under Admin → ComfyUI backend → Performance, ' +
    'restart ComfyUI, and run this again.';

const NO_FACE_MESSAGE =
    'No face was detected in the image. Please upload a clear photo with a single, fully visible face — front-facing, well lit, and not too small in the frame.';

// Workflows that keep or re-encode the source soundtrack (e.g. the LTX 2.5 deblur
// upscaler) die in VAEEncodeAudio when the uploaded clip has no audio stream —
// screen recordings, GIF conversions and many exported renders are silent.
const NO_AUDIO_MSG_RX = /input audio is none|no audio (track|stream)/i;
const NO_AUDIO_NODE_RX = /encodeaudio/i;
const NONE_RX = /\bnone\b|nonetype/i;
const NO_AUDIO_MESSAGE =
    'Your video has no sound track, and this workflow keeps the original audio. Please upload a clip that has sound.';

// RelayVSR's Flash decoder (VSRDecode) on a SQUARE video, on a rig whose torch is
// older than cu130: ComfyUI then disables comfy-kitchen's CUDA backend, and the
// plain-torch fallback of window_attention caches its per-axis key tables by
// (start, size, window), shared by both axes. In a square frame cut into
// non-square tiles the second axis reads the first axis's table, and the mask no
// longer matches the queries (found 2026-11-12, comfy-kitchen 0.2.41). Keyed on
// the node AND the message: the same tensor error elsewhere is someone else's.
const VSR_NODE_RX = /^VSRDecode$/;
const VSR_SQUARE_RX = /size of tensor a \(\d+\) must match the size of tensor b \(\d+\)/i;
const VSR_SQUARE_MESSAGE =
    'This video upscaler cannot enlarge a square video on this machine yet (a known bug in ' +
    "ComfyUI's comfy-kitchen fallback). Please crop or export the clip to a non-square shape " +
    '(for example 16:9 or 9:16) and run it again.';

// Texture baking (UltraTex) writes into the mesh's own UV map; a mesh without one
// (an STL, a raw scan, most generated meshes before an unwrap) fails in
// BakeTextureFromViews. Keyed on the node AND the message (ComfyUI 0.46.4 wording).
const NO_UV_NODE_RX = /^BakeTextureFromViews$/;
const NO_UV_MSG_RX = /mesh has no uvs?\b/i;
const NO_UV_MESSAGE =
    'This 3D model has no UV map, so there is nowhere to paint the texture. Run it through ' +
    '"Prepare a 3D model for texturing" (UV unwrap & bake AO) first, then use that result here.';

// Dust (Sandflow): the sand3d program the model wrote is run by Sand3D Execute,
// which raises "Sand3D Execute: <STATUS>: <reason>\n\nstatus: …" followed by the
// worker's log (wording read from real failures, comfyui-dust 89630e9,
// 2026-12-16). A program that does not build is the model's draw, not the
// student's input: another draw ("Variation" above 0) usually builds. Keyed on
// the node AND the status; the reason (one line) is kept, so nothing is hidden.
const DUST_NODE_RX = /^DustSand3DExecute$/;
const DUST_STATUS_RX = /^Sand3D Execute: (ERR_[A-Z_]+): ([\s\S]*?)(?:\n\nstatus:|$)/;
const DUST_RETRY = 'Raise "Variation" one step (0.1, then 0.2…) and run it again to get another program; '
    + 'a simpler description or a clearer picture also helps.';

function dustFailure(msg) {
    const m = DUST_STATUS_RX.exec(msg);
    if (!m) return null;
    const status = m[1];
    const reason = m[2].replace(/^Program refused before execution:\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (['ERR_EXEC', 'ERR_POLICY', 'ERR_EXPORT'].includes(status)) {
        return `Dust wrote a program that did not build into a 3D model (${reason}). `
            + DUST_RETRY;
    }
    if (['ERR_TIMEOUT', 'ERR_LIMIT'].includes(status)) {
        return `Dust wrote a program that took too long or too much memory to build, and it was stopped (${reason}). `
            + DUST_RETRY;
    }
    if (['ERR_ENV', 'ERR_SANDBOX'].includes(status)) {
        return 'The Dust executor on this machine (its own Python with Blender\'s bpy, in python_dust beside '
            + `python_embeded) is not ready, so no program can be built. Please tell an admin. Detail: ${reason}`;
    }
    return null;
}

// message: the raw exception text from ComfyUI; nodeType: the failing node's
// class_type (both available on the execution_error event and in history status).
function humanizeFailure(message, nodeType) {
    const msg = String(message ?? '').trim();
    const node = String(nodeType ?? '');
    if (SAGE_RX.test(msg)) return SAGE_MESSAGE;
    if (VSR_NODE_RX.test(node) && VSR_SQUARE_RX.test(msg)) return VSR_SQUARE_MESSAGE;
    if (NO_UV_NODE_RX.test(node) && NO_UV_MSG_RX.test(msg)) return NO_UV_MESSAGE;
    if (DUST_NODE_RX.test(node)) {
        const dust = dustFailure(msg);
        if (dust) return dust;
    }
    if (NO_AUDIO_MSG_RX.test(msg) || (NO_AUDIO_NODE_RX.test(node) && NONE_RX.test(msg) && !MEMORY_RX.test(msg))) {
        return NO_AUDIO_MESSAGE;
    }
    if (!MESH_RX.test(msg) && !MESH_RX.test(node)) {
        const faceNode = FACE_NODE_RX.test(node) && !MEMORY_RX.test(msg);
        if (FACE_MSG_RX.test(msg) || faceNode || (FACE_NODE_RX.test(node) && FACE_LOOSE_RX.test(msg))) return NO_FACE_MESSAGE;
    }
    return msg || 'execution_error';
}

// True for the raw ComfyUI error AND for the humanized text above, so it works
// wherever in the pipeline the message is inspected.
function isSageIncompatibility(message) {
    const m = String(message ?? '');
    return SAGE_RX.test(m) || m === SAGE_MESSAGE;
}

// ---------------------------------------------------------------------------
// /prompt rejections
// ---------------------------------------------------------------------------
// ComfyUI validates the whole prompt before running any of it and answers a bad
// one with a nested JSON body. That body reaches the user verbatim today, which
// for a stale dropdown option means a screenful of node_errors instead of the
// one sentence that matters. This turns the structure into that sentence.
//
// `data` is the parsed response body from POST /prompt.
function humanizeSubmitRejection(data) {
    const nodeErrors = data && data.node_errors;
    const lines = [];
    if (nodeErrors && typeof nodeErrors === 'object') {
        for (const [nodeId, entry] of Object.entries(nodeErrors)) {
            const classType = entry?.class_type ? `${entry.class_type} ` : '';
            for (const err of entry?.errors || []) {
                const input = err?.extra_info?.input_name;
                const received = err?.extra_info?.received_value;
                const options = err?.extra_info?.input_config?.[1]?.options;
                if (err?.type === 'value_not_in_list' && input) {
                    lines.push(
                        `${classType}(node ${nodeId}): "${input}" was set to ${JSON.stringify(received)}, ` +
                        'which this ComfyUI does not offer.' +
                        (Array.isArray(options) ? ` Valid values: ${options.join(', ')}.` : '') +
                        ' The workflow\'s option list for that field is out of date.'
                    );
                } else {
                    // Unknown error type — say what ComfyUI said, still attributed
                    // to a node, rather than hiding it.
                    const detail = err?.details || err?.message || err?.type || 'invalid input';
                    lines.push(`${classType}(node ${nodeId}): ${detail}`.trim());
                }
            }
        }
    }
    if (lines.length > 0) return `ComfyUI rejected this job — ${lines.join(' · ')}`;
    // Unrecognised shape: never swallow it.
    const top = data?.error?.message;
    if (top) return `ComfyUI rejected this job — ${top}`;
    try { return `/prompt rejected: ${JSON.stringify(data)}`; }
    catch { return '/prompt rejected'; }
}

module.exports = {
    humanizeFailure, isSageIncompatibility, humanizeSubmitRejection,
    NO_FACE_MESSAGE, SAGE_MESSAGE, NO_AUDIO_MESSAGE
};
