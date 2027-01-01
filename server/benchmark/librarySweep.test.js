const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The sweep's own logic, without a GPU: what it refuses, how it finds the outputs
// of the run it just did, what it preserves, and how it attributes the models
// ComfyUI opened. The actual rendering is a two-hour run on real hardware and is
// not something a test can stand in for — so these pin the parts that decide
// whether that run's REPORT is trustworthy.

const { LibrarySweep } = require('./librarySweep');

let pass = 0;
const ok = (what, cond) => { assert.ok(cond, what); pass++; console.log(`  ok  ${what}`); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-sweep-'));
const root = path.join(tmp, 'ComfyUI');
const outDir = path.join(root, 'output');
fs.mkdirSync(path.join(outDir, 'audio'), { recursive: true });
// ★ Never server/data. A sweep writes a `…-latest.json` that the report route
// serves, so a test writing there publishes a fixture as this machine's last
// real sweep — which is exactly what happened before dataDir was injectable.
const dataDir = path.join(tmp, 'data');

const entry = (id, extra = {}) => ({
    id, apiWorkflow: { 1: { class_type: 'KSampler' } },
    summary: { name: id, category: 't2i' }, meta: {}, effective: { exposedParameters: [] },
    ...extra,
});

function make({ mode = 'admin', calibrator = {}, entries = [entry('a'), entry('b')] } = {}) {
    const written = [];
    const registry = {
        list: () => entries,
        get: (id) => entries.find(e => e.id === id),
        writeRuntime: (id, rt) => written.push({ id, rt }),
    };
    const sweep = new LibrarySweep({
        registry,
        calibrator: () => calibrator,
        config: () => ({ comfy_ui: { root_path: root, output_dir: outDir } }),
        mode: () => mode,
        dataDir,
    });
    return { sweep, written, registry };
}

// ★★ No test may reach the real ComfyUI. The sweep asks `/history` for text outputs
// and `/system_stats` for the machine block, and on a rig where ComfyUI is running
// those calls SUCCEEDED — so a fixture bundle silently inherited the live
// instance's last caption, and the no-output assertion failed with a result that
// had nothing to do with the code under test. Every block that wants a history
// response stubs it explicitly; everything else gets nothing.
const _realFetch = global.fetch;
global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });

(async () => {
    console.log('\nwhat it refuses');
    {
        // ★ The refusal that matters: a sweep holds the GPU for ~2 h and restarts
        // ComfyUI whenever the next bundle needs a different perf flag. Either
        // would break a class mid-booking.
        const { sweep } = make({ mode: 'student' });
        const r = await sweep.start();
        ok('refuses while the rig is serving students', r.ok === false && /serving students/.test(r.error));
        ok('...and says what to do about it', /admin mode/.test(r.error));
    }
    {
        const { sweep } = make({ calibrator: null });
        const r = await sweep.start();
        ok('refuses with no ComfyUI backend', r.ok === false);
    }
    {
        const { sweep } = make({ entries: [] });
        const r = await sweep.start();
        ok('refuses when there is nothing to run', r.ok === false && /no workflows/.test(r.error));
    }
    {
        const { sweep } = make({ entries: [entry('x'), { id: 'y', summary: {} }] });
        const r = await sweep.start({ ids: ['y'] });
        ok('a bundle with no api.json is not runnable, so a sweep of only that is refused',
            r.ok === false);
        sweep.stop();
    }

    console.log('\nfinding the outputs of the run it just did');
    {
        const { sweep } = make();
        const since = Date.now();
        // What the benchmark stamps on every save node, including subfolders.
        fs.writeFileSync(path.join(outDir, 'bench_a_123_00001_.png'), Buffer.alloc(40));
        fs.writeFileSync(path.join(outDir, 'audio', 'bench_a_123_00001_.flac'), Buffer.alloc(40));
        // Another bundle's file, and one from an earlier sweep.
        fs.writeFileSync(path.join(outDir, 'bench_b_999_00001_.png'), Buffer.alloc(40));
        const old = path.join(outDir, 'bench_a_000_00001_.png');
        fs.writeFileSync(old, Buffer.alloc(40));
        fs.utimesSync(old, new Date(since - 600000), new Date(since - 600000));

        const found = await sweep._describeOutputs('a', since);
        const names = found.map(f => f.file).sort();
        ok('finds this bundle\'s outputs, including in a subfolder',
            names.includes('bench_a_123_00001_.png') && names.includes('audio/bench_a_123_00001_.flac'));
        ok('does not credit another bundle\'s output to it',
            !names.some(n => n.includes('bench_b_')));
        // ★ Without the mtime guard a previous sweep's files would be reported as
        // this run's, so a bundle that produced nothing would look fine.
        ok('does not credit an earlier run\'s file to this one',
            !names.some(n => n.includes('bench_a_000')));
        ok('reports a path relative to the output dir, with forward slashes',
            names.every(n => !n.includes('\\') && !path.isAbsolute(n)));
    }
    {
        const { sweep } = make();
        const found = await sweep._describeOutputs('nothing_ran', Date.now());
        ok('a bundle that produced nothing returns an empty list, not a throw', found.length === 0);
    }
    {
        // ★ Found in the first real sweep's files: several bundle ids are prefixes
        // of others, so a bare startsWith gave the shorter bundle the longer one's
        // picture — the plain Bernini editing row was shown holding the reference
        // row's output. The match is anchored on the timestamp that follows the id.
        const { sweep } = make();
        const since = Date.now();
        fs.writeFileSync(path.join(outDir, 'bench_edit_1700000000001_00001_.png'), Buffer.alloc(40));
        fs.writeFileSync(path.join(outDir, 'bench_edit_with_reference_1700000000002_00001_.png'), Buffer.alloc(40));
        const shortId = (await sweep._describeOutputs('edit', since)).map(f => f.file);
        const longId = (await sweep._describeOutputs('edit_with_reference', since)).map(f => f.file);
        ok('a bundle whose id prefixes another does not claim its output',
            shortId.length === 1 && shortId[0].includes('bench_edit_1700000000001'));
        ok('...and the longer id still finds its own',
            longId.length === 1 && longId[0].includes('with_reference'));
    }

    console.log('\nwhat a sweep must not quietly overwrite');
    {
        // PiD's progress bar counts tiles, so its automatic split under-reports the
        // warm time — its runtime.json says source:'manual' for that reason.
        const manual = { estimatedDurationSec: 18, source: 'manual' };
        const entries = [entry('pid', { runtimes: [manual] }), entry('normal', { runtimes: [{ source: 'benchmark' }] })];
        const calibrated = [];
        const calibrator = {
            calibrate: async (id) => {
                calibrated.push(id);
                return { estimatedDurationSec: 8, coldDurationSec: 9, source: 'benchmark' };
            },
        };
        const { sweep, written } = make({ entries, calibrator });
        const r = await sweep.start();
        ok('starts when admin and runnable', r.ok === true && r.total === 2);
        // wait for the (fast, stubbed) run to finish
        for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) {
            await new Promise(res => setTimeout(res, 20));
        }
        const st = sweep.status();
        ok('ran every bundle', calibrated.length === 2);
        ok('finished', st.state === 'done');
        const restored = written.filter(w => w.id === 'pid' && w.rt.source === 'manual');
        ok('a hand-measured runtime is put back after the sweep recalibrates over it',
            restored.length === 1 && restored[0].rt.estimatedDurationSec === 18);
        ok('...and says so in the row',
            st.results.find(x => x.id === 'pid').runtimeKept);
        ok('a benchmark runtime is left as the sweep measured it',
            !written.some(w => w.id === 'normal'));
        ok('the summary counts what ran', st.summary.ran === 2 && st.summary.succeeded === 2);
        // Written as the sweep goes, not once at the end: a two-hour run that is
        // interrupted must still leave behind what it learned.
        const written2 = fs.readdirSync(dataDir).filter(n => n.startsWith('library-sweep-'));
        ok('a report file was written, and a latest pointer beside it',
            written2.some(n => n.endsWith('.jsonl')) && written2.includes('library-sweep-latest.json'));
        const lines = fs.readFileSync(path.join(dataDir, written2.find(n => n.endsWith('.jsonl'))), 'utf8')
            .trim().split('\n').map(JSON.parse);
        ok('...with one line per bundle plus a start and a summary',
            lines[0].type === 'start' && lines.filter(l => l.type === 'bundle').length === 2
            && lines[lines.length - 1].type === 'summary');
        ok('and the machine context is recorded up front, not only at the end',
            Object.prototype.hasOwnProperty.call(lines[0], 'machine'));
        // ★ The planned ids, not only their count: a rescue of an interrupted run
        // tells "planned but never reached" (offered again) from "never planned".
        ok('the start line names the bundles the run planned',
            Array.isArray(lines[0].ids) && lines[0].ids.length === lines[0].bundles
            && lines[0].ids.length === 2);
    }

    console.log('\na failing bundle does not stop the sweep');
    {
        const entries = [entry('boom'), entry('fine')];
        const calibrator = {
            calibrate: async (id) => {
                if (id === 'boom') throw new Error('Prompt rejected: missing node');
                return { estimatedDurationSec: 5 };
            },
        };
        const { sweep } = make({ entries, calibrator });
        await sweep.start();
        for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) {
            await new Promise(res => setTimeout(res, 20));
        }
        const st = sweep.status();
        ok('both bundles are reported', st.results.length === 2);
        ok('the failure is recorded with its reason',
            st.results.find(x => x.id === 'boom').ok === false
            && /missing node/.test(st.results.find(x => x.id === 'boom').error));
        ok('the one after it still ran', st.results.find(x => x.id === 'fine').ok === true);
        ok('the summary separates the two', st.summary.failed === 1 && st.summary.succeeded === 1);
        // ★ A bundle that "succeeded" with no output is its own failure class: the
        // rig has shipped bundles that reported success and saved nothing usable.
        // Only the one that SUCCEEDED counts here: a failure is already its own
        // category, and double-counting it would inflate the suspect-output tile.
        ok('a success with no output file is counted as such, and a failure is not double-counted',
            st.summary.noOutput === 1);
    }

    console.log('\nattributing opened weights to the bundle that opened them');
{
    // ★★ The bug the first re-run exposed within one bundle. The access log is
    // append-only and its name index keeps each weight's EARLIEST sighting, so
    // "names after minus names before" reports only weights never loaded on this
    // machine before — nearly nothing on a second sweep. A bundle the previous
    // sweep credited with 5 models reported 0. Worse, that reads downstream as
    // "the sweep found no reason to keep this", which is the dangerous direction.
    const { namesOpenedBetween, invalidateAccessLog, readAccessLog } = require('../workflows/modelAccessLog');
    const logRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-acc-'));
    const now = Math.floor(Date.now() / 1000);
    fs.writeFileSync(path.join(logRoot, 'comfyq_model_access.jsonl'), [
        { path: 'C:/m/untouched.safetensors', at: now - 10000, how: 'load' },
        { path: 'C:/m/shared_vae.safetensors', at: now - 10000, how: 'load' },  // seen long ago
        { path: 'C:/m/shared_vae.safetensors', at: now - 30, how: 'load' },     // AND in this run
        { path: 'C:/m/fresh_unet.safetensors', at: now - 20, how: 'load' },
        'not json at all',                                                      // a torn tail
    ].map(o => (typeof o === 'string' ? o : JSON.stringify(o))).join('\n') + '\n');
    invalidateAccessLog();

    const win = namesOpenedBetween(logRoot, (now - 60) * 1000, (now + 5) * 1000);
    ok('a weight loaded again in this window IS credited to it',
        win.includes('shared_vae.safetensors'));
    ok('a weight loaded for the first time is credited too',
        win.includes('fresh_unet.safetensors'));
    ok('a weight nobody touched in the window is NOT credited',
        !win.includes('untouched.safetensors'));
    // the approach this replaced, kept as the contrast that justifies it
    const diff = [...readAccessLog(logRoot).byName.keys()]
        .filter(n => !new Set(['untouched.safetensors', 'shared_vae.safetensors']).has(n));
    ok('...where a set difference would have missed the re-loaded one entirely',
        !diff.includes('shared_vae.safetensors'));
    ok('a torn line costs one entry, not the whole log', win.length === 2);
    ok('no log at all gives an empty list rather than a throw',
        namesOpenedBetween(path.join(tmp, 'nowhere'), 0, Date.now()).length === 0);
    fs.rmSync(logRoot, { recursive: true, force: true });
}

console.log('\nthe perf diagnostic has to work for the bundles that need it');
{
    // ★★ This branch is only REACHABLE when a bundle declares a flag, because
    // Array.prototype.filter never invokes its callback on an empty array. The
    // original code called `flagsFromArgv(argv).includes(k)` — flagsFromArgv returns
    // an OBJECT — so it raised a TypeError and the whole perf record was abandoned,
    // silently, for exactly the five bundles whose documented failure mode is a black
    // image. 56 bundles recorded it fine, which is why it looked healthy.
    const calibrator = { calibrate: async () => ({ estimatedDurationSec: 5 }) };
    const declaring = [entry('masked', { meta: { requirements: { disabledPerfFlags: ['use_sage_attention'] } } })];

    const unmasked = make({ entries: declaring, calibrator });
    unmasked.sweep._systemInfo = async () => ({ argv: ['--listen', '--use-sage-attention', '--fast'] });
    await unmasked.sweep.start();
    for (let i = 0; i < 100 && unmasked.sweep.status().state === 'running'; i++) {
        await new Promise(res => setTimeout(res, 20));
    }
    const bad = unmasked.sweep.status().results[0];
    ok('a bundle that declares a flag still records a perf block', !!bad.perf);
    ok('...naming what it disowns', (bad.perf.bundleDisables || []).join() === 'use_sage_attention');
    ok('...and catching the flag that was NOT masked', (bad.perf.notMasked || []).join() === 'use_sage_attention');
    ok('...with the cause stated in words', /use_sage_attention/.test(bad.cause || ''));

    const fine = make({ entries: declaring, calibrator });
    fine.sweep._systemInfo = async () => ({ argv: ['--listen', '--fast'] });
    await fine.sweep.start();
    for (let i = 0; i < 100 && fine.sweep.status().state === 'running'; i++) {
        await new Promise(res => setTimeout(res, 20));
    }
    const good = fine.sweep.status().results[0];
    ok('a correctly masked flag is not reported as unmasked', (good.perf.notMasked || []).length === 0);
    ok('...and no cause is invented', !good.cause);
}

console.log('\na failure must still say what it was fed, and why it broke');
{
    // Found on the first real sweep: the two bundles that failed carried no prompt,
    // no params and no input paths, because ingredients were captured only in the
    // success branch — backwards, since a failure is when you need them most.
    const err = Object.assign(new Error('aimdo memory compile error'), {
        traceback: 'Traceback (most recent call last):\n  File "nodes.py", line 1596\n  RuntimeError: aimdo memory compile error',
        exceptionType: 'RuntimeError',
        failedNode: '42 (KSampler)',
    });
    const calibrator = {
        calibrate: async () => { throw err; },
        lastRunDetails: () => ({
            workflowId: 'boom',
            paramValues: { seed: 7 },
            media: { image: { source: 'J:/_assets/Woman.png', staged: 'comfyq_x.png', how: 'resolved from the assets dir' } },
        }),
    };
    const entries = [entry('boom', {
        effective: { exposedParameters: [
            { key: 'image', label: 'Source image', type: 'image', nodeId: '1', field: 'image' },
            { key: 'seed', label: 'Seed', type: 'number', nodeId: '2', field: 'seed' },
        ] },
        apiWorkflow: { 1: { class_type: 'LoadImage', inputs: {} }, 2: { class_type: 'KSampler', inputs: { seed: 1 } } },
    })];
    const { sweep } = make({ entries, calibrator });
    await sweep.start();
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) {
        await new Promise(res => setTimeout(res, 20));
    }
    const r = sweep.status().results[0];
    ok('a failed bundle records its ingredients', (r.ingredients || []).length === 2);
    ok('...including the asset path it was actually fed',
        r.ingredients.find(g => g.key === 'image')?.sourcePath === 'J:/_assets/Woman.png');
    ok('the traceback is kept, not just the one-line message', /malloc|nodes\.py/.test(r.traceback || ''));
    ok('...with the failing node and exception type', r.failedNode === '42 (KSampler)' && r.exceptionType === 'RuntimeError');
}

console.log('\na card that names a file this drive lacks is skipped, not failed');
{
    // The gauge refuses it (2026-12-30); a report that calls the card broken would be wrong.
    const err = Object.assign(new Error('"face.png", which is not in J:/_assets'), { missingInput: true });
    const { sweep, written } = make({ entries: [entry('face')], calibrator: { calibrate: async () => { throw err; } } });
    await sweep.start();
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    const r = sweep.status().results[0];
    ok('it is marked skipped, with the reason', r.skipped === true && /^skipped — .*face\.png/.test(r.error));
    ok('and no figure is written', written.length === 0);
}

console.log('\na seed the suite named is the seed that ran, and one it did not name says so');
{
    // Since 2026-11-06 a suite run keeps its seeds, so an example can be repeated.
    const { sweep } = make({ entries: [entry('one')], calibrator: { calibrate: async () => ({}) } });
    const e = entry('s', {
        effective: { exposedParameters: [
            { key: 'ksampler_seed_3', label: 'Seed', type: 'number', nodeId: '3', field: 'seed' },
            { key: 'seed_9', label: 'Other seed', type: 'number', nodeId: '9', field: 'seed' },
            { key: 'prompt_6', label: 'Prompt', type: 'textarea', nodeId: '6', field: 'text' },
            { key: 'steps_3', label: 'Steps', type: 'number', nodeId: '3', field: 'steps' },
        ] },
        apiWorkflow: { 3: { class_type: 'KSampler', inputs: { seed: 1, steps: 20 } }, 6: { class_type: 'CLIPTextEncode', inputs: { text: 'x' } } },
    });
    const rows = sweep._ingredients(e, {
        paramValues: { ksampler_seed_3: 123456, seed_9: 777, prompt_6: 'a lighthouse' },
        suiteKeys: ['ksampler_seed_3', 'prompt_6'],
    });
    const by = Object.fromEntries(rows.map(r => [r.key, r]));
    ok('a seed the suite chose says so', by.ksampler_seed_3.from === 'the test suite');
    ok('...and carries the value that ran', by.ksampler_seed_3.value === 123456);
    ok('a seed drawn for the run says calibration', by.seed_9.from === 'calibration' && by.seed_9.value === 777);
    ok('a prompt the suite named still says the test suite', by.prompt_6.from === 'the test suite');
    ok('an untouched field still says the graph default', by.steps_3.from === 'the graph default' && by.steps_3.value === 20);
}

console.log('\nclearing the results, because a half report is worse than none');
{
    const calibrator = { calibrate: async () => ({ estimatedDurationSec: 5 }) };
    const { sweep } = make({ entries: [entry('one')], calibrator });
    await sweep.start();
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) {
        await new Promise(res => setTimeout(res, 20));
    }
    ok('a finished sweep leaves a report on disk',
        fs.readdirSync(dataDir).some(n => n.startsWith('library-sweep-')));
    const out = sweep.clear();
    ok('clear removes the report files', out.ok && out.removed >= 1);
    ok('...and forgets the in-memory run', sweep.status() === null);
    ok('...and leaves nothing behind in the data dir',
        !fs.readdirSync(dataDir).some(n => n.startsWith('library-sweep-')));
    ok('clearing again is harmless', sweep.clear().ok === true);
}

console.log('\na sweep that is stopping is still running');
{
    // ★ stop() lets the loop finish the workflow it is on. A start in that window
    // reset the cancel flag and swapped the run under the old loop, which carried
    // on with its own bundles into the new run beside the new loop.
    let release = null;
    const calibrator = { calibrate: () => new Promise(res => { release = () => res({ estimatedDurationSec: 5 }); }) };
    const { sweep } = make({ entries: [entry('one'), entry('two')], calibrator });
    await sweep.start();
    for (let i = 0; i < 100 && !release; i++) await new Promise(res => setTimeout(res, 5));
    ok('stop is accepted mid-bundle', sweep.stop().ok === true && sweep.status().state === 'stopping');
    const again = await sweep.start();
    ok('a start while it is stopping is refused, and says why', again.ok === false && /still finishing/.test(again.error));
    ok('...and so is clear', sweep.clear().ok === false);
    release();
    for (let i = 0; i < 100 && sweep.status().state === 'stopping'; i++) await new Promise(res => setTimeout(res, 10));
    ok('the stopped sweep ran only the bundle it was on', sweep.status().state === 'stopped' && sweep.status().results.length === 1);
    sweep.clear();
}

console.log('\nthe newer seed shapes are labelled calibration too');
{
    // A primitive seed (`seed_7` on `7.value`, the 360 panorama) and one inside a
    // widget group (`sampling_mode.seed`, the Gemma captioners) were read as the
    // suite's or the graph's — while calibration had replaced them.
    const { sweep } = make({ entries: [entry('one')], calibrator: { calibrate: async () => ({}) } });
    const e = entry('s', {
        effective: { exposedParameters: [
            { key: 'seed_7', label: 'Seed', type: 'number', nodeId: '7', field: 'value' },
            { key: 'seed_1', label: 'Seed', type: 'number', nodeId: '1', field: 'sampling_mode.seed' },
        ] },
        apiWorkflow: { 7: { class_type: 'PrimitiveInt', inputs: { value: 360001 } }, 1: { class_type: 'TextGenerate', inputs: { 'sampling_mode.seed': 0 } } },
    });
    const rows = sweep._ingredients(e, { paramValues: { seed_7: 111, seed_1: 222 }, suiteKeys: ['seed_1'] });
    const by = Object.fromEntries(rows.map(r => [r.key, r]));
    ok('a primitive seed is labelled calibration', by.seed_7.from === 'calibration' && by.seed_7.value === 111);
    ok('a seed in a widget group the suite named says so', by.seed_1.from === 'the test suite' && by.seed_1.value === 222);
}

console.log('\na long prompt is recorded whole');
{
    // ★ Examples are replayed from these rows. A prompt cut at 2000 characters
    // replayed as a different picture (Ideogram, 2026-11-09).
    const { sweep } = make({ entries: [entry('one')], calibrator: { calibrate: async () => ({}) } });
    const e = entry('p', {
        effective: { exposedParameters: [{ key: 'prompt_1', label: 'Prompt', type: 'textarea', nodeId: '1', field: 'text' }] },
        apiWorkflow: { 1: { class_type: 'CLIPTextEncode', inputs: { text: 'short default' } } },
    });
    const long = 'a'.repeat(2579);
    const [row] = sweep._ingredients(e, { paramValues: { prompt_1: long }, suiteKeys: ['prompt_1'] });
    ok('all 2579 characters, no truncated marker', row.value === long && row.truncated === undefined);
    const [huge] = sweep._ingredients(e, { paramValues: { prompt_1: 'b'.repeat(70000) }, suiteKeys: ['prompt_1'] });
    ok('only a pathological value is cut, and says so', huge.truncated === 70000 && huge.value.length < 70000);
}

console.log('\na sweep holds the calibrator from its first bundle to its last');
{
    const log = [];
    let held = null;
    const calibrator = {
        reserve: (by) => { held = { by, release: () => { log.push('release'); held = null; } }; log.push(`reserve:${by}`); return held; },
        calibrate: async (id, opts) => { log.push(`${id}:${opts.reservation && opts.reservation === held ? 'held' : 'NOT HELD'}`); return { estimatedDurationSec: 5 }; },
    };
    const { sweep } = make({ entries: [entry('one'), entry('two')], calibrator });
    await sweep.start();
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    await new Promise(res => setTimeout(res, 20));
    ok('every bundle is calibrated under the sweep\'s reservation, released at the end',
        log.join(' ') === 'reserve:the library sweep one:held two:held release');
    sweep.clear();
}

console.log('\na suite run tells the calibrator where it writes derived inputs');
{
    // ★ With --data-dir the derived inputs land outside server/data, and the
    // calibrator refused every one of them and fed the run a random asset.
    let seen = null;
    const calibrator = { calibrate: async (id, opts) => { seen = opts; return { estimatedDurationSec: 5 }; } };
    const { sweep } = make({ entries: [entry('one')], calibrator });
    await sweep.start({ suite: { name: 't', runs: [{ workflow: 'one', stage: 'S', params: {} }] } });
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    ok('the sweep\'s own suite-inputs folder is an allowed input root',
        Array.isArray(seen?.inputRoots) && seen.inputRoots.includes(path.join(dataDir, 'suite-inputs')));
    sweep.clear();
}

console.log('\na suite remainder that names a bundle the suite does not still runs it');
{
    // ★ "Run the remaining N" is computed from the library, so it can name a
    // bundle added after the suite file was written. Filtered by the suite alone
    // it was skipped in silence, or the whole run refused as "no workflows to run".
    let planned = null;
    const calibrator = { calibrate: async () => ({ estimatedDurationSec: 5 }) };
    const { sweep } = make({ entries: [entry('a'), entry('b')], calibrator });
    const origExecute = sweep._execute.bind(sweep);
    sweep._execute = (wanted, cal) => { planned = wanted; return origExecute(wanted, cal); };
    const r = await sweep.start({ suite: { name: 't', runs: [{ workflow: 'a', stage: 'S', params: {} }] }, ids: ['a', 'b'] });
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    ok('both the suite bundle and the one it does not name are planned, suite first',
        r.ok === true && r.total === 2 && planned.map(w => w.entry.id).join(',') === 'a,b');
    ok('...the suite bundle keeps its run, the other runs as a plain calibration',
        planned[0].run?.workflow === 'a' && planned[1].run === null);
    ok('...and the start result names it', Array.isArray(r.notInSuite) && r.notInSuite.join(',') === 'b');
    sweep.clear();

    const only = make({ entries: [entry('a'), entry('b')], calibrator });
    const r2 = await only.sweep.start({ suite: { name: 't', runs: [{ workflow: 'a', stage: 'S', params: {} }] }, ids: ['b'] });
    ok('a remainder of only an unnamed bundle is not refused as "no workflows to run"', r2.ok === true && r2.total === 1);
    for (let i = 0; i < 100 && only.sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    only.sweep.clear();
}

console.log('\na resume takes the suite\'s tail by run, not by card');
{
    // ★ Resuming after a lost GPU (2026-11-10), `--from` passed the tail's CARD ids,
    // so every card whose variant came later had its finished main run planned again.
    const runs = [
        { workflow: 'a', id: 'a', stage: 'S', params: {} },
        { workflow: 'b', id: 'b', stage: 'S', params: {} },
        { workflow: 'a', id: 'a@v', variant: 'v', stage: 'T', params: {} },
        { workflow: 'b', id: 'b@v', variant: 'v', stage: 'T', params: {} },
    ];
    const pick = (o) => runs.filter(r => LibrarySweep.selectsRun(r, o)).map(r => r.id).join(',');
    ok('nothing narrowed: every run', pick({}) === 'a,b,a@v,b@v');
    ok('a card id takes its main run and its variants (as before)', pick({ ids: ['a'] }) === 'a,a@v');
    ok('<card>@<variant> takes that run alone', pick({ ids: ['a@v'] }) === 'a@v');
    ok('runIds take exactly the runs named: a card id there is its main run only', pick({ runIds: ['b', 'a@v'] }) === 'b,a@v');
    ok('both given, both must hold', pick({ ids: ['a'], runIds: ['a@v', 'b@v'] }) === 'a@v');
    ok('a run with no id is its card\'s main run', LibrarySweep.selectsRun({ workflow: 'a' }, { runIds: ['a'] }) === true);

    let planned = null;
    const calibrator = { calibrate: async () => ({ estimatedDurationSec: 5 }) };
    const { sweep } = make({ entries: [entry('a'), entry('b')], calibrator });
    const origExecute = sweep._execute.bind(sweep);
    sweep._execute = (wanted, cal) => { planned = wanted; return origExecute(wanted, cal); };
    const r = await sweep.start({ suite: { name: 't', runs }, runIds: ['a@v', 'b@v'] });
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    ok('start with runIds plans only those runs, in suite order',
        r.ok === true && r.total === 2 && planned.map(w => w.run.id).join(',') === 'a@v,b@v');
    sweep.clear();
}

console.log('\na kept run keeps the calibration the card has WHEN it runs');
{
    // ★ 2026-12-02: a new card (no runtime.json) ran its default row, then a kept
    // @photo variant, in one suite run. The variant restored the PLAN's snapshot,
    // which had no runtime, so its own 146 s stayed as the card's calibration.
    // Here the calibrator writes runtime.json the way the real one does.
    const runtimes = new Map();
    const fresh = entry('fresh');
    const registry = {
        list: () => [fresh],
        get: (id) => (id === 'fresh' ? { ...fresh, runtimes: runtimes.has(id) ? [runtimes.get(id)] : [] } : undefined),
        writeRuntime: (id, rt) => runtimes.set(id, rt),
        removeRuntime: (id) => runtimes.delete(id),
    };
    let n = 0;
    const calibrator = {
        calibrate: async (id) => {
            const rt = { estimatedDurationSec: ++n === 1 ? 25 : 146, source: 'benchmark' };
            registry.writeRuntime(id, rt);
            return rt;
        },
    };
    const mk = () => new LibrarySweep({ registry, calibrator: () => calibrator,
        config: () => ({ comfy_ui: { root_path: root, output_dir: outDir } }), mode: () => 'admin', dataDir });
    const runs = [
        { workflow: 'fresh', id: 'fresh', stage: 'S', params: {} },
        { workflow: 'fresh', id: 'fresh@photo', variant: 'photo', stage: 'S', params: {}, keepRuntime: true },
    ];
    let sweep = mk();
    await sweep.start({ suite: { name: 't', runs } });
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    ok('the default row\'s timing is the calibration left behind, not the variant\'s',
        runtimes.get('fresh')?.estimatedDurationSec === 25);
    sweep.clear();

    // The other branch: a kept run alone on a card with no calibration must leave
    // it uncalibrated, and say so.
    runtimes.clear(); n = 1;
    sweep = mk();
    await sweep.start({ suite: { name: 't', runs: [runs[1]] } });
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    const row = sweep.status().results.find(x => x.id === 'fresh@photo');
    ok('a kept run on an uncalibrated card leaves it uncalibrated', !runtimes.has('fresh'));
    ok('...and the row says why', /no calibration before this run/.test(row?.runtimeKept || ''));
    sweep.clear();
}

console.log('\na kept run that needs more graphics memory raises that figure, and only that one');
{
    // ★ Seven cards needed 0.5 to 5.7 GB more in a kept run than their calibration
    // said, and the sweep put the low figure back. "Serve alongside" goes by it.
    const { keepHighestVram } = require('./benchmarkService');
    const graph = { 1: { class_type: 'KSampler' } }, otherGraph = { 1: { class_type: 'Other' } };
    const card = (rt) => ({ schemaVersion: 1, estimatedDurationSec: 231, coldDurationSec: 284, vramResidentGb: 0.03, source: 'benchmark', ...rt });
    // One kept run on a card calibrated as `before`, measuring `peak` on `g`.
    const after = async (before, peak, g = graph) => {
        let live = before;
        const e = { ...entry('mem'), runtimes: [before] };
        const registry = { list: () => [e], get: () => ({ ...e, runtimes: live ? [live] : [] }), writeRuntime: (id, rt) => { live = rt; }, removeRuntime: () => { live = null; } };
        const calibrator = { calibrate: async () => {
            const rt = keepHighestVram({ estimatedDurationSec: 805, coldDurationSec: 860, vramPeakGb: peak, vramResidentGb: 9, source: 'benchmark' }, live, g);
            registry.writeRuntime('mem', rt);
            return rt;
        } };
        const sweep = new LibrarySweep({ registry, calibrator: () => calibrator,
            config: () => ({ comfy_ui: { root_path: root, output_dir: outDir } }), mode: () => 'admin', dataDir });
        await sweep.start({ suite: { name: 't', runs: [{ workflow: 'mem', id: 'mem@big', variant: 'big', stage: 'S', params: {}, keepRuntime: true }] } });
        for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
        const row = sweep.status().results[0];
        sweep.clear();
        return { live, row };
    };
    const withoutMemory = ({ vramPeakGb, vramGraph, ...rest }) => JSON.stringify(rest);

    let r = await after(card({ vramPeakGb: 19.93 }), 25.65);
    ok('★ the memory figure goes up to what the run needed', r.live.vramPeakGb === 25.65);
    ok('...the timings and the rest stay the card\'s', withoutMemory(r.live) === withoutMemory(card({})));
    ok('...and the row says both', /timings kept/.test(r.row.runtimeKept) && /from 19\.93 to 25\.65 GB/.test(r.row.runtimeKept));

    r = await after(card({ vramPeakGb: 19.93 }), 12);
    ok('a run that needed less changes nothing', JSON.stringify(r.live) === JSON.stringify(card({ vramPeakGb: 19.93 })));
    ok('...and the row does not speak of memory', !/memory/.test(r.row.runtimeKept));

    r = await after(card({ vramPeakGb: 12.32, source: 'manual' }), 13.31);
    ok('a hand-measured card keeps its timings and takes the memory too',
        r.live.vramPeakGb === 13.31 && r.live.estimatedDurationSec === 231 && r.live.source === 'manual');

    const old = keepHighestVram(card({ vramPeakGb: 20 }), null, otherGraph);
    r = await after(old, 22);
    ok('a figure raised on a changed graph is marked as that graph\'s, so the next calibration keeps it',
        r.live.vramPeakGb === 22 && keepHighestVram({ vramPeakGb: 18 }, r.live, graph).vramPeakGb === 22);
}

console.log('\na sweep that may not start leaves the last report alone');
{
    // ★ Started while a card's gauge was running, it was accepted, and every bundle
    // then failed as "Another calibration is running", written over the rows of the
    // last good sweep.
    const { AdminCalibrator } = require('./adminCalibrator');
    const cal = new AdminCalibrator({
        configManager: { load: () => ({ config: { comfy_ui: {}, queue: {}, assets: {} } }) }, registry: { get: () => null } });
    cal._calibrating = 'image_x';
    const dir = path.join(tmp, 'gauge');
    fs.mkdirSync(dir);
    const latest = path.join(dir, 'library-sweep-latest.json');
    fs.writeFileSync(latest, '{"results":[{"id":"a","ok":true}]}');
    const sweep = new LibrarySweep({ registry: { list: () => [entry('a')], get: () => entry('a') }, calibrator: () => cal,
        config: () => ({ comfy_ui: { root_path: root, output_dir: outDir } }), mode: () => 'admin', dataDir: dir });
    const r = await sweep.start();
    await new Promise(res => setTimeout(res, 50));
    ok('refused while a card is being calibrated, naming it', r.ok === false && /image_x is being calibrated/.test(r.error));
    ok('...nothing was written', fs.readdirSync(dir).length === 1 && JSON.parse(fs.readFileSync(latest, 'utf8')).results[0].ok === true);

    // And a start that breaks halfway gives everything back.
    cal._calibrating = null;
    sweep._machine = async () => { throw new Error('no such drive'); };
    const broken = await sweep.start().catch(e => ({ thrown: e.message }));
    ok('a start that breaks is an answer, not a run left "running" for ever',
        broken.ok === false && /no such drive/.test(broken.error) && sweep.status()?.state !== 'running');
    ok('...and the calibrator is free again', !cal._reservation);
}

console.log('\ntwo programs on one machine: the panel and run-suite.cjs');
{
    const lockFile = path.join(tmp, 'lock', '.sweep-running');
    let finish;
    const slow = { calibrate: () => new Promise(res => { finish = () => res({ estimatedDurationSec: 5 }); }) };
    const mk = (calibrator, dir) => new LibrarySweep({ registry: { list: () => [entry('one')], get: () => entry('one'), writeRuntime() {} },
        calibrator: () => calibrator, config: () => ({ comfy_ui: { root_path: root, output_dir: outDir } }),
        mode: () => 'admin', dataDir: path.join(tmp, dir), lockFile });
    const terminal = mk(slow, 'terminal'), panel = mk({ calibrate: async () => ({ estimatedDurationSec: 5 }) }, 'panel');
    await terminal.start();
    ok('the panel sees a sweep that runs in a terminal', panel.elsewhere?.() === true && terminal.elsewhere() === false);
    const r = await panel.start();
    ok('...and does not start a second one', r.ok === false && /Another program/.test(r.error));
    for (let i = 0; i < 100 && !finish; i++) await new Promise(res => setTimeout(res, 10));
    finish();
    for (let i = 0; i < 100 && terminal.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    await new Promise(res => setTimeout(res, 20));
    ok('over, it gives the machine back', !fs.existsSync(lockFile) && panel.elsewhere() === false);
    // A program that was killed no longer touches its file.
    fs.writeFileSync(lockFile, '1 gone');
    fs.utimesSync(lockFile, new Date(Date.now() - 5 * 60000), new Date(Date.now() - 5 * 60000));
    ok('a sweep that was killed does not block for ever', panel.elsewhere() === false && (await panel.start()).ok === true);
    for (let i = 0; i < 100 && panel.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
}

console.log('\nwhat a row says is about this run');
{
    // The gauge keeps the highest VRAM a card ever needed; a row has what it just measured.
    const calibrator = { calibrate: async () => ({ estimatedDurationSec: 5, vramPeakGb: 22.3, vramLastPeakGb: 15.1 }) };
    const { sweep } = make({ entries: [entry('solo')], calibrator });
    await sweep.start();
    for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    ok('its VRAM is this run\'s peak, not the highest on record', sweep.status().results[0].vramPeakGb === 15.1);
    sweep.clear();

    // No Python in ComfyUI's place, or a time-out: the file was listed as clean.
    sweep._runStats = async () => [];
    const file = path.join(outDir, 'bench_never_1700000000000_00001_.png');
    fs.writeFileSync(file, 'x');
    const [out] = await sweep._describeOutputs('never', 0);
    ok('a result nobody could measure is flagged, not good', out.file === 'bench_never_1700000000000_00001_.png' && (out.flags || []).includes('unmeasured'));
    fs.unlinkSync(file);
}

console.log('\na stopped sweep stays "stopped" until the rest has run');
{
    const dir = path.join(tmp, 'unreached');
    const lib = [entry('a'), entry('b'), entry('c')];
    let stop = null;
    const calibrator = { calibrate: async (id) => { if (id === 'a') stop?.(); return { estimatedDurationSec: 5 }; } };
    const mk = () => new LibrarySweep({ registry: { list: () => lib, get: (id) => lib.find(e => e.id === id), writeRuntime() {} },
        calibrator: () => calibrator, config: () => ({ comfy_ui: { root_path: root, output_dir: outDir } }), mode: () => 'admin', dataDir: dir });
    const go = async (opts) => {
        const s = mk();
        stop = opts?.stop ? () => s.stop() : null;
        await s.start(opts?.ids ? { ids: opts.ids } : {});
        for (let i = 0; i < 100 && ['running', 'stopping'].includes(s.status().state); i++) await new Promise(res => setTimeout(res, 20));
        return JSON.parse(fs.readFileSync(path.join(dir, 'library-sweep-latest.json'), 'utf8'));
    };
    const first = await go({ stop: true });
    ok('stopped after one: the two it did not reach are named', first.state === 'stopped' && first.unreached?.join() === 'b,c');
    // ★ This read "done", with b and c never run.
    const again = await go({ ids: ['a'] });
    ok('running one card again does not make the whole "done"', again.state === 'stopped' && again.unreached?.join() === 'b,c');
    const rest = await go({ ids: ['b', 'c'] });
    ok('the rest run: done, nothing missing', rest.state === 'done' && rest.unreached.length === 0 && rest.results.length === 3);
}

console.log('\nthe recorder\'s absence must be visible, not read as "nothing was opened"');
    {
        // ★ With no log on disk, "0 models opened" and "we were not recording" look
        // identical in the numbers — and only one of them is a reason to doubt the
        // sweep. The report carries the distinction so the card can say so.
        const calibrator = { calibrate: async () => ({ estimatedDurationSec: 5 }) };
        const { sweep } = make({ entries: [entry('solo')], calibrator });
        await sweep.start();
        for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) {
            await new Promise(res => setTimeout(res, 20));
        }
        const st = sweep.status();
        ok('the summary states whether the recorder was available at all',
            st.summary.recorderAvailable === false);
        ok('...and reports no observed models rather than inventing some',
            st.results[0].observedModels.length === 0);
        ok('a run with no models opened is still counted as having run',
            st.summary.ran === 1 && st.summary.succeeded === 1);
    }

    console.log('\nthe report has to say which machine produced it');
    {
        // ★ A complete 61-bundle report went out with NO machine block — no host, no
        // GPU, no ComfyUI version, no commit — because status() omitted the field
        // while the route copied `machine: run.machine` from it, a line that reads as
        // if it handled the case. Both files on disk held all of it.
        const calibrator = { calibrate: async () => ({ estimatedDurationSec: 5 }) };
        const { sweep } = make({ entries: [entry('solo')], calibrator });
        await sweep.start();
        const live = sweep.status();
        ok('the live status carries the machine block the report prints',
            !!live.machine && typeof live.machine.host === 'string' && live.machine.host.length > 0);
        ok('...including where the install is, which a reader cannot guess',
            live.machine.comfyRoot === root);
        for (let i = 0; i < 100 && sweep.status().state === 'running'; i++) {
            await new Promise(res => setTimeout(res, 20));
        }
        ok('and the finished report keeps it', !!sweep.lastReport().machine.host);
        sweep.clear();
    }

    console.log('\nre-running one bundle must not erase the other sixty');
    {
        // ★ A subset run wrote a `…-latest.json` containing only its own rows, and the
        // report route served that as the machine's verdict on its library — so
        // checking one fix destroyed a two-hour record. Also the shape of the
        // "Run the remaining N" button after a stop.
        const calibrator = { calibrate: async () => ({ estimatedDurationSec: 5 }) };
        const all = [entry('one'), entry('two'), entry('three')];
        const { sweep } = make({ entries: all, calibrator });
        const settle = async () => {
            for (let i = 0; i < 200 && sweep.status()?.state === 'running'; i++) {
                await new Promise(res => setTimeout(res, 20));
            }
        };
        await sweep.start();
        await settle();
        ok('a full sweep records every bundle', sweep.lastReport().results.length === 3);
        await sweep.start({ ids: ['two'] });
        await settle();
        const after = sweep.lastReport();
        ok('re-running one bundle leaves all three in the published report',
            after.results.length === 3 && after.results.map(r => r.id).join(',') === 'one,three,two');
        ok('...the summary counts the merged set, not just the re-run',
            after.summary.ran === 3);
        ok('...and the per-run .jsonl still records only what that run did',
            fs.readdirSync(dataDir).filter(n => /^library-sweep-.*\.jsonl$/.test(n)).length === 2);
        sweep.clear();
    }

    console.log('\na caption must not be credited to the wrong bundle');
    {
        // ⚠ "The newest history entry" is only this bundle's run if a run reached
        // ComfyUI at all. A bundle that fails before queueing leaves the PREVIOUS
        // bundle's entry newest — so the prompt itself has to prove ownership.
        const { sweep } = make();
        const hist = (prefix) => ({
            k: { prompt: [0, 'id', { 9: { inputs: { filename_prefix: prefix } } }],
                outputs: { 4: { text: ['a real caption with spaces'] } } },
        });
        // NB this captures the module-level BLOCKING stub, not the real fetch, so the
        // finally below restores the block rather than reopening the live ComfyUI.
        const realFetch = global.fetch;
        // ★ A REAL stamp, 13 digits, because that is what Date.now() produces. The
        // original fixtures used `_1759` and `_17`, and a short number is exactly what
        // let a lazy regex look correct: with 4 digits nothing was recognised as a stamp
        // at all, so both the "mine" and the "theirs" case passed for the wrong reason.
        global.fetch = async () => ({ ok: true, json: async () => hist('bench_image_edit_bernini_r_image_editing_with_reference_1791399205943') });
        try {
            const mine = await sweep._collectTextOutputs('image_edit_bernini_r_image_editing_with_reference', false);
            ok('a caption from this bundle\'s own run is taken', mine.length === 1);
            // The exact collision that already mis-credited a picture: one id is a
            // prefix of the other, so only the digit after it separates them.
            const theirs = await sweep._collectTextOutputs('image_edit_bernini_r_image_editing', false);
            ok('a caption from a longer-named sibling\'s run is refused', theirs.length === 0);
            // ★★ THE REGRESSION this guard caused. A `description` bundle writes no file,
            // so its prompt carries no filename_prefix and therefore no stamp — demanding
            // one threw away the caption of every captioner, which is the only thing this
            // function exists to collect. An entry with NO stamp is ours; only an entry
            // carrying somebody else's is refused.
            global.fetch = async () => ({ ok: true, json: async () => ({
                k: { prompt: [0, 'id', { 4: { class_type: 'PreviewAny', inputs: { source: ['3', 0] } } }],
                    outputs: { 4: { text: ['This is a photograph of a red sports car on asphalt.'] } } },
            }) });
            const stampless = await sweep._collectTextOutputs('describe_gemma4_image_description', false);
            ok('a captioner with no save node — so no stamp at all — keeps its caption',
                stampless.length === 1 && /red sports car/.test(stampless[0].text));
            // ★★ "Carries no stamp" is NOT "is mine". The two Gemma captioners are both
            // stampless and run back to back, so if the second failed before queueing it
            // would inherit the first one's caption. ComfyUI's own execution_start
            // timestamp is the only guard that works when there is no stamp to check.
            const t = 1791418408410;
            global.fetch = async () => ({ ok: true, json: async () => ({
                k: { prompt: [0, 'id', { 4: { class_type: 'PreviewAny', inputs: {} } }],
                    status: { messages: [['execution_start', { timestamp: t }]] },
                    outputs: { 4: { text: ['the PREVIOUS captioner answer'] } } },
            }) });
            ok('a stampless entry that predates this run is refused',
                (await sweep._collectTextOutputs('describe_gemma4_video_description', false, t + 60000)).length === 0);
            ok('...and the same entry is accepted by the run it belongs to',
                (await sweep._collectTextOutputs('describe_gemma4_video_description', false, t + 500)).length === 1);
            // And an id whose own name contains digits and underscores must not be
            // mis-parsed: a lazy match read `bench_video_ltx2_5_i2v_…` as `bench_video_ltx2_5`.
            global.fetch = async () => ({ ok: true, json: async () => ({
                k: { prompt: [0, 'id', { 9: { inputs: { filename_prefix: 'bench_video_ltx2_5_i2v_1791399205943' } } }],
                    outputs: { 4: { text: ['prose from the ltx run'] } } },
            }) });
            ok('an id containing digits and underscores still matches its own stamp',
                (await sweep._collectTextOutputs('video_ltx2_5_i2v', false)).length === 1);
            ok('...and does not match a different bundle',
                (await sweep._collectTextOutputs('video_ltx2_5_t2v', false)).length === 0);

            // ★★ A test suite feeds one bundle's RESULT to the next, so an INPUT filename
            // carries the upstream bundle's stamp. The guard searched the whole prompt and
            // read the captioner's own entry as that bundle's, dropping the caption — the
            // first suite run recorded both Gemma captioners as NO OUTPUT this way. Only a
            // save node's filename_prefix says whose run it is.
            global.fetch = async () => ({ ok: true, json: async () => ({
                k: { prompt: [0, 'id', {
                        2: { class_type: 'LoadImage', inputs: { image: 'comfyq__bench-x__source_image_2__bench_image_ideogram4_t2i_1793740000000_00001_.png' } },
                        4: { class_type: 'PreviewAny', inputs: { source: ['1', 0] } } }],
                    outputs: { 4: { text: ['A vintage poster of a lighthouse; the title reads PHARE DU CAP.'] } } },
            }) });
            ok("an upstream bundle's stamp in an INPUT filename does not disown the caption",
                (await sweep._collectTextOutputs('describe_gemma4_image_description', false)).length === 1);

            global.fetch = async () => ({ ok: true, json: async () => ({
                k: { prompt: [0, 'id', { 9: { inputs: { filename_prefix: 'bench_solo_1791399205943' } } }],
                    outputs: { 4: { text: ['the answer, in prose'] }, 7: { text: ['3'] } } },
            }) });
            const withFiles = await sweep._collectTextOutputs('solo', true);
            ok('beside a real file, a bare string is tagged as a stray rather than dropped',
                withFiles.length === 2 && withFiles.find(o => o.text === '3').stray === true
                && !withFiles.find(o => o.text === 'the answer, in prose').stray);
            const noFiles = await sweep._collectTextOutputs('solo', false);
            ok('...and nothing is a stray when text is all the run produced',
                noFiles.every(o => !o.stray));
        } finally { global.fetch = realFetch; }
    }

    console.log('\nthe exemption that stops a false alarm must not silence the true one');
    {
        // ★★ A `description` bundle was exempted from the no-output counter BY CATEGORY,
        // so that a caption would not read as "produced nothing". Then the captions
        // stopped being collected and the counter said nothing, because it had been told
        // never to speak about that category. The honest form is to count a caption AS an
        // output — so a captioner that produced nothing is reported like anything else.
        const row = (extra) => ({ id: 'describe_gemma4_image_description', category: 'description', ok: true, outputs: [], flagged: [], observedModels: [], ...extra });
        const withCaption = LibrarySweep.summarize([row({
            outputs: [{ kind: 'text', file: 'node 4', text: 'a real caption, in prose', chars: 24, flags: [] }],
        })], true);
        ok('a captioner WITH its caption is not reported as producing nothing',
            withCaption.noOutput === 0);
        const without = LibrarySweep.summarize([row({})], true);
        ok('a captioner with NO caption IS reported, category notwithstanding',
            without.noOutput === 1);
        // The original false alarm must still not fire for an image bundle that saved a file.
        const img = LibrarySweep.summarize([{ id: 'i', category: 't2i', ok: true, flagged: [], observedModels: [], outputs: [{ file: 'a.png', width: 8, height: 8 }] }], true);
        ok('a bundle that saved a file is never reported as producing nothing', img.noOutput === 0);
    }


    console.log('\na black film is not "ok" in the log');
    {
        // ★ "[Sweep] ok  video_wan22_4_key_frames … 1 flagged" was read as a clean run.
        const rec = { id: 'w', ok: true, wallSec: 83, outputs: [{ file: 'a.mp4' }], observedModels: [], flagged: [{ file: 'a.mp4', flags: ['black', 'flat'] }] };
        ok('the line says SUSPECT and names the fault', /SUSPECT w .*BLACK \+ FLAT/.test(LibrarySweep.logLine(rec)) && !/\bok\b/.test(LibrarySweep.logLine(rec)));
        ok('a clean run still says ok', /^\[Sweep\] ok +w — 83s, 1 output/.test(LibrarySweep.logLine({ ...rec, flagged: [] })));
        ok('a file nobody could open is named too', /SUSPECT.*UNREADABLE/.test(LibrarySweep.logLine({ ...rec, flagged: [{ file: 'a.mp4', flags: [], error: 'x' }] })));
    }

    console.log('\na deleted workflow leaves the report');
    {
        // ★ The card read "64 of 64 ran" after workflows had been deleted from the
        // library, because the published report still carried their rows.
        const rowOf = (id, okv = true) => ({ id, ok: okv, flagged: [], observedModels: [`${id}.safetensors`], outputs: [{ file: `${id}.png` }] });
        const report = { recorderAvailable: true, results: [rowOf('a'), rowOf('b'), rowOf('gone', false)] };
        report.summary = LibrarySweep.summarize(report.results, true);
        const cur = LibrarySweep.forLibrary(report, ['a', 'b']);
        ok('rows for a deleted workflow are not counted', cur.results.length === 2 && cur.summary.ran === 2);
        ok('...and its failure no longer reads as the library failing', cur.summary.failed === 0);
        ok('...and the dropped ids are named, not silently lost', cur.removedSince.join() === 'gone');
        ok('forLibrary does not touch the report it was given', report.results.length === 3);
        ok('a report with nothing removed comes back unchanged', LibrarySweep.forLibrary(report, ['a', 'b', 'gone']) === report);

        const { sweep } = make();
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(path.join(dataDir, 'library-sweep-latest.json'), JSON.stringify(report));
        const out = sweep.forgetBundles(['gone']);
        const disk = JSON.parse(fs.readFileSync(path.join(dataDir, 'library-sweep-latest.json'), 'utf8'));
        ok('forgetBundles rewrites the published report without the deleted row',
            out.dropped === 1 && disk.results.length === 2 && disk.summary.ran === 2 && disk.summary.failed === 0);
        ok('forgetting a bundle the report never had changes nothing', sweep.forgetBundles(['nope']).dropped === 0);
        fs.rmSync(path.join(dataDir, 'library-sweep-latest.json'));
    }

    // Nothing to tidy in server/data: this test writes only under its own temp dir.
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\nlibrarySweep: all ${pass} checks passed`);
})();
