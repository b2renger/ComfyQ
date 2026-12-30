// Which models count as USED — the logic a prune button stands on.
// (node server/workflows/modelUsage.test.js)
//
// Every protection class here exists because missing it would delete a model
// that something needs, so each one is pinned by a check.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildModelUsage } = require('./modelUsage');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-usage-'));
const comfy = path.join(root, 'comfy');
const wf = path.join(root, 'workflows');
const demo = path.join(root, 'demo');

const put = (kind, name, mib = 1) => {
    const dir = path.join(comfy, 'models', kind);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), Buffer.alloc(mib * 1024 * 1024));
};
const bundle = (id, { api, template, meta }) => {
    const dir = path.join(wf, id);
    fs.mkdirSync(dir, { recursive: true });
    if (api) fs.writeFileSync(path.join(dir, `${id}.api.json`), JSON.stringify(api));
    if (template) fs.writeFileSync(path.join(dir, `${id}_template.json`), JSON.stringify(template));
    fs.writeFileSync(path.join(dir, `${id}.meta.json`), JSON.stringify(meta || { id }));
};

put('diffusion_models', 'served.safetensors', 8);
put('checkpoints', 'template_only.safetensors', 40);   // the 43 GB class
put('loras', 'style_red.safetensors');                 // reachable via a dropdown
put('loras', 'style_blue.safetensors');                // ...and its sibling
put('diffusion_models', 'demo_only.safetensors', 4);
put('diffusion_models', 'nobody.safetensors', 16);     // the only prunable one
put('checkpoints', 'cloud_name.safetensors', 32);      // named, never loaded
// A model nothing on disk or in any graph mentions, but which ComfyUI has
// been SEEN loading. Written with the other fixtures for the index cache.
put('diffusion_models', 'only_observed.safetensors', 5);
// Fixtures for the subgraph and note-only checks further down. Declared up
// here for the same reason as the rest: buildModelIndex caches for 30 s, so a
// model file written after the first scan is invisible to it.
put('vae', 'inside_subgraph.safetensors', 2);
put('vae', 'nested_deeper.safetensors', 2);
put('loras', 'only_in_a_note.safetensors', 3);
// Fixtures for the UI-shape, case and lane checks below.
put('loras', 'positional.safetensors', 1);
put('loras', 'named_wins.safetensors', 1);
put('loras', 'from_properties.safetensors', 1);
put('vae', 'inside_extra_prompt.safetensors', 1);
put('vae', 'mixed_case.safetensors', 1);          // referenced as MiXeD_CaSe.SafeTensors
put('vae', 'lane_saved.safetensors', 1);
// A staged HuggingFace repo lands as a FOLDER of weights, so it is written
// here with the other fixtures: buildModelIndex caches for 30 s.
const repoDir = path.join(comfy, 'models', 'vendor', 'Some-Model-4B', 'ckpts');
fs.mkdirSync(repoDir, { recursive: true });
fs.writeFileSync(path.join(repoDir, 'stage_one.safetensors'), Buffer.alloc(1024));
fs.writeFileSync(path.join(repoDir, 'stage_two.safetensors'), Buffer.alloc(1024));
// A node pack that opens weights by a path it BUILDS IN CODE, which is how
// comfyui-liveportraitkj loads five files with no widget anywhere.
const packDir = path.join(comfy, 'custom_nodes', 'somepack');
fs.mkdirSync(packDir, { recursive: true });
fs.writeFileSync(path.join(packDir, 'nodes.py'), [
    'import os, folder_paths',
    'base = os.path.join(folder_paths.models_dir, "somepack")',
    'p = os.path.join(base, "hardcoded_weight.safetensors")',
    'q = os.path.join(folder_paths.models_dir, "loras", "shared_lora.safetensors")',
].join(String.fromCharCode(10)));
put('somepack', 'anything_in_the_pack_folder.safetensors', 2);
put('loras', 'shared_lora.safetensors', 2);
put('diffusion_models', 'hardcoded_weight.safetensors', 2);
// A pack that offers its model sets as a DROPDOWN of HuggingFace repo ids and
// then joins models_dir with the CHOSEN VALUE — so the folder never appears as
// a literal second argument. ComfyUI-Trellis2 does this, and 7.54 GB of its
// fp8 set was offered for deletion as a result.
const dropPack = path.join(comfy, 'custom_nodes', 'droppack');
fs.mkdirSync(dropPack, { recursive: true });
fs.writeFileSync(path.join(dropPack, 'nodes.py'), [
    'OPTIONS = ["vendorA/Set-BF16", "vendorB/Set-FP8"]',
    'model_path = os.path.join(folder_paths.models_dir, modelname)',
    'other = os.path.join(folder_paths.models_dir, "notondisk/Nope")',
].join(String.fromCharCode(10)));
const fp8Dir = path.join(comfy, 'models', 'vendorB', 'Set-FP8', 'ckpts_fp8');
fs.mkdirSync(fp8Dir, { recursive: true });
fs.writeFileSync(path.join(fp8Dir, 'stem_fp8.safetensors'), Buffer.alloc(2048));

bundle('runs_it', {
    api: {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: 'served.safetensors' } },
        '2': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
    },
    // The editable graph loads one more thing than the api.json does.
    template: {
        nodes: [
            { type: 'UNETLoader', widgets_values: ['served.safetensors'] },
            { type: 'CheckpointLoaderSimple', widgets_values: ['template_only.safetensors'] },
            // A node that takes a model NAME as text, not a file it opens.
            { type: 'GemmaAPITextEncode', widgets_values: ['cloud_name.safetensors', 'a prompt'] },
        ],
    },
    meta: {
        id: 'runs_it',
        exposedParameters: [
            { key: 'lora', nodeId: '1', field: 'lora_name', type: 'lora', optionsFilter: 'style_' },
        ],
    },
});

fs.mkdirSync(demo, { recursive: true });
fs.writeFileSync(path.join(demo, 'someones_graph.json'), JSON.stringify({
    nodes: [{ type: 'UNETLoader', widgets_values: ['demo_only.safetensors'] }],
}));

const run = (opts = {}) => buildModelUsage({ comfyRoot: comfy, workflowsDir: wf, extraDirs: [demo], ...opts });
const r = run();
const get = (name) => r.models.find(m => m.name === name);

const ok = [];
const check = (label, cond) => { assert.ok(cond, label); ok.push(label); };

// 1. The obvious case.
check('a model a bundle runs is used', get('served.safetensors').usedBy.includes('runs_it'));
check('...and is not prunable', !get('served.safetensors').unused);

// 2. ★ The editable template counts. "Open in ComfyUI" hands the template to an
//    admin, so deleting a weight only it loads breaks what they opened.
check('a model only the TEMPLATE loads is not prunable', !get('template_only.safetensors').unused);
check('...and says which bundle wants it',
    get('template_only.safetensors').templateOnly.includes('runs_it'));

// 3. ★ A lora dropdown exposes every file matching its prefix, so these appear
//    in no graph at all and a grep over the workflows finds nothing.
check('a LoRA reachable only through a dropdown is not prunable',
    !get('style_red.safetensors').unused && !get('style_blue.safetensors').unused);
check('...and names the bundle whose dropdown offers it',
    get('style_red.safetensors').dropdowns.includes('runs_it'));

// 4. Somebody else's workflow on the same machine is still somebody's work.
check('a model used only by an outside workflow folder is not prunable',
    !get('demo_only.safetensors').unused);
check('...recorded as external', get('demo_only.safetensors').external.length === 1);

// 5. ★ A filename-shaped string is not a load. Kept, but flagged for a human
//    rather than counted as a real use.
check('a model named only in a text widget is kept', !get('cloud_name.safetensors').unused);
check('...but flagged for review', get('cloud_name.safetensors').textOnly === true);
check('...with the node class that mentions it',
    get('cloud_name.safetensors').nodeTypes.some(t => t.type === 'GemmaAPITextEncode'));
check('a real loader is never flagged for review', get('served.safetensors').textOnly === false);

// 6. Only the genuinely unreferenced is offered. (The global count is asserted
//    at the very end, once every fixture bundle below exists — the later
//    sections add models whose bundles are not written yet at this point.)
check('a model nothing refers to is prunable', get('nobody.safetensors').unused === true);
check('none of the protected ones is offered',
    ['served.safetensors', 'template_only.safetensors', 'style_red.safetensors',
        'style_blue.safetensors', 'demo_only.safetensors', 'cloud_name.safetensors']
        .every(n => get(n).unused === false));

// 7. Removing a bundle releases what only it used — the exclusivity question.
const without = run({ ignoreBundles: ['runs_it'] });
const freed = without.models.filter(m => m.unused).map(m => m.name).sort();
check('dropping the bundle frees the model it ran', freed.includes('served.safetensors'));
check('...and the one only its template loaded', freed.includes('template_only.safetensors'));
check('...and the LoRAs its dropdown offered', freed.includes('style_red.safetensors'));
check('but NOT a model an outside workflow still uses', !freed.includes('demo_only.safetensors'));

// 8. ★★ A loader INSIDE A SUBGRAPH counts. This is the check that was missing:
//    `full_encoder_small_decoder.safetensors` was deleted as exclusive to the
//    Flux.2 Dev bundles when it is in fact loaded by a VAELoader inside a
//    subgraph of three live Klein TEMPLATES. The scanner in use at the time
//    walked `nodes` but not `definitions.subgraphs`, so it saw nothing.
bundle('subgraphy', {
    api: { '1': { class_type: 'SaveImage', inputs: {} } },
    template: {
        nodes: [{ type: '2f1a8c3e-0000-4000-8000-000000000001', widgets_values: [] }],
        definitions: {
            subgraphs: [{
                name: 'Text to Image',
                nodes: [
                    { type: 'VAELoader', widgets_values: ['inside_subgraph.safetensors'] },
                    { type: 'Group', nodes: [{ type: 'VAELoader', widgets_values: ['nested_deeper.safetensors'] }] },
                ],
            }],
        },
    },
    meta: { id: 'subgraphy' },
});
const sub = run();
check('a loader inside definitions.subgraphs counts as used',
    sub.models.find(m => m.name === 'inside_subgraph.safetensors').unused === false);
check('...attributed to the bundle whose template holds it',
    sub.models.find(m => m.name === 'inside_subgraph.safetensors').templateOnly.includes('subgraphy'));
check('a loader nested deeper still counts',
    sub.models.find(m => m.name === 'nested_deeper.safetensors').unused === false);

// 9. ★ A reference has to BE a filename, not contain one. A note saying
//    "download x.safetensors from <link>" is one long markdown string, and the
//    whole widget value must look like a filename to count — so prose mentioning
//    a model is not a use, and such a file stays prunable. Pinned because the
//    opposite (substring matching) would protect a model for ever on the
//    strength of a sentence in a note, and every ComfyUI template has notes.
bundle('notes_only', {
    api: { '1': { class_type: 'SaveImage', inputs: {} } },
    template: {
        nodes: [
            { type: 'MarkdownNote', widgets_values: ['get only_in_a_note.safetensors from somewhere'] },
            // A widget whose ENTIRE value is the filename, on a node that names
            // rather than loads: that does register, and reads as text-only.
            { type: 'GemmaAPITextEncode', widgets_values: ['only_in_a_note.safetensors'] },
        ],
    },
    meta: { id: 'notes_only' },
});
const noted = run();
const note = noted.models.find(m => m.name === 'only_in_a_note.safetensors');
check('prose that merely mentions a filename is not a load', !note.usedBy.length);
check('a naming node is recorded, and reads as text rather than a load',
    note.textOnly === true && note.nodeTypes.some(t => t.type === 'GemmaAPITextEncode'));
check('...and a MarkdownNote sentence contributed nothing',
    !note.nodeTypes.some(t => t.type === 'MarkdownNote'));

// 10. ★ Referenced by a loader but NOT on disk — the other half of the question.
//     Nothing reported this when a real model went missing.
const gone = run({ ignoreBundles: [] });
bundle('wants_missing', {
    api: { '1': { class_type: 'VAELoader', inputs: { vae_name: 'not_here_at_all.safetensors' } } },
    meta: { id: 'wants_missing' },
});
const broken = run();
check('a model a loader wants but the disk lacks is reported missing',
    broken.missing.some(m => m.name === 'not_here_at_all.safetensors'));
check('...naming the bundle that wants it',
    broken.missing.find(m => m.name === 'not_here_at_all.safetensors').usedBy.includes('wants_missing'));
check('a file that IS on disk is never reported missing',
    !broken.missing.some(m => m.name === 'served.safetensors') && gone.models.length > 0);

// 11. ★★ A UI graph hides the answer in four places. Reading only the positional
//     `widgets_values` put a model on the delete list that a template really
//     loads: video_minimax_h3_i2v_4step's LoraLoaderModelOnly has `inputs` as a
//     socket ARRAY (so Object.values finds no filename), its positional array
//     naming the 4-step file and `widgets_values_named.lora_name` naming the
//     8-step one — they DISAGREE, and the named object is what a current ComfyUI
//     frontend honours. Measured over the real library: 42 of 194 scanned files
//     carry widgets_values_named and 85 carry properties.models.
bundle('ui_shapes', {
    api: { '1': { class_type: 'SaveImage', inputs: {} } },
    template: {
        nodes: [{
            type: 'LoraLoaderModelOnly',
            inputs: [{ name: 'model', type: 'MODEL', link: 3 }],   // a socket array, not an object
            widgets_values: ['positional.safetensors', 1],
            widgets_values_named: { lora_name: 'named_wins.safetensors', strength_model: 1 },
            properties: { models: [{ name: 'from_properties.safetensors', url: 'https://example.invalid/x' }] },
        }],
        // An exported UI template can carry a whole API graph here.
        extra: {
            prompt: {
                '9': { class_type: 'VAELoader', inputs: { vae_name: 'inside_extra_prompt.safetensors' } },
            },
        },
    },
    meta: { id: 'ui_shapes' },
});
const shapes = run();
const shaped = (n) => shapes.models.find(m => m.name === n);
check('a positional widget value counts', shaped('positional.safetensors').unused === false);
check('widgets_values_named counts — the field the frontend honours',
    shaped('named_wins.safetensors').unused === false);
check('properties.models[].name counts', shaped('from_properties.safetensors').unused === false);
check('a graph embedded in extra.prompt counts',
    shaped('inside_extra_prompt.safetensors').unused === false);
check('all four are attributed to the bundle whose template holds them',
    ['positional.safetensors', 'named_wins.safetensors', 'from_properties.safetensors',
        'inside_extra_prompt.safetensors'].every(n => shaped(n).templateOnly.includes('ui_shapes')));

// 12. ★ Case. Windows filenames are case-insensitive, so a graph naming
//     "…-24K.safetensors" against a file called "…-24k.safetensors" must match.
//     Keyed case-sensitively it read as a missing model AND left the real file
//     looking unused — offering a model that is in use for deletion.
bundle('shouty', {
    api: { '1': { class_type: 'VAELoader', inputs: { vae_name: 'MiXeD_CaSe.SafeTensors' } } },
    meta: { id: 'shouty' },
});
const cased = run();
const mixed = cased.models.find(m => m.name.toLowerCase() === 'mixed_case.safetensors');
check('a reference matches a file that differs only in case', !!mixed && mixed.unused === false);
check('...reported with the spelling found on disk', mixed.name === 'mixed_case.safetensors');
check('...so it is not also reported missing',
    !cased.missing.some(m => m.name.toLowerCase() === 'mixed_case.safetensors'));

// 13. ★ A parallel lane keeps its own ComfyUI user directory, so "Open in
//     ComfyUI" on a lane saves graphs under
//     .comfyq-lanes/<id>/user/<profile>/workflows. One such file already exists
//     on the owner's machine. ⚠ And the lane's user/__manager/cache holds a
//     model-list.json naming 527 weight filenames — walking that would mark
//     nearly the whole disk as used and turn the prune tool into a no-op.
const laneWf = path.join(root, '.comfyq-lanes', 'some_lane', 'user', 'default', 'workflows');
fs.mkdirSync(laneWf, { recursive: true });
fs.writeFileSync(path.join(laneWf, 'saved.json'), JSON.stringify({
    nodes: [{ type: 'VAELoader', widgets_values: ['lane_saved.safetensors'] }],
}));
const mgrCache = path.join(root, '.comfyq-lanes', 'some_lane', 'user', '__manager', 'cache');
fs.mkdirSync(mgrCache, { recursive: true });
fs.writeFileSync(path.join(mgrCache, 'model-list.json'), JSON.stringify({
    models: [{ filename: 'nobody.safetensors' }],
}));
const laned = run();
check('a graph saved in a lane user dir protects its model',
    laned.models.find(m => m.name === 'lane_saved.safetensors').unused === false);
check("but the lane's ComfyUI-Manager cache is NOT read",
    laned.models.find(m => m.name === 'nobody.safetensors').unused === true);

// 14. ★ Relative scan dirs resolve against the COMFYUI ROOT, matching what
//     comfy_ui.python_executable and output_dir already do, so a config
//     survives the drive mounting under another letter. Resolved inside
//     buildModelUsage because neither caller passes through resolvePaths.
const relEntry = path.relative(comfy, demo).split(path.sep).join('/');
const rel = buildModelUsage({ comfyRoot: comfy, workflowsDir: wf, extraDirs: [relEntry] });
check('a relative scan dir resolves against the ComfyUI root',
    rel.models.find(m => m.name === 'demo_only.safetensors').unused === false);
check('...and the report says which absolute path it looked in',
    rel.scanned.configured.some(c => c.entry === relEntry
        && path.normalize(c.resolved) === path.normalize(demo) && c.found === true));
check('an absolute entry is left alone',
    buildModelUsage({ comfyRoot: comfy, workflowsDir: wf, extraDirs: [demo] })
        .scanned.configured[0].resolved === demo);


// 15. ★★ A bundle can declare a HuggingFace REPO it stages through rather
//     than a filename — `microsoft/TRELLIS.2-4B`. The repo lands on disk as a
//     folder of weights that NO graph names file by file, so every file inside
//     read as unused AND as high confidence: 12 files / 16.65 GB were being
//     offered for deletion while the bundles that need them were installed.
bundle('stages_a_repo', {
    api: { '1': { class_type: 'VendorImageTo3D', inputs: { image: 'x.png' } } },
    meta: {
        id: 'stages_a_repo',
        requirements: {
            models: [
                { type: 'other', file: 'vendor/Some-Model-4B', auto: true, note: 'staged by the pack' },
            ],
        },
    },
});
const staged = run();
check('every file inside a staged repo folder is claimed by the bundle',
    ['stage_one.safetensors', 'stage_two.safetensors'].every(n => {
        const m = staged.models.find(x => x.name === n);
        return m && m.unused === false && m.usedBy.includes('stages_a_repo');
    }));
check('...and a file outside that folder is NOT claimed by it',
    !staged.models.find(m => m.name === 'nobody.safetensors').usedBy.includes('stages_a_repo'));


// 16. ★★★ A pack can open a weight by a path it BUILDS IN CODE — no widget,
//     no graph string. comfyui-liveportraitkj joins models_dir with
//     "liveportrait" and then each filename, and its loader node's only input
//     is "precision". stitching_retargeting_module.safetensors therefore
//     scored HIGH CONFIDENCE DELETABLE while the rig-verified LivePortrait
//     bundle loads it on every job, and six siblings were saved only by a
//     hand-written decisions.json entry that had a hole exactly there.
const coded = run();
check('a weight named in the pack own python is protected',
    coded.models.find(m => m.name === 'hardcoded_weight.safetensors').unused === false);
check('...attributed to the pack that loads it',
    coded.models.find(m => m.name === 'hardcoded_weight.safetensors').packCode.includes('somepack'));
check('every weight inside the pack OWN model folder is protected too',
    coded.models.find(m => m.name === 'anything_in_the_pack_folder.safetensors').unused === false);
// ★ But a pack naming one of ComfyUI SHARED folders is not claiming it:
//   treating models_dir/"diffusion_models" as a claim protected 285 GB and
//   left the prune tool with nothing to offer.
check('a pack referencing a shared model folder does not claim the folder',
    coded.models.find(m => m.name === 'nobody.safetensors').packCode.length === 0);
check('...though a file it names BY NAME inside one is still protected',
    coded.models.find(m => m.name === 'shared_lora.safetensors').unused === false);


// 17. ★★★ A pack whose model folder arrives in a VARIABLE from a dropdown of
//     HuggingFace repo ids. Neither the filename matcher (the stems live
//     extensionless and slash-qualified inside the staged repo's own JSON
//     manifest) nor the literal-folder matcher can see it, and the bf16 twins
//     being in use meant the only thing holding the fp8 set back was
//     variant-sibling — whose text told the admin to keep the build in use and
//     delete the lookalike. An owner/name literal now claims that folder, but
//     only when models/<owner>/<name> really exists.
const dropped = run();
check('an owner/name literal claims that model folder',
    dropped.models.find(m => m.name === 'stem_fp8.safetensors').unused === false);
check('...attributed to the pack that offers it',
    dropped.models.find(m => m.name === 'stem_fp8.safetensors').packCode.includes('droppack'));
check('a repo id whose folder is NOT on disk claims nothing',
    dropped.models.find(m => m.name === 'nobody.safetensors').packCode.length === 0);


// 19. ★★★ The one signal that is an OBSERVATION rather than an inference.
//     ComfyQ's custom node wraps folder_paths.get_full_path and
//     comfy.utils.load_torch_file and appends every weight ComfyUI resolves
//     or loads. Every other signal here has been wrong at least once; this
//     one cannot be, because the file was opened.
//     ⚠ It may only ever PROTECT. Absence of a record is not evidence of
//     disuse — the log starts when the recorder is installed, and a bundle
//     nobody has run leaves no trace.
const { invalidateAccessLog } = require('./modelAccessLog');
const accessLog = path.join(comfy, 'comfyq_model_access.jsonl');
fs.writeFileSync(accessLog, [
    JSON.stringify({ at: 1760000000, path: path.join(comfy, 'models', 'diffusion_models', 'only_observed.safetensors'), how: 'folder_paths' }),
    JSON.stringify({ at: 1760000001, path: path.join(comfy, 'models', 'loras', 'ghost_never_on_disk.safetensors'), how: 'load_torch_file' }),
    '{ this line is torn',   // an append-only log's normal damage
].join(String.fromCharCode(10)) + String.fromCharCode(10));
invalidateAccessLog();
const watched = run();
check('a model ComfyUI was seen loading is protected',
    watched.models.find(m => m.name === 'only_observed.safetensors').unused === false);
check('...recording when, and through which hook',
    watched.models.find(m => m.name === 'only_observed.safetensors').observedHow === 'folder_paths'
    && watched.models.find(m => m.name === 'only_observed.safetensors').observedAt === 1760000000);
check('a torn final line does not discard the records before it',
    watched.scanned.observed.available === true && watched.scanned.observed.files === 2);
check('an unrecorded model is judged exactly as before — the log only protects',
    watched.models.find(m => m.name === 'nobody.safetensors').unused === true);
fs.rmSync(accessLog);
invalidateAccessLog();
check('with no log at all, the report says the observation is unavailable',
    run().scanned.observed.available === false);
// Put it back, so the end-state count further down is the one the fixtures
// describe rather than one this section quietly changed.
fs.writeFileSync(accessLog, JSON.stringify({
    at: 1760000000,
    path: path.join(comfy, 'models', 'diffusion_models', 'only_observed.safetensors'),
    how: 'folder_paths',
}) + String.fromCharCode(10));
invalidateAccessLog();

// 18. A scan that cannot see the outside folder must not call its models unused —
//    this is why the UI names the folders it checked.
const blind = buildModelUsage({ comfyRoot: comfy, workflowsDir: wf, extraDirs: [] });
check('without the outside folder, its model looks prunable (hence the warning)',
    blind.models.find(m => m.name === 'demo_only.safetensors').unused === true);

// 19. With every fixture bundle in place, exactly one file is reclaimable and
//     the total is its size alone. Asserted last because the sections above add
//     models whose bundles are written as they go.
const settled = run();
check('with every bundle present, exactly one file is prunable', settled.totals.unused === 1);
check('and the reclaimable total is that one file',
    Math.abs(settled.totals.unusedGb - 16 / 1024) < 0.01);

// ★ A name too generic to identify a file. The set used to be exact names, and
// `model.fp16.safetensors` slipped past it into the CONFIDENT tier on this rig —
// a precision tag in the middle of a generic stem is still a generic stem, and
// matching it by filename proves nothing about which copy a reference meant.
{
    const { isGenericBasename } = require('./modelUsage');
    for (const n of ['model.safetensors', 'model.fp16.safetensors', 'MODEL.BF16.safetensors',
        'diffusion_pytorch_model.fp16.safetensors', 'pytorch_model.bin', 'weights.fp32.pth']) {
        check(`generic: ${n}`, isGenericBasename(n) === true);
    }
    for (const n of ['qwen_image_2.1_int8_convrot.safetensors', 'seedvr2_ema_7b_sharp_fp16.safetensors',
        'my_model.safetensors', 'modelscope_thing.safetensors']) {
        check(`not generic: ${n}`, isGenericBasename(n) === false);
    }
}

// 20. ★ Deleting a workflow must release the weights only it ever opened.
//     The access log can only protect, which inverts in a removal: the loads
//     it recorded were often the deleted workflow's own, so without a record of
//     the removal nothing that workflow ever ran could be pruned afterwards —
//     found by hand twice before this existed. A load recorded AFTER the
//     removal is somebody else's and must go on protecting.
{
    const { recordRemovedWorkflow, bundleModelNames, REMOVED_LOG } = require('./modelUsage');
    const { invalidateModelIndex } = require('./vramEstimate');
    put('loras', 'gone_only.safetensors');
    put('loras', 'gone_shared.safetensors');
    put('loras', 'gone_late.safetensors');
    put('loras', 'gone_never_seen.safetensors');
    const loader = (n) => ({ class_type: 'LoraLoaderModelOnly', inputs: { lora_name: n } });
    bundle('doomed', {
        api: { 1: loader('gone_only.safetensors'), 2: loader('gone_shared.safetensors'), 3: loader('gone_late.safetensors') },
        meta: { id: 'doomed', requirements: { models: [{ type: 'lora', file: 'gone_never_seen.safetensors' }] } },
    });
    bundle('keeper', { api: { 1: loader('gone_shared.safetensors') } });
    const at = (name, t) => JSON.stringify({ at: t, path: path.join(comfy, 'models', 'loras', name), how: 'folder_paths' });
    fs.appendFileSync(accessLog, [
        at('gone_only.safetensors', 1000),
        at('gone_shared.safetensors', 1000),
        at('gone_late.safetensors', 1000),
        at('gone_late.safetensors', 5000),     // opened again, after the removal below
    ].join(String.fromCharCode(10)) + String.fromCharCode(10));
    invalidateModelIndex();
    invalidateAccessLog();
    const row = (rep, n) => rep.models.find(m => m.name === n);

    const names = bundleModelNames(path.join(wf, 'doomed'));
    check('a bundle\'s model names come from its graph AND its meta',
        names.includes('gone_only.safetensors') && names.includes('gone_never_seen.safetensors'));

    // ★ Loads only: a note that names a model is documentation, and recording it
    // would let a removal release a file the bundle never touched.
    {
        const noteDir = path.join(root, 'note_bundle');
        fs.mkdirSync(noteDir, { recursive: true });
        fs.writeFileSync(path.join(noteDir, 'note_bundle_template.json'), JSON.stringify({ nodes: [
            { id: 1, type: 'MarkdownNote', widgets_values: ['only_mentioned.safetensors'] },
            { id: 2, type: 'LoraLoaderModelOnly', widgets_values: ['really_loaded.safetensors', 1] },
        ] }));
        const n2 = bundleModelNames(noteDir);
        check('a model a note only MENTIONS is not recorded as the bundle one', !n2.includes('only_mentioned.safetensors'));
        check('a model a loader node names is', n2.includes('really_loaded.safetensors'));
    }
    // ★ And a lora dropdown's files: they appear in no graph at all.
    {
        put('loras', 'stylex_one.safetensors');
        put('loras', 'stylex_two.safetensors');
        put('checkpoints', 'stylex_not_a_lora.safetensors');
        const dd = path.join(root, 'dropdown_bundle');
        fs.mkdirSync(dd, { recursive: true });
        fs.writeFileSync(path.join(dd, 'dropdown_bundle.meta.json'), JSON.stringify({
            id: 'dropdown_bundle', exposedParameters: [{ type: 'lora', optionsFilter: 'StyleX_' }],
        }));
        invalidateModelIndex();
        const n3 = bundleModelNames(dd, { onDisk: require('./vramEstimate').buildModelIndex(comfy) });
        check('every LoRA a dropdown offers is recorded', n3.includes('stylex_one.safetensors') && n3.includes('stylex_two.safetensors'));
        check('...but only from the dropdown folder', !n3.includes('stylex_not_a_lora.safetensors'));
    }

    const live = run();
    check('while installed, its observed weight is in use', row(live, 'gone_only.safetensors').unused === false);

    // The "what would deleting this free?" question: an ignored bundle counts as
    // removed now, so its own loads stop protecting.
    const asked = run({ ignoreBundles: ['doomed'] });
    check('ignoring a bundle releases a weight only it was seen loading',
        row(asked, 'gone_only.safetensors').unused === true
        && row(asked, 'gone_only.safetensors').releasedBy[0].id === 'doomed');
    check('...but not one another bundle still loads',
        row(asked, 'gone_shared.safetensors').unused === false);

    // Deleted with NO record — the state the route was in before this existed.
    const dir = path.join(wf, 'doomed');
    fs.rmSync(dir, { recursive: true, force: true });
    check('without a removal record, a deleted workflow\'s weights stay protected for ever',
        run().models.find(m => m.name === 'gone_only.safetensors').unused === false);

    // Now record the removal at t=3000, between the two loads of gone_late.
    recordRemovedWorkflow(comfy, { id: 'doomed', at: 3000, models: names });
    const after = run();
    check('with the record, a weight only it was seen loading is released',
        row(after, 'gone_only.safetensors').unused === true);
    check('...naming the workflow it was released by',
        row(after, 'gone_only.safetensors').releasedBy.map(g => g.id).join() === 'doomed');
    check('a weight opened AGAIN after the removal stays protected',
        row(after, 'gone_late.safetensors').unused === false);
    check('a weight another bundle loads stays protected',
        row(after, 'gone_shared.safetensors').unused === false);
    check('a weight it named but nobody ever opened was already unused, and is not "released"',
        row(after, 'gone_never_seen.safetensors').unused === true
        && row(after, 'gone_never_seen.safetensors').releasedBy.length === 0);

    // And the confidence scorer says WHY, in words.
    const { scoreDeletable } = require('./modelConfidence');
    const scored = scoreDeletable(after, { comfyRoot: comfy, repoRoot: root, now: Date.now() });
    const reason = row(scored, 'gone_only.safetensors').confidenceReasons.find(x => x.code === 'removed-workflow');
    check('the released row says which removed workflow freed it', !!reason && /doomed/.test(reason.detail));

    // A torn removal log costs one line, like the access log.
    fs.appendFileSync(path.join(comfy, REMOVED_LOG), '{ torn');
    check('a torn removal log still reads the lines before it',
        run().models.find(m => m.name === 'gone_only.safetensors').unused === true);
}

// 21. ★ Folders the admin switched OFF. They are still read, so a model only
//     they name is reported with them as the reason — but it is no longer
//     protected, and it must never reach the confident tier.
{
    const { invalidateModelIndex } = require('./vramEstimate');
    const { scoreDeletable } = require('./modelConfidence');
    put('loras', 'cand_only.safetensors');
    const candDir = path.join(wf, '_candidate_workflows');
    fs.mkdirSync(candDir, { recursive: true });
    fs.writeFileSync(path.join(candDir, 'staged.json'), JSON.stringify({ nodes: [
        { id: 1, type: 'LoraLoaderModelOnly', widgets_values: ['cand_only.safetensors', 1] },
        { id: 2, type: 'MarkdownNote', widgets_values: ['nobody.safetensors'] },
    ] }));
    invalidateModelIndex();
    const row = (rep, n) => rep.models.find(m => m.name === n);

    const allOn = run();
    check('with every folder on, a candidate workflow protects its model', row(allOn, 'cand_only.safetensors').unused === false);

    const off = buildModelUsage({
        comfyRoot: comfy, workflowsDir: wf,
        extraDirs: [], excludedDirs: [demo], includeCandidates: false, includeLanes: false,
    });
    check('a custom folder switched off no longer protects its model', row(off, 'demo_only.safetensors').unused === true);
    check('...and the folder is named as the reason', row(off, 'demo_only.safetensors').excludedBy.length === 1);
    check('candidates switched off: their model is no longer protected', row(off, 'cand_only.safetensors').unused === true
        && row(off, 'cand_only.safetensors').excludedBy.some(f => /staged\.json$/.test(f)));
    check('lanes switched off: their model is no longer protected', row(off, 'lane_saved.safetensors').unused === true
        && row(off, 'lane_saved.safetensors').excludedBy.length === 1);
    check('a note in a switched-off folder is not a reason', row(off, 'nobody.safetensors').excludedBy.length === 0);
    check('the report lists the folders it read but did not count', off.scanned.offDirs.length >= 2);
    check('a model the bundles use stays protected whatever is switched off', row(off, 'served.safetensors').unused === false);

    const scored = scoreDeletable(off, { comfyRoot: comfy, repoRoot: root, now: Date.now() });
    const r = row(scored, 'cand_only.safetensors');
    check('a model freed only by switching a folder off is never confident', r.confidence !== 'high');
    check('...and says why', r.confidenceReasons.some(x => x.code === 'excluded-folder' && /switched off/.test(x.detail)));
}

// 22. A model named only in a template's extra.prompt — an embedded snapshot of an
//     older graph, which ComfyUI never loads — is not reported missing, but it
//     still protects a file of that name (over-protecting is the safe side).
{
    const { invalidateModelIndex } = require('./vramEstimate');
    bundle('snapshot_tpl', {
        api: { 1: { class_type: 'UNETLoader', inputs: { unet_name: 'served.safetensors' } } },
        template: { nodes: [{ id: 1, type: 'UNETLoader', widgets_values: ['served.safetensors'] }],
            extra: { prompt: { 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'old_snapshot_only.safetensors' } } } } },
    });
    invalidateModelIndex();
    const snap = run();
    check('a model named only in extra.prompt is NOT reported missing',
        !snap.missing.some(m => /old_snapshot_only/i.test(m.name)));
    put('checkpoints', 'old_snapshot_only.safetensors');
    invalidateModelIndex();
    const snap2 = run();
    check('...but a file of that name is still protected',
        snap2.models.find(m => m.name === 'old_snapshot_only.safetensors').unused === false);
}

// 23. ★ What a booking FORM can hand a loader, beyond the graph. A `lora` param
//     needs no optionsFilter — the form then lists its whole folder — and a
//     `select` can list weight files outright. Both used to be invisible here,
//     one editor save away from offering a model students pick for deletion.
{
    const { invalidateModelIndex, buildModelIndex } = require('./vramEstimate');
    const { bundleModelNames } = require('./modelUsage');
    put('loras', 'opendd_top.safetensors');                  // offered by the open dropdown
    put('loras', 'zz_dup_lora.safetensors');                 // offered, though a nested copy
    put(path.join('loras', 'a_first'), 'zz_dup_lora.safetensors');   //   of it may be met first
    put(path.join('loras', 'nested'), 'opendd_nested.safetensors');  // listModelFiles does not recurse
    put('checkpoints', 'opendd_ckpt.safetensors');           // another folder entirely
    put('checkpoints', 'style_ckpt.safetensors');            // matches runs_it's `style_` prefix
    put('upscale_models', 'pick_me.pth');                    // a select option
    put('upscale_models', 'override_pick.pth');              // an admin override default
    put('upscale_models', 'never_offered.pth');
    bundle('open_dropdown', {
        api: { 1: { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'opendd_top.safetensors' } } },
        meta: { id: 'open_dropdown', exposedParameters: [
            { key: 'lora', nodeId: '1', field: 'lora_name', type: 'lora', default: 'opendd_top.safetensors' },
        ] },
    });
    bundle('select_weights', {
        api: { 1: { class_type: 'UpscaleModelLoader', inputs: { model_name: 'pick_me.pth' } } },
        meta: { id: 'select_weights', exposedParameters: [
            { key: 'up', nodeId: '1', field: 'model_name', type: 'select', default: 'pick_me.pth',
              options: ['pick_me.pth', 'alt_pick.pth'] },
        ] },
    });
    fs.writeFileSync(path.join(wf, 'select_weights', 'select_weights.config.meta.json'), JSON.stringify({
        schemaVersion: 1, id: 'select_weights', parameterOverrides: { up: { default: 'override_pick.pth' } },
    }));
    put('upscale_models', 'alt_pick.pth');
    invalidateModelIndex();
    const f = run();
    const at = (n) => f.models.find(m => m.name === n);
    check('an UNFILTERED lora dropdown protects every LoRA directly in its folder',
        at('opendd_top.safetensors').dropdowns.includes('open_dropdown')
        && at('style_red.safetensors').dropdowns.includes('open_dropdown'));
    check('...including one whose basename also sits in a subfolder',
        at('zz_dup_lora.safetensors').dropdowns.includes('open_dropdown') && !at('zz_dup_lora.safetensors').unused);
    check('...but not a LoRA in a subfolder, which the form never lists',
        !at('opendd_nested.safetensors').dropdowns.length && at('opendd_nested.safetensors').unused);
    check('...nor a weight in another folder (an empty prefix must not claim the disk)',
        !at('opendd_ckpt.safetensors').dropdowns.length && at('opendd_ckpt.safetensors').unused);
    check('a FILTERED dropdown no longer claims a same-prefix file outside its folder',
        !at('style_ckpt.safetensors').dropdowns.includes('runs_it'));
    check('a select option that names a weight protects it',
        at('alt_pick.pth').dropdowns.includes('select_weights') && !at('alt_pick.pth').unused);
    check("an admin override's default that names a weight protects it",
        at('override_pick.pth').dropdowns.includes('select_weights') && !at('override_pick.pth').unused);
    check('a weight no form offers is still prunable', at('never_offered.pth').unused);

    const onDisk = buildModelIndex(comfy);
    const n4 = bundleModelNames(path.join(wf, 'open_dropdown'), { onDisk });
    check('removing an unfiltered dropdown records the LoRAs it offered',
        n4.includes('opendd_top.safetensors') && n4.includes('style_red.safetensors'));
    check('...and nothing it did not', !n4.includes('opendd_nested.safetensors') && !n4.includes('opendd_ckpt.safetensors'));
    const n5 = bundleModelNames(path.join(wf, 'select_weights'), { onDisk });
    check('removing a bundle records its select options and override default',
        n5.includes('alt_pick.pth') && n5.includes('override_pick.pth'));
    fs.rmSync(path.join(wf, 'open_dropdown'), { recursive: true, force: true });
    fs.rmSync(path.join(wf, 'select_weights'), { recursive: true, force: true });
}

// ---- what a workflow uses without writing it as a plain file name ----------
{
    const put = (rel, body = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
    const c2 = path.join(root, 'c2'), flows = path.join(root, 'flows'), wf2 = path.join(root, 'wf2');
    for (const m of ['loras/style_row.safetensors', 'loras/style_off.safetensors', 'loras/nobody.safetensors', 'LLM/Teacher-VL-4B/model-00001-of-00002.safetensors',
        'LLM/Teacher-VL-4B/model-00002-of-00002.safetensors', 'LLM/Other-VL/weights.safetensors', 'diffusion_models/bom_unet.safetensors', 'vae/linked_vae.safetensors']) put(`c2/models/${m}`);
    fs.mkdirSync(wf2);
    // rgthree's Power Lora Loader: a row is an object
    put('flows/power.json', JSON.stringify({ nodes: [{ id: 1, type: 'Power Lora Loader (rgthree)', inputs: [{ name: 'Other-VL', type: 'MODEL' }], widgets_values: [{}, { on: true, lora: 'style_row.safetensors', strength: 1 }, { on: false, lora: 'sub\\\\style_off.safetensors' }] }] }));
    // a loader of whole folders
    put('flows/llm.json', JSON.stringify({ nodes: [{ id: 1, type: 'LoadLLM', inputs: [], widgets_values: ['org/Teacher-VL-4B', 'fp16'] }] }));
    // saved by Notepad, with a byte-order mark
    put('flows/bom.json', '\ufeff' + JSON.stringify({ nodes: [{ id: 1, type: 'UNETLoader', inputs: [], widgets_values: ['bom_unet.safetensors'] }] }));
    // a folder kept elsewhere and linked
    put('kept/linked.json', JSON.stringify({ nodes: [{ id: 1, type: 'VAELoader', inputs: [], widgets_values: ['linked_vae.safetensors'] }] }));
    fs.symlinkSync(path.join(root, 'kept'), path.join(flows, 'link'), 'junction');
    fs.symlinkSync(flows, path.join(root, 'kept', 'back'), 'junction');        // and it leads back
    const run = () => buildModelUsage({ comfyRoot: c2, workflowsDir: wf2, extraDirs: [flows] });
    let r = run();
    const unused = (n) => r.models.find(m => m.name === n).unused;
    check('a LoRA in a Power Lora Loader row is in use, switched on or off', !unused('style_row.safetensors') && !unused('style_off.safetensors'));
    check('a model chosen by its folder is in use, every part of it', !unused('model-00001-of-00002.safetensors') && !unused('model-00002-of-00002.safetensors'));
    check('...a folder nobody names is not (a socket of that name is not a choice)', unused('weights.safetensors') && unused('nobody.safetensors'));
    check('a workflow saved with a byte-order mark is read', !unused('bom_unet.safetensors'));
    check('a linked folder of workflows is read, and one that leads back does not loop', !unused('linked_vae.safetensors'));
    check('nothing was passed over', r.scanned.unreadable.length === 0 && !r.missing.some(m => /^dir:/.test(m.name)));
    // ★ A file that cannot be read was passed over in silence: what it used read "unused, sure".
    put('flows/half.json', '{"nodes":[{"id":1,"type":"LoraLoader"');
    r = run();
    check('a workflow that cannot be read is named', r.scanned.unreadable.length === 1 && /half\.json$/.test(r.scanned.unreadable[0]));
    const { scoreDeletable } = require('./modelConfidence');
    r.scanDirs = ['set by the admin'];
    scoreDeletable(r, { comfyRoot: c2, repoRoot: root });
    const orphan = r.models.find(m => m.name === 'nobody.safetensors');
    check('...and no file is offered as a sure removal until it is', orphan.confidence !== 'high'
        && orphan.confidenceReasons.some(x => x.code === 'scan-incomplete' && /half\.json/.test(x.detail)));
    const { isGenericBasename } = require('./modelUsage');
    check('a part of a model cut in pieces says nothing by its name', isGenericBasename('model-00001-of-00004.safetensors') && !isGenericBasename('flux-00001-of-00004.safetensors'));
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`modelUsage: all ${ok.length} checks passed`);
