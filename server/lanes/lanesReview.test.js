// Lanes and ComfyUI processes: the blind review of 2026-12-23 (docs/code-review-2026-12.md,
// area 2). One check per fix, each written to FAIL on the code before the fix.
// node server/lanes/lanesReview.test.js — fakes and temp folders only: no ComfyUI,
// no socket to a real service, no process started except one PowerShell echo on Windows.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), Module = require('module'), EventEmitter = require('events');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lanes-review-'));
process.env.COMFYQ_LANES_DIR = path.join(tmp, 'lanes');
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

let fails = 0, passes = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passes++; process.stdout.write('  ok   ' + name + '\n'); }
    else { fails++; process.stderr.write('  FAIL ' + name + (extra ? '  ' + String(extra).slice(0, 300) : '') + '\n'); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const quiet = async (fn) => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { console.log = l; console.warn = w; console.error = e; } };

const launcher = require('../workers/comfyLauncher');
launcher.readRegistry = () => ({ procs: {}, history: [] });
launcher.recordStart = () => {};
launcher.recordEvent = () => {};

// No socket in this test: the worker's websocket client is a fake.
{
    class FakeWs extends EventEmitter { isOpen() { return false; } close() {} }
    const f = require.resolve('../workers/comfyWsClient');
    const m = new Module(f); m.filename = f; m.loaded = true; m.exports = { ComfyWsClient: FakeWs }; require.cache[f] = m;
}
// The real worker and process modules, before the lane manager gets fakes.
const { LocalComfyUIWorker } = require('../workers/localComfyUIWorker');
const { ComfyProcess } = require('../workers/comfyProcess');
const nodeSchema = require('../workers/nodeSchema');
const { JobExecutor } = require('../executor/jobExecutor');
const sm = require('../queue/jobStateMachine');

// ---- a lane manager on fake workers and executors -------------------------
const made = [];
let startBehaviour = async () => ({ external: false });
class FakeWorker extends EventEmitter {
    constructor({ comfyConfig }) {
        super();
        this.comfyConfig = comfyConfig; this.port = comfyConfig.api_port; made.push(this);
        this.cancelled = [];
        this.process = { owned: true, claimed: null, stop: async () => { this.stopped = true; }, claim: (pid) => { this.process.claimed = pid; return true; } };
        this.rest = { free: async () => {}, ping: async () => ({ system: { argv: this.argv || [] } }) };
        this.status = { state: 'idle', currentJobId: null };
    }
    async start() { await sleep(60); return startBehaviour(this); }
    async ensureLaunchSettings() { return { replaced: false }; }
    getStatus() { return this.status; }
    async cancel(id) { this.cancelled.push(id); return true; }
    async shutdown() { this.shut = true; }
}
class FakeExecutor {
    constructor(o) { this.o = o; this.running = false; FakeExecutor.all.push(this); }
    start() { this.running = true; } stop() { this.running = false; } onChange() {}
}
FakeExecutor.all = [];
const stub = (rel, exports) => {
    const f = require.resolve(rel);
    const m = new Module(f); m.filename = f; m.loaded = true; m.exports = exports; require.cache[f] = m;
};
const realWorkerModule = require.cache[require.resolve('../workers/localComfyUIWorker')];
const realExecutorModule = require.cache[require.resolve('../executor/jobExecutor')];
stub('../workers/localComfyUIWorker', { LocalComfyUIWorker: FakeWorker });
stub('../executor/jobExecutor', { JobExecutor: FakeExecutor });
delete require.cache[require.resolve('./laneManager')];
const { LaneManager } = require('./laneManager');
require.cache[require.resolve('../workers/localComfyUIWorker')] = realWorkerModule;
require.cache[require.resolve('../executor/jobExecutor')] = realExecutorModule;

function manager({ extras = [], measured = { main: 5, X: 5, Y: 5, C: 5, D: 5, E: 5, A: 5, B: 5 }, onCancel = null } = {}) {
    let config = { instance: { vramGb: 96 }, comfy_ui: { root_path: tmp, api_port: 8188 }, queue: {},
        workflows: { activeWorkflowId: 'main', extraLaneWorkflowIds: extras } };
    const configManager = { load: () => ({ config }), update: (fn) => { config = fn(JSON.parse(JSON.stringify(config))) || config; } };
    const registry = { get: (id) => ({ id, summary: { name: id, calibration: measured[id] ? { vramPeakGb: measured[id] } : undefined }, meta: {}, apiWorkflow: {} }) };
    const queue = { cancelUnserved: (served) => { onCancel?.(served); return []; }, hasOpenBatch: () => false };
    return new LaneManager({ queue, registry, configManager });
}
const lanesFor = (id) => made.filter(w => w.comfyConfig && FakeExecutor.all.some(e => e.o.worker === w && e.o.workflowIds[0] === id));

(async () => {
    console.log('\nlane changes run one at a time (finding 1)');
    await quiet(async () => {
        made.length = 0; FakeExecutor.all.length = 0;
        const m = manager();
        await m.open('main', { primary: true });
        const restore = m.restoreRemembered(['X']);          // boot: not awaited
        await sleep(10);
        const click = m.open('X');                            // an admin's "serve alongside" meanwhile
        await Promise.all([restore, click]);
        check('a restore and a click open one lane for one workflow, not two', lanesFor('X').length === 1, `X lanes: ${lanesFor('X').length}`);
        await m.close('X');
        const left = FakeExecutor.all.filter(e => e.running && e.o.workflowIds[0] === 'X').length;
        check('...and closing it leaves no executor running for it', left === 0, `running: ${left}`);
    });
    await quiet(async () => {
        made.length = 0; FakeExecutor.all.length = 0;
        const m = manager();
        await Promise.all([m.open('A', { primary: true }), m.open('B', { force: true })]);
        const ports = [...m.lanes.values()].map(l => l.port);
        check('two quick opens do not both take the install\'s ComfyUI', new Set(ports).size === 2 && ports.includes(8188), JSON.stringify(ports));
    });
    await quiet(async () => {
        made.length = 0; FakeExecutor.all.length = 0;
        const m = manager();
        await m.open('main', { primary: true });
        await m.open('E', { force: true });                 // an extra lane nobody asked to close
        await Promise.all([m.switchMain('C'), m.switchMain('D')]);
        const ids = [...m.lanes.keys()].sort();
        check('two switches in a row close the main lane each time, never an unrelated one', JSON.stringify(ids) === '["D","E"]', JSON.stringify(ids));
    });
    await quiet(async () => {
        made.length = 0; FakeExecutor.all.length = 0;
        const m = manager();
        await m.open('main', { primary: true });
        const restore = m.restoreRemembered(['X', 'Y']);
        await sleep(10);
        await m.closeAll();
        await restore;
        check('"Stop serving" during a restore leaves no lane open', m.lanes.size === 0, JSON.stringify([...m.lanes.keys()]));
    });

    console.log('\nthe restore counts as served (finding 8)');
    await quiet(async () => {
        made.length = 0; FakeExecutor.all.length = 0;
        const servedLists = [];
        const m = manager({ onCancel: (s) => servedLists.push([...s]) });
        await m.open('main', { primary: true });
        await m.open('E', { force: true });
        const restore = m.restoreRemembered(['X']);
        await sleep(5);
        await m.close('E');                                   // a close while X is still being restored
        await restore;
        check('a close during a restore does not cancel the jobs of a lane still being restored', servedLists.length > 0 && servedLists.every(s => s.includes('X')), JSON.stringify(servedLists));
    });

    console.log('\nadmission (finding 10)');
    {
        const m = manager();
        m.lanes.set('opaque', { workflowId: 'opaque', port: 8189, vramGb: null });
        const v = m.fit('X');
        check('a lane of unmeasured size is not counted as 0 GB', v.ok === false && v.reason === 'lane-size-unknown', JSON.stringify(v));
    }

    console.log('\nan adopted lane takes its PID; a closing lane stops a calibration (findings 3, 5)');
    await quiet(async () => {
        made.length = 0; FakeExecutor.all.length = 0;
        const m = manager();
        await m.open('main', { primary: true });
        const realPids = launcher.pidsOnPort;
        launcher.pidsOnPort = async () => [4242];
        startBehaviour = async (w) => { w.argv = ['main.py', '--user-directory', w.comfyConfig.user_dir]; return { external: true }; };
        await m.open('X', { force: true });
        startBehaviour = async () => ({ external: false });
        launcher.pidsOnPort = realPids;
        const w = m.get('X')?.worker;
        check('a lane ComfyUI recognised by its user directory gets its PID, so closing stops it', w?.process?.claimed === 4242, `claimed: ${w?.process?.claimed}`);
        // A calibration on the main lane while it closes.
        const main = m.get('main');
        main.worker.status = { state: 'busy', currentJobId: 'bench-main-1' };
        await m.close('main');
        check('closing a lane stops a calibration running on its ComfyUI', main.worker.cancelled.includes('bench-main-1'), JSON.stringify(main.worker.cancelled));
    });

    console.log('\nstopping a ComfyUI that does not die (finding 4)');
    {
        const p = new ComfyProcess({ rootPath: tmp, host: '127.0.0.1', port: 18999, userDir: null });
        const realAlive = launcher.pidAlive, realKill = launcher.killPid;
        let events = [];
        launcher.pidAlive = () => true;
        launcher.killPid = async () => false;
        launcher.recordEvent = (e) => events.push(e.event);
        p.pid = 31337; p._stopPollMs = 1;
        let threw = null;
        await quiet(async () => { try { await p.stop(); } catch (e) { threw = e; } });
        check('a stop that leaves the process alive says so', !!threw && /still running/.test(threw.message), threw ? threw.message : 'no error');
        check('...keeps its PID (so it is still ours to stop)', p.pid === 31337, `pid: ${p.pid}`);
        check('...and does not record it as stopped', !events.includes('stop'), JSON.stringify(events));
        if (p._watch) { clearInterval(p._watch); p._watch = null; }
        launcher.pidAlive = realAlive; launcher.killPid = realKill; launcher.recordEvent = () => {};
    }

    console.log('\nboot patience and the reserve in the record (findings 6, 15)');
    {
        const p = new ComfyProcess({ rootPath: tmp, host: '127.0.0.1', port: 18998, userDir: null });
        const realAlive = launcher.pidAlive;
        launcher.pidAlive = () => true;
        p.pid = 1; p._ownedSince = Date.now() - 60_000;
        const ms = typeof p.bootWaitMs === 'function' ? p.bootWaitMs() : null;
        check('a ComfyUI we started gets the rest of its 10-minute boot, not 2 min', ms != null && ms > 8 * 60_000, `wait: ${ms}`);
        launcher.pidAlive = realAlive;
        const { reserveVramGb } = require('../workers/launchSettings');
        const none = new ComfyProcess({ rootPath: tmp, host: '127.0.0.1', port: 18997, userDir: null, reserveVramGb: null });
        const two = new ComfyProcess({ rootPath: tmp, host: '127.0.0.1', port: 18996, userDir: null, reserveVramGb: 2 });
        check('a ComfyUI started without a VRAM reserve is recorded so', reserveVramGb(none._flags()) === null, JSON.stringify(none._flags()));
        check('...and one with 2 GB as 2 GB, not the default', reserveVramGb(two._flags()) === 2, JSON.stringify(two._flags()));
    }

    // ---- the worker -------------------------------------------------------
    const newWorker = () => new LocalComfyUIWorker({ comfyConfig: { api_host: '127.0.0.1', api_port: 1, root_path: path.join(tmp, 'comfy') }, queueConfig: { inputRetentionMinutes: 30 } });
    const fakeProcess = (over = {}) => Object.assign(new EventEmitter(), {
        owned: false, start: async () => ({ external: true }), waitForApi: async () => {}, isApiResponsive: async () => false,
        stop: async () => {}, detach() {}, bootWaitMs: () => 123456,
    }, over);

    console.log('\na ComfyUI that stops answering (finding 2)');
    await quiet(async () => {
        const w = newWorker();
        w.process = fakeProcess();
        w._reachPollMs = 5;
        w.lifecycle = { beforeJob: async () => ({ freed: false }) };
        w.rest.submitPrompt = async () => { const e = new Error('connect ECONNREFUSED 127.0.0.1:1'); e.code = 'ECONNREFUSED'; throw e; };
        w._materializeWorkflow = (g) => g;
        w._setState('idle');
        let err = null;
        try { await w.submit('job-1', {}, { exposedParameters: [], paramValues: {}, inputs: [] }); } catch (e) { err = e; }
        check('a submit ComfyUI does not answer holds the queue (worker "down"), not "idle"', w.getStatus().state === 'down', w.getStatus().state);
        check('...and says the job never reached it', !!err?.unreachable, err?.message);
        w.process.isApiResponsive = async () => true;
        for (let i = 0; i < 50 && w.getStatus().state !== 'idle'; i++) await sleep(5);
        check('...and takes jobs again once ComfyUI answers', w.getStatus().state === 'idle', w.getStatus().state);
        w._shuttingDown = true;
    });
    await quiet(async () => {
        // The executor puts such a job back instead of failing it.
        const transitions = [], requeued = [];
        const job = { id: 'job-2', userId: 'ana', workflowId: 'wf', paramValues: {}, inputFiles: [], scheduledAt: Date.now() };
        const queue = {
            transitionStatus: (id, to) => transitions.push(to), requeue: (id, reason) => { requeued.push(reason); return { id }; },
            depsFor: () => [], get: () => job,
        };
        const worker = Object.assign(new EventEmitter(), {
            submit: async () => { const e = new Error('ComfyUI did not answer'); e.unreachable = true; throw e; },
            getStatus: () => ({ state: 'down' }), finalize() {},
        });
        const ex = new JobExecutor({ queue, worker, registry: { get: () => null }, comfyConfig: { root_path: tmp } });
        await ex._executeOne(job, { id: 'wf', summary: {}, apiWorkflow: {}, effective: { exposedParameters: [] }, meta: {} });
        check('a job ComfyUI never received goes back in the queue, not to FAILED', requeued.length === 1 && !transitions.includes(sm.STATES.FAILED), `requeued ${requeued.length}, transitions ${transitions.join(',')}`);
    });
    await quiet(async () => {
        // A hand-started ComfyUI (no PID) dies while a job runs: the job fails, the lane comes back.
        const w = newWorker();
        w.process = fakeProcess();
        w._reachPollMs = 5; w._unreachableExitMs = 30;
        w.currentJobId = 'job-3'; w.currentPromptId = 'p-3';
        const failed = [];
        w.on('failed', (f) => failed.push(f));
        w._watchReachability?.();          // the old code has no watch at all
        for (let i = 0; i < 60 && !failed.length; i++) await sleep(5);
        check('a ComfyUI with no PID that stops answering ends its running job', failed[0]?.jobId === 'job-3', JSON.stringify(failed));
        w._shuttingDown = true;
    });
    await quiet(async () => {
        // A hung ComfyUI with a PID: its running job fails after a while, not never.
        const job = { id: 'job-4', promptId: 'p-4', status: sm.STATES.EXECUTING };
        const transitions = [];
        const queue = { get: () => job, transitionStatus: (id, to, o) => transitions.push(o?.payload?.errorReason || to) };
        const worker = Object.assign(new EventEmitter(), {
            rest: { getHistory: async () => { throw new Error('timeout of 30000ms exceeded'); }, getQueue: async () => { throw new Error('timeout'); } },
            getStatus: () => ({ state: 'busy', currentJobId: 'job-4' }), finalize() {},
        });
        const ex = new JobExecutor({ queue, worker, registry: { get: () => null }, comfyConfig: { root_path: tmp } });
        ex._currentJobId = 'job-4'; ex._jobStartedAt = Date.now() - 3600_000; ex._unreachableFailMs = 20;
        for (let i = 0; i < 4; i++) { ex._lastPollAt = 0; await ex._pollHistoryIfStale(); await sleep(15); }
        check('a running job whose ComfyUI stopped answering fails (comfyui-unreachable)', transitions.includes('comfyui-unreachable'), JSON.stringify(transitions));
    });

    console.log('\nthe install a ComfyUI runs from (finding 7)');
    await quiet(async () => {
        const w = newWorker();
        w.process = fakeProcess({ rootPath: path.join(tmp, 'comfy'), useSageAttention: false, fp16Accumulation: false, bindHost: '127.0.0.1', reserveVramGb: null });
        w.rest.ping = async () => ({ system: { argv: ['ComfyUI\\main.py', '--windows-standalone-build'] } });
        w.rest.getFolderPaths = async () => ({ custom_nodes: [path.join(tmp, 'other-install', 'ComfyUI', 'custom_nodes')] });
        let err = null;
        try { await w.ensureLaunchSettings(); } catch (e) { err = e; }
        check('a ComfyUI from another install, started from its .bat, is refused', !!err && /runs from/.test(err.message), err ? err.message : 'accepted');
    });

    console.log('\nthe schema cache, a cancel, a closed lane (findings 9, 12, 13)');
    await quiet(async () => {
        let asked = 0;
        const rest = { getObjectInfo: async () => { asked++; return { KSampler: { input: { required: { sampler_name: [['euler']] } } } }; } };
        await nodeSchema.getSchema(rest, 'KSampler');
        const w = newWorker();
        w.process = fakeProcess();
        w._starting = false;
        await w.start().catch(() => {});
        await nodeSchema.getSchema(rest, 'KSampler');
        check('a ComfyUI (re)start forgets what nodes accepted before it', asked === 2, `asked ${asked} times`);
        w._shuttingDown = true; try { w.ws?.close(); } catch { /* none */ }
    });
    await quiet(async () => {
        const w = newWorker();
        w.process = fakeProcess();
        w.currentJobId = 'job-5'; w.currentPromptId = 'p-5'; w._setState('busy');
        const failed = [];
        w.on('failed', (f) => failed.push(f));
        w.rest.deleteFromQueue = async () => {};
        // ComfyUI's websocket says "interrupted" before the /interrupt call returns.
        w.rest.interrupt = async () => { w._handleWsMessage({ type: 'execution_interrupted', data: { prompt_id: 'p-5' } }); };
        const res = await w.cancel('job-5');
        check('a student\'s Cancel is recorded as cancelled even when ComfyUI\'s message comes first', failed.length === 1 && failed[0].errorReason === 'cancelled', JSON.stringify(failed));
        check('...and cancel() says it stopped the job', res === true, String(res));
    });
    await quiet(async () => {
        const w = newWorker();
        let stopped = 0;
        w.process = fakeProcess({ owned: true, start: async () => ({ external: false }), stop: async () => { stopped++; }, waitForApi: async () => { w._shuttingDown = true; } });
        let err = null;
        try { await w.start(); } catch (e) { err = e; }
        check('a ComfyUI that came up after its lane closed is stopped, not served', stopped === 1 && !!err && !w.ws, `stopped ${stopped}, err ${err?.message}`);
    });
    await quiet(async () => {
        const w = newWorker();
        let waited = null;
        w.process = fakeProcess({ waitForApi: async (ms) => { waited = ms; } });
        await w.start().catch(() => {});
        check('a start waits as long as the process\'s boot patience allows', waited === 123456, String(waited));
        w._shuttingDown = true; try { w.ws?.close(); } catch { /* none */ }
    });

    console.log('\nPowerShell quoting (finding 11)');
    {
        const s = 'J:\\Atelier’s ‘drive’\\main.py';
        const q = launcher.quotePs ? launcher.quotePs(s) : null;
        check('a curly apostrophe is doubled, like a straight one', q === "'J:\\Atelier’’s ‘‘drive’’\\main.py'", q);
        if (process.platform === 'win32' && q) {
            let out = '';
            try { out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output ${q}`], { encoding: 'utf8', windowsHide: true }).trim(); } catch (e) { out = 'ERR ' + e.message; }
            check('...and PowerShell reads the path back unchanged', out === s, out);
        }
    }

    console.log('\na preview during a batch (finding 14)');
    {
        const express = require('express');
        const http = require('http');
        const { makeRouter } = require('../routes/preview');
        const lane = { executor: {}, worker: { getStatus: () => ({ state: 'idle' }) } };
        const lanes = { get: () => lane, queue: { hasOpenBatch: () => true } };
        const registry = { get: () => ({ id: 'wf', meta: { guidePreview: { node: '1', output: 0 } }, effective: { exposedParameters: [] }, apiWorkflow: {} }) };
        const app = express(); app.use(express.json()); app.use('/preview', makeRouter({ lanes, registry, comfyConfig: { root_path: tmp } }));
        const server = http.createServer(app);
        await new Promise(r => server.listen(0, '127.0.0.1', r));
        const res = await fetch(`http://127.0.0.1:${server.address().port}/preview/guide`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workflowId: 'wf', paramValues: {} }) });
        const body = await res.json().catch(() => ({}));
        server.close();
        check('a guide preview is refused while a batch runs', res.status === 409 && /batch/i.test(body.error || ''), `${res.status} ${JSON.stringify(body)}`);
    }

    console.log(`\nlanesReview: ${fails ? `${fails} FAILED, ` : ''}${passes} checks passed`);
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
