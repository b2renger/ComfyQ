// TrainingService — the LoRA training panel's server side, against a fake training ComfyUI.
// No real ComfyUI, GPU or process is touched: fetch, the port probe, the launcher and
// nvidia-smi are injected, and both installs are temp folders.
// Run: node server/training/trainingService.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TrainingService, checkCaptions, nanStep } = require('./trainingService');
const { trainingGraph, cardGraph } = require('./graphs');
const { PRESETS } = require('./presets');

let pass = 0;
const ok = (what, cond) => { assert.ok(cond, what); pass++; };
const eq = (what, a, b) => { assert.deepStrictEqual(a, b, what); pass++; };
async function rejects(what, p, re) {
    let err = null;
    try { await p; } catch (e) { err = e; }
    assert.ok(err, `${what}: expected a refusal`);
    if (re) assert.ok(re.test(err.message), `${what}: "${err.message}" does not match ${re}`);
    pass++;
    return err;
}

const REPO = path.resolve(__dirname, '..', '..');
const WORKFLOWS = path.join(REPO, 'workflows');

// At most 2 s: a wait that never ends is a failure, not a hang.
async function until(cond) {
    for (let i = 0; i < 200; i++) { if (await cond()) return; await new Promise(r => setTimeout(r, 10)); }
    assert.fail('waited 2 s for something that did not happen');
}

// ---- a fake machine: serving install + training install side by side --------------------
const made = [];
process.on('exit', () => made.forEach(d => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* a file still open */ } }));
function machine({ omniInServing = false, trainingVersion = '0.46.2' } = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-training-'));
    made.push(tmp);
    const serving = path.join(tmp, 'ComfyUI_windows_portable', 'ComfyUI');
    const train = path.join(tmp, 'ComfyUI_windows_training');
    for (const d of [path.join(serving, 'output', 'batch1'), path.join(serving, 'models', 'loras'), path.join(serving, 'custom_nodes'),
        path.join(train, 'python_embeded'), path.join(train, 'ComfyUI', 'custom_nodes', 'ComfyUI-OmniLoRA'),
        path.join(train, 'ComfyUI', 'models', 'loras'), path.join(train, 'ComfyUI', 'output'), path.join(train, 'datasets')]) {
        fs.mkdirSync(d, { recursive: true });
    }
    fs.writeFileSync(path.join(serving, 'comfyui_version.py'), '__version__ = "0.46.2"\n');
    fs.writeFileSync(path.join(train, 'ComfyUI', 'comfyui_version.py'), `__version__ = "${trainingVersion}"\n`);
    fs.writeFileSync(path.join(train, 'python_embeded', process.platform === 'win32' ? 'python.exe' : 'python'), '');
    fs.writeFileSync(path.join(train, 'ComfyUI', 'main.py'), '');
    fs.writeFileSync(path.join(train, 'ComfyUI', 'extra_model_paths.yaml'), '');
    fs.writeFileSync(path.join(train, 'ComfyUI', 'custom_nodes', 'ComfyUI-OmniLoRA', 'pyproject.toml'), 'version = "1.0.2"\n');
    if (omniInServing) fs.mkdirSync(path.join(serving, 'custom_nodes', 'ComfyUI-OmniLoRA'));
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(serving, 'output', 'batch1', `watch_${i}.png`), `png${i}`);
    return { tmp, serving, train, dataDir: path.join(tmp, 'data') };
}

// A fake training ComfyUI: `state` decides what each endpoint answers.
function fakeComfy(state) {
    const calls = [];
    const fetch = async (url, opts = {}) => {
        const u = new URL(url);
        // As ComfyUI will be once its addresses without /api are gone.
        if (!u.pathname.startsWith('/api/')) return { ok: false, status: 404, json: async () => null };
        u.pathname = u.pathname.slice(4);
        const body = opts.body ? JSON.parse(opts.body) : null;
        calls.push({ port: u.port, path: u.pathname, method: opts.method || 'GET', body });
        const reply = (status, json) => ({ ok: status < 400, status, json: async () => json });
        if (u.port !== '8190') return reply(state.servingUp ? 200 : 503, {});            // the serving ComfyUI's /free
        if (!state.up) throw new Error('ECONNREFUSED');
        if (state.slow && u.pathname !== '/system_stats') throw new Error('aborted');
        if (u.pathname === '/prompt' && state.sending) await state.sending;
        if (u.pathname === '/queue' && !opts.method) return reply(200, state.queue || { queue_running: [], queue_pending: [] });
        if (u.pathname === '/omni_lora/metrics') return state.omni ? reply(200, { runs: state.tracked || [] }) : reply(404, null);
        if (u.pathname === '/system_stats') return reply(200, { system: {} });
        if (u.pathname === '/prompt') {
            if (state.refuse) return reply(400, { error: 'bad', node_errors: { 6: 'nope' } });
            state.prompts = (state.prompts || 0) + 1;
            state.lastPrompt = body.prompt;
            return reply(200, { prompt_id: `p${state.prompts}` });
        }
        if (u.pathname.startsWith('/history/')) {
            const id = u.pathname.split('/').pop();
            return reply(200, state.history?.[id] ? { [id]: state.history[id] } : {});
        }
        if (u.pathname === '/free' || u.pathname === '/interrupt' || u.pathname === '/queue') return reply(200, {});
        return reply(404, null);
    };
    const proc = {
        pidsOnPort: async (port) => (port === 8190 && state.up ? [4242] : []),
        killPid: async (pid) => { state.killed = pid; state.up = false; return true; },
        pidAlive: () => !state.crashed,
        launchDetached: async (o) => { state.launches = (state.launches || 0) + 1; await state.launching; state.launched = o; return { pid: 777 }; },
    };
    return { fetch, proc, calls };
}

function service(m, state, mode = 'admin', blocker = undefined, opts = {}) {
    const { fetch, proc, calls } = fakeComfy(state);
    const svc = new TrainingService({
        config: () => ({ comfy_ui: { root_path: m.serving, output_dir: path.join(m.serving, 'output'), api_port: 8188 } }),
        mode: () => mode, blocker, dataDir: m.dataDir, workflowsDir: WORKFLOWS, fetch, proc,
        gpu: async () => ({ usedMb: state.usedMb ?? 2000, totalMb: 32607 }), pollMs: 5, promptPollMs: 1, startPollMs: 5, ...opts,
    });
    return { svc, calls };
}

(async () => {
    // ---- helpers
    eq('nanStep reads the trainer message', nanStep('[OmniLoRA] Training loss became non-finite (nan) at step 943. Training aborted'), 943);
    eq('nanStep: another error is not a NaN', nanStep('CUDA out of memory'), null);

    // ---- graphs
    const tg = trainingGraph({ preset: PRESETS.krea2, datasetPath: '/d/zk', name: 'zk', steps: 1250, rank: 32, learningRate: 4e-4, every: 250, loraDir: '/l' });
    eq('training graph: the trigger is in the captions, never the loader', tg[4].inputs.trigger_word, '');
    eq('training graph: a copy every 250 steps into the training loras', [tg[6].inputs.checkpoint_every_n_steps, tg[6].inputs.custom_checkpoint_dir], [250, '/l']);
    ok('training graph: Krea 2 without attn.wq (NaN at step 2 otherwise)', tg[6].inputs.enable_target_module_filter && !/wq/.test(tg[6].inputs.target_module_filter));
    eq('training graph: MOSS has no module filter', trainingGraph({ preset: PRESETS.moss, datasetPath: '/d', name: 'm', steps: 750, rank: 32, learningRate: 2e-4, every: 250, loraDir: '/l' })[6].inputs.enable_target_module_filter, undefined);

    const kb = cardGraph({ workflowsDir: WORKFLOWS, cardId: 'image_krea2_turbo_t2i_lora', text: 'zk, a watch', seed: 7, lora: null, prefix: 'comfyq_training/x' });
    eq('Krea baseline: the card\'s LoRA branch off, improver off', [kb['30:23'].inputs.value, kb['30:24'].inputs.value], [false, false]);
    const kl = cardGraph({ workflowsDir: WORKFLOWS, cardId: 'image_krea2_turbo_t2i_lora', text: 'zk', seed: 7, lora: 'zk_step_00500.safetensors', strength: 0.8, prefix: 'p' });
    eq('Krea with a copy: branch on, the copy loaded', [kl['30:23'].inputs.value, kl['30:15'].inputs.lora_name, kl['30:15'].inputs.strength_model], [true, 'zk_step_00500.safetensors', 0.8]);
    eq('Krea: the prompt and seed reach the graph', [kl['30:19'].inputs.value, kl['30:3'].inputs.seed, kl['29'].inputs.filename_prefix], ['zk', 7, 'p']);
    const mb = cardGraph({ workflowsDir: WORKFLOWS, cardId: 'image_moss_image_base_t2i', text: 'x', seed: 1, lora: null, prefix: 'p' });
    ok('MOSS baseline: the LoRA loader is out, the model wired straight', !mb['900'] && mb['115'].inputs.model[0] === '101');
    const ml = cardGraph({ workflowsDir: WORKFLOWS, cardId: 'image_moss_image_t2i', text: 'x', seed: 1, lora: 'wm2_step_00750.safetensors', prefix: 'p' });
    eq('MOSS SFT with a copy: the loader in place', [ml['900'].inputs.lora_name, ml['115'].inputs.model[0]], ['wm2_step_00750.safetensors', '900']);
    ok('cardGraph: an unknown card is refused', (() => { try { cardGraph({ workflowsDir: WORKFLOWS, cardId: 'nope', text: '', seed: 1, prefix: 'p' }); return false; } catch { return true; } })());

    // ---- captions
    const items = (s, r) => [...s.map(c => ({ role: 'subject', caption: c })), ...r.map(c => ({ role: 'regularisation', caption: c }))];
    eq('captions: a clean set gives only the count warning', checkCaptions(items(Array(20).fill('zkw, a watch'), Array(20).fill('a watch')), 'zkw'), []);
    ok('captions: no trigger set is an error', checkCaptions(items(['a'], []), '').some(c => c.level === 'error' && /trigger/.test(c.text)));
    ok('captions: a subject caption without the trigger is an error', checkCaptions(items(['zkw, a', 'a watch'], ['b']), 'zkw').some(c => c.level === 'error' && /1 subject/.test(c.text)));
    ok('captions: the trigger in a regularisation caption is an error', checkCaptions(items(['zkw, a'], ['a zkw watch']), 'zkw').some(c => c.level === 'error' && /regularisation/.test(c.text)));
    ok('captions: no regularisation is a warning, not an error', checkCaptions(items(Array(20).fill('zkw'), []), 'zkw').every(c => c.level === 'warning'));
    ok('captions: an empty caption is an error', checkCaptions([{ role: 'subject', caption: '' }], 'zkw').some(c => c.level === 'error' && /no caption/.test(c.text)));

    // ---- install checks
    {
        const m = machine({ omniInServing: true, trainingVersion: '0.45.5' });
        const { svc } = service(m, {});
        const inst = svc.install();
        ok('install: OmniLoRA in the SERVING install is a problem', inst.problems.some(p => /SERVING/.test(p)));
        ok('install: a version mismatch is a warning', inst.warnings.some(w => /0\.45\.5/.test(w) && /0\.46\.2/.test(w)));
        eq('install: OmniLoRA version read', inst.omnilora, '1.0.2');
        await rejects('start: refused while a problem stands', svc.start(), /SERVING/);
        const none = service({ ...m, serving: path.join(m.tmp, 'elsewhere', 'x', 'ComfyUI') }, {}).svc.install();
        ok('install: a missing training install says how to make one', none.problems.some(p => /No training install/.test(p)));
    }

    // ---- start / stop / serving blocker
    {
        const m = machine();
        const state = { up: false, omni: false };
        const { svc } = service(m, state);
        eq('nothing running: serving is allowed', await svc.servingBlocker(), null);
        const s = await svc.start();
        ok('start: launches the training python on 127.0.0.1:8190 from the training root',
            state.launched.exe.includes('ComfyUI_windows_training') && state.launched.args.join(' ').includes('--listen 127.0.0.1 --port 8190') && state.launched.cwd === m.train && s.starting);
        ok('start: no Sage or fast flags', !state.launched.args.some(a => /sage|--fast/.test(a)));
        ok('starting: serving is refused', /is starting/.test(await svc.servingBlocker()));
        state.up = true; state.omni = true;
        await until(async () => !(await svc.status()).comfy.starting);
        ok('running: serving is refused', /training ComfyUI is running/.test(await svc.servingBlocker()));
        const st = await svc.status();
        ok('status: running, not foreign', st.comfy.running && !st.comfy.foreign);
        await svc.stop();
        eq('stop: the training ComfyUI\'s PID is killed', state.killed, 4242);
        state.launched = null;
        await svc.start();
        ok('start right after a stop: launches again (it answered "starting" and did nothing)', !!state.launched);
        state.killed = null;
        await svc.stop();
        eq('stop while it boots, before it holds its port: its process is ended', state.killed, 777);
        ok('...and it is not "starting" any more', !(await svc.status()).comfy.starting);

        state.launches = 0;
        await Promise.all([svc.start(), svc.start()]);
        eq('two clicks on Start launch one ComfyUI', state.launches, 1);
        await svc.stop();

        let go; state.launching = new Promise(r => { go = r; });
        state.killed = null;
        const slow = svc.start();
        await until(async () => state.launches === 2);
        await svc.stop();
        go(); await slow; state.launching = null;
        eq('stopped while it was being launched: the process is ended when there is one', state.killed, 777);
        ok('...and nothing is starting', !(await svc.status()).comfy.starting);

        state.crashed = true;
        await svc.start();
        await until(async () => !(await svc.status()).comfy.starting);
        ok('a ComfyUI that dies at start: said with its log, not "starting" for 3 minutes', /stopped while it was starting.*comfyui-8190\.err\.log/.test((await svc.status()).comfy.error));
        eq('...and serving is allowed again', await svc.servingBlocker(), null);
        state.crashed = false;

        const foreign = { up: true, omni: false };
        const f = service(m, foreign).svc;
        await rejects('start: something else on 8190 is left alone', f.start(), /not a training ComfyUI/);
        await rejects('stop: something else on 8190 is left alone', f.stop(), /not the training ComfyUI/);
        eq('foreign process is not killed', foreign.killed, undefined);
        ok('a foreign process does not block serving', (await f.servingBlocker()) === null);

        await rejects('start: refused while serving', service(m, { up: false }, 'student').svc.start(), /admin mode/);

        // ★ A sweep refuses beside a training run; a training run started beside a sweep.
        const taken = service(m, { up: true, omni: true }, 'admin', () => 'A library sweep is running.').svc;
        await rejects('start: refused while a sweep, an update or a calibration has the card', taken.start(), /library sweep is running/);
        await rejects('a run: the same', taken.startRun({ name: 'zk', dataset: 'zk', preset: 'krea2', steps: 500 }), /library sweep is running/);
        await rejects('pictures: the same', taken.makeRegularisation('zk', { preset: 'krea2', prompts: ['a'] }), /library sweep is running/);
        await rejects('an evaluation: the same', taken.evaluate('zk'), /library sweep is running/);
    }

    // ---- datasets
    const m = machine();
    const state = { up: true, omni: true };
    const { svc, calls } = service(m, state);
    svc.createDataset('zkwatch', { trigger: 'zkwatch', subjectClass: 'a wristwatch' });
    await rejects('dataset: a duplicate name is refused', (async () => svc.createDataset('zkwatch'))(), /already exists/);
    await rejects('dataset: a name with a path is refused', (async () => svc.createDataset('../evil'))(), /dataset name/);
    await rejects('dataset: a real-word trigger with spaces is refused', (async () => svc.setDatasetInfo('zkwatch', { trigger: 'a watch' }))(), /made-up word/);
    const added = svc.addFromOutput('zkwatch', ['batch1/watch_0.png', 'batch1/watch_1.png', 'batch1/watch_2.png', 'batch1/watch_3.png', 'batch1/watch_4.png'], { caption: 'zkwatch, a wristwatch, on a desk' }).added;
    eq('from output: copied with the caption beside', [added.length, fs.readFileSync(path.join(m.train, 'datasets', 'zkwatch', 'watch_0.txt'), 'utf8')], [5, 'zkwatch, a wristwatch, on a desk']);
    svc.addFromOutput('zkwatch', ['batch1/watch_5.png'], { role: 'regularisation', caption: 'a wristwatch on a wrist' });
    ok('regularisation pictures are named reg_…', fs.existsSync(path.join(m.train, 'datasets', 'zkwatch', 'reg_watch_5.png')));
    await rejects('from output: a path outside the output folder is refused', (async () => svc.addFromOutput('zkwatch', ['../models/loras/x.png']))(), /not a picture in the output/);
    const up = svc.addUpload('zkwatch', { buffer: Buffer.from('x'), originalName: 'My Photo.JPG', caption: 'zkwatch, a wristwatch' }).added[0];
    eq('upload: plain file name', up, 'my_photo.jpg');
    await rejects('upload: not a picture', (async () => svc.addUpload('zkwatch', { buffer: Buffer.from('x'), originalName: 'x.exe' }))(), /PNG/);
    await rejects('caption: a path is refused', (async () => svc.setCaption('zkwatch', '../../x.png', 'a'))(), /plain file name/);
    svc.setCaption('zkwatch', up, 'zkwatch, a wristwatch,\nin the rain');
    eq('caption: one line', svc.getDataset('zkwatch').items.find(i => i.file === up).caption, 'zkwatch, a wristwatch, in the rain');
    svc.removeItem('zkwatch', up);
    ok('remove: picture and caption gone', !fs.existsSync(path.join(m.train, 'datasets', 'zkwatch', up)) && !fs.existsSync(path.join(m.train, 'datasets', 'zkwatch', 'my_photo.txt')));
    const ds = svc.getDataset('zkwatch');
    eq('dataset: 5 subject + 1 regularisation', [ds.items.filter(i => i.role === 'subject').length, ds.items.filter(i => i.role === 'regularisation').length], [5, 1]);
    eq('output folders list the batch', svc.outputFolders().map(f => [f.folder, f.count]), [['batch1', 6]]);
    await rejects('regularisation prompts must not hold the trigger', svc.makeRegularisation('zkwatch', { preset: 'moss', prompts: ['a zkwatch on a desk'] }), /must not contain/);

    // ---- a run that goes NaN
    await rejects('run: a bad name', svc.startRun({ name: 'Bad Name', dataset: 'zkwatch', preset: 'moss' }), /run name/);
    await rejects('run: steps out of range', svc.startRun({ name: 'wm', dataset: 'zkwatch', preset: 'moss', steps: 20 }), /Steps/);
    await rejects('run: a learning rate that is not a number is refused, not replaced', svc.startRun({ name: 'wm', dataset: 'zkwatch', preset: 'moss', learningRate: null }), /Learning rate/);
    await rejects('run: a learning rate typed in words', svc.startRun({ name: 'wm', dataset: 'zkwatch', preset: 'moss', learningRate: 'fast' }), /Learning rate/);
    await rejects('run: copies too rare', svc.startRun({ name: 'wm', dataset: 'zkwatch', preset: 'moss', every: 5000 }), /copy every/);
    fs.writeFileSync(path.join(m.train, 'ComfyUI', 'models', 'loras', 'taken_step_00250.safetensors'), '');
    await rejects('run: a name whose files exist is refused', svc.startRun({ name: 'taken', dataset: 'zkwatch', preset: 'moss' }), /already exist/);
    const run = await svc.startRun({ name: 'wm2', dataset: 'zkwatch', preset: 'moss', steps: 1500, learningRate: '0,0002' });
    eq('run: a learning rate typed with a comma is the one used', run.learningRate, 2e-4);
    eq('run: sent and running', [run.status, run.promptId, state.lastPrompt[6].inputs.learning_rate, state.lastPrompt[4].inputs.dataset_path], ['running', 'p1', 2e-4, path.join(m.train, 'datasets', 'zkwatch')]);
    ok('run: both ComfyUIs were asked to free their models first', calls.some(c => c.port === '8188' && c.path === '/free') && calls.some(c => c.port === '8190' && c.path === '/free'));
    ok('run in progress: serving is refused', /training run is in progress/.test(await svc.servingBlocker()));
    await rejects('run: a second one at the same time is refused', svc.startRun({ name: 'wm3', dataset: 'zkwatch', preset: 'moss' }), /already in progress/);
    await rejects('stop the training ComfyUI during a run: refused', svc.stop(), /in progress/);
    const lora = path.join(m.train, 'ComfyUI', 'models', 'loras');
    for (const s of ['00250', '00500', '00750']) fs.writeFileSync(path.join(lora, `wm2_step_${s}.safetensors`), `w${s}`);
    fs.writeFileSync(path.join(lora, 'wm2_interrupted_step_00943.safetensors'), 'broken');
    state.tracked = [{ run_id: 'wm2_1795086519', started_at: Date.now() / 1000, max_steps: 1500, status: 'interrupted',
        reason: '[OmniLoRA] Training loss became non-finite (nan) at step 943.', steps: [{ step: 942, loss: 0.4, ema_loss: 0.42, eta_sec: 999 }] }];
    state.history = { p1: { status: { status_str: 'error', completed: false, messages: [['execution_error', { node_type: 'OmniLoRATrainer', exception_message: '[OmniLoRA] Training loss became non-finite (nan) at step 943. Training aborted to prevent corrupting LoRA weights.\n' }]] } } };
    await svc._poll();
    const after = (await svc.status()).runs.find(r => r.name === 'wm2');
    eq('NaN: stopped-nan at step 943, progress kept', [after.status, after.nanStep, after.progress.step], ['stopped-nan', 943, 942]);
    ok('NaN: the message says the earlier copies are kept', /copies saved before it are kept/.test(after.error));
    eq('NaN: three trusted copies, the stop copy not trusted', after.checkpoints.map(c => [c.step, c.trusted]), [[250, true], [500, true], [750, true], [943, false]]);
    eq('after the run: serving is no longer blocked by it (only by the running ComfyUI)', /training ComfyUI is running/.test(await svc.servingBlocker()), true);

    // ---- publish
    await rejects('publish: the NaN-time copy is refused', (async () => svc.publish(after.id, 943))(), /not trusted/);
    const pub = svc.publish(after.id, 750);
    eq('publish: into the serving loras with the MOSS prefix', [pub.file, fs.readFileSync(path.join(m.serving, 'models', 'loras', 'moss_wm2_s750.safetensors'), 'utf8')], ['moss_wm2_s750.safetensors', 'w00750']);
    eq('publish: names the cards that will list it', pub.cards, ['image_moss_image_base_t2i', 'image_moss_image_t2i']);
    await rejects('publish: never overwrites', (async () => svc.publish(after.id, 750))(), /already in the serving/);
    ok('publish: no .part left behind', !fs.readdirSync(path.join(m.serving, 'models', 'loras')).some(f => f.endsWith('.part')));

    // ---- evaluation: a completed prompt with no picture is a failure
    state.history.p2 = { status: { status_str: 'success', completed: true }, outputs: {} };
    await rejects('render: completed with no picture is a failure', svc._render({}), /no picture/);
    state.history = {};
    const ev = await svc.evaluate(after.id, { prompts: ['zkwatch, a wristwatch', 'a wristwatch'], steps: [500, 750] });
    eq('evaluate: baseline + 2 copies × 2 prompts', ev.task.total, 6);
    ok('evaluate: the Training tab is now busy', /busy/.test(await svc.servingBlocker() || '') || svc.task);
    // let every render complete with a picture
    for (let i = 3; i < 3 + 6; i++) state.history[`p${i}`] = { status: { status_str: 'success', completed: true }, outputs: { 9: { images: [{ filename: `e${i}.png`, subfolder: 'comfyq_training/eval_wm2', type: 'output' }] } } };
    for (let t = 0; t < 200 && svc.task; t++) await new Promise(r => setTimeout(r, 5));
    const sheet = svc._run(after.id).eval;
    eq('evaluate: every cell filled, by column then prompt', sheet.cells.flat().length, 6);
    ok('evaluate: cells are paths under comfyq_training', sheet.cells.flat().every(c => typeof c === 'string' && c.startsWith('comfyq_training/')));
    eq('evaluate: columns are no LoRA, then the copies', sheet.columns.map(c => c.label), ['no LoRA', 'step 500', 'step 750']);
    await rejects('eval file: outside comfyq_training is refused', (async () => svc.evalFile('../models/x.png'))(), /No such/);

    // ---- a run the ComfyUI lost
    const r2 = await svc.startRun({ name: 'wk', dataset: 'zkwatch', preset: 'krea2' });
    // ★ One answer that comes late declared the run lost, and it stayed so to its end.
    clearTimeout(svc._timer); svc._schedulePoll = () => {};       // polled by hand from here
    state.slow = true;
    for (let i = 0; i < 5; i++) await svc._poll();
    eq('a training ComfyUI too busy to answer is not a lost run', svc._run(r2.id).status, 'running');
    state.slow = false;
    await svc._poll();
    state.up = false;
    await svc._poll(); await svc._poll();
    eq('gone for two polls: not yet', svc._run(r2.id).status, 'running');
    await svc._poll();
    eq('lost: the training ComfyUI vanished mid-run', svc._run(r2.id).status, 'lost');

    // ---- a task always ends (2026-12-30): it held the machine "busy" until ComfyQ restarted
    const PRINTS = { preset: 'moss', prompts: ['a wristwatch', 'a clock'] };
    const ended = async (s) => { await until(() => !s.svc.task); return (await s.svc.status()).lastTask; };
    {
        const s = { state: { up: true, omni: true, queue: { queue_running: [[1, 'p1']], queue_pending: [] } } };
        Object.assign(s, service(m, s.state, 'admin', undefined, { lostMs: 40 }));
        await s.svc.makeRegularisation('zkwatch', PRINTS);
        await until(() => s.state.prompts === 1);
        ok('while it runs, everything else that wants the card is told', /busy/.test(s.svc.busyNow()));
        await new Promise(r => setTimeout(r, 80));
        ok('a picture that is still in the queue is waited for', !!s.svc.task);
        s.state.up = false;
        ok('the training ComfyUI dies: the task ends, and says why', /ComfyUI stopped/.test((await ended(s)).error));
        eq('...and the machine is free again', await s.svc.servingBlocker(), null);

        s.state.up = true; s.state.queue = null; s.state.prompts = 0;
        await s.svc.makeRegularisation('zkwatch', PRINTS);
        ok('restarted by hand, it knows nothing of the picture: the task ends too', /no longer knows/.test((await ended(s)).error));

        s.state.queue = { queue_running: [[1, 'p1']], queue_pending: [] }; s.state.prompts = 0;
        await s.svc.makeRegularisation('zkwatch', PRINTS);
        await until(() => s.state.prompts === 1);
        s.svc.stopTask();
        ok('it can be stopped', /Stopped by the admin/.test((await ended(s)).error));
        ok('...and the picture is taken out of ComfyUI', s.calls.some(c => c.path === '/interrupt' && c.body?.prompt_id === 'p1'));
        await rejects('stop with nothing running', (async () => s.svc.stopTask())(), /Nothing to stop/);

        // The reason was kept where nobody could read it, and the last sheet was already gone.
        const before = s.svc._run(after.id).eval;
        s.state.usedMb = 30000;
        await s.svc.evaluate(after.id, { prompts: ['a'], steps: [500] });
        ok('a full card is said in the panel', /GB free and this needs/.test((await ended(s)).error));
        eq('...and the last sheet is still there', s.svc._run(after.id).eval, before);
        s.state.usedMb = 2000; s.state.prompts = 0;
        await s.svc.evaluate(after.id, { prompts: ['a'], steps: [500] });
        await until(() => s.state.prompts === 1);
        s.state.up = false;
        await ended(s);
        ok('a sheet cut half way is closed: its empty cells do not wait any more', !!s.svc._run(after.id).eval.endedAt);
        s.state.up = true;
    }

    // ---- two clicks on Start training
    {
        const s = { state: { up: true, omni: true } };
        Object.assign(s, service(m, s.state));
        clearTimeout(s.svc._timer); s.svc._schedulePoll = () => {};
        let go; s.state.sending = new Promise(r => { go = r; });
        const two = Promise.allSettled(['one', 'two'].map(name => s.svc.startRun({ name, dataset: 'zkwatch', preset: 'moss' })));
        await new Promise(r => setTimeout(r, 60)); go();
        const [a, b] = await two;
        ok('two starts at once send one run, and the other is told', a.status === 'fulfilled' && b.status === 'rejected' && /busy/.test(b.reason.message) && s.state.prompts === 1);
        ok('...and that one is in the list', s.svc._runs().some(r => r.name === 'one' && r.status === 'running'));
        s.svc._updateRun(s.svc._runs().find(r => r.name === 'one').id, { status: 'done' });

        s.state.sending = Promise.reject(new Error('aborted')); s.state.sending.catch(() => {});
        await rejects('a start that gets no answer says so', s.svc.startRun({ name: 'three', dataset: 'zkwatch', preset: 'moss' }), /no answer/);
        eq('...it is failed, not "queued" for ever', s.svc._runs().find(r => r.name === 'three').status, 'failed');
        s.state.sending = null;
        ok('...and its name can be used again', (await s.svc.startRun({ name: 'three', dataset: 'zkwatch', preset: 'moss' })).status === 'running');
        eq('...once in the list', s.svc._runs().filter(r => r.name === 'three').length, 1);

        // 200 steps with a copy every 250: the trainer's own last save is the only one
        s.svc._updateRun(s.svc._runs().find(r => r.name === 'three').id, { status: 'done', steps: 200 });
        fs.writeFileSync(path.join(lora, 'three.safetensors'), 'last');
        eq('the last save of a finished run is a copy like the others', s.svc.checkpoints(s.svc._runs().find(r => r.name === 'three')), [{ step: 200, file: 'three.safetensors', trusted: true }]);
    }

    // ---- one caption for each picture
    {
        svc.createDataset('names', { trigger: 'zkn' });
        const put = (originalName, role) => svc.addUpload('names', { buffer: Buffer.from('x'), originalName, role, caption: `zkn ${originalName}` }).added[0];
        eq('photo.png beside photo.jpg gets a name of its own', [put('photo.jpg'), put('photo.png')], ['photo.jpg', 'photo_2.png']);
        eq('...so both keep their caption', svc.getDataset('names').items.map(i => i.caption), ['zkn photo.jpg', 'zkn photo.png']);
        eq('a subject picture called Reg-01 stays a subject picture', [put('Reg-01.png'), put('reg.png'), put('Reg.png')], ['01.png', 'picture.png', 'picture_2.png']);
        eq('...and a regularisation one is named once', put('reg_x.png', 'regularisation'), 'reg_x.png');
        eq('roles', svc.listDatasets().find(d => d.name === 'names'), { name: 'names', subject: 5, regularisation: 1, trigger: 'zkn', subjectClass: '' });
    }

    console.log(`trainingService: ${pass} checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
