const fs = require('fs');
const path = require('path');
const { buildModelIndex, WEIGHT_RX } = require('./vramEstimate');
const { readAccessLog } = require('./modelAccessLog');

// Which model files on this disk are actually used, and by what.
//
// This is the engine behind both the Maintenance tab's prune list and
// tools/model-provenance/exclusive.cjs, deliberately shared: if the admin panel
// and the command line disagreed about what is unused, one of them would be
// inviting someone to delete a model that is in use.
//
// ★ "Used" is wider than "named in a bundle's api.json", and every one of these
// classes has cost real time on this project:
//
//   bundle    a workflow ComfyQ runs. The obvious case.
//   template  the EDITABLE graph beside it. "Open in ComfyUI" hands the
//             template to an admin, so a weight only the template loads is
//             still in use — deleting it breaks the thing they opened.
//   dropdown  ★ a `lora` parameter exposes EVERY file directly inside its
//             folder (models/<optionsDir>, default loras) whose name starts
//             with its optionsFilter — all of them when there is no filter.
//             Those files appear in no graph at all, so a grep over the
//             workflows finds nothing and they look orphaned. A `select`
//             option or a default that is itself a weight filename counts too.
//   external  a candidate, a demo file, or a workflow saved in ComfyUI's own
//             user dir. Not something ComfyQ serves, but somebody's work.
//
// Only a file in none of those classes is reported unused, and even then the
// caller is expected to let a human look at the list.

// Basenames that identify nothing: several repos ship a file by each of these
// names, and usage here is matched by basename alone.
const GENERIC_BASENAMES = new Set([
    "model.safetensors", "model.bin", "model.pt", "model.pth", "model.ckpt",
    "diffusion_pytorch_model.safetensors", "diffusion_pytorch_model.bin",
    "pytorch_model.bin", "pytorch_model.safetensors",
    "weights.safetensors", "weights.pth", "checkpoint.safetensors",
    "adapter_model.safetensors", "open_clip_pytorch_model.safetensors",
]);

// ★ The same stems with a precision tag in the middle. An exact-name set missed
// `model.fp16.safetensors`, which reached the CONFIDENT tier on this rig — and a
// name like that is the precise thing the generic-name doubt exists for, since
// matching it by filename proves nothing about which copy anything meant. The
// audit's own note on that file says as much: its apparent uses were an
// easy-use download URL and a catalog entry for a DIFFERENT generic name.
const GENERIC_STEMS = new Set([
    'model', 'diffusion_pytorch_model', 'pytorch_model', 'weights',
    'checkpoint', 'adapter_model', 'open_clip_pytorch_model',
]);
const PRECISION_TAG = /\.(fp16|fp32|bf16|fp8|int8|f16|f32|q[0-9]\w*)$/i;

/** A basename too generic for a by-filename match to mean anything. */
function isGenericBasename(name) {
    const lower = String(name || '').toLowerCase();
    if (GENERIC_BASENAMES.has(lower)) return true;
    // strip the extension, then one precision tag: model.fp16.safetensors
    // and the part number of a model cut in pieces: model-00001-of-00004.safetensors
    const stem = lower.replace(/\.[^.]+$/, '').replace(PRECISION_TAG, '').replace(/-\d+-of-\d+$/, '');
    return GENERIC_STEMS.has(stem);
}

const SUFFIXES = ['.api.json', '_template.json'];

// ComfyUI reports subfolder-qualified names on Windows (marigold_v2\x.safetensors).
const rawBasename = (v) => String(v || '').split('\\').join('/').split('/').pop();
// ★ Folded to lower case, because this runs on Windows where filenames are
// case-insensitive. Keyed case-sensitively, a template naming
// "ltx-av-…-24K.safetensors" against a file called "…-24k.safetensors" reads as
// BOTH "a loader wants a model that is missing" AND "this file is unused" — it
// offers a model that is in use for deletion. Display always uses the spelling
// found on disk (`hit.name`).
const basename = (v) => rawBasename(v).toLowerCase();

const readJson = (f) => {
    try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
};
// The last part of a path, for a value that names a folder ("Qwen/Qwen3-VL-4B").
const folderKey = (v) => `dir:${basename(v)}`;

// ★ A filename-shaped string is not proof a file is LOADED. The LTX 2.5
// templates mention `ltx-2.3-22b-dev.safetensors` eighteen times — every one of
// them text typed into a `GemmaAPITextEncode` widget, which names a CLOUD API
// model, not a file any loader opens. That one string protects 42.98 GB, and
// the model audit independently judged it unused for the same reason.
//
// ★ This is a NAMED LIST, not a heuristic, and that is deliberate. The obvious
// guess — "a node that loads a model has Loader in its name" — is wrong in both
// directions here: `DWPreprocessor`, `RIFE VFI` and `ASASRApplyConditioning` all
// genuinely take a model through a dropdown and none of them says Loader, so a
// heuristic flagged five files that are really in use. Being wrong in that
// direction on a PRUNE tool means offering to delete something that is needed.
// Add a class here only once you have looked at what its widget actually does;
// `/object_info` is the general answer (it declares whether an input is a combo
// of filenames or a plain STRING) but it needs ComfyUI running.
const NAMES_NOT_LOADS = new Set([
    'GemmaAPITextEncode',   // LTX cloud API: the "model" is a service name
    // A note that mentions a filename (usually beside its download link) is
    // documentation, not a load.
    'Note',
    'MarkdownNote',
    'Note Plus (mtb)',
]);
// A subgraph instance's type is a UUID; its widgets are promoted from the nodes
// inside, so it tells us nothing on its own and must not sway the verdict.
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isLoader = (nodeType) => {
    const t = String(nodeType || '');
    if (UUID_RX.test(t)) return null;          // unknown, not a vote either way
    return !NAMES_NOT_LOADS.has(t);
};

// name -> [{ nodeType, loader }] for every weight filename a graph names.
//
// ★★ A UI-format graph hides the answer in FOUR places, and reading only the
// obvious one offered a model for deletion that a template really loads.
// `video_minimax_h3_i2v_4step`'s template has a genuine `LoraLoaderModelOnly`
// whose `inputs` is a socket ARRAY (so Object.values finds no filename at all),
// whose positional `widgets_values` says the **4step** file, and whose
// `widgets_values_named.lora_name` says the **8step** one — they disagree, and
// the named object is what a current ComfyUI frontend honours. Reading the
// array alone protected the wrong file and put 1.82 GB on the delete list.
// Measured over this library: 42 of 194 scanned files carry
// `widgets_values_named` and 85 carry `properties.models`.
//
// So all of these are read, and the union is taken — for a delete tool, over-
// protecting is the only safe direction when two fields of one node disagree:
//   inputs                     API format (an object), and UI links
//   widgets_values             UI positional values
//   widgets_values_named       UI named values, authoritative when present
//   properties.models[].name   what the frontend recorded the node as needing
//   extra.prompt               a whole API graph embedded in a UI template
//
// `folders`: the model folders on this disk. A widget may name one instead of a file (a
// loader of whole HuggingFace repos): kept under `dir:<folder>`, for the files inside.
function refsInGraph(graph, into = new Map(), embedded = false, folders = null) {
    const note = (v, nodeType) => {
        // rgthree's Power Lora Loader keeps each row as an object: { on, lora, strength }.
        if (v && typeof v === 'object') { for (const x of Object.values(v)) note(x, nodeType); return; }
        if (typeof v !== 'string') return;
        const isFile = WEIGHT_RX.test(v);
        if (!isFile && !(v.length < 200 && folders?.has(folderKey(v)))) return;
        const name = isFile ? basename(v) : folderKey(v);
        if (!into.has(name)) into.set(name, []);
        // `raw` keeps the spelling the graph used, so a file that is missing can
        // be reported the way the workflow asks for it rather than folded.
        // `embedded`: named only inside extra.prompt — a snapshot of the graph saved
        // in the template's metadata, which ComfyUI does not load.
        into.get(name).push({ nodeType, loader: isLoader(nodeType), raw: rawBasename(v), embedded });
    };

    const nodes = Array.isArray(graph.nodes) ? graph.nodes : Object.values(graph);
    for (const n of nodes) {
        if (!n || typeof n !== 'object') continue;
        const nodeType = n.type || n.class_type || '';

        // (A UI graph lists its sockets there: names, not values.)
        if (!Array.isArray(n.inputs)) for (const v of Object.values(n.inputs || {})) note(v, nodeType);
        if (Array.isArray(n.widgets_values)) {
            for (const v of n.widgets_values) note(v, nodeType);
        } else if (n.widgets_values && typeof n.widgets_values === 'object') {
            for (const v of Object.values(n.widgets_values)) note(v, nodeType);
        }
        if (n.widgets_values_named && typeof n.widgets_values_named === 'object') {
            for (const v of Object.values(n.widgets_values_named)) note(v, nodeType);
        }
        for (const m of (n.properties?.models || [])) note(m?.name, nodeType);

        if (Array.isArray(n.nodes)) refsInGraph({ nodes: n.nodes }, into, embedded, folders);
    }
    for (const d of graph.definitions?.subgraphs || []) refsInGraph(d, into, embedded, folders);
    // An exported UI template can carry the whole API graph under extra.prompt.
    // It is a real graph in a file already being read, so it counts.
    if (graph.extra?.prompt && typeof graph.extra.prompt === 'object') {
        refsInGraph(graph.extra.prompt, into, true, folders);
    }
    return into;
}

// Folders that hold JSON but no workflow. ★ __manager is the one that matters:
// ComfyUI-Manager's cache carries a model-list.json naming 527 weight files, so
// walking it would mark nearly everything on the disk as used and turn the
// prune tool into a silent no-op.
const SKIP_JSON_DIRS = new Set([
    '.git', 'node_modules', '__pycache__', '.cache', '__manager',
    'snapshots', 'startup-scripts', '.venv', 'venv',
]);

// <repo>/.comfyq-lanes/<workflow>/user/<profile>/workflows — each parallel lane
// runs its own ComfyUI with its own --user-directory, so "Open in ComfyUI" on a
// lane saves graphs there rather than in the install's own user folder.
function laneWorkflowDirs(repoRoot) {
    const base = path.join(repoRoot, '.comfyq-lanes');
    const out = [];
    let lanes = [];
    try { lanes = fs.readdirSync(base, { withFileTypes: true }); } catch { return out; }
    for (const lane of lanes) {
        if (!lane.isDirectory()) continue;
        const userDir = path.join(base, lane.name, 'user');
        let profiles = [];
        try { profiles = fs.readdirSync(userDir, { withFileTypes: true }); } catch { continue; }
        for (const prof of profiles) {
            if (!prof.isDirectory() || prof.name === '__manager') continue;
            const wf = path.join(userDir, prof.name, 'workflows');
            if (fs.existsSync(wf)) out.push(wf);
        }
    }
    return out;
}

// A folder, or a link to one. A workflow folder kept elsewhere and linked here was skipped,
// and nothing said so.
function isFolder(e, p) {
    if (!e.isSymbolicLink()) return e.isDirectory();
    try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function walkJson(dir, out = [], seen = new Set()) {
    let entries = [];
    try {
        const real = fs.realpathSync(dir);
        if (seen.has(real)) return out;     // a link that leads back up
        seen.add(real);
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch { return out; }
    for (const e of entries) {
        const p = path.join(dir, e.name);
        if (isFolder(e, p)) {
            if (SKIP_JSON_DIRS.has(e.name.toLowerCase())) continue;
            walkJson(p, out, seen);
        } else if (e.name.endsWith('.json')) out.push(p);
    }
    return out;
}

// ★★ A node pack can open a weight by a path it BUILDS IN CODE, with no widget
// and no graph string anywhere — so the scan above cannot see it at all.
// comfyui-liveportraitkj does exactly that: nodes.py joins
// folder_paths.models_dir with "liveportrait" and then with each filename, and
// its DownloadAndLoadLivePortraitModels node (whose only input is "precision")
// loads all five unconditionally. The result was that
// stitching_retargeting_module.safetensors scored HIGH CONFIDENCE DELETABLE
// while the rig-verified video_liveportrait_image2video bundle loads it on
// every job — and six of its siblings were saved only by a hand-written entry
// in the model audit's decisions.json, which had a hole exactly there.
//
// This is the model audit's own method (rescan.py: "scanning custom-node
// source"), and it is cheap: 2110 .py files, 21 MB, ~112 ms.
//
// ★ Two kinds of hit, and the second needs a guard. A FILENAME in pack code is
// a precise claim. A FOLDER — `os.path.join(folder_paths.models_dir, "x")` —
// is a claim only when "x" is the pack's own folder: treating ComfyUI's shared
// folders (diffusion_models, loras, vae…) as claims protected 285 GB and left
// the prune tool with nothing to offer.
const SHARED_MODEL_DIRS = new Set([
    'checkpoints', 'diffusion_models', 'unet', 'loras', 'vae', 'vae_approx',
    'text_encoders', 'clip', 'clip_vision', 'controlnet', 'upscale_models',
    'embeddings', 'style_models', 'gligen', 'hypernetworks', 'photomaker',
    'configs', 'diffusers', 'audio_encoders', 'model_patches', 'classifiers',
    'sams', 'ultralytics',
]);
const CODE_WEIGHT_RX = /["']([A-Za-z0-9_.-]+\.(?:safetensors|sft|ckpt|pt|pth|gguf|onnx|bin))["']/g;
const CODE_FOLDER_RX = /models_dir\s*,\s*["']([A-Za-z0-9_-]+)["']/g;
// ★★ A third matcher, because the two above both missed 7.54 GB that a pack
// really loads. ComfyUI-Trellis2 offers its model set as a DROPDOWN of
// HuggingFace repo ids — ["microsoft/TRELLIS.2-4B", "visualbruno/TRELLIS.2-4B-FP8",
// "TencentARC/Pixal3D-T"] — and then does
//     model_path = os.path.join(folder_paths.models_dir, modelname)
// with the chosen value in a VARIABLE. So CODE_FOLDER_RX, which needs a literal
// second argument, sees nothing; and the FP8 weight names are not literals
// either — they live as extensionless, slash-qualified stems inside the staged
// repo's own pipeline_fp8.json, so CODE_WEIGHT_RX misses them too.
//
// The result was the worst shape a prune tool can take: the same pack's bf16
// set protected (because one other line spells "microsoft" out as a literal)
// while its fp8 set was offered — and the only reason holding those 9 rows back
// was `variant-sibling`, whose text told the admin to check which build a
// workflow wants. Checking leads to "keep the bf16, delete the fp8 lookalike".
// The brake was the argument for pulling the trigger.
//
// So: an `owner/name` literal anywhere in a pack's code claims that folder —
// but ONLY when models/<owner>/<name> actually exists, which keeps it a
// disk-verified fact rather than a guess about every slash-bearing string.
const CODE_REPO_RX = /["']([A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*)["']/g;
const SKIP_CODE_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.cache', 'test', 'tests', 'docs']);

let _codeCache = { root: null, at: 0, value: null };
const CODE_TTL_MS = 10 * 60 * 1000;

function packCodeClaims(comfyRoot) {
    const root = comfyRoot ? path.resolve(comfyRoot) : null;
    if (_codeCache.value && _codeCache.root === root && (Date.now() - _codeCache.at) < CODE_TTL_MS) {
        return _codeCache.value;
    }
    const names = new Map();        // folded filename -> pack
    const folders = new Map();      // folded folder name -> pack
    const repoFolders = new Map();  // folded "owner/name" -> pack
    const modelsDir = root ? path.join(root, 'models') : null;
    const base = root ? path.join(root, 'custom_nodes') : null;
    if (base && fs.existsSync(base)) {
        const files = [];
        const walk = (dir) => {
            let entries = [];
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const e of entries) {
                const p = path.join(dir, e.name);
                if (e.isDirectory()) { if (!SKIP_CODE_DIRS.has(e.name.toLowerCase())) walk(p); }
                else if (e.name.endsWith('.py')) files.push(p);
            }
        };
        walk(base);
        for (const f of files) {
            let src;
            try { src = fs.readFileSync(f, 'utf8'); } catch { continue; }
            const pack = path.relative(base, f).split(path.sep)[0];
            for (const m of src.matchAll(CODE_WEIGHT_RX)) {
                const n = m[1].toLowerCase();
                if (!names.has(n)) names.set(n, pack);
            }
            for (const m of src.matchAll(CODE_FOLDER_RX)) {
                const n = m[1].toLowerCase();
                if (SHARED_MODEL_DIRS.has(n) || folders.has(n)) continue;
                folders.set(n, pack);
            }
            // An `owner/name` literal, kept only if that folder is really there.
            for (const m of src.matchAll(CODE_REPO_RX)) {
                const repo = m[1];
                const key = repo.toLowerCase();
                if (repoFolders.has(key)) continue;
                const [owner, nameSeg] = repo.split('/');
                if (!owner || !nameSeg) continue;
                if (!modelsDir) continue;
                if (!fs.existsSync(path.join(modelsDir, owner, nameSeg))) continue;
                repoFolders.set(key, pack);
            }
        }
    }
    _codeCache = { root, at: Date.now(), value: { names, folders, repoFolders } };
    return _codeCache.value;
}

// ---- Workflows removed from this machine ----------------------------------
//
// ★ Why this exists: the access log ("ComfyUI was seen opening this file") can
// only PROTECT, which is right for a prune — absence is not disuse. In a
// REMOVAL it inverts: the only thing that ever opened a weight is often the
// workflow just deleted, so without this every model a removed workflow ever ran
// stays protected for ever and the prune tool never offers it. That is the
// circularity found by hand twice (2026-10-12, 2026-10-15).
//
// So deleting a workflow records which model names it carried. A file whose ONLY
// protection is an observed load is released when a removed workflow named it and
// nothing has opened it since that removal. A load recorded AFTER the removal is
// somebody else's and keeps protecting.
//
// Kept beside the access log in the ComfyUI root, so the two travel together: a
// clone keeps the log, and must keep what explains it.
const REMOVED_LOG = 'comfyq_removed_workflows.jsonl';

/**
 * The weight files a bundle's booking FORM can hand to a loader without its
 * graph naming them.
 *
 *   dropdowns  one per `lora` param (or any param carrying an optionsFilter):
 *              { prefix, dir }. See dropdownOffers for what it matches.
 *   names      folded basenames of every `select` option, param default and
 *              admin override default that is itself a weight filename — a
 *              student can pick those, and nothing else names them.
 *
 * ★ A `lora` param needs no filter: the booking form then lists the whole
 * folder (modelOptions.listModelFiles with an empty prefix). Only counting
 * filtered params left every LoRA such a dropdown offers unprotected.
 *
 * @param {object} meta        a <id>.meta.json (its exposedParameters)
 * @param {object} configMeta  a <id>.config.meta.json (its parameterOverrides)
 */
function formWeightClaims(meta, configMeta) {
    const dropdowns = [];
    const names = new Set();
    const note = (v) => { if (typeof v === 'string' && WEIGHT_RX.test(v)) names.add(basename(v)); };
    for (const p of (meta?.exposedParameters || [])) {
        if (!p || typeof p !== 'object') continue;
        if (p.type === 'lora' || p.optionsFilter) {
            const sub = String(p.optionsDir || 'loras').split('\\').join('/')
                .replace(/^\/+|\/+$/g, '').toLowerCase();
            dropdowns.push({ prefix: String(p.optionsFilter || '').toLowerCase(), dir: `models/${sub}/` });
        }
        if (Array.isArray(p.options)) p.options.forEach(note);
        note(p.default);
    }
    for (const o of Object.values(configMeta?.parameterOverrides || {})) note(o?.default);
    return { dropdowns, names };
}

/**
 * Does this dropdown offer the file? Exactly what modelOptions.listModelFiles
 * lists for it: a file DIRECTLY inside its folder whose name starts with the
 * prefix.
 *
 * ★ The folder is the half of the test that cannot be dropped. With an
 * unfiltered dropdown the prefix is empty, and a prefix alone would then match
 * every weight on the disk — protecting all of them and turning the prune tool
 * into a silent no-op. It also stops a `krea2_` filter claiming the Krea UNETs
 * in diffusion_models, which that dropdown has never offered.
 *
 * @param {{prefix: string, dir: string}} drop  from formWeightClaims
 * @param {string}   name  the file's basename
 * @param {string[]} rels  every on-disk path of that basename, install-relative
 */
function dropdownOffers(drop, name, rels) {
    if (!String(name || '').toLowerCase().startsWith(drop.prefix)) return false;
    return rels.some(r => {
        const l = String(r || '').split('\\').join('/').toLowerCase();
        return l.startsWith(drop.dir) && !l.slice(drop.dir.length).includes('/');
    });
}

/**
 * Folded basenames of the models a bundle LOADS — what to record when it is
 * removed.
 *
 * ★ Loads only. A template's notes and download hints mention whole model
 * families the graph never opens; recording those would let a removal release
 * a file the bundle never touched. Every graph node that is not a note counts
 * (the api.json executes; the template is what "Open in ComfyUI" runs), plus the
 * meta's declared models.
 *
 * ★ And a `lora` dropdown's files. A dropdown offers every file in its folder
 * matching its prefix, so those LoRAs appear in no graph — without this, a LoRA
 * a student picked would stay protected by its observed load after the bundle
 * is gone. Likewise a `select` option or default that names a weight.
 *
 * @param {string} bundleDir
 * @param {object} [opts]
 * @param {Map} [opts.onDisk]  vramEstimate.buildModelIndex(): name -> { rel }
 */
function bundleModelNames(bundleDir, { onDisk = null } = {}) {
    const names = new Set();
    let entries = [];
    try { entries = fs.readdirSync(bundleDir); } catch { return []; }
    for (const n of entries) {
        if (!n.endsWith('.json') || n.endsWith('.runtime.json')) continue;
        const j = readJson(path.join(bundleDir, n));
        if (!j) continue;
        if (n.endsWith('.meta.json')) {
            for (const m of (j.requirements?.models || [])) {
                const f = typeof m === 'string' ? m : m?.file || m?.name;
                if (typeof f === 'string' && WEIGHT_RX.test(f)) names.add(basename(f));
            }
            // Each file is read on its own: a meta.json carries the params, a
            // config.meta.json the admin's overrides, so one call covers both.
            const claims = formWeightClaims(j, j);
            for (const nm of claims.names) names.add(nm);
            if (onDisk) {
                for (const d of claims.dropdowns) {
                    for (const [name, hit] of onDisk) {
                        if (dropdownOffers(d, name, [hit.rel, ...(hit.others || [])])) names.add(String(name).toLowerCase());
                    }
                }
            }
            continue;
        }
        for (const [k, refs] of refsInGraph(j)) {
            if (refs.some(r => r.loader !== false)) names.add(k);
        }
    }
    return [...names].sort();
}

/** Append one removal. `at` is epoch SECONDS, the access log's own unit. */
function recordRemovedWorkflow(comfyRoot, { id, at, models }) {
    if (!comfyRoot) return false;
    try {
        fs.appendFileSync(path.join(comfyRoot, REMOVED_LOG),
            JSON.stringify({ id, at, models }) + String.fromCharCode(10));
        return true;
    } catch { return false; }
}

/** folded name -> [{ id, at }] for every removal on record. */
function readRemovedWorkflows(comfyRoot) {
    const out = new Map();
    if (!comfyRoot) return out;
    let text = '';
    try { text = fs.readFileSync(path.join(comfyRoot, REMOVED_LOG), 'utf8'); } catch { return out; }
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }   // a torn tail costs one line
        if (!row || !row.id || !Array.isArray(row.models)) continue;
        for (const n of row.models) {
            const k = String(n).toLowerCase();
            if (!out.has(k)) out.set(k, []);
            out.get(k).push({ id: row.id, at: row.at || 0 });
        }
    }
    return out;
}

/**
 * Classify every weight file under the install.
 *
 * @param {object}   opts
 * @param {string}   opts.comfyRoot        the ComfyUI install
 * @param {string}   opts.workflowsDir     ComfyQ's workflows/ dir
 * @param {string[]} [opts.extraDirs]      more dirs holding workflow JSON
 * @param {string[]} [opts.ignoreBundles]  bundles to treat as already gone
 * @returns {{
 *   models: Array<{name, rel, gb, kind, usedBy, templateOnly, dropdowns, external, nodeTypes, textOnly, unused}>,
 *   missing: Array<{name, nodeTypes, usedBy, templateOnly, external}>,  a loader
 *                           asks for it and it is not on disk
 *   scanned: { bundles: number, files: number, dirs: string[] },
 *   totals: { all: number, allGb: number, unused: number, unusedGb: number }
 * }}
 */
function buildModelUsage({
    comfyRoot, workflowsDir, extraDirs = [], ignoreBundles = [],
    // ★ Folders an admin switched OFF. Read anyway, but a reference found there
    // does not protect anything: the file is reported with `excludedBy` so the
    // reason is visible, and the scorer keeps it out of the confident tier.
    excludedDirs = [], includeCandidates = true, includeLanes = true,
}) {
    const onDisk = buildModelIndex(comfyRoot);
    // Keyed the same way basename() folds, with the real spelling kept so the
    // UI shows the file as it actually appears on disk.
    const index = new Map();
    for (const [name, hit] of onDisk) {
        const key = name.toLowerCase();
        if (!index.has(key)) index.set(key, { ...hit, name });
    }
    // The folders inside models/, for the workflows that name a folder and not a file.
    const foldersOf = (rel) => String(rel || '').split('/').slice(1, -1)
        .filter(s => !SHARED_MODEL_DIRS.has(s.toLowerCase())).map(folderKey);
    const folders = new Set();
    for (const hit of index.values()) for (const r of [hit.rel, ...(hit.others || [])]) foldersOf(r).forEach(k => folders.add(k));
    // Workflow files that could not be read. What they use is not known, and until
    // 2026-12-30 nothing said that they had been passed over.
    const unreadable = [];
    const readGraph = (p) => { const g = readJson(p); if (!g) unreadable.push(p); return g; };
    const ignore = new Set(ignoreBundles);

    // Every bundle-shaped folder, including the ones being ignored: their files
    // are handled by the per-bundle pass below (or deliberately not handled at
    // all), so the recursive sweep of workflows/ must skip them.
    const allBundleDirs = (() => {
        try {
            return fs.readdirSync(workflowsDir, { withFileTypes: true })
                .filter(e => e.isDirectory() && !e.name.startsWith('_'))
                .map(e => e.name);
        } catch { return []; }
    })();
    const bundleIds = allBundleDirs.filter(id => !ignore.has(id));

    // name -> what uses it
    const usedBy = new Map();        // bundle id -> executed by its api.json
    const templateOnly = new Map();  // bundle id -> only in its editable template
    const external = new Map();      // a path outside the bundles
    const add = (map, name, who) => {
        if (!map.has(name)) map.set(name, new Set());
        map.get(name).add(who);
    };

    // name -> the node classes that mention it, so a reference can be judged
    const sites = new Map();
    // folded name -> how a graph first spelled it, for reporting a missing file
    const spelling = new Map();
    // Names a REAL loader node asks for — not one only inside a template's
    // extra.prompt snapshot, which ComfyUI never loads.
    const realLoads = new Set();
    const noteSites = (name, refs) => {
        if (!sites.has(name)) sites.set(name, new Map());
        const m = sites.get(name);
        for (const r of refs) {
            m.set(r.nodeType, (m.get(r.nodeType) || 0) + 1);
            if (r.raw && !spelling.has(name)) spelling.set(name, r.raw);
            if (!r.embedded && r.loader === true) realLoads.add(name);
        }
    };

    let fileCount = 0;
    for (const id of bundleIds) {
        // ★ List the folder rather than opening two hardcoded filenames. The
        // registry accepts ANY `*template.json` as a bundle's template (it has
        // a documented fallback for non-canonical names), so a bundle whose
        // template is named differently would have been invisible here — and a
        // weight only it loads would have been offered for deletion.
        let entries = [];
        try {
            entries = fs.readdirSync(path.join(workflowsDir, id))
                .filter(n => n.endsWith('.json') && !n.endsWith('.meta.json') && !n.endsWith('.runtime.json'));
        } catch { continue; }
        for (const name of entries) {
            const p = path.join(workflowsDir, id, name);
            const g = readGraph(p);
            if (!g) continue;
            fileCount++;
            // What EXECUTES is the api.json; everything else in the folder is a
            // graph a human can open, which is a weaker but real claim.
            const executes = name === `${id}.api.json`;
            for (const [refName, refs] of refsInGraph(g, undefined, false, folders)) {
                noteSites(refName, refs);
                add(executes ? usedBy : templateOnly, refName, id);
            }
        }
    }
    // A name in both lists is simply used; keep templateOnly for the rest.
    for (const [name, set] of templateOnly) {
        if (usedBy.has(name)) {
            for (const id of set) if (usedBy.get(name).has(id)) set.delete(id);
            if (!set.size) templateOnly.delete(name);
        }
    }

    // Folders of workflow JSON that are not bundles. The first few are always
    // scanned; `extraDirs` is what an admin adds.
    //
    // ★ Relative entries resolve against the COMFYUI ROOT, matching what
    // `comfy_ui.python_executable` and `comfy_ui.output_dir` already do, so a
    // config survives the NVMe mounting under another drive letter. The
    // resolution happens HERE rather than in configManager.resolvePaths()
    // because neither caller goes through it — the admin route reads the raw
    // config and tools/model-provenance/exclusive.cjs parses config.json by
    // hand — so resolving there would reach neither and the panel and the CLI
    // would compute different folders. That is a model-deletion bug, not an
    // inconsistency.
    const resolveDir = (d) => (path.isAbsolute(d) ? d : (comfyRoot ? path.resolve(comfyRoot, d) : d));

    const repoRoot = path.dirname(workflowsDir);
    const candidatesDir = path.join(workflowsDir, '_candidate_workflows');
    // ★ Every parallel lane gets its own ComfyUI --user-directory, so an admin
    // using "Open in ComfyUI" on a lane saves graphs in here. Globbed per
    // profile, and only the workflows folder: the lane's user/__manager/cache
    // holds a model-list.json naming 527 weights (walkJson prunes __manager too).
    const laneDirs = laneWorkflowDirs(repoRoot);
    const always = [
        ...(includeCandidates ? [candidatesDir] : []),
        ...(includeLanes ? laneDirs : []),
    ];
    const off = [
        ...(includeCandidates ? [] : [candidatesDir]),
        ...(includeLanes ? [] : laneDirs),
        ...excludedDirs.map(resolveDir),
    ];

    const dirs = [];
    for (const dir of [...always, ...extraDirs.map(resolveDir)]) {
        if (!dir || !fs.existsSync(dir)) continue;
        dirs.push(dir);
        for (const p of walkJson(dir)) {
            const g = readGraph(p);
            if (!g) continue;
            fileCount++;
            for (const [name, refs] of refsInGraph(g, undefined, false, folders)) {
                noteSites(name, refs);
                add(external, name, p);
            }
        }
    }

    // Switched-off folders: what they name, without it protecting anything.
    const excluded = new Map();   // name -> Set(file)
    const offDirs = [];
    for (const dir of off) {
        if (!dir || !fs.existsSync(dir)) continue;
        offDirs.push(dir);
        for (const p of walkJson(dir)) {
            const g = readJson(p);
            if (!g) continue;
            for (const [name, refs] of refsInGraph(g, undefined, false, folders)) {
                if (refs.some(r => r.loader !== false)) add(excluded, name, p);
            }
        }
    }

    // ★ A lora dropdown exposes every file matching its prefix, so these are
    // reachable with no graph mentioning them at all.
    // What the installed node packs can load from their own code.
    const code = packCodeClaims(comfyRoot);
    // ★ And what ComfyUI has actually OPENED — the one signal that is an
    // observation rather than an inference. It can only protect: an
    // unrecorded file is judged exactly as before.
    const access = readAccessLog(comfyRoot);
    // Removals on record, plus the bundles this call is asked to treat as gone —
    // the "what would deleting these free?" question exclusive.cjs asks. An
    // ignored bundle counts as removed now, so any observation is its own.
    const removed = readRemovedWorkflows(comfyRoot);
    const nowSec = Date.now() / 1000;
    for (const id of ignore) {
        for (const n of bundleModelNames(path.join(workflowsDir, id), { onDisk })) {
            if (!removed.has(n)) removed.set(n, []);
            removed.get(n).push({ id, at: nowSec, pending: true });
        }
    }
    const filters = [];
    // folded name -> bundles whose form lists it as a select option or default
    const formNames = new Map();
    // HuggingFace repos a pipeline stages through: a folder of weights on disk
    // that no graph names file by file. See where this is filled, below.
    const repoClaims = [];
    for (const id of bundleIds) {
        const meta = readJson(path.join(workflowsDir, id, `${id}.meta.json`));
        // The admin's overrides can change a param's default, which is what
        // the booking form pre-selects.
        const configMeta = readJson(path.join(workflowsDir, id, `${id}.config.meta.json`));
        const claims = formWeightClaims(meta, configMeta);
        for (const d of claims.dropdowns) filters.push({ bundle: id, ...d });
        for (const n of claims.names) add(formNames, n, id);
        // A declared model is in use even if the graph resolves it internally.
        for (const m of (meta?.requirements?.models || [])) {
            const b = basename(m.file);
            if (WEIGHT_RX.test(b)) { add(usedBy, b, id); continue; }
            // ★ Not a filename but a HuggingFace REPO the pipeline stages
            // through — `microsoft/TRELLIS.2-4B`, `Pixal3D/briaai_RMBG-2.0`.
            // Those repos land on disk as a folder of weights that NO graph
            // names, so every file inside read as unused and, worse, as HIGH
            // confidence: 12 files / 16.65 GB offered for deletion while the
            // bundles that need them were installed. Claim the folder.
            const asPath = String(m.file || '').split('\\').join('/').replace(/^\/+|\/+$/g, '');
            if (asPath.includes('/')) repoClaims.push({ prefix: asPath.toLowerCase(), bundle: id });
        }
    }

    const models = [];
    for (const [key, hit] of index) {
        // `key` is the folded name every map is keyed by; `hit.name` is how the
        // file is actually spelled on disk, which is what a person should see.
        const name = key;
        const rels = [hit.rel, ...(hit.others || [])];
        // By its own name, or by the folder it is in.
        const keys = [name, ...rels.flatMap(foldersOf)];
        const from = (map) => [...new Set(keys.flatMap(k => [...(map.get(k) || [])]))];
        const used = from(usedBy);
        const tpl = from(templateOnly).sort();
        const ext = from(external).sort();
        const drops = [
            ...filters.filter(f => dropdownOffers(f, name, rels)).map(f => f.bundle),
            ...(formNames.get(name) || []),
        ];
        const relLower = String(hit.rel || '').split('\\').join('/').toLowerCase();

        // Opened by a node pack's own code — by filename, or because it sits in
        // the pack's own model folder. A real load with no graph string to find.
        const packedBy = [];
        // ★ A weight that lives INSIDE custom_nodes belongs to that pack by
        // definition: kjnodes' intrinsic_loras, WanVideoWrapper's
        // text_embed_cache. Deleting one breaks the pack and a reinstall brings
        // it straight back, and the prune route pins deletions to models/ and
        // would refuse it anyway — so offering it was a promise the tool could
        // not keep.
        if (relLower.startsWith('custom_nodes/')) {
            packedBy.push(relLower.split('/')[1] || 'a node pack');
        }
        const codeHit = code.names.get(name);
        if (codeHit) packedBy.push(codeHit);
        for (const seg of relLower.split('/')) {
            const owner = code.folders.get(seg);
            if (owner && !packedBy.includes(owner)) packedBy.push(owner);
        }
        // …and when it sits under an owner/name folder a pack offers.
        for (const [repo, owner] of code.repoFolders) {
            if (relLower.includes(`/${repo}/`) || relLower.startsWith(`models/${repo}/`)) {
                if (!packedBy.includes(owner)) packedBy.push(owner);
            }
        }

        // Inside a staged repo's folder? Then the bundle that stages it needs
        // this file, whatever its name.
        for (const claim of repoClaims) {
            if (relLower.includes(`/${claim.prefix}/`) || relLower.startsWith(`${claim.prefix}/`)) {
                used.push(claim.bundle);
            }
        }
        const nodeTypes = [...(sites.get(name) || new Map())]
            .sort((a, b) => b[1] - a[1])
            .map(([type, n]) => ({ type, count: n, loader: isLoader(type) }));
        // ★ Every KNOWN mention is a node that names a model rather than loading
        // one, so nothing actually opens this file. Kept anyway — the safe
        // direction for a prune tool — but surfaced for a human, because this is
        // where the big reclaimable files hide (42.98 GB on this rig). Subgraph
        // UUIDs abstain rather than vote.
        const known = nodeTypes.filter(t => t.loader !== null);
        const textOnly = known.length > 0 && known.every(t => t.loader === false);
        const observed = access.byName.get(name) || null;
        const otherwiseUnused = !used.length && !tpl.length && !ext.length && !drops.length
            && !packedBy.length;
        // Released: the only thing holding it is an observed load, a removed
        // workflow named it, and nothing has opened it since that removal.
        let releasedBy = [];
        if (observed && otherwiseUnused) {
            const last = observed.lastAt || observed.at || 0;
            releasedBy = (removed.get(name) || []).filter(g => last <= g.at);
        }
        used.sort();
        models.push({
            name: hit.name,
            rel: hit.rel,
            gb: +(hit.size / 1024 ** 3).toFixed(2),
            kind: hit.kind,
            mtimeMs: hit.mtimeMs || 0,
            // ★ A filename too generic to identify a file. Reported for rows
            // that are PROTECTED as well as unused, because the hazard runs
            // both ways: models/facebook/dinov3-.../model.safetensors reads as
            // used by three LTX templates, when all they really name is a
            // gemma path ending in the same "model.safetensors". Over-
            // protection costs disk, not data, but it should be visible.
            genericName: isGenericBasename(name),
            // Other paths on disk with this same basename. Usage is matched by
            // basename, so when there are several we cannot say which copy any
            // reference meant.
            otherCopies: hit.others || [],
            usedBy: used,
            templateOnly: tpl,
            dropdowns: [...new Set(drops)].sort(),
            packCode: packedBy.sort(),
            // Seen being loaded by ComfyUI itself, with when and through which hook.
            observedAt: observed ? observed.at : null,
            observedHow: observed ? observed.how : null,
            external: ext,
            // Named by a workflow in a folder the admin switched off.
            excludedBy: from(excluded).sort(),
            nodeTypes,
            textOnly,
            observedLastAt: observed ? (observed.lastAt || observed.at) : null,
            // The removed workflow(s) an observed load is attributed to. Non-empty
            // only when that observation is ALL that protected the file.
            releasedBy: [...new Map(releasedBy.map(g => [g.id, { id: g.id, at: g.at, pending: !!g.pending }])).values()],
            unused: otherwiseUnused && (!observed || releasedBy.length > 0),
        });
    }
    models.sort((a, b) => b.gb - a.gb);

    // ★ Referenced but NOT on disk — the other half of the question, and the
    // one that caught a mistake of mine. `full_encoder_small_decoder` was
    // deleted as exclusive to the Flux.2 Dev bundles; it is in fact loaded by a
    // VAELoader inside a SUBGRAPH of three live Klein templates. The scanner in
    // use at the time did not descend into `definitions.subgraphs`, and nothing
    // afterwards noticed, because the readiness chip walks the api.json only.
    // Anything a loader asks for and cannot find now shows up here.
    const missing = [];
    for (const [name, byType] of sites) {
        if (index.has(name) || folders.has(name)) continue;
        const nodeTypes = [...byType].sort((a, b) => b[1] - a[1])
            .map(([type, n]) => ({ type, count: n, loader: isLoader(type) }));
        // A note naming a file it has no copy of is not a problem.
        if (!nodeTypes.some(t => t.loader === true)) continue;
        // ★ Nor is a name found only in a template's extra.prompt: a snapshot of an
        // OLDER graph saved in its metadata, which ComfyUI ignores on open. Three
        // LTX templates carried one naming a pre-release "ltx-av-step-1751000"
        // checkpoint, and the warning read as a missing model nothing actually
        // asks for. (Still read for PROTECTION, where over-protecting is safe.)
        if (!realLoads.has(name)) continue;
        missing.push({
            name: spelling.get(name) || name,
            nodeTypes,
            usedBy: [...(usedBy.get(name) || [])].sort(),
            templateOnly: [...(templateOnly.get(name) || [])].sort(),
            external: [...(external.get(name) || [])].sort(),
        });
    }
    missing.sort((a, b) => a.name.localeCompare(b.name));

    const unused = models.filter(m => m.unused);
    // Kept, but every reference to them is text rather than a loader widget.
    const review = models.filter(m => !m.unused && m.textOnly);
    return {
        models,
        missing,
        scanned: {
            bundles: bundleIds.length,
            files: fileCount,
            dirs,
            unreadable,
            // Read, but switched off: they protect nothing.
            offDirs,
            // The configured entries as RESOLVED, so a report can say which
            // absolute path it actually looked for rather than echoing a
            // relative string the admin cannot act on.
            configured: extraDirs.map(d => ({ entry: d, resolved: resolveDir(d), found: fs.existsSync(resolveDir(d)) })),
            // Whether ComfyUI's own model-access log exists yet. Until it does,
            // every verdict here rests on inference alone.
            observed: { available: access.available, files: access.byName.size, since: access.since },
        },
        totals: {
            all: models.length,
            allGb: +models.reduce((t, m) => t + m.gb, 0).toFixed(2),
            unused: unused.length,
            unusedGb: +unused.reduce((t, m) => t + m.gb, 0).toFixed(2),
            review: review.length,
            reviewGb: +review.reduce((t, m) => t + m.gb, 0).toFixed(2),
            missing: missing.length,
        },
    };
}

// The pack-source scan is cached for ten minutes, which is wrong for the one
// caller that must not be stale: a pack installed minutes ago would be
// invisible to the check that runs just before files are moved.
function invalidatePackCode() { _codeCache = { root: null, at: 0, value: null }; }

module.exports = {
    bundleModelNames, recordRemovedWorkflow, readRemovedWorkflows, REMOVED_LOG,
    buildModelUsage, refsInGraph, basename, isLoader, isGenericBasename,
    formWeightClaims, dropdownOffers,
    packCodeClaims, invalidatePackCode,
};
