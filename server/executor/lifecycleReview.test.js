// The job lifecycle's blind review of 2026-12-23 (docs/code-review-2026-12.md,
// area 1): one check per fix, each written to FAIL on the code before the fix.
// node server/executor/lifecycleReview.test.js — temp folders only, no ComfyUI.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), EventEmitter = require('events');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-review-'));
process.env.COMFYQ_LANES_DIR = path.join(tmp, 'lanes');      // before mediaStore is loaded

const oc = require('./outputCollector');
const { humanizeFailure, NO_FACE_MESSAGE } = require('./errorMessages');
const { JobQueue } = require('../queue/jobQueue');
const sm = require('../queue/jobStateMachine');
const { bookJob } = require('../queue/booking');
const { JobExecutor } = require('./jobExecutor');
const { RealtimeBus } = require('../realtime/realtimeBus');
const jobCleanup = require('../storage/jobCleanup');
const ingredientsStore = require('../storage/ingredientsStore');
const bcrypt = require('bcryptjs');
const { v4: uuid } = require('uuid');

let fails = 0, passes = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passes++; console.log('  ok   ' + name); }
    else { fails++; console.error('  FAIL ' + name + (extra ? '  ' + String(extra).slice(0, 300) : '')); }
};
const attempt = (fn) => { try { return { value: fn() }; } catch (e) { return { error: e }; } };
const nextTurn = () => new Promise(r => setImmediate(r));

const comfy = { root_path: path.join(tmp, 'comfy'), output_dir: path.join(tmp, 'comfy', 'output') };
fs.mkdirSync(comfy.output_dir, { recursive: true });
fs.mkdirSync(path.join(comfy.root_path, 'temp'), { recursive: true });
fs.mkdirSync(path.join(comfy.root_path, 'input'), { recursive: true });
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

(async () => {
    console.log('\noutputs (finding 1, 11, 14)');
    // Another student's picture, made an hour ago, named by its full path in a text output.
    const victim = path.join(comfy.output_dir, 'alice_20261223_00001_.png');
    fs.writeFileSync(victim, PNG);
    const hourAgo = new Date(Date.now() - 3600_000);
    fs.utimesSync(victim, hourAgo, hourAgo);
    const since = Date.now() - 2000;
    let out = oc.collectFromHistory({ outputs: { 9: { text: [victim] } } }, comfy, { since });
    check('a path to a file older than the run is not taken as its result', !out.some(o => o.filename === path.basename(victim)), JSON.stringify(out));
    const mine = path.join(comfy.output_dir, 'pixal3d_run.glb');
    fs.writeFileSync(mine, 'glTF');
    out = oc.collectFromHistory({ outputs: { 5: { text: [mine] } } }, comfy, { since });
    check('a file the run wrote, named by its path, is still collected (Pixal3D)', out.some(o => o.filename === 'pixal3d_run.glb' && o.kind === 'model3d'), JSON.stringify(out));
    if (process.platform === 'win32') {
        const vid = path.join(comfy.output_dir, 'clip_00001.mp4');
        fs.writeFileSync(vid, 'mp4');
        const lower = { ...comfy, output_dir: comfy.output_dir.toLowerCase(), root_path: comfy.root_path.toLowerCase() };
        out = oc.collectFromHistory({ outputs: { 3: { gifs: [{ filename: 'clip_00001.mp4', subfolder: '', type: 'output', fullpath: vid.toUpperCase() }] } } }, lower, { since });
        check('a video reported as a record and as its path, in another case, is one tile (Windows)', out.filter(o => o.kind === 'video').length === 1, JSON.stringify(out));
    }
    check('a record that climbs out of the output folder resolves to nothing',
        oc.resolveOutputPath({ type: 'output', subfolder: '..', filename: 'outside.png' }, comfy) === null);
    check('...nor does an absolute file name',
        oc.resolveOutputPath({ type: 'output', subfolder: '', filename: path.join(tmp, 'elsewhere.png') }, comfy) === null);
    const outside = path.join(comfy.root_path, 'outside.png');
    fs.writeFileSync(outside, PNG);
    jobCleanup.removeOutputs({ outputs: [{ type: 'output', subfolder: '..', filename: 'outside.png' }] }, comfy);
    check('deleting such a job deletes nothing outside the output folder', fs.existsSync(outside));
    const laneTemp = path.join(tmp, 'lanes', 'lane-8189', 'temp');
    fs.mkdirSync(laneTemp, { recursive: true });
    fs.writeFileSync(path.join(laneTemp, 'preview_lane.png'), PNG);
    const found = attempt(() => oc.findOutputFile({ type: 'temp', subfolder: '', filename: 'preview_lane.png' }, comfy));
    check('an extra lane\'s temp output is found where it is', found.value === path.join(laneTemp, 'preview_lane.png'), found.error?.message || found.value);
    jobCleanup.removeOutputs({ outputs: [{ type: 'temp', subfolder: '', filename: 'preview_lane.png' }] }, comfy);
    check('...and deleting its job deletes it there', !fs.existsSync(path.join(laneTemp, 'preview_lane.png')));

    console.log('\nthe "no face" message (finding 7)');
    for (const msg of ['Mesh has 0 faces', 'requested 10000 faces, got 9800', 'surface not found', 'Interface not found: IRender']) {
        check(`"${msg}" is not read as "no face detected"`, humanizeFailure(msg, 'SomeNode') !== NO_FACE_MESSAGE);
    }
    check('a face cropper that found no face still says so', humanizeFailure('No face detected in the image', 'LivePortraitCropper') === NO_FACE_MESSAGE);
    check('...and "0 faces" from a face detector too', humanizeFailure('0 faces found', 'FaceDetect') === NO_FACE_MESSAGE);

    console.log('\nthe queue and booking (findings 6, 13)');
    const q = new JobQueue(path.join(tmp, 'q.sqlite'));
    const insert = (extra = {}) => q.insert({ userId: 'ana', workflowId: 'wf', workflowVersion: 1, scheduledAt: Date.now() + 1000, ...extra });
    const jc = insert();
    q.transitionStatus(jc.id, sm.STATES.CANCELLED);
    const back = q.requeue(jc.id, 'retrying without sage attention', { from: [...sm.IN_FLIGHT_STATES] });
    check('a job cancelled first is not put back by a recovery', back === null && q.get(jc.id).status === sm.STATES.CANCELLED, q.get(jc.id).status);
    const jd = insert();
    for (const s of [sm.STATES.UPLOADING_INPUTS, sm.STATES.SUBMITTED, sm.STATES.EXECUTING, sm.STATES.COLLECTING_OUTPUTS, sm.STATES.COMPLETED]) q.transitionStatus(jd.id, s);
    check('a completed job is never put back', q.requeue(jd.id) === null && q.get(jd.id).status === sm.STATES.COMPLETED, q.get(jd.id).status);
    const jt = insert();
    q.db.prepare('UPDATE jobs SET scheduled_at = ? WHERE id = ?').run('x', jt.id);
    const latest = q.latestActiveStart();
    check('a time stored as text does not become the "latest start" batches wait behind', typeof latest === 'number', JSON.stringify(latest));
    q.db.prepare('DELETE FROM jobs WHERE id = ?').run(jt.id);
    const entry = { id: 'wf', unavailable: false, summary: { name: 'wf', estimatedDurationSec: 10 }, meta: { version: 1, estimatedDurationSec: 10 }, effective: { exposedParameters: [] } };
    const deps = { registry: { get: () => entry }, queue: q, lanes: { switching: false, servedWorkflowIds: () => ['wf'] }, configManager: { load: () => ({ config: { auth: {} } }) } };
    let r = attempt(() => bookJob(deps, { userId: 'ana', workflowId: 'wf', prompt: 'x', params: {}, scheduledTime: 'x', createdBy: 't' }));
    check('a booking whose time is not a number is refused', !!r.error, r.value && JSON.stringify(q.get(r.value.id)?.scheduledAt));
    r = attempt(() => bookJob(deps, { userId: 'ana', workflowId: 'wf', prompt: 'x', params: {}, scheduledTime: Date.now() + 3 * 86400_000, createdBy: 't' }));
    check('a booking three days ahead is refused (the form offers times of the day)', !!r.error);
    r = attempt(() => bookJob(deps, { userId: 'ana', workflowId: 'wf', prompt: 'x', params: {}, scheduledTime: null, createdBy: 't' }));
    check('(control) an ASAP booking is taken', !r.error && !!r.value?.id, r.error?.message);

    console.log('\nthe executor (findings 2, 3, 9, 12, 16)');
    class W extends EventEmitter {
        constructor() {
            super(); this.state = 'idle'; this.currentJobId = null; this.currentPromptId = null; this.submits = []; this.cancelResult = true;
            this.rest = { getHistory: async () => null, getQueue: async () => ({ queue_running: [], queue_pending: [] }), interrupt: async () => {}, deleteFromQueue: async () => {} };
        }
        getStatus() { return { state: this.state, currentJobId: this.currentJobId, currentPromptId: this.currentPromptId }; }
        async submit(jobId) { this.state = 'busy'; this.currentJobId = jobId; this.submits.push(jobId); this.currentPromptId = 'p' + this.submits.length; this.emit('submitted', { jobId, promptId: this.currentPromptId }); return { promptId: this.currentPromptId }; }
        finalize() { this.state = 'idle'; this.currentJobId = null; this.currentPromptId = null; }
        async cancel() { return this.cancelResult; }
        async shutdown() {}
    }
    const registry = { get: (id) => ({ id, unavailable: false, summary: { name: id }, meta: { version: '1', requirements: {} }, effective: { exposedParameters: [] }, apiWorkflow: {} }) };
    const q2 = new JobQueue(path.join(tmp, 'q2.sqlite'));
    const due = (extra = {}) => q2.insert({ userId: 'ana', workflowId: 'wf', workflowVersion: 1, scheduledAt: Date.now() - 1000, ...extra });

    // 2. The lane closes while the executor waits in beforeRun.
    {
        const worker = new W();
        let release; const gate = new Promise(res => { release = res; });
        const ex = new JobExecutor({ queue: q2, worker, registry, comfyConfig: comfy, workflowIds: ['wf'], beforeRun: async () => { await gate; } });
        const j = due();
        ex.running = true;
        const ticking = ex._tick();
        await nextTurn();
        ex.stop();                                   // LaneManager.close(): no current job, so no abortCurrent
        release(); await ticking;
        check('a lane closed while its executor waited in beforeRun submits nothing', !worker.submits.includes(j.id) && q2.get(j.id).status === sm.STATES.SCHEDULED, `${q2.get(j.id).status}, submitted: ${worker.submits.includes(j.id)}`);
        q2.transitionStatus(j.id, sm.STATES.CANCELLED);
    }
    // 12. A calibration's failure on the lane's worker is not the executor's.
    {
        const worker = new W();
        let sageCalls = 0;
        const ex = new JobExecutor({ queue: q2, worker, registry, comfyConfig: comfy, workflowIds: ['wf'], onSageIncompatible: async () => { sageCalls++; return true; } });
        worker.emit('failed', { jobId: 'calibration-1', errorReason: 'headdim should be in [64, 96, 128]', errorPhase: 'executing' });
        await nextTurn();
        check('a calibration\'s Sage failure does not run the job\'s Sage recovery', sageCalls === 0, `${sageCalls} call(s)`);
        void ex;
    }
    // 3. A prompt ComfyUI no longer has.
    {
        const worker = new W();
        const ex = new JobExecutor({ queue: q2, worker, registry, comfyConfig: comfy, workflowIds: ['wf'] });
        const j = due();
        await ex._tick();
        const p = q2.get(j.id).promptId;
        check('(setup) the job was submitted', !!p && worker.submits.includes(j.id), q2.get(j.id).status);
        worker.rest.getQueue = async () => ({ queue_running: [[1, p]], queue_pending: [] });
        ex._jobStartedAt = Date.now() - 120_000; ex._lastPollAt = 0;
        await ex._pollHistoryIfStale();
        check('(control) a prompt still in ComfyUI\'s queue is left running', !sm.isTerminal(q2.get(j.id).status), q2.get(j.id).status);
        worker.rest.getQueue = async () => ({ queue_running: [], queue_pending: [] });
        ex._lastPollAt = 0; ex._lastQueueCheckAt = 0;
        await ex._pollHistoryIfStale();
        check('a prompt gone from ComfyUI\'s queue and history fails the job, freeing the lane', q2.get(j.id).status === sm.STATES.FAILED && q2.get(j.id).errorReason === 'prompt-lost' && ex._currentJobId === null, `${q2.get(j.id).status} ${q2.get(j.id).errorReason}`);
    }
    // 9. A collection that throws on the history-poll path fails the job.
    {
        const worker = new W();
        const ex = new JobExecutor({ queue: q2, worker, registry, comfyConfig: comfy, workflowIds: ['wf'] });
        const j = due();
        await ex._tick();
        const p = q2.get(j.id).promptId;
        worker.rest.getHistory = async () => ({ [p]: { outputs: {}, status: { status_str: 'success' } } });
        const realEnrich = oc.enrich;
        oc.enrich = () => { throw new Error('a node reported something odd'); };
        ex._lastPollAt = 0;
        try { await ex._pollHistoryIfStale(); } catch { /* the old code swallowed it */ }
        oc.enrich = realEnrich;
        check('a collection error on the poll path fails the job instead of retrying for ever', q2.get(j.id).status === sm.STATES.FAILED, q2.get(j.id).status);
    }
    // 16. cancelJob says when the worker had nothing to stop.
    {
        const worker = new W();
        const ex = new JobExecutor({ queue: q2, worker, registry, comfyConfig: comfy, workflowIds: ['wf'] });
        const j = due();
        await ex._tick();
        worker.cancelResult = false;
        check('cancelJob reports false when the worker had nothing to stop', (await ex.cancelJob(j.id)) === false);
    }

    console.log('\nthe socket (findings 4, 5)');
    const config = { auth: { adminPasswordHash: bcrypt.hashSync('right one', 4), accessPasswordHash: '' }, workflows: { activeWorkflowId: 'wf' } };
    const theirs = { id: uuid(), userId: 'alice', status: 'completed', outputs: [], workflowId: 'wf' };
    const own = { id: uuid(), userId: 'bob', status: 'completed', outputs: [{ type: 'output', subfolder: '', filename: 'bob_00001_.png', kind: 'image' }], workflowId: 'wf' };
    fs.writeFileSync(path.join(comfy.output_dir, 'bob_00001_.png'), PNG);
    const ingDir = ingredientsStore.jobDir(comfy, own.id);
    fs.mkdirSync(path.join(ingDir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(ingDir, 'media', 'portrait.png'), PNG);
    const jobs = new Map([[theirs.id, theirs], [own.id, own]]);
    const bus = {
        connectedUsers: new Map(), comfyConfig: comfy,
        configManager: { load: () => ({ config }) },
        registry: { get: () => ({ unavailable: true, reason: 'n/a' }) },
        queue: { get: (id) => jobs.get(id) || null, neededBy: () => [], delete: (id) => jobs.delete(id), insert: () => ({ id: 'x' }) },
        lanes: null, _bumpActivity() {}, _emitFull() {}, broadcast() {},
        _deleteOutputFiles: RealtimeBus.prototype._deleteOutputFiles,
        _executorFor() { return { cancelJob: async () => true }; },
        io: new EventEmitter(),
    };
    RealtimeBus.prototype._wireEvents.call(bus);
    const sock = new EventEmitter(); sock.id = 's1'; sock.data = {}; sock.handshake = { address: '10.0.0.9' }; sock.sent = [];
    const emitLocal = sock.emit.bind(sock); sock.emit = (ev, data) => { sock.sent.push({ ev, data }); }; sock.fire = (ev, ...a) => emitLocal(ev, ...a);
    bus.io.emit('connection', sock);
    sock.fire('register_user', 'bob');
    sock.fire('delete_job', { jobId: own.id });
    check('deleting a job removes its ingredients snapshot (copies of the uploads)', !fs.existsSync(ingDir), fs.existsSync(ingDir) ? fs.readdirSync(ingDir).join(',') : '');
    check('...and its output', !fs.existsSync(path.join(comfy.output_dir, 'bob_00001_.png')));
    sock.sent.length = 0;
    for (let i = 0; i < 6; i++) sock.fire('cancel_job', { jobId: theirs.id, admin_password: 'guess ' + i });
    const errs = sock.sent.filter(s => s.ev === 'error').map(s => s.data.message);
    check('after 5 wrong admin passwords, a sixth guess is refused without a check', errs.length === 6 && /too many/i.test(errs[5]) && errs.slice(0, 5).every(m => /wrong admin password/.test(m)), errs.join(' | '));

    q.close?.(); q2.close?.();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a locked sqlite file on Windows */ }
    console.log(`\nlifecycleReview: ${fails ? `${fails} FAILED, ` : ''}${passes} checks passed`);
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
