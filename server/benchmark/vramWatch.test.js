/**
 * The VRAM watcher's baseline, which is what decides whether two workflows can
 * be served side by side on one card — and the guards around a calibration run.
 *
 * Regression: calibrating the FastVideo i2v straight after its t2v sibling
 * reported 8.79 GB against a 31.14 GB card peak — ComfyUI answers /free with a
 * 200 while the previous run's weights are still resident, so the first sample
 * was taken against a card that still held ~22 GB. Under-reporting is the
 * direction that admits a lane which does not fit, so the floor is now the
 * LOWEST reading seen, not the first, and calibration waits for the card to
 * settle before the timed run.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BenchmarkService, isSeedParam, keepHighestVram } = require('./benchmarkService');
const { AdminCalibrator } = require('./adminCalibrator');
const { runningLaunch, reserveVramGb } = require('../workers/launchSettings');

// No test may reach a real service on this machine (AdminCalibrator asks a
// ComfyUI port for its extension list).
global.fetch = async () => { throw new Error('network blocked in tests'); };

const GB = 1024 ** 3;
let passed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log(`  ok   ${name}`); }
    catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
}
async function atest(name, fn) {
    try { await fn(); passed++; console.log(`  ok   ${name}`); }
    catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
}

// A worker whose /system_stats walks a scripted list of card readings (GB).
// The last value repeats once the script runs out.
function stubService(cardGb, torchGb = []) {
    let i = 0;
    const worker = {
        rest: {
            ping: async () => {
                const card = cardGb[Math.min(i, cardGb.length - 1)];
                const mine = torchGb[Math.min(i, torchGb.length - 1)] || 0;
                i++;
                return {
                    devices: [{
                        type: 'cuda',
                        vram_total: 32 * GB, vram_free: (32 - card) * GB,
                        torch_vram_total: 32 * GB, torch_vram_free: (32 - mine) * GB,
                    }],
                };
            },
        },
    };
    const svc = new BenchmarkService({ worker, registry: null, comfyConfig: {}, assetsDir: '' });
    return { svc, reads: () => i };
}

// A worker for a whole calibrate() call: it records what it is asked to do.
function stubWorker({ state = 'idle', argv = [] } = {}) {
    const calls = { finalize: 0, copies: [], cleanup: [] };
    return {
        calls,
        currentJobId: null,
        getStatus() { return { state, currentJobId: this.currentJobId }; },
        rest: { ping: async () => ({ system: { argv } }), free: async () => {} },
        on() {}, off() {},
        finalize() { calls.finalize++; this.currentJobId = null; },
        uploader: {
            copy({ jobId, originalName }) {
                calls.copies.push(jobId);
                return { comfyFilename: `comfyq__${jobId.slice(0, 8)}__${originalName}` };
            },
            cleanupJob(jobId) { calls.cleanup.push(jobId); },
        },
    };
}
const FAKE_RUN = { durationMs: 10, startedAt: 0, finishedAt: 10, firstStepAt: null, lastStepAt: null, stepsDone: 0, stepsTotal: 0 };
const reachedRun = (e) => { assert.strictEqual(e.message, 'REACHED_RUN', `stopped before the run: ${e.message}`); return true; };

// A calibration that never settles leaves nothing pending, so node would exit 0
// halfway through the list. A run that did not reach its end is a failure.
let finished = false;
process.on('exit', () => {
    if (!finished) { console.error('  FAIL the checks never finished — a calibration hung'); process.exitCode = 1; }
});

const run = async () => {
    console.log('vramWatch:');

    await atest('a baseline left dirty by the previous run does not eat the footprint', async () => {
        // 22 GB still held at t0, released to 2 GB, then this run climbs to 31.
        const { svc } = stubService([22, 2, 12, 31, 31]);
        const w = svc._watchVram({ intervalMs: 5, settleMs: 1 });
        await new Promise(r => setTimeout(r, 40));
        const out = await w.stop();
        assert.ok(out.peakGb >= 28, `expected ~29 GB of growth, got ${out.peakGb}`);
        assert.strictEqual(out.cardPeakGb, 31);
    });

    await atest('a clean card measures growth from its own floor', async () => {
        const { svc } = stubService([2, 10, 18, 18]);
        const w = svc._watchVram({ intervalMs: 5, settleMs: 1 });
        await new Promise(r => setTimeout(r, 40));
        const out = await w.stop();
        assert.strictEqual(out.peakGb, 16, `2 GB floor to an 18 GB peak is 16, got ${out.peakGb}`);
    });

    await atest('torch wins when it holds more than the card grew', async () => {
        // A second lane frees while we run, so the card barely grows — but the
        // torch allocator says plainly what this process took.
        const { svc } = stubService([20, 20, 21], [0, 9, 9]);
        const w = svc._watchVram({ intervalMs: 5, settleMs: 1 });
        await new Promise(r => setTimeout(r, 40));
        const out = await w.stop();
        assert.strictEqual(out.peakGb, 9);
        assert.strictEqual(out.torchPeakGb, 9);
    });

    await atest('another lane at work: its memory is not written down as this run\'s', async () => {
        // ★ A second workflow loading its models during the run grew the card by 20 GB,
        // and the highest figure is the one that is kept.
        const { svc } = stubService([2, 12, 32, 32], [0, 8, 8]);
        let other = false;
        const w = svc._watchVram({ intervalMs: 5, settleMs: 1, shared: () => other });
        await new Promise(r => setTimeout(r, 12));
        other = true;
        await new Promise(r => setTimeout(r, 40));
        other = false;
        const out = await w.stop();
        assert.strictEqual(out.peakGb, 8, `what torch held for this run, got ${out.peakGb}`);
    });

    await atest('settle waits for the drop, then returns', async () => {
        const { svc, reads } = stubService([22, 14, 6, 2, 2, 2]);
        const t0 = Date.now();
        await svc._waitForVramSettle({ timeoutMs: 3000, intervalMs: 5, quietMs: 20 });
        assert.ok(Date.now() - t0 < 2500, 'should return well before the timeout');
        assert.ok(reads() >= 4, `should have watched it fall, only ${reads()} reads`);
    });

    await atest('settle gives up on a card that never drops', async () => {
        // A second lane holding a model resident never releases it; waiting for
        // that would hang every calibration on a two-lane machine.
        const { svc } = stubService([18]);
        const t0 = Date.now();
        await svc._waitForVramSettle({ timeoutMs: 2000, intervalMs: 5, quietMs: 20 });
        assert.ok(Date.now() - t0 < 1500, 'should stop waiting once it is quiet');
    });

    await atest('a card standing still above its floor is not settled yet', async () => {
        // ★ 21.73 GB for three seconds after a 2K film, then 2.9: the next card was
        // charged 18.91 GB for a run that needs 0.07, and the highest figure is kept.
        let card = 3;
        const { svc } = stubService([3]);
        svc.worker.rest.ping = async () => ({ devices: [{ type: 'cuda', vram_total: 32 * GB, vram_free: (32 - card) * GB }] });
        const settle = async (timeoutMs) => { const t0 = Date.now(); await svc._waitForVramSettle({ timeoutMs, intervalMs: 5, quietMs: 20 }); return Date.now() - t0; };
        await settle(2000);
        card = 21.7;
        setTimeout(() => { card = 2.9; }, 150);
        await settle(2000);
        assert.strictEqual(card, 2.9, 'the run began while the last one still held the card');
        // Another lane now keeps its models: one long wait, then its height is the floor.
        card = 20;
        assert.ok(await settle(200) >= 190, 'the whole wait, once');
        assert.ok(await settle(2000) < 1500, 'and not again for every card after it');
    });

    await atest('an unreachable ComfyUI does not stall the run', async () => {
        const worker = { rest: { ping: async () => { throw new Error('ECONNREFUSED'); } } };
        const svc = new BenchmarkService({ worker, registry: null, comfyConfig: {}, assetsDir: '' });
        await svc._waitForVramSettle({ timeoutMs: 2000, intervalMs: 5, quietMs: 20 });
        const w = svc._watchVram({ intervalMs: 5, settleMs: 1 });
        const out = await w.stop();
        assert.strictEqual(out.peakGb, null, 'nothing seen means no figure, not 0 GB');
    });

    // --- the gauge must not time a run it knows will be broken ----------------
    // These flags don't crash, they silently save black images. AdminCalibrator
    // relaunches ComfyUI without them first; the student-mode route reaches
    // calibrate() directly, on the ComfyUI already serving, so the refusal has
    // to live here.
    const stubFor = (disabledPerfFlags, argv) => {
        const worker = stubWorker({ argv });
        const registry = {
            get: () => ({
                unavailable: false,
                meta: { requirements: { disabledPerfFlags } },
                effective: { exposedParameters: [] },
                apiWorkflow: {},
            }),
        };
        const svc = new BenchmarkService({
            worker, registry, assetsDir: '',
            comfyConfig: { use_sage_attention: true, fp16_accumulation: true },
        });
        // ★ Everything past the guard is stubbed, so "reached the run" is the only
        // way through. Asserting merely "any error but the refusal" passed even
        // when the guard itself crashed — the exact TypeError it once had.
        svc._watchVram = () => ({ stop: async () => ({}) });
        svc._runOnce = async () => { throw new Error('REACHED_RUN'); };
        return svc;
    };

    await atest('refuses a workflow whose ComfyUI has a flag it cannot use', async () => {
        const svc = stubFor(['fp16_accumulation'], ['main.py', '--fast', 'fp16_accumulation']);
        await assert.rejects(() => svc.calibrate('seedvr2'), (e) => {
            assert.match(e.message, /fp16 accumulation/, 'names the offending flag');
            assert.match(e.message, /admin mode|lane/, 'says what to do about it');
            return true;
        });
    });

    await atest('sage is caught the same way', async () => {
        const svc = stubFor(['use_sage_attention'], ['main.py', '--use-sage-attention']);
        await assert.rejects(() => svc.calibrate('marigold'), /Sage attention/);
    });

    await atest('does not block a workflow that declares nothing', async () => {
        const svc = stubFor([], ['main.py', '--use-sage-attention', '--fast', 'fp16_accumulation']);
        await assert.rejects(() => svc.calibrate('anything'), reachedRun);
    });

    await atest('a flag that is off is not a blocker', async () => {
        // Sage declared off, and ComfyUI is running without it — nothing to do.
        const svc = stubFor(['use_sage_attention'], ['main.py', '--fast', 'fp16_accumulation']);
        await assert.rejects(() => svc.calibrate('marigold'), reachedRun);
    });

    // --- what the figures were measured on -----------------------------------
    await atest('the figures say which file ComfyQ picked, by name only, and nothing when the card names it', async () => {
        // ★ The stereo card named no clip: one drive measured it on a dancer, another on a
        // depth loop, and nothing on the page said so (2026-12-30).
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-picked-'));
        fs.writeFileSync(path.join(root, 'loop.mp4'), Buffer.alloc(10));
        const params = [{ key: 'clip', label: 'Source video', type: 'video', nodeId: '1', field: 'file' }, { key: 'extra', label: 'First image', type: 'image', nodeId: '2', field: 'image' }];
        const gauge = async (warmupParams) => {
            const written = [];
            const svc = new BenchmarkService({
                worker: stubWorker(), assetsDir: root, comfyConfig: {},
                registry: { get: () => ({ meta: { warmupParams }, effective: { exposedParameters: params }, apiWorkflow: {} }), writeRuntime: (id, r) => written.push(r) },
            });
            svc._ensureCalibrationImage = () => 'reference.png';
            svc._watchVram = () => ({ stop: async () => ({}) });
            svc._runOnce = async () => FAKE_RUN;
            await svc.calibrate('stereo');
            return written[0];
        };
        const picked = await gauge({});
        assert.deepStrictEqual(picked.pickedInputs, [{ input: 'Source video', file: 'loop.mp4' }, { input: 'First image', file: 'the built-in test picture' }]);
        assert.ok(!JSON.stringify(picked).includes(path.basename(root)), 'runtime.json is committed: no folder of this machine in it');
        assert.ok(!('pickedInputs' in await gauge({ clip: 'asset:loop.mp4', extra: null })), 'named, or left empty on purpose: nothing to say');
        fs.rmSync(root, { recursive: true, force: true });
    });

    // --- a card larger than the 32 GB the library is measured at --------------
    // ★ ComfyUI keeps models loaded while there is room: the same job, in the same time,
    // peaked at 45.5 GB on a 96 GB card and 29.7 on a 5090. That peak only goes up, and
    // decides what the smaller machines may serve.
    const onCard = (totalGb, args) => {
        const svc = stubFor([], ['main.py', ...args]);
        const ping = svc.worker.rest.ping;
        svc.worker.rest.ping = async () => ({ ...(await ping()), devices: [{ type: 'cuda', vram_total: totalGb * GB, vram_free: totalGb * GB }] });
        svc._waitForVramSettle = async () => {};
        return svc;
    };
    await atest('a ComfyUI free to fill a 96 GB card is not measured, and the message says what to do', async () => {
        for (const args of [[], ['--reserve-vram', '1.5']]) {
            await assert.rejects(() => onCard(95.55, args).calibrate('x'), (e) => /96 GB/.test(e.message) && /admin mode/.test(e.message));
        }
        await assert.rejects(() => onCard(47.99, ['--reserve-vram', '1.5']).calibrate('x'), /48 GB/);
    });
    await atest('one held to the room of a 5090 is measured, and so is any card of 32 GB or less', async () => {
        await assert.rejects(() => onCard(95.55, ['--reserve-vram', '65.25']).calibrate('x'), reachedRun);
        await assert.rejects(() => onCard(31.84, []).calibrate('x'), reachedRun, 'a real 5090, even with no reserve');
        await assert.rejects(() => onCard(23.99, ['--reserve-vram', '1.5']).calibrate('x'), reachedRun);
    });

    // --- one calibration at a time -------------------------------------------
    console.log('calibration guards:');
    const plainRegistry = (params = []) => ({
        get: () => ({ unavailable: false, meta: {}, effective: { exposedParameters: params }, apiWorkflow: {} }),
        writeRuntime: () => {},
    });

    await atest('a second calibration while one runs is refused, and the first is left alone', async () => {
        // ★ Both used to pass the idle check (the worker stays idle through /free and
        // the settle wait); the loser's cleanup then reset the winner's run, which
        // waited out the two-hour timeout.
        const worker = stubWorker();
        const svc = new BenchmarkService({ worker, registry: plainRegistry(), comfyConfig: {}, assetsDir: '' });
        let release = null;
        svc._watchVram = () => ({ stop: async () => ({}) });
        svc._runOnce = () => new Promise(res => { release = () => res(FAKE_RUN); });
        const first = svc.calibrate('a');
        await assert.rejects(() => svc.calibrate('b'), /Another calibration is running \(a\)/);
        for (let i = 0; i < 100 && !release; i++) await new Promise(r => setTimeout(r, 5));
        assert.ok(release, 'the first calibration reached its run');
        release();
        const rt = await first;
        assert.strictEqual(rt.source, 'benchmark', 'the first calibration finished');
        assert.strictEqual(worker.calls.finalize, 0, 'the refused call reset nothing');
        svc._runOnce = async () => { throw new Error('REACHED_RUN'); };
        await assert.rejects(() => svc.calibrate('c'), reachedRun);
        await assert.rejects(() => svc.calibrate('d'), reachedRun);   // ...and a failed one releases it too
    });

    await atest('a submit refused because someone else holds the worker does not reset their run', async () => {
        const entry = { id: 'x', meta: {}, effective: { exposedParameters: [] } };
        const theirs = stubWorker({ state: 'busy' });
        theirs.currentJobId = 'student-job-1';
        theirs.submit = async () => { throw new Error('Worker not idle (state=busy)'); };
        const svc = new BenchmarkService({ worker: theirs, registry: null, comfyConfig: {}, assetsDir: '' });
        await assert.rejects(() => svc._runOnce(entry, {}, {}, 'bench-x-run'), /not idle/);
        assert.strictEqual(theirs.calls.finalize, 0, 'the student job is not finalized');
        // Our own run failing after the worker took it IS released.
        const ours = stubWorker();
        ours.submit = async (id) => { ours.currentJobId = id; throw new Error('/prompt rejected'); };
        await assert.rejects(() => svc._runOnce(entry, {}, {}, 'bench-x-run', ours), /rejected/);
        assert.strictEqual(ours.calls.finalize, 1, 'our own run is released');
    });

    await atest('each calibration stages its inputs under its own namespace, and cleans up only those', async () => {
        // ★ The uploader keeps 8 characters of the id: `bench-${id}` gave every
        // image_* bundle `comfyq__bench-im__…`, so one run's cleanup could delete
        // another's inputs.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-cal-'));
        fs.writeFileSync(path.join(dir, 'pick.png'), Buffer.alloc(100));
        const worker = stubWorker();
        const svc = new BenchmarkService({
            worker, comfyConfig: {}, assetsDir: dir,
            registry: plainRegistry([{ key: 'image', type: 'image', nodeId: '1', field: 'image' }]),
        });
        svc._watchVram = () => ({ stop: async () => ({}) });
        svc._runOnce = async () => { throw new Error('REACHED_RUN'); };
        await assert.rejects(() => svc.calibrate('image_one'), reachedRun);
        await assert.rejects(() => svc.calibrate('image_two'), reachedRun);
        const [a, b] = worker.calls.copies;
        assert.ok(a && b, 'both staged an input');
        assert.notStrictEqual(a.slice(0, 8), b.slice(0, 8), 'two runs never share a namespace');
        assert.deepStrictEqual(worker.calls.cleanup, [a, b], 'each run cleans up exactly what it staged');
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await atest('a calibration on a lane leaves the service on its own worker, even when its inputs cannot be prepared', async () => {
        // ★ The lane's worker used to be swapped into this.worker and not swapped
        // back when preparing the inputs threw: later calibrations then ran on that
        // lane's ComfyUI, or were refused as busy once the lane closed.
        const main = stubWorker({ state: 'busy' });        // the main lane is serving a student
        const lane = stubWorker();
        const svc = new BenchmarkService({
            worker: main, comfyConfig: {}, assetsDir: '',
            registry: plainRegistry([{ key: 'clip', type: 'video', nodeId: '1', field: 'video' }]),
            lanes: { get: (id) => (id === 'laned' ? { worker: lane } : null) },
        });
        await assert.rejects(() => svc.calibrate('laned'), /no video asset available/);
        assert.strictEqual(svc.worker, main, 'the service still points at its own worker');
        assert.strictEqual(lane.calls.cleanup.length, 1, 'the lane\'s staged copies are cleaned up');
        await assert.rejects(() => svc.calibrate('not_laned'), /Worker is busy/, 'a workflow with no lane is gauged on the main worker');
    });

    await atest('a test-suite input that cannot be used stops the run instead of being swapped for a random file', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-suite-'));
        const assets = path.join(root, 'assets');
        const derivedDir = path.join(root, 'data', 'suite-inputs', 'run1');
        fs.mkdirSync(assets, { recursive: true });
        fs.mkdirSync(derivedDir, { recursive: true });
        fs.writeFileSync(path.join(assets, 'pick.png'), Buffer.alloc(100));
        const derived = path.join(derivedDir, 'edit__image.png');
        fs.writeFileSync(derived, Buffer.alloc(100));
        const elsewhere = path.join(root, 'elsewhere.png');
        fs.writeFileSync(elsewhere, Buffer.alloc(100));
        const worker = stubWorker();
        const svc = new BenchmarkService({ worker, registry: null, comfyConfig: {}, assetsDir: assets });
        const entry = { meta: {}, effective: { exposedParameters: [{ key: 'image', type: 'image', nodeId: '1', field: 'image' }] } };

        assert.throws(() => svc._buildCalibrationParams(entry, 'bsuite00', { image: `file:${derived}` }, null, { worker }),
            /never replaced with a random file/, 'a derived input outside the known folders is refused, not swapped');
        const ok = svc._buildCalibrationParams(entry, 'bsuite01', { image: `file:${derived}` }, null,
            { worker, inputRoots: [path.join(root, 'data', 'suite-inputs')] });
        assert.ok(ok.image.endsWith('edit__image.png'), 'a sweep run with its own data dir is allowed its derived inputs');
        assert.throws(() => svc._buildCalibrationParams(entry, 'bsuite02', { image: `file:${elsewhere}` }, null,
            { worker, inputRoots: [path.join(root, 'data', 'suite-inputs')] }), /outside the folders/);
        assert.throws(() => svc._buildCalibrationParams(entry, 'bsuite03', { image: 'asset:nope.png' }, null, { worker }),
            /"nope\.png", which is not in/);
        // ★ Nor is a file the card itself names. The gauge took another one, said so in the
        // log only, and saved the figures: on 2026-12-30 a face card was measured on a
        // screenshot. The error is marked, so a sweep skips the card instead of failing it.
        const warm = { meta: { warmupParams: { image: 'asset:nope.png' } }, effective: entry.effective };
        assert.throws(() => svc._buildCalibrationParams(warm, 'bwarm000', null, null, { worker }),
            (e) => e.missingInput === true && /"nope\.png", which is not in/.test(e.message) && e.message.includes(assets));
        // ★ The standard files come with git: found on a machine with no assets folder, and
        // never replaced by a file of the same name in the machine's own.
        const { STANDARD_DIR } = require('./suitePlan');
        const std = fs.readdirSync(STANDARD_DIR).find(f => /\.jpg$/.test(f));
        fs.mkdirSync(path.join(assets, 'standard'));
        fs.writeFileSync(path.join(assets, 'standard', std), 'not the standard one');
        for (const dir of ['', assets]) {
            svc.assetsDir = dir;
            assert.strictEqual(svc._namedAsset(`asset:standard/${std}`, 'image'), path.join(STANDARD_DIR, std));
            assert.throws(() => svc._namedAsset('asset:standard/../README.md', 'image'), /run git pull/, 'nothing outside its folder');
        }
        fs.rmSync(path.join(assets, 'standard'), { recursive: true });
        // A slot the card names nothing for still gets a file: a gauge with no suite runs.
        assert.ok(svc._buildCalibrationParams(entry, 'bwarm001', null, null, { worker }).image.endsWith('pick.png'));
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('every exposed seed is replaced, whatever node it sits on', () => {
        // ★ The 360 panorama's seed is a primitive (`seed_7` on `7.value`) and the
        // Gemma captioners' sits in a widget group (`sampling_mode.seed`): both were
        // missed, so the panorama could be calibrated from ComfyUI's cache and the
        // captioners ran the suite's seed 0 verbatim.
        const params = [
            { key: 'seed_7', type: 'number', nodeId: '7', field: 'value' },
            { key: 'seed_1', type: 'number', nodeId: '1', field: 'sampling_mode.seed' },
            { key: 'ksampler_seed_3', type: 'number', nodeId: '3', field: 'seed' },
            { key: 'noise', type: 'number', nodeId: '4', field: 'noise_seed' },
            { key: 'seed', type: 'number', nodeId: '5', field: 'value' },
        ];
        for (const p of params) assert.ok(isSeedParam(p), `${p.key} / ${p.field} is a seed`);
        // The shared list the client's copy of the rule should be tested against too.
        const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'seedParam.fixture.json'), 'utf8'));
        const asGiven = (p) => (p.keyOnly ? { key: p.key } : { key: p.key, field: p.field });
        for (const p of fixture.seeds) assert.ok(isSeedParam(asGiven(p)), `${p.key} / ${p.field || '(key only)'} is a seed`);
        for (const p of fixture.notSeeds) assert.ok(!isSeedParam(asGiven(p)), `${p.key} / ${p.field || '(key only)'} is not a seed`);
        const svc = new BenchmarkService({ worker: stubWorker(), registry: null, comfyConfig: {}, assetsDir: '' });
        const pv = svc._buildCalibrationParams({ meta: {}, effective: { exposedParameters: params } }, 'bseed000', { seed_1: 0 });
        for (const p of params) assert.strictEqual(typeof pv[p.key], 'number', `${p.key} was given a fresh seed`);
        assert.notStrictEqual(pv.seed_1, 0, 'the suite\'s seed 0 is not run verbatim');
    });

    test('the key alone says the same as key + field on every bundle', () => {
        // ★ A job record carries param keys, not fields: the ingredients zip and the
        // relaunch panel can only ask with the key, so the key rule must agree with
        // calibration's on every param the library exposes.
        const wfDir = path.join(__dirname, '..', '..', 'workflows');
        let seen = 0, seeds = 0;
        for (const id of fs.readdirSync(wfDir)) {
            if (id.startsWith('_')) continue;
            const metaPath = path.join(wfDir, id, `${id}.meta.json`);
            if (!fs.existsSync(metaPath)) continue;
            for (const p of JSON.parse(fs.readFileSync(metaPath, 'utf8')).exposedParameters || []) {
                seen++;
                const full = isSeedParam(p);
                if (full) seeds++;
                assert.strictEqual(isSeedParam({ key: p.key }), full, `${id}: ${p.key} (${p.field})`);
            }
        }
        assert.ok(seen > 0 && seeds > 0, 'the library was read');
    });

    await atest('the report counts a primitive seed among the ones randomized', async () => {
        // The panorama's row read "0 seeds randomized": its seed is a PrimitiveInt
        // linked into both samplers, which the literal pass never sees.
        const worker = stubWorker();
        const svc = new BenchmarkService({
            worker, comfyConfig: {}, assetsDir: '',
            registry: { get: () => ({
                unavailable: false, meta: {},
                effective: { exposedParameters: [{ key: 'seed_7', type: 'number', nodeId: '7', field: 'value' }] },
                apiWorkflow: { 7: { class_type: 'PrimitiveInt', inputs: { value: 360001 } }, 3: { class_type: 'KSampler', inputs: { seed: ['7', 0] } } },
            }) },
        });
        svc._watchVram = () => ({ stop: async () => ({}) });
        svc._runOnce = async () => { throw new Error('REACHED_RUN'); };
        await assert.rejects(() => svc.calibrate('image_qwen_image_2512_360_panorama'), reachedRun);
        assert.strictEqual(svc.lastRun.seedsRandomized, 1);
        assert.notStrictEqual(svc.lastRun.paramValues.seed_7, 360001, 'the graph\'s own seed is not what runs');
    });

    // --- AdminCalibrator must not restart ComfyUI under a running calibration --
    const makeCal = () => {
        const configManager = { load: () => ({ config: { comfy_ui: { api_port: 8199 }, queue: {}, assets: {} } }) };
        const cal = new AdminCalibrator({ configManager, registry: { get: () => null } });
        const stops = [];
        cal._stopWorker = async () => { stops.push(1); cal.worker = null; };
        cal._waitForPortFree = async () => true;
        cal._spawnSig = cal._pathSig(cal.comfyConfig);
        cal._spawnFlagSig = cal._flagSig(cal.comfyConfig);
        return { cal, stops };
    };

    await atest('a launch that would restart ComfyUI is refused while a calibration runs on it', async () => {
        // ★ A gauge click or a launch during a library sweep restarted ComfyUI
        // whenever the perf flags or the bind differed, and the sweep recorded a
        // bundle that was fine as FAILED.
        const { cal, stops } = makeCal();
        cal.worker = { getStatus: () => ({ state: 'busy' }) };   // loopback, so a network launch must rebind
        await assert.rejects(() => cal.launchBackend(), /running a calibration/);
        cal.worker = { getStatus: () => ({ state: 'idle' }) };   // between bundles, still claimed
        cal._calibrating = 'image_x';
        await assert.rejects(() => cal.launchBackend(), /calibration of image_x/);
        assert.strictEqual(stops.length, 0, 'nothing was stopped');
    });

    await atest('the calibration that holds the claim may restart for its own flags', async () => {
        const { cal, stops } = makeCal();
        cal.worker = { getStatus: () => ({ state: 'idle' }) };
        cal._calibrating = 'wf';
        cal._spawnFlagSig = 'sage=true|fp16acc=true';             // differs from what wf wants
        // No install configured, so the relaunch stops right after the restart.
        await assert.rejects(() => cal._ensureWorker({ workflowId: 'wf' }), /Configure the ComfyUI paths/);
        assert.strictEqual(stops.length, 1, 'it restarted');
    });

    await atest('a second calibration is refused before it can restart ComfyUI', async () => {
        const { cal, stops } = makeCal();
        cal._calibrating = 'a';
        await assert.rejects(() => cal.calibrate('b'), /Another calibration is running \(a\)/);
        assert.strictEqual(stops.length, 0);
        assert.strictEqual(cal._calibrating, 'a', 'the refused call does not release the other\'s claim');
    });

    await atest('while a library sweep holds the calibrator, only its own calls get through', async () => {
        // Between two sweep bundles nothing is running, so a gauge click there was
        // accepted and the sweep's next bundle then refused and recorded as FAILED.
        const { cal } = makeCal();
        const hold = cal.reserve('the library sweep');
        assert.throws(() => cal.reserve('another sweep'), /already using/);
        await assert.rejects(() => cal.calibrate('card_click'), /the library sweep is running/);
        // The sweep's own call passes the claim (and stops here: no install configured).
        await assert.rejects(() => cal.calibrate('bundle', { reservation: hold }), /Configure the ComfyUI paths/);
        assert.strictEqual(cal._calibrating, null, 'its claim is released after a failure');
        hold.release();
        await assert.rejects(() => cal.calibrate('card_click'), /Configure the ComfyUI paths/, 'released: anyone may calibrate again');
    });

    await atest('a sweep cannot take the calibrator from a card being calibrated', async () => {
        const { cal } = makeCal();
        cal._calibrating = 'image_x';
        assert.throws(() => cal.reserve('the library sweep'), /image_x is being calibrated/);
        assert.strictEqual(cal.gauging(), 'image_x', 'and the rest of the server can see it');
        cal._calibrating = null;
        const hold = cal.reserve('the library sweep');
        cal._calibrating = 'bundle';
        assert.strictEqual(cal.gauging(), null, 'inside a sweep it is the sweep that says so');
        hold.release();
    });

    await atest('an assets folder saved in Settings is used by the next calibration', async () => {
        // It was read when ComfyUI started, and the old folder went on feeding the runs.
        const configManager = { load: () => ({ config: { comfy_ui: { api_port: 8199 }, queue: {}, assets: { dir: 'J:/_new' } } }) };
        const cal = new AdminCalibrator({ configManager, registry: { get: () => null } });
        cal._ensureWorker = async () => {};
        cal._scheduleIdleFree = () => {};
        let used = null;
        cal.bench = { assetsDir: 'J:/_old', calibrate: async function () { used = this.assetsDir; return {}; } };
        await cal.calibrate('wf');
        assert.strictEqual(used, 'J:/_new');
    });

    await atest('stopping a ComfyUI ends the calibration that ran on it', async () => {
        // ★ "Restart & take over" on a ComfyUI ComfyQ did not start: no process exit is
        // seen, and the calibration waited out its two hours.
        const configManager = { load: () => ({ config: { comfy_ui: { api_port: 8199 }, queue: {}, assets: {} } }) };
        const cal = new AdminCalibrator({ configManager, registry: { get: () => null } });
        const said = [];
        cal.worker = { currentJobId: 'bench_1', emit: (ev, d) => said.push([ev, d.jobId, d.errorReason]), shutdown: async () => {}, process: null, getStatus: () => ({ state: 'busy' }) };
        await cal._stopWorker();
        assert.deepStrictEqual(said, [['failed', 'bench_1', 'comfyui-process-exited']]);
    });

    // --- on a card larger than 32 GB, the admin gauge holds ComfyUI by itself --
    // Every ComfyUI it starts is recorded with its reserve; `adopted` is one a previous
    // ComfyQ left running with the flags given.
    const bigCard = ({ totalGb = 95.55, comfy = {}, adopted = null, external = null } = {}) => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-hold-'));
        process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
        const comfy_ui = { root_path: root, python_executable: 'python', api_port: 8199, ...comfy };
        const cal = new AdminCalibrator({ configManager: { load: () => ({ config: { comfy_ui, queue: {}, assets: {} } }) }, registry: { get: () => ({ meta: {} }) } });
        const started = [], theirJobs = [], ran = [];
        let first = true;
        cal._waitForPortFree = async () => true;
        cal._scheduleIdleFree = () => {};
        cal._makeWorker = ({ comfyConfig }) => {
            const found = first ? (external || adopted) : null;
            first = false;
            const reserve = reserveVramGb(found || comfyConfig);
            return {
                process: { stop: async () => {}, adoptedFlags: adopted },
                start: async () => { if (!found) started.push(reserve); return { external: !!found && !!external, adopted: !!found && !!adopted }; },
                shutdown: async () => {}, getStatus: () => ({ state: 'idle' }),
                rest: {
                    ping: async () => ({ system: { argv: ['main.py', ...(reserve ? ['--reserve-vram', String(reserve)] : [])] }, devices: [{ type: 'cuda', vram_total: totalGb * GB }] }),
                    getQueue: async () => ({ queue_running: theirJobs, queue_pending: [] }),
                },
            };
        };
        // The run itself is not what these check: only the ComfyUI it would run on.
        const gauge = () => cal.calibrate('x');
        const ensure = cal._ensureWorker.bind(cal);
        cal._ensureWorker = async (o) => { await ensure(o); cal.bench.calibrate = async () => { ran.push(runningLaunch((await cal.worker.rest.ping()).system.argv).reserveVramGb); return {}; }; };
        return { cal, started, ran, theirJobs, gauge };
    };

    await atest('the gauge restarts ComfyUI once with the room of a 5090, and keeps it for the next card', async () => {
        const { started, ran, gauge } = bigCard();
        await gauge(); await gauge();
        assert.deepStrictEqual(ran, [65.25, 65.25]);
        assert.deepStrictEqual(started, [1.5, 65.25], 'one normal start, which tells how big the card is, and one restart');
    });
    await atest('a card of 32 GB is measured on the ComfyUI already there', async () => {
        const { started, ran, gauge } = bigCard({ totalGb: 31.84 });
        await gauge();
        assert.deepStrictEqual([started, ran], [[1.5], [1.5]]);
    });
    await atest('an admin who turned the reserve off gets the hold all the same', async () => {
        const { ran, gauge } = bigCard({ comfy: { reserve_vram: false } });
        await gauge();
        assert.deepStrictEqual(ran, [65.25]);
    });
    await atest('a ComfyUI left by the ComfyQ before is held too', async () => {
        const { started, ran, gauge } = bigCard({ adopted: { reserve_vram: true, reserve_vram_gb: 1.5 } });
        await gauge();
        assert.deepStrictEqual([started, ran], [[65.25], [65.25]]);
        // One it had left held is right as it is: not restarted twice to end the same.
        const held = bigCard({ adopted: { reserve_vram: true, reserve_vram_gb: 65.25 } });
        await held.cal._ensureWorker({});
        await held.gauge();
        assert.deepStrictEqual([held.started, held.ran], [[], [65.25]]);
    });
    await atest('opening ComfyUI afterwards gives it the whole card back, but never under a measurement', async () => {
        const { cal, started, gauge } = bigCard();
        await gauge();
        cal._calibrating = 'x';
        await cal.launchBackend().catch(() => {});
        assert.strictEqual(started.at(-1), 65.25, 'a card is being measured: left alone');
        cal._calibrating = null;
        const hold = cal.reserve('the library sweep');
        await cal._ensureWorker({});
        assert.strictEqual(started.at(-1), 65.25, 'between two cards of a sweep: left alone');
        hold.release();
        await cal._ensureWorker({});
        assert.strictEqual(started.at(-1), 1.5);
        // Also one held by a ComfyQ that was restarted since.
        const later = bigCard({ adopted: { reserve_vram: true, reserve_vram_gb: 65.25 } });
        await later.cal._ensureWorker({}); await later.cal._ensureWorker({});
        assert.deepStrictEqual(later.started, [1.5]);
    });
    await atest('a job started from ComfyUI\'s own page is never cut for a measurement', async () => {
        const { cal, started, theirJobs, gauge } = bigCard();
        await cal._ensureWorker({});
        theirJobs.push(['their prompt']);
        await assert.rejects(gauge, /own page/);
        assert.deepStrictEqual(started, [1.5], 'not restarted');
        theirJobs.length = 0;
        await gauge();
        theirJobs.push(['their prompt']);
        await cal._ensureWorker({});
        assert.deepStrictEqual(started, [1.5, 65.25], 'nor to give the card back: the next launch does');
    });
    await atest('Restart replaces a ComfyUI this ComfyQ had not taken hold of yet', async () => {
        const { cal, started } = bigCard({ adopted: { reserve_vram: true, reserve_vram_gb: 1.5 } });
        assert.strictEqual((await cal.restartBackend()).restarted, true);
        assert.deepStrictEqual(started, [1.5], 'the one found was stopped and a new one started');
        const none = bigCard();
        await none.cal.restartBackend();
        assert.deepStrictEqual(none.started, [1.5], 'with none running: one start, not two');
    });
    await atest('a ComfyUI started by hand is left running: the refusal is the run\'s own', async () => {
        const { started, ran, gauge } = bigCard({ external: { reserve_vram: false } });
        await gauge();
        assert.deepStrictEqual([started, ran], [[], [null]]);
    });

    // --- the end of a run that nobody announces -------------------------------
    const quietWorker = (queue) => {
        const w = stubWorker();
        const did = [];
        w.did = did;
        w.rest.getQueue = queue;
        w.submit = async (runId) => { w.currentJobId = runId; w.currentPromptId = 'p1'; };
        w.cancel = async () => { did.push('cancel'); };
        w.finalize = () => { did.push('finalize'); w.currentJobId = null; };
        return w;
    };
    const runOnce = (w, watch) => {
        const svc = new BenchmarkService({ worker: w, registry: null, comfyConfig: {}, assetsDir: '' });
        svc.promptWatch = watch;
        const late = new Promise((_, rej) => { setTimeout(() => rej(new Error('still waiting')), 1500).unref?.(); });
        const keep = setTimeout(() => {}, 2000);
        return Promise.race([svc._runOnce({ id: 'wf', effective: { exposedParameters: [] }, meta: {} }, {}, {}, 'bench_1', w), late]).finally(() => clearTimeout(keep));
    };
    await atest('a run ComfyUI no longer has ends the calibration', async () => {
        const w = quietWorker(async () => ({ queue_running: [], queue_pending: [] }));
        await assert.rejects(() => runOnce(w, { everyMs: 5 }), /no longer has this run/);
        assert.deepStrictEqual(w.did, ['finalize'], 'the worker is free for the next card');
    });
    await atest('a ComfyUI that stopped answering ends it too, after a while', async () => {
        const w = quietWorker(async () => { throw new Error('ECONNREFUSED'); });
        await assert.rejects(() => runOnce(w, { everyMs: 5, silentMs: 30 }), /stopped answering/);
    });
    await atest('a run ComfyUI still has is waited for', async () => {
        let running = [[0, 'p1']];
        const w = quietWorker(async () => ({ queue_running: running, queue_pending: [] }));
        await assert.rejects(() => runOnce(w, { everyMs: 5 }), /still waiting/);
        running = [];                                              // let it end, or its timer holds this process
        for (let i = 0; i < 100 && !w.did.length; i++) await new Promise(r => setTimeout(r, 5));
    });

    await atest('a card is not calibrated beside another lane\'s job', async () => {
        const worker = stubWorker();
        const lane = (over) => ({ name: 'Klein edit', workflowId: 'image_klein', busy: true, ...over });
        const svc = stubFor([], []);
        svc.worker = worker;
        svc.lanes = { list: () => [lane({})] };
        await assert.rejects(() => svc.calibrate('wf'), /Klein edit is running a job on the same graphics card/);
        svc.lanes = { list: () => [lane({ busy: false })] };
        await assert.rejects(() => svc.calibrate('wf'), reachedRun);
    });

    await atest('the opener restart waits for a calibration too', async () => {
        const { cal, stops } = makeCal();
        cal.worker = { getStatus: () => ({ state: 'idle' }) };
        cal._workerNetwork = true;                                 // already network-bound: no rebind
        cal._calibrating = 'image_x';
        await assert.rejects(() => cal.ensureOpenerLoaded(), /opener/);
        assert.strictEqual(stops.length, 0);
    });

    await atest('a worker whose ComfyUI died is shut down before it is replaced', async () => {
        // ★ It was overwritten instead, and its WebSocket client went on
        // reconnecting to the port for ever — one more per crash.
        const configManager = { load: () => ({ config: { comfy_ui: { api_port: 8199 }, queue: {}, assets: {} } }) };
        const cal = new AdminCalibrator({ configManager, registry: { get: () => null } });
        let shut = 0, stopped = 0;
        cal.worker = {
            getStatus: () => ({ state: 'down' }),
            shutdown: async () => { shut++; },
            process: { stop: async () => { stopped++; } },
        };
        await assert.rejects(() => cal.launchBackend(), /Configure the ComfyUI paths/);
        assert.strictEqual(shut, 1, 'its WebSocket was closed');
        assert.strictEqual(stopped, 1, 'and its (already exited) process told to stop');
        assert.strictEqual(cal.worker, null);
    });

    // The figure lane admission reads goes up, never down, on one graph.
    {
        const g = { 1: { class_type: 'A' } }, other = { 1: { class_type: 'B' } };
        const first = keepHighestVram({ vramPeakGb: 12.64 }, null, g);
        assert.strictEqual(first.vramPeakGb, 12.64);
        const lower = keepHighestVram({ vramPeakGb: 8.31 }, first, g);
        assert.strictEqual(lower.vramPeakGb, 12.64, 'a lower run must not lower the figure');
        assert.strictEqual(lower.vramLastPeakGb, 8.31, 'what the run measured stays visible');
        assert.strictEqual(keepHighestVram({ vramPeakGb: 14 }, first, g).vramPeakGb, 14);
        assert.strictEqual(keepHighestVram({ vramPeakGb: 8.31 }, first, other).vramPeakGb, 8.31, 'a changed graph starts again');
        assert.strictEqual(keepHighestVram({ vramPeakGb: 8.31 }, { vramPeakGb: 12.64 }, g).vramPeakGb, 12.64, 'a file from before the hash keeps its higher figure');
        assert.strictEqual(keepHighestVram({ vramPeakGb: null }, first, g).vramPeakGb, 12.64, 'a run with no reading keeps the figure');
        passed += 6;
    }

    finished = true;
    if (process.exitCode) console.error(`\nvramWatch: ${passed} checks passed, some FAILED`);
    else console.log(`\nvramWatch: all ${passed} checks passed`);
};

run();
