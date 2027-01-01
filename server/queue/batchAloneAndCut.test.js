// Two decisions of the owner (2026-12-23, docs/code-review-2026-12.md, area 1):
//   - a batch runs alone: while one has work to do, no booking is taken (student
//     page, MCP), and Discovery and the MCP machine list hide the machine;
//   - deleting a running job cuts it: stop it, wait until ComfyUI lets go of its
//     prompt, and delete what it wrote too.
// Each check was written to FAIL on the code before the change.
// node server/queue/batchAloneAndCut.test.js — temp folders only, no ComfyUI.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), EventEmitter = require('events'), vm = require('vm');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-alone-'));
process.env.COMFYQ_LANES_DIR = path.join(tmp, 'lanes');      // before mediaStore is loaded

const { bookJob } = require('./booking');
const { buildSnapshot } = require('../federation/statusSnapshot');
const { readSnapshot } = require('../federation/peers');
const { createNetwork } = require('../mcp/network');
const { JobExecutor } = require('../executor/jobExecutor');
const { RealtimeBus } = require('../realtime/realtimeBus');
const sm = require('./jobStateMachine');
const { v4: uuid } = require('uuid');

let fails = 0, passes = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passes++; console.log('  ok   ' + name); }
    else { fails++; console.error('  FAIL ' + name + (extra ? '  ' + String(extra).slice(0, 300) : '')); }
};
const attempt = (fn) => { try { return { value: fn() }; } catch (e) { return { error: e }; } };

const comfy = { root_path: path.join(tmp, 'comfy'), output_dir: path.join(tmp, 'comfy', 'output') };
fs.mkdirSync(comfy.output_dir, { recursive: true });
fs.mkdirSync(path.join(comfy.root_path, 'temp'), { recursive: true });
fs.mkdirSync(path.join(comfy.root_path, 'input'), { recursive: true });
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

(async () => {
    console.log('\na batch runs alone');
    let open = true;
    const inserted = [];
    const queue = {
        hasOpenBatch: () => open,
        nextFreeSlot: (now) => now, findCollisions: () => [],
        insert: (j) => { inserted.push(j); return { id: uuid(), ...j }; },
        listActive: () => [], list: () => [], listRecent: () => [],
    };
    const entry = {
        id: 'wf', meta: { estimatedDurationSec: 10 }, summary: { name: 'WF', title: 'WF', estimatedDurationSec: 10, promptGuides: [] },
        effective: { exposedParameters: [{ key: 'prompt', type: 'textarea', field: 'text', default: '' }] },
    };
    const config = { mode: 'student', workflows: { activeWorkflowId: 'wf' }, instance: { id: 'aaaaaaaa-1111-2222-3333-444444444444', name: 'Rig' }, auth: {}, server: {}, comfy_ui: comfy };
    const configManager = { load: () => ({ config }) };
    const registry = { get: (id) => (id === 'wf' ? entry : null) };
    const lanes = { servedWorkflowIds: () => ['wf'], list: () => [{ workflowId: 'wf', name: 'WF', primary: true, state: 'ready', busy: false }] };
    const deps = { registry, queue, lanes, configManager };

    const refused = attempt(() => bookJob(deps, { userId: 'ana', workflowId: 'wf', prompt: 'a cat', scheduledTime: null }));
    check('a booking is refused while a batch has work to do', !!refused.error && /batch/i.test(refused.error.message) && inserted.length === 0,
        refused.error ? refused.error.message : 'booked');
    open = false;
    const taken = attempt(() => bookJob(deps, { userId: 'ana', workflowId: 'wf', prompt: 'a cat', scheduledTime: null }));
    check('...and taken again once it has ended', !taken.error && inserted.length === 1, taken.error?.message);

    open = true;
    const runtime = { queue, lanes };
    const snapOpen = buildSnapshot({ configManager, registry, runtime, sysInfo: {} });
    check('the beacon says a batch is running (Discovery hides the machine)', snapOpen.batchRunning === true, JSON.stringify(snapOpen.batchRunning));
    open = false;
    check('...and stops saying it when the batch ends', buildSnapshot({ configManager, registry, runtime, sysInfo: {} }).batchRunning === false);
    check('another ComfyQ reads the flag from a peer\'s status', readSnapshot({ ...snapOpen })?.batch === true);

    // The student page: the state says why, so the page greys out "Schedule a job".
    open = true;
    const fakeBus = {
        configManager, registry, queue, lanes, connectedUsers: new Map(),
        worker: { getStatus: () => ({ state: 'idle' }) },
        _toWireJob: (j) => j, _buildParameterMap: () => ({}),
    };
    let state = attempt(() => RealtimeBus.prototype._buildState.call(fakeBus));
    check('the student page is told bookings are closed, and why', !!state.value?.bookings_closed && /batch/i.test(state.value.bookings_closed),
        state.error ? state.error.message : JSON.stringify(state.value?.bookings_closed));
    open = false;
    state = attempt(() => RealtimeBus.prototype._buildState.call(fakeBus));
    check('...and that they are open again', state.value && state.value.bookings_closed == null, state.error?.message);

    // The MCP machine list: this machine, and a peer heard running a batch.
    open = true;
    const closedReason = require('./booking').bookingsClosedReason;
    const local = {
        machine: () => ({ id: config.instance.id, short: 'aaaaaaaa', name: 'Rig', mode: 'student', locked: false, closed: typeof closedReason === 'function' ? closedReason(queue) : null }),
        listCards: () => [{ workflowId: 'wf', title: 'WF', model: 'WF', kind: 'image', summary: '', give: [], typicalSec: 10, running: 0, waiting: 0 }],
    };
    let called = 0;
    const peers = { list: () => [{ id: 'bbbbbbbb-1', short: 'bbbbbbbb', name: 'Other', url: 'http://10.0.0.2:3000', mode: 'student', locked: false, mcp: true, batch: true, stale: false }] };
    const network = createNetwork({ local, peers, fetchImpl: async () => { called++; throw new Error('not called'); } });
    const listing = await network.listCards({});
    const me = listing.machines.find(m => m.here);
    check('the MCP list gives no card of a machine running a batch, and says why',
        listing.cards.every(c => !c.card.endsWith('@aaaaaaaa')) && /batch/i.test(me?.status || ''), JSON.stringify(listing));
    const other = listing.machines.find(m => m.machine === 'bbbbbbbb');
    check('...nor asks a peer that runs one', called === 0 && /batch/i.test(other?.status || ''), JSON.stringify(other));

    // An MCP booking that also lacks an input learns the real reason first.
    const { createLocal } = require('../mcp/local');
    const pictureCard = { ...entry, id: 'pic', effective: { exposedParameters: [
        { key: 'prompt', type: 'textarea', field: 'text', default: '' },
        { key: 'loadimage_image_1', type: 'image', field: 'image', label: 'Picture', required: true }] } };
    const local2 = createLocal({ runtime: { queue, lanes: { ...lanes, list: () => [{ workflowId: 'pic', name: 'Pic' }], servedWorkflowIds: () => ['pic'] } },
        registry: { get: (id) => (id === 'pic' ? pictureCard : null) }, configManager });
    const mcpBook = attempt(() => local2.generate({ workflowId: 'pic', name: 'ana', prompt: 'x' }));
    check('an MCP booking during a batch is told about the batch, not about a missing picture',
        !!mcpBook.error && /batch/i.test(mcpBook.error.message), mcpBook.error ? mcpBook.error.message : 'booked');

    // Discovery hides it.
    const stub = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.iterator ? () => [].values() : k === Symbol.toPrimitive ? () => '' : typeof k === 'symbol' ? undefined : stub), apply: () => stub, set: () => true });
    const ctx = vm.createContext({ document: stub, window: stub, localStorage: stub, setInterval: () => {}, console });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', 'renderer', 'renderer.js'), 'utf8'), ctx, { filename: 'renderer.js' });
    const shown = typeof ctx.visiblePeers === 'function'
        ? ctx.visiblePeers([{ id: 'a', batchRunning: true }, { id: 'b', batchRunning: false }, { id: 'c' }]).map(p => p.id) : null;
    check('Discovery hides a machine running a batch, and only that one', JSON.stringify(shown) === '["b","c"]', JSON.stringify(shown));

    console.log('\ndeleting a running job cuts it');
    const started = Date.now() - 5000;
    const old = path.join(comfy.output_dir, 'carl_20261222_00001_.png');      // another job's, from yesterday
    fs.writeFileSync(old, PNG);
    const yesterday = new Date(Date.now() - 86_400_000);
    fs.utimesSync(old, yesterday, yesterday);
    const late = path.join(comfy.output_dir, 'ana_20261223_x_00001_.png');      // written after the interrupt
    const job = { id: uuid(), userId: 'ana', workflowId: 'wf', status: sm.STATES.EXECUTING, promptId: 'p-1', startedAt: started, outputs: [] };
    let polls = 0, cancelled = 0;
    const rest = {
        // The prompt is still running for two polls (its last node finishing), then gone.
        getQueue: async () => { polls++; if (polls === 2) fs.writeFileSync(late, PNG); return polls <= 2 ? { queue_running: [[0, 'p-1']], queue_pending: [] } : { queue_running: [], queue_pending: [] }; },
        getHistory: async () => ({ 'p-1': { outputs: {
            9: { images: [{ filename: path.basename(late), subfolder: '', type: 'output' }] },
            4: { images: [{ filename: path.basename(old), subfolder: '', type: 'output' }] },
        } } }),
    };
    const worker = Object.assign(new EventEmitter(), {
        rest,
        getStatus: () => ({ state: 'busy', currentJobId: job.id, currentPromptId: 'p-1' }),
        cancel: async () => { cancelled++; return true; },
    });
    const ex = Object.create(JobExecutor.prototype);
    Object.assign(ex, { queue: { get: (id) => (id === job.id ? job : null) }, worker, comfyConfig: comfy, _currentJobId: job.id, _jobStartedAt: started });
    const cut = typeof ex.cutJob === 'function' ? await ex.cutJob(job.id, { waitMs: 5000, pollMs: 5 }) : null;
    check('a cut stops the job in ComfyUI', cancelled === 1);
    check('...waits until ComfyUI has let go of its prompt', polls >= 3, `polls=${polls}`);
    const names = (cut?.outputs || []).map(o => o.filename);
    check('...and names the file its last node wrote after the interrupt', names.includes(path.basename(late)), JSON.stringify(names));
    check('...but never a file older than the job (another job\'s)', !names.includes(path.basename(old)), JSON.stringify(names));

    // Through the student page's delete: the late file goes with the job.
    const jobs = new Map([[job.id, job]]);
    const bus = {
        connectedUsers: new Map(), comfyConfig: comfy, configManager,
        registry: { get: () => ({ unavailable: true, reason: 'n/a' }) },
        queue: { get: (id) => jobs.get(id) || null, neededBy: () => [], delete: (id) => jobs.delete(id), transitionStatus() {} },
        lanes: null, _bumpActivity() {}, _emitFull() {}, broadcast() {},
        _deleteOutputFiles: RealtimeBus.prototype._deleteOutputFiles,
        _executorFor() { return ex; },
        io: new EventEmitter(),
    };
    fs.writeFileSync(late, PNG);
    polls = 0;
    RealtimeBus.prototype._wireEvents.call(bus);
    const sock = new EventEmitter(); sock.id = 's1'; sock.data = {}; sock.handshake = { address: '10.0.0.9' }; sock.sent = [];
    const emitLocal = sock.emit.bind(sock); sock.emit = (ev, data) => { sock.sent.push({ ev, data }); }; sock.fire = (ev, ...a) => emitLocal(ev, ...a);
    bus.io.emit('connection', sock);
    sock.fire('register_user', 'ana');
    sock.fire('delete_job', { jobId: job.id });
    for (let i = 0; i < 200 && jobs.has(job.id); i++) await new Promise(r => setTimeout(r, 10));
    check('deleting a running job removes the file it wrote after the interrupt', !fs.existsSync(late));
    check('...leaves another job\'s file alone', fs.existsSync(old));
    check('...and removes the job', !jobs.has(job.id), sock.sent.map(s => s.data?.message).join(' | '));

    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
    console.log(`\nbatchAloneAndCut: ${fails ? `${fails} FAILED, ` : ''}${passes} checks passed`);
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
