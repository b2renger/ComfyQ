// The batch table: reading it, and what it would queue (node server/batch/batchPlan.test.js).
// Real bundles, no ComfyUI, no queue, no disk: assets, text files and existing
// jobs are stand-ins passed in `env`.
'use strict';
const path = require('path');
const assert = require('assert');
const { parseCsv } = require('./csv');
const { planBatch, columnTarget } = require('./batchPlan');
const { WorkflowRegistry } = require('../workflows/workflowRegistry');

const registry = new WorkflowRegistry(path.resolve(__dirname, '..', '..', 'workflows'));
registry.discover();

let passed = 0;
function test(name, fn) {
    try { fn(); passed++; }
    catch (e) { console.error(`  FAIL ${name}\n       ${e.stack || e.message}`); process.exitCode = 1; }
}

const T2I = 'image_moss_image_t2i';
const EDIT = 'image_edit_flux3_klein_image_edit';
const I2V = 'video_ltx2_5_i2v';
const DESCRIBE = 'describe_gemma4_image_description';

const ASSETS = {
    'Woman.png': 'image', 'clip.mp4': 'video', 'scene-3.txt': 'text',
    'portraits/a.png': 'image', 'portraits/b.jpg': 'image', 'portraits/notes.txt': 'text',
    'pair/x.png': 'image', 'pair/y.png': 'image', 'pair/z.png': 'image',
};
const JOBS = {
    'aaaaaaaa-1111-2222-3333-444444444444': { id: 'aaaaaaaa-1111-2222-3333-444444444444', status: 'completed', outputs: [{ kind: 'image', filename: 'x.png' }] },
    'bbbbbbbb-1111-2222-3333-444444444444': { id: 'bbbbbbbb-1111-2222-3333-444444444444', status: 'failed', outputs: [] },
};
let seq = 0;
const env = {
    assetExists: (n) => Object.prototype.hasOwnProperty.call(ASSETS, n),
    listAssets: (dir) => {
        const inDir = Object.keys(ASSETS).filter(n => path.posix.dirname(n) === (dir || '.')).map(n => path.posix.basename(n));
        return inDir.length ? inDir : null;
    },
    readText: (n) => (n === 'scene-3.txt' ? 'A long prompt,\nover two lines.' : null),
    getJob: (id) => JOBS[id] || Object.values(JOBS).find(j => j.id.startsWith(id)) || null,
    random: () => ((seq++ % 7) + 1) / 10,
};
const plan = (text) => planBatch(text, registry, env);
const messages = (p) => p.errors.map(e => `${e.row}/${e.column}: ${e.message}`).join('\n');
const params = (id) => registry.get(id).effective.exposedParameters;

// ---- csv
test('csv: commas, quotes, line breaks in a cell, rows counted as the spreadsheet does', () => {
    const r = parseCsv('id,prompt\r\na,"one, two"\r\nb,"say ""hi""\nand more"\nc,x\n');
    assert.strictEqual(r.separator, ',');
    assert.deepStrictEqual(r.records.map(x => x.row), [1, 2, 3, 4]);
    assert.strictEqual(r.records[1].cells[1], 'one, two');
    assert.strictEqual(r.records[2].cells[1], 'say "hi"\nand more');
});
test('csv: a French spreadsheet saves with ";" and a byte-order mark', () => {
    const r = parseCsv('\ufeffid;workflow;prompt\nhero;moss;un, deux\n');
    assert.strictEqual(r.separator, ';');
    assert.deepStrictEqual(r.records[0].cells, ['id', 'workflow', 'prompt']);
    assert.strictEqual(r.records[1].cells[2], 'un, deux');
});
test('csv: tabs', () => {
    assert.strictEqual(parseCsv('id\tworkflow\na\tb').separator, '\t');
});
test('csv: an unclosed quote names the row it opened on', () => {
    const r = parseCsv('id,prompt\na,ok\nb,"never closed\nc,x\n');
    assert.ok(/Row 3/.test(r.error), r.error);
});

// ---- columns
test('prompt and negative find the card\'s own fields, not its plumbing', () => {
    assert.strictEqual(columnTarget('prompt', params(T2I)).key, 'prompt_117');
    assert.strictEqual(columnTarget('negative', params(T2I)).key, 'negative_105');
    assert.strictEqual(columnTarget('image', params(T2I)), null);
});

// ---- one row
test('one row: one job, every default filled, a fresh seed recorded', () => {
    const p = plan(`id,workflow,prompt\nhero,${T2I},a red door\n`);
    assert.deepStrictEqual(p.errors, []);
    assert.strictEqual(p.jobs.length, 1);
    const j = p.jobs[0];
    assert.strictEqual(j.key, 'hero');
    assert.strictEqual(j.row, 2);
    assert.strictEqual(j.workflowId, T2I);
    assert.strictEqual(j.prompt, 'a red door');
    assert.strictEqual(j.paramValues.prompt_117, 'a red door');
    assert.strictEqual(j.paramValues.steps_107, 25, 'a default the row does not set');
    assert.ok(Number.isInteger(j.paramValues.seed_107), 'the seed it will run with is recorded');
    assert.ok(p.totalEstimatedSec > 0);
    assert.strictEqual(p.modelLoads, 1);
});
test('a short workflow name resolves as in storyboards; an unknown one is an error on its cell', () => {
    assert.strictEqual(plan('workflow,prompt\nmoss_image_t2i,x\n').jobs[0].workflowId, T2I);
    const p = plan('workflow,prompt\nno_such_card,x\n');
    assert.strictEqual(p.jobs.length, 0);
    assert.strictEqual(p.errors[0].row, 2);
    assert.strictEqual(p.errors[0].column, 'workflow');
});
test('values: range, a decimal comma, choices matched loosely, yes and no in French', () => {
    const ok = plan(`workflow;prompt;steps_107;megapixels_19;aspect_ratio_19;slg_124\n${T2I};x;30;1,5;1:1 (square);oui\n`);
    assert.deepStrictEqual(ok.errors, []);
    const v = ok.jobs[0].paramValues;
    assert.strictEqual(v.steps_107, 30);
    assert.strictEqual(v.megapixels_19, 1.5);
    assert.strictEqual(v.aspect_ratio_19, '1:1 (Square)');
    assert.strictEqual(v.slg_124, true);
    const bad = plan(`workflow,prompt,steps_107,aspect_ratio_19,slg_124\n${T2I},x,500,7:3,maybe\n`);
    assert.strictEqual(bad.errors.length, 3, messages(bad));
    assert.ok(bad.errors.every(e => e.row === 2));
    assert.ok(/maximum, 60/.test(messages(bad)));
    assert.ok(/not one of the choices/.test(messages(bad)));
});
test('a column the card does not have: an error where it is filled, nothing where it is empty', () => {
    const p = plan(`id,workflow,prompt,image\na,${T2I},x,\nb,${T2I},x,file:Woman.png\n`);
    assert.strictEqual(p.errors.length, 1, messages(p));
    assert.deepStrictEqual([p.errors[0].row, p.errors[0].column], [3, 'image']);
});
test('two columns that set one field are refused', () => {
    const p = plan(`workflow,prompt,prompt_117\n${T2I},a,b\n${T2I},a,\n`);
    assert.strictEqual(p.errors.length, 1, messages(p));
    assert.deepStrictEqual([p.errors[0].row, p.errors[0].column], [2, 'prompt_117']);
});
test('notes and comment rows are for people', () => {
    const p = plan(`id,workflow,prompt,notes\n# the opening shot\nhero,${T2I},x,check the door colour\n`);
    assert.deepStrictEqual(p.errors, []);
    assert.strictEqual(p.jobs.length, 1);
});
test('a long prompt from a text file', () => {
    const p = plan(`workflow,prompt\n${T2I},text:scene-3.txt\n${T2I},text:missing.txt\n`);
    assert.strictEqual(p.errors.length, 1);
    assert.strictEqual(p.errors[0].row, 3);
    assert.strictEqual(p.jobs.length, 1, 'the plan keeps the clean rows; the route refuses the batch');
    assert.strictEqual(p.jobs[0].prompt, 'A long prompt,\nover two lines.');
});
test('ids: unique, and written so a cell can name them', () => {
    const p = plan(`id,workflow,prompt\nhero,${T2I},x\nhero,${T2I},y\n-x,${T2I},z\n`);
    assert.strictEqual(p.errors.length, 2, messages(p));
    assert.ok(/already used on row 2/.test(messages(p)));
});
test('the seed column: fixed, stepped by repeat, refused on a card without one', () => {
    const p = plan(`id,workflow,prompt,seed,repeat\nhero,${T2I},x,10,3\n`);
    assert.deepStrictEqual(p.jobs.map(j => [j.key, j.paramValues.seed_107]), [['hero.1', 10], ['hero.2', 11], ['hero.3', 12]]);
    const c = plan(`workflow,prompt,steps_107\n${T2I},x,\n`);
    assert.deepStrictEqual(c.errors, []);
    const s = plan(`workflow,prompt,seed_107\n${T2I},x,5\n`);
    assert.ok(/"seed" column/.test(messages(s)));
});

// ---- inputs
test('a row feeds a later one, and may be written below it', () => {
    const p = plan(`id,workflow,prompt,image\nmove,${I2V},it walks,hero\nhero,${T2I},a dog,\n`);
    assert.deepStrictEqual(p.errors, [], messages(p));
    assert.deepStrictEqual(p.jobs.map(j => j.key), ['hero', 'move'], 'the source runs first');
    const dep = p.jobs[1].deps[0];
    assert.deepStrictEqual(dep, { paramKey: dep.paramKey, sourceKey: 'hero', outputIndex: 0, kind: 'image' });
    assert.strictEqual(p.modelLoads, 2);
});
test('hero#2 is the second output', () => {
    const p = plan(`id,workflow,prompt,image\nhero,${T2I},a dog,\nedit,${EDIT},make it blue,hero#2\n`);
    assert.strictEqual(p.jobs[1].deps[0].outputIndex, 1);
});
test('an input of the wrong kind is refused', () => {
    const p = plan(`id,workflow,prompt,image\nhero,${T2I},a dog,\nmove,${I2V},walks,hero\nmore,${EDIT},blue,move\nsaid,${EDIT},blue,file:clip.mp4\n`);
    assert.strictEqual(p.errors.length, 2, messages(p));
    assert.ok(/makes a video, and this input takes an image/.test(messages(p)));
    assert.ok(/"clip.mp4" is a video/.test(messages(p)));
    const t = plan(`id,workflow,image,prompt\ncap,${DESCRIBE},file:Woman.png,\nedit,${EDIT},cap,blue\n`);
    assert.ok(/makes a text/.test(messages(t)), messages(t));
});
test('a required input left empty, a missing file, a path out of the folder', () => {
    const p = plan(`workflow,prompt,image\n${EDIT},x,\n${EDIT},x,file:nope.png\n${EDIT},x,file:../secret.png\n${EDIT},x,file:C:/a.png\n`);
    assert.deepStrictEqual(p.errors.map(e => e.row), [2, 3, 4, 5], messages(p));
    assert.ok(/needs an image/.test(p.errors[0].message));
});
test('a reference to nothing, to itself, and a loop', () => {
    const p = plan(`id,workflow,prompt,image\na,${EDIT},x,ghost\nb,${EDIT},x,b\nc,${EDIT},x,d\nd,${EDIT},x,c\n`);
    assert.strictEqual(p.jobs.length, 0);
    assert.ok(/No row has the id "ghost"/.test(messages(p)));
    assert.ok(/its own result/.test(messages(p)));
    assert.ok(/loop: c → d|loop: d → c/.test(messages(p)), messages(p));
});
test('a row waiting on a broken row is blocked, not queued; the rest still plan', () => {
    const p = plan(`id,workflow,prompt,image\nhero,${T2I},x,file:Woman.png\nedit,${EDIT},blue,hero\nother,${T2I},y,\n`);
    assert.deepStrictEqual(p.blocked.map(b => [b.id, b.waitsOn]), [['edit', ['hero']]]);
    assert.deepStrictEqual(p.jobs.map(j => j.key), ['other']);
    assert.ok(/Nothing is queued/.test(p.summary));
});
test('job: an output of a job that exists', () => {
    const p = plan(`workflow,prompt,image\n${EDIT},x,job:aaaaaaaa\n${EDIT},x,job:aaaaaaaa#2\n${EDIT},x,job:bbbbbbbb\n${EDIT},x,job:cccccccc\n`);
    assert.strictEqual(p.jobs[0].deps[0].sourceJobId, JOBS['aaaaaaaa-1111-2222-3333-444444444444'].id);
    assert.deepStrictEqual(p.errors.map(e => e.row), [3, 4, 5], messages(p));
    assert.ok(/made 1 output of the kind this input takes, so there is no #2/.test(messages(p)), messages(p));
    assert.ok(/failed/.test(messages(p)));
});
test('job:…#2 counts the outputs of the kind the input takes, as the run does', () => {
    // A card that saves a clip and two stills: the first image is its second file.
    JOBS.mixed = { id: 'dddddddd-1111-2222-3333-444444444444', status: 'completed',
        outputs: [{ kind: 'video', filename: 'x.mp4' }, { kind: 'image', filename: 'a.png' }, { kind: 'image', filename: 'b.png' }] };
    try {
        const p = plan(`workflow,prompt,image\n${EDIT},x,job:dddddddd\n${EDIT},x,job:dddddddd#2\n${EDIT},x,job:dddddddd#3\n`);
        assert.deepStrictEqual(p.errors.map(e => e.row), [4], messages(p));
        assert.ok(/made 2 outputs of the kind/.test(messages(p)), messages(p));
    } finally { delete JOBS.mixed; }
});
test('file: stages an asset', () => {
    const p = plan(`workflow,prompt,image\n${EDIT},x,file:Woman.png\n`);
    assert.deepStrictEqual(p.jobs[0].assets, [{ paramKey: p.jobs[0].assets[0].paramKey, file: 'Woman.png' }]);
    assert.deepStrictEqual(p.jobs[0].deps, []);
});

// ---- copies
test('folder: one job per file of the right kind, in name order', () => {
    const p = plan(`id,workflow,prompt,image\nshot,${EDIT},x,folder:portraits/\n`);
    assert.deepStrictEqual(p.errors, [], messages(p));
    assert.deepStrictEqual(p.jobs.map(j => [j.key, j.assets[0].file]), [['shot.1', 'portraits/a.png'], ['shot.2', 'portraits/b.jpg']]);
    const none = plan(`workflow,video\nutility_seedvr2_hd_upscale,folder:portraits\n`);
    assert.ok(/has no video file/.test(messages(none)), messages(none));
});
test('a row fed by a row of several jobs makes one job for each, paired in order', () => {
    const p = plan(`id,workflow,prompt,image\nshot,${EDIT},x,folder:portraits\nmove,${I2V},walks,shot\none,${I2V},walks,shot.2\n`);
    assert.deepStrictEqual(p.errors, [], messages(p));
    const move = p.jobs.filter(j => j.id === 'move');
    assert.deepStrictEqual(move.map(j => j.deps[0].sourceKey), ['shot.1', 'shot.2']);
    assert.deepStrictEqual(p.jobs.filter(j => j.id === 'one').map(j => j.deps[0].sourceKey), ['shot.2']);
    const bad = plan(`id,workflow,prompt,image\nshot,${EDIT},x,folder:portraits\nmove,${I2V},walks,shot.3\n`);
    assert.ok(/no copy 3/.test(messages(bad)), messages(bad));
});
test('inputs of different widths cannot be paired', () => {
    const FLF = 'video_ltx2_5_flf2v';
    const p = plan(`id,workflow,prompt,image,image2\nkeys,${FLF},x,folder:portraits,folder:pair\n`);
    assert.ok(/cannot be paired: image 2, image2 3/.test(messages(p)), messages(p));
});
test('repeat times a folder: every file, every repeat', () => {
    const p = plan(`id,workflow,prompt,image,repeat,seed\nshot,${EDIT},x,folder:portraits,2,7\n`);
    assert.deepStrictEqual(p.jobs.map(j => [j.key, j.assets[0].file, j.paramValues[Object.keys(j.paramValues).find(k => /seed/.test(k))]]),
        [['shot.1', 'portraits/a.png', 7], ['shot.2', 'portraits/a.png', 8], ['shot.3', 'portraits/b.jpg', 7], ['shot.4', 'portraits/b.jpg', 8]]);
});

// ---- the plan as a whole
test('order: spreadsheet order, except where an input comes later', () => {
    const p = plan(`id,workflow,prompt,image\na,${T2I},x,\nb,${EDIT},y,c\nc,${T2I},z,\nd,${T2I},w,\n`);
    assert.deepStrictEqual(p.jobs.map(j => j.key), ['a', 'c', 'b', 'd']);
    assert.deepStrictEqual(p.jobs.map(j => j.order), [0, 1, 2, 3]);
});
test('no workflow column, an empty table, a row too wide', () => {
    assert.ok(/"workflow"/.test(plan('id,prompt\na,b\n').errors[0].message));
    assert.ok(/empty/.test(plan('\n\n').errors[0].message));
    const wide = plan(`workflow,prompt\n${T2I},a,b\n`);
    assert.ok(/needs quotes/.test(messages(wide)), messages(wide));
});

// ---- prepared inputs, "empty", the test suite's ids and columns
test('a prepared input: the steps travel with the file, and what they make is checked', () => {
    const p = plan(`workflow,prompt,image\n${EDIT},x,"file:clip.mp4 | frame(0) | crop(0, 0.16, 1, 0.91)"\n${EDIT},x,file:Woman.png | scale(0.3) | jpeg(40)\n`);
    assert.deepStrictEqual(p.errors, [], messages(p));
    assert.deepStrictEqual(p.jobs[0].assets[0].derive, [{ op: 'frame', index: 0 }, { op: 'crop', box: [0, 0.16, 1, 0.91] }]);
    assert.deepStrictEqual(p.jobs[1].assets[0].derive, [{ op: 'scale', factor: 0.3 }, { op: 'jpeg', quality: 40 }]);
    const bad = plan(`workflow,prompt,image\n${EDIT},x,"file:clip.mp4 | trim(0, 2)"\n${EDIT},x,file:clip.mp4 | scale(0.5)\n${EDIT},x,file:Woman.png | zoom(2)\n${EDIT},x,hero | scale(0.5)\nhero,${T2I},y,\n`);
    assert.ok(/prepared, is a video/.test(messages(bad)), messages(bad));
    assert.ok(/take a frame/.test(messages(bad)), messages(bad));
    assert.ok(/"zoom" is not an operation/.test(messages(bad)), messages(bad));
    assert.ok(/cannot be prepared yet/.test(messages(bad)), messages(bad));
    assert.ok(Object.prototype.hasOwnProperty.call(plan(`workflow,prompt,image\n${EDIT},x,file:Woman.png\n`).jobs[0].assets[0], 'derive') === false, 'a plain file has no steps');
});
test('a composite names its overlay, which must exist', () => {
    const p = plan(`workflow,prompt,image\n${EDIT},x,"file:Woman.png | composite(file:nope.webp, 0.1, 0.6, 0.3, 0.9)"\n`);
    assert.ok(/no file "nope.webp"/.test(messages(p)), messages(p));
});
test('"empty" leaves an optional input empty, and is refused on a required one', () => {
    const FLEX = 'video_pika_h3_flex_fl2va';
    const ok = plan(`workflow,prompt,image,image2\n${FLEX},x,file:Woman.png,empty\n`);
    assert.deepStrictEqual(ok.errors, [], messages(ok));
    assert.strictEqual(ok.jobs[0].emptyInputs.length, 1);
    const bad = plan(`workflow,prompt,image\n${EDIT},x,empty\n`);
    assert.ok(/cannot be left empty/.test(messages(bad)), messages(bad));
});
test('ids may start with a digit and hold @; a cell can name them', () => {
    const p = plan(`id,workflow,prompt,image\n3d_x@v1,${T2I},a,\nnext,${EDIT},b,3d_x@v1#2\n`);
    assert.deepStrictEqual(p.errors, [], messages(p));
    assert.deepStrictEqual(p.jobs[1].deps[0].sourceKey, '3d_x@v1');
});
test('the test suite columns: read past by a batch, kept for the suite', () => {
    const p = plan(`id,workflow,stage,caption,keepRuntime,prompt\nhero,${T2I},1 — Pictures,"A door, red",yes,x\n`);
    assert.deepStrictEqual(p.errors, [], messages(p));
    assert.deepStrictEqual(p.jobs[0].cells, { stage: '1 — Pictures', caption: 'A door, red', keepRuntime: 'yes' });
    assert.deepStrictEqual(p.jobs[0].setKeys, ['prompt_117'], 'only what the row set, not the defaults');
    assert.ok(/keepRuntime is yes or no/.test(messages(plan(`workflow,keepRuntime,prompt\n${T2I},maybe,x\n`))));
});

// ---- the review of 2026-12-30
test('a row can give its second kind of output: the Idol card saves a film and a 3D model', () => {
    const table = (use) => planBatch(`id,workflow,image,model3d,video\nbody,3d_idol_image_to_gaussian_splat,file:a.png,,\n${use}`, registry, env);
    const mesh = table('skin,3d_mesh_uv_unwrap,,body,');
    assert.ok(!/this input takes/.test(messages(mesh)), messages(mesh));
    const wrong = table('up,utility_seedvr2_4k_upscale,body,,');
    assert.ok(/makes a video and a 3D model, and this input takes an image/.test(messages(wrong)), messages(wrong));
});
test('"prompt" fills the box the card reads, not the one its AI switch leaves off', () => {
    for (const s of registry.summaries({ includeUnavailable: false, includeHidden: false })) {
        const ps = params(s.id).filter(p => p.enabled !== false);
        const target = columnTarget('prompt', ps);
        const sw = target?.disabledWhen && ps.find(p => p.key === target.disabledWhen.param);
        assert.ok(!sw || sw.default !== target.disabledWhen.equals, `${s.id}: "prompt" fills ${target?.key}, which is switched off by default`);
    }
});
test('a comment with a comma in it is a sentence, not a row that does not run', () => {
    const csv = require('fs').readFileSync(path.join(__dirname, 'fixtures', 'example.csv'), 'utf8');
    assert.deepStrictEqual(planBatch(csv, registry, env).warnings.filter(w => /begins with "#"/.test(w.message)), [], 'the documented example');
});

// ---- the card list the editor builds rows from
test('describeCards: every column it offers is one the planner reads the same way', () => {
    const { describeCards } = require('./batchPlan');
    const cards = describeCards(registry);
    assert.ok(cards.length >= 70, `${cards.length} cards`);
    for (const c of cards) {
        const ps = params(c.id).filter(p => p.enabled !== false);
        for (const i of c.inputs) {
            assert.strictEqual(columnTarget(i.column, ps)?.key, i.key, `${c.id}: column ${i.column}`);
        }
        if (c.prompt) assert.strictEqual(columnTarget('prompt', ps)?.key, c.prompt.key, `${c.id}: prompt`);
        for (const s of c.settings) assert.strictEqual(columnTarget(s.key, ps)?.key, s.key, `${c.id}: setting ${s.key}`);
        const keys = [c.prompt?.key, c.negative?.key, c.seed?.key, ...c.inputs.map(i => i.key), ...c.settings.map(s => s.key)].filter(Boolean);
        assert.strictEqual(new Set(keys).size, keys.length, `${c.id}: a field offered twice`);
    }
    const edit = cards.find(c => c.id === EDIT);
    assert.deepStrictEqual(edit.inputs.map(i => [i.column, i.kind, i.required]), [['image', 'image', true]]);
    assert.strictEqual(cards.find(c => c.id === T2I).produces, 'image');
    const flf = cards.find(c => c.id === 'video_ltx2_5_flf2v');
    assert.deepStrictEqual(flf.inputs.map(i => i.column), ['image', 'image2']);
});
test('describeCards: each card carries its model, summary and description, as its meta says', () => {
    const { describeCards } = require('./batchPlan');
    const cards = describeCards(registry);
    const fs = require('fs');
    const meta = (id) => JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'workflows', id, `${id}.meta.json`), 'utf8'));
    const t2i = cards.find(c => c.id === T2I);
    const m = meta(T2I);
    assert.strictEqual(t2i.name, m.name);
    assert.ok(t2i.summary && t2i.summary === m.summary, 'summary');
    assert.ok(t2i.description && t2i.description === m.description, 'description');
    // The Batches tab shows them for every card: none comes without.
    const bare = cards.filter(c => !c.name || !c.summary || !c.description).map(c => c.id);
    assert.deepStrictEqual(bare, [], `cards without a model name, summary or description: ${bare.join(', ')}`);
});
test('a row written from the card list plans with no error', () => {
    const { describeCards } = require('./batchPlan');
    const t2i = describeCards(registry).find(c => c.id === T2I);
    const steps = t2i.settings.find(s => s.key === 'steps_107');
    const p = plan(`id,workflow,prompt,${steps.key}\nhero,${t2i.id},a red door,${steps.max}\n`);
    assert.deepStrictEqual(p.errors, [], messages(p));
});

// ---- what the review of 2026-12-30 found
// Every input of a card filled with a file, so a test can look at its settings.
const anyFile = { ...env, assetExists: () => true };
const FILE_OF = { image: 'a.png', video: 'a.mp4', audio: 'a.wav', model3d: 'a.glb', mask: 'a.png' };
function row(id, cells) {
    const { describeCards } = require('./batchPlan');
    const card = describeCards(registry).find(c => c.id === id);
    const all = { workflow: id, ...Object.fromEntries(card.inputs.map(i => [i.column, `file:${FILE_OF[i.kind] || 'a.png'}`])), ...cells };
    return planBatch(`${Object.keys(all).join(',')}\n${Object.values(all).map(v => `"${v}"`).join(',')}\n`, registry, anyFile);
}
test('a sign and a decimal point count when a choice is matched', () => {
    const yaw = (v) => row('3d_ultratex_texture_3d_model', { createcamerainfo_yaw_300: v });
    for (const [typed, want] of [['-45', '-45'], ['-45\u00b0', '-45'], ['\u221245', '-45'], ['45\u00b0', '45'], ['0\u00b0', '0']]) {
        const p = yaw(typed);
        assert.deepStrictEqual(p.errors, [], messages(p));
        assert.strictEqual(p.jobs[0].paramValues.createcamerainfo_yaw_300, want, typed);
    }
    const svg = (v) => row('utility_unlimited_svg_image_to_svg', { unlimitedsvg_imagetosvg_temperature_3: v });
    assert.strictEqual(svg('0,6').jobs[0].paramValues.unlimitedsvg_imagetosvg_temperature_3, '0.6', 'a decimal comma');
    assert.ok(/not one of the choices/.test(messages(svg('06'))), '"06" is not 0.6');
});
test('"1,280" is asked about, not read as 1.28', () => {
    const steps = 'steps_107';
    const p = plan(`workflow,prompt,${steps}\n${T2I},x,"1,280"\n`);
    assert.ok(/can be read two ways: write 1280 or 1\.280/.test(messages(p)), messages(p));
});
test('a card that makes an SVG says so, and a picture input refuses it', () => {
    const p = plan(`id,workflow,prompt,image\nart,utility_unlimited_svg_image_to_svg,,file:Woman.png\nlook,${EDIT},x,art\n`);
    assert.ok(/an SVG drawing/.test(messages(p)), messages(p));
});
test('a card with two seeds: the second is a setting, the first has the seed column', () => {
    const id = 'video_ltx2_5_systms_talking_portrait';
    const ok = row(id, { seed: '7', systmsposeambientface_seed_9960: '11' });
    assert.deepStrictEqual(ok.errors, [], messages(ok));
    assert.strictEqual(ok.jobs[0].paramValues.randomnoise_noise_seed_4832, 7);
    assert.strictEqual(ok.jobs[0].paramValues.systmsposeambientface_seed_9960, 11);
    assert.ok(/Use the "seed" column/.test(messages(row(id, { randomnoise_noise_seed_4832: '7' }))));
});
test('prose for a card that wants a JSON caption warns, as a storyboard does', () => {
    const p = plan('workflow,prompt\nimage_ideogram4_t2i,a red door\n');
    assert.ok(p.warnings.some(w => w.row === 2 && w.column === 'prompt' && /JSON caption/.test(w.message)), JSON.stringify(p.warnings));
    const json = plan('workflow,prompt\nimage_ideogram4_t2i,"{""a"": 1}"\n');
    assert.ok(!json.warnings.some(w => /JSON caption/.test(w.message)), JSON.stringify(json.warnings));
});
test('what a table says and does not do is a warning', () => {
    const p = plan(`id,workflow,prompt,\nhero,${T2I},a red door,30\n#hero2,${T2I},a blue door,\n# a note,,,\n`);
    assert.deepStrictEqual(p.errors, [], messages(p));
    assert.deepStrictEqual(p.warnings.map(w => w.row).sort(), [2, 3], JSON.stringify(p.warnings));
    assert.ok(p.warnings.some(w => /Column 4 has no name/.test(w.message)));
    assert.ok(p.warnings.some(w => /comment: it names a workflow/.test(w.message)));
    const lost = plan(`workflow,prompt\n${T2I},un caf\ufffd\n`);
    assert.ok(lost.warnings.some(w => /letters of this cell were lost/.test(w.message)), JSON.stringify(lost.warnings));
});
test('an error added after planning changes the summary', () => {
    const p = plan(`workflow,prompt\n${T2I},a red door\n`);
    assert.ok(/^1 job from 1 row/.test(p.summary), p.summary);
    p.errors.push({ row: 2, column: 'image', message: 'too large' });
    assert.ok(/^1 problem\. Nothing is queued/.test(p.summary), p.summary);
});
test('a name that says more than a card\'s id is refused, naming the card', () => {
    const p = plan('workflow,prompt\nimage_moss_image_t2i_distilled,x\n');
    assert.ok(/Did you mean "image_moss_image_t2i"\?/.test(messages(p)), messages(p));
});
test('a file saved by Excel in the Windows alphabet, or as Unicode text, keeps its accents', () => {
    const { decodeText } = require('./csv');
    const text = 'id;prompt\nh;\u00c9t\u00e9, caf\u00e9 \u2019';
    const windows = Buffer.from([...text].map(c => (c === '\u2019' ? 0x92 : c.charCodeAt(0))));
    assert.strictEqual(decodeText(windows), text, 'windows-1252');
    assert.strictEqual(decodeText(Buffer.from(text, 'utf8')), text, 'utf-8');
    assert.strictEqual(decodeText(Buffer.from('\ufeff' + text, 'utf8')), text, 'utf-8 with its mark');
    assert.strictEqual(decodeText(Buffer.from('\ufeff' + text, 'utf16le')), text, 'utf-16');
    assert.strictEqual(decodeText(Buffer.from('\ufeff' + text, 'utf16le').swap16()), text, 'utf-16, the other way round');
});

// ---- the assets folder on disk
test('assetEnv: names stay inside the assets folder', () => {
    const fs = require('fs');
    const os = require('os');
    const { assetEnv } = require('./assetEnv');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-batch-'));
    try {
        const root = path.join(tmp, 'assets');
        fs.mkdirSync(path.join(root, 'shots'), { recursive: true });
        fs.writeFileSync(path.join(root, 'a.png'), 'x');
        fs.writeFileSync(path.join(root, 'shots', 'b.png'), 'x');
        fs.writeFileSync(path.join(root, 'scene.txt'), '﻿line one\r\nline two\r\n');
        fs.writeFileSync(path.join(tmp, 'outside.txt'), 'secret');
        const e = assetEnv(root);
        assert.strictEqual(e.assetExists('a.png'), true);
        assert.strictEqual(e.assetExists('shots/b.png'), true);
        assert.strictEqual(e.assetExists('shots'), false, 'a folder is not a file');
        assert.strictEqual(e.assetExists('../outside.txt'), false);
        assert.strictEqual(e.assetExists(path.join(tmp, 'outside.txt')), false);
        assert.strictEqual(e.readText('../outside.txt'), null);
        assert.strictEqual(e.readText('scene.txt'), 'line one\nline two');
        assert.deepStrictEqual(e.listAssets('shots'), ['b.png']);
        assert.deepStrictEqual(e.listAssets(null).sort(), ['a.png', 'scene.txt']);
        assert.strictEqual(e.listAssets('..'), null);
        assert.strictEqual(assetEnv(null).assetExists('a.png'), false, 'no assets folder set: nothing exists');
        const kindOf = (n) => (/\.png$/.test(n) ? 'image' : /\.txt$/.test(n) ? 'text' : null);
        const cat = e.catalog({ classify: kindOf });
        assert.deepStrictEqual(cat.files.map(f => f.path), ['a.png', 'scene.txt', 'shots/b.png']);
        assert.deepStrictEqual(cat.folders, [{ path: 'shots', counts: { image: 1 } }]);
        assert.strictEqual(e.catalog({ classify: kindOf, maxFiles: 1 }).truncated, true, 'the cap says it was hit');
        assert.deepStrictEqual(assetEnv(null).catalog().files, []);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

console.log(`batchPlan: ${passed} ok${process.exitCode ? ', with failures' : ''}`);
