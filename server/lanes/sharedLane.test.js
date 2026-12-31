// Light cards on one ComfyUI (owner, 2026-12-31). node server/lanes/sharedLane.test.js
// The real queue and the real executor, on a stand-in ComfyUI: no process, no socket.
'use strict';
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), Module = require('module'), EventEmitter = require('events');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-shared-'));
process.env.COMFYQ_LANES_DIR = path.join(tmp, 'lanes');
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* the database is still open */ } });
const launcher = require('../workers/comfyLauncher');
let procs = {};
launcher.readRegistry = () => ({ procs, history: [] });
launcher.recordsForUserDir = (dir) => Object.entries(procs).filter(([, r]) => r.userDir === dir).map(([port, r]) => ({ port: Number(port), ...r }));
launcher.pidAlive = () => true;

// One worker is one ComfyUI. A prompt runs until the test ends it.
const made = [];
class StandIn extends EventEmitter {
    constructor({ comfyConfig }) {
        super();
        this.cfg = comfyConfig; this.state = 'idle'; this.job = null; this.ran = []; this.freed = 0; this.stopped = false; made.push(this);
        this.process = { owned: true, stop: async () => { this.stopped = true; } };
        this.rest = { free: async () => { this.freed++; }, ping: async () => ({}), deleteFromQueue: async () => {}, interrupt: async (id) => { this.interrupted = id; },
            getHistory: async (id) => ({ [id]: { status: { status_str: 'success' }, outputs: {} } }) };
    }
    async start() { return { external: false }; }
    async ensureLaunchSettings() { return { replaced: false }; }
    getStatus() { return { state: this.state, currentJobId: this.job, currentPromptId: this.job && `p-${this.job}` }; }
    async submit(jobId, _wf, { workflowId }) { assert.equal(this.job, null, 'two jobs at once on one ComfyUI'); this.job = jobId; this.state = 'busy'; this.ran.push(workflowId); this.emit('submitted', { jobId, promptId: `p-${jobId}` }); }
    finalize() { this.job = null; this.state = 'idle'; }
    async cancel(id) { this.cancelled = id; this.finalize(); return true; }
    end() { this.emit('execution-finished', { jobId: this.job, promptId: `p-${this.job}` }); }
    async shutdown() {}
}
const f = require.resolve('../workers/localComfyUIWorker');
const m = new Module(f); m.filename = f; m.loaded = true; m.exports = { LocalComfyUIWorker: StandIn }; require.cache[f] = m;
const { LaneManager } = require('./laneManager');
const { JobQueue } = require('../queue/jobQueue');
const { bookJob } = require('../queue/booking');

const CARDS = { chart: 0.04, words: 0.02, subtitles: 4.47, heavy: 90, picture: 5 };
const LIGHT = ['chart', 'words', 'subtitles', 'picky', 'unmeasured', 'unmeasured_too', 'slow'];
let n = 0;
function machine(active = 'chart', extras = []) {
    made.length = 0;
    let config = { instance: { vramGb: 96 }, comfy_ui: { root_path: tmp, output_dir: tmp, api_port: 8188 }, queue: {}, workflows: { activeWorkflowId: active, extraLaneWorkflowIds: extras } };
    const configManager = { load: () => ({ config }), update: (fn) => { config = fn(structuredClone(config)) || config; } };
    const entry = (id) => ({ id, apiWorkflow: {}, effective: { exposedParameters: [] }, meta: { version: '1', requirements: { disabledPerfFlags: id === 'picky' ? ['use_sage_attention'] : [] } },
        summary: { name: id, category: LIGHT.includes(id) ? 'motion-graphics' : 't2i', estimatedDurationSec: id === 'slow' ? 32 : 10, ...(/^unmeasured/.test(id) ? {} : { calibration: { vramPeakGb: CARDS[id] ?? 1 } }) } });
    const queue = new JobQueue(path.join(tmp, `q${++n}.sqlite`));
    const registry = { get: entry };
    const lanes = new LaneManager({ queue, registry, configManager });
    const book = (workflowId) => bookJob({ registry, queue, lanes, configManager }, { userId: 'ana', workflowId, prompt: '', params: {} });
    const batch = (workflowId) => queue.insert({ userId: 'storyboard', workflowId, workflowVersion: '1', scheduledAt: Date.now() - 1000, paramValues: {}, batchId: 'b1' });
    return { lanes, queue, book, batch, config: () => config };
}
const until = async (what, fn) => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 25)); } throw new Error(`never: ${what}`); };
let passed = 0;
const check = async (name, fn) => {
    const l = console.log, w = console.warn; console.log = console.warn = () => {};
    try { await fn(); } finally { console.log = l; console.warn = w; }
    passed++; console.log('  ok   ' + name);
};

(async () => {
    await check('three light cards run on one ComfyUI, and each is still a card of its own', async () => {
        const { lanes, config } = machine();
        await lanes.open('chart', { primary: true });
        await lanes.open('words'); await lanes.open('subtitles');
        assert.equal(made.length, 1);
        assert.deepEqual(lanes.servedWorkflowIds(), ['chart', 'words', 'subtitles']);
        assert.deepEqual(lanes.list().map(l => l.port), [8188, 8188, 8188]);
        assert.deepEqual(lanes.list()[1].sharedWith, ['chart', 'subtitles']);
        assert.deepEqual(config().workflows, { activeWorkflowId: 'chart', extraLaneWorkflowIds: ['words', 'subtitles'] });
        lanes.detachAll();
    });
    await check('a heavy card beside them starts its own, and they never join it', async () => {
        const { lanes } = machine('picture');
        await lanes.open('picture', { primary: true });
        await lanes.open('chart'); await lanes.open('words');
        assert.equal(made.length, 2);
        assert.deepEqual(lanes.list().map(l => l.port), [8188, 8189, 8189]);
        lanes.detachAll();
    });
    await check('a card that cannot take a speed-up does not share', async () => {
        const { lanes } = machine();
        await lanes.open('chart', { primary: true }); await lanes.open('picky');
        assert.equal(made.length, 2);
        lanes.detachAll();
    });
    await check('their memory counts once, as the largest card', async () => {
        const { lanes } = machine();
        await lanes.open('chart', { primary: true }); await lanes.open('words'); await lanes.open('subtitles');
        assert.equal(lanes.usedGb(), 4.47);
        assert.equal(lanes.fit('picture').usedGb, 4.47);
        lanes.detachAll();
    });
    await check('a light card still fits beside a full card when its ComfyUI is open', async () => {
        const { lanes } = machine('subtitles');
        await lanes.open('subtitles', { primary: true });
        await lanes.open('heavy', { force: true });                      // 94.47 of 96 GB: nothing is free
        assert.equal(lanes.fit('chart').ok, true);
        assert.equal(lanes.fit('picture').ok, false);
        lanes.detachAll();
    });
    await check('jobs of two cards run one after the other, in the order they were booked', async () => {
        const { lanes, queue, book } = machine();
        await lanes.open('chart', { primary: true }); await lanes.open('words');
        const a = book('chart'), b = book('words'), c = book('chart');
        assert.ok(b.scheduledAt >= a.scheduledAt + 10_000 && c.scheduledAt >= b.scheduledAt + 10_000, 'they wait in one line');
        // The times are estimates: bring them forward instead of waiting 20 s.
        queue.db.prepare('UPDATE jobs SET scheduled_at = scheduled_at - 60000').run();
        const [w] = made;
        for (const [i, job] of [a, b, c].entries()) {
            await until(`job ${i} runs`, () => w.job === job.id);
            const busy = lanes.list().filter(l => l.busy).map(l => l.workflowId);
            assert.deepEqual(busy, [job.workflowId], 'only the card whose job runs is generating');
            w.end();
            await until(`job ${i} ends`, () => queue.get(job.id).status === 'completed');
        }
        assert.deepEqual(w.ran, ['chart', 'words', 'chart']);
        assert.equal(w.freed, 2, 'the models of one card leave before the next one');
        lanes.detachAll();
    });
    await check('closing one card stops its job only, and the ComfyUI goes on with the others', async () => {
        const { lanes, queue, book } = machine();
        await lanes.open('chart', { primary: true }); await lanes.open('words');
        const a = book('chart'), b = book('words');
        queue.db.prepare('UPDATE jobs SET scheduled_at = scheduled_at - 60000').run();
        const [w] = made;
        await until('the chart runs', () => w.job === a.id);
        await lanes.close('chart');                                      // the one that holds the ComfyUI, and the main one
        assert.equal(queue.get(a.id).status, 'failed');
        assert.equal(w.interrupted, `p-${a.id}`);
        assert.equal(w.stopped, false);
        assert.equal(lanes.mainLane().workflowId, 'words');
        await until('the words run', () => w.job === b.id);
        w.end();
        await until('the words end', () => queue.get(b.id).status === 'completed');
        await lanes.open('chart');
        assert.equal(made.length, 1, 'and the card can come back on it');
        lanes.detachAll();
    });
    await check('closing one card leaves the job of another alone', async () => {
        const { lanes, queue, book } = machine();
        await lanes.open('chart', { primary: true }); await lanes.open('words');
        const a = book('chart');
        const [w] = made;
        await until('the chart runs', () => w.job === a.id);
        await lanes.close('words');
        assert.equal(queue.get(a.id).status, 'executing');
        w.end();
        await until('the chart ends', () => queue.get(a.id).status === 'completed');
        lanes.detachAll();
    });
    await check('the last card closed stops the ComfyUI they shared', async () => {
        const { lanes } = machine('picture');
        await lanes.open('picture', { primary: true }); await lanes.open('chart'); await lanes.open('words');
        await lanes.close('chart');
        assert.equal(made[1].stopped, false);
        await lanes.close('words');
        assert.equal(made[1].stopped, true);
        lanes.detachAll();
    });
    await check('after a restart they find their ComfyUI again, even without the card opened first', async () => {
        const { lanes } = machine('picture', ['words', 'subtitles']);
        procs = { 8193: { pid: 1, userDir: path.join(process.env.COMFYQ_LANES_DIR, 'motion-graphics', 'user') } };
        await lanes.open('picture', { primary: true });
        await lanes.restoreRemembered(['words', 'subtitles']);
        assert.deepEqual(lanes.list().map(l => l.port), [8188, 8193, 8193]);
        assert.equal(made.length, 2);
        procs = {};
        lanes.detachAll();
    });
    // ---- the review of 2026-12-31: each failed before its fix
    await check('a restart during a batch keeps the light cards, and the bookings on them', async () => {
        const { lanes, queue, book, batch, config } = machine('chart', ['words', 'subtitles']);
        const waits = book('chart');
        queue.db.prepare("UPDATE jobs SET workflow_id = 'words', scheduled_at = scheduled_at + 600000").run();
        batch('picture');
        lanes.holdForRestore(['words', 'subtitles']);
        await lanes.open('chart', { primary: true });
        await lanes.restoreRemembered(['words', 'subtitles']);
        lanes.cancelUnserved();
        assert.deepEqual(lanes.servedWorkflowIds(), ['chart', 'words', 'subtitles']);
        assert.deepEqual(config().workflows.extraLaneWorkflowIds, ['words', 'subtitles']);
        assert.equal(queue.get(waits.id).status, 'scheduled');
        await assert.rejects(lanes.open('picture'), { code: 'batch-running' });    // its own ComfyUI: still refused
        lanes.detachAll();
    });
    await check('no switch to a card of another ComfyUI while a batch runs beside light cards', async () => {
        const { lanes, batch } = machine();
        await lanes.open('chart', { primary: true }); await lanes.open('words');
        batch('chart');
        assert.equal(lanes.fitSwitch('picture').reason, 'batch-running');
        assert.equal(lanes.fitSwitch('subtitles').ok, true, 'one that joins them is no second ComfyUI');
        await lanes.close('words');
        assert.equal(lanes.fitSwitch('picture').ok, true, 'alone, the switch is what it was');
        lanes.detachAll();
    });
    await check('a light card nobody measured joins the others, and stops nobody', async () => {
        const { lanes } = machine('picture');
        await lanes.open('picture', { primary: true });
        assert.equal(lanes.fit('unmeasured').reason, 'size-unknown', 'first of its kind: nothing to go by');
        await lanes.open('chart'); await lanes.open('unmeasured'); await lanes.open('words');
        assert.equal(lanes.fit('heavy').reason, 'not-enough-vram', 'and not "a size nobody measured"');
        await lanes.open('unmeasured_heavy', { force: true });
        assert.equal(lanes.fit('subtitles').reason, 'lane-size-unknown', 'a card on a ComfyUI of its own still does');
        lanes.detachAll();
    });
    await check('a light card nobody measured, opened first, stops no other light card', async () => {
        const { lanes } = machine('unmeasured');
        await lanes.open('unmeasured', { primary: true });
        await lanes.open('unmeasured_too'); await lanes.open('chart');
        assert.equal(made.length, 1);
        lanes.detachAll();
    });
    await check('cards of different lengths keep the order they were booked in', async () => {
        const { lanes, queue, book } = machine('slow');
        await lanes.open('slow', { primary: true }); await lanes.open('chart');
        const jobs = ['slow', 'slow', 'chart', 'chart', 'slow'].map(book);
        const at = jobs.map(j => j.scheduledAt);
        assert.deepEqual([...at].sort((a, b) => a - b), at);
        const { lengthOfCard } = require('../queue/booking');
        const lengthOf = lengthOfCard({ get: (id) => ({ summary: { estimatedDurationSec: id === 'slow' ? 32 : 10 } }) });
        assert.equal(queue.findCollisions(at[4] + 20_000, 10_000, null, ['slow', 'chart'], lengthOf).length, 1, 'inside a 32 s job');
        assert.equal(queue.findCollisions(at[4] + 32_000, 10_000, null, ['slow', 'chart'], lengthOf).length, 0, 'after it');
        lanes.detachAll();
    });
    console.log(`${passed} checks passed`);
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
