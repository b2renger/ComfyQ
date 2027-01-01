// LoRA training from the admin panel, on a SEPARATE ComfyUI install (never the serving one).
//
// ★★ Why a separate install: OmniLoRA patches torch and ComfyUI's LoRA key mapping when it is
// IMPORTED, not only while it trains (pilot 2026-11-18). So it lives in
// `ComfyUI_windows_training\` beside the serving `ComfyUI_windows_portable\`, which reads the
// serving models through a relative extra_model_paths.yaml, and is started on 127.0.0.1 only.
// This service refuses to start it while the machine serves, and `servingBlocker()` refuses
// serving while it runs: one training job holds up to 21 GB of a 32 GB card.
//
// What it does, in the order an admin goes:
//   1. start / stop the training ComfyUI (detached, like a lane's: it outlives ComfyQ);
//   2. datasets: pictures from the serving output folders or uploads, one caption per picture,
//      regularisation pictures made by the base model itself with no LoRA;
//   3. a run: one OmniLoRA graph, a copy every N steps, followed by polling;
//      ★ the numbers can go out of range (NaN) mid-run — the trainer then stops instead of
//      saving a broken file, and the copies already written are what is left;
//   4. an evaluation sheet: the same prompts through the card's own graph, per copy;
//   5. publish: one copy into the serving models/loras, named with the prefix the cards'
//      LoRA menus filter on.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const launcher = require('../workers/comfyLauncher');
const { PRESETS, NAME_RE } = require('./presets');
const { trainingGraph, cardGraph } = require('./graphs');

const IMAGE_RE = /\.(png|jpe?g|webp)$/i;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
    fs.renameSync(tmp, file);
}
// A file name inside a folder we own: no separators, no parent hops.
function plainName(name) {
    const s = String(name || '');
    if (!s || s !== path.basename(s) || s.startsWith('.')) throw httpError(400, `"${s}" is not a plain file name`);
    return s;
}
function httpError(status, message, extra = {}) {
    const e = new Error(message);
    e.status = status;
    Object.assign(e, extra);
    return e;
}
// "[OmniLoRA] Training loss became non-finite (nan) at step 943. Training aborted…"
function nanStep(message) {
    const m = /non-finite[^\n]*?at step (\d+)/i.exec(String(message || ''));
    return m ? Number(m[1]) : null;
}

class TrainingService {
    /**
     * @param {object} o
     * @param {() => object} o.config       resolved ComfyQ config (comfy_ui.root_path, output_dir, api_port)
     * @param {() => string} o.mode         'admin' | 'student'
     * @param {string} o.dataDir            where runs.json and datasets.json live (server/data/training)
     * @param {string} o.workflowsDir       the bundles (cards' graphs for regularisation and evaluation)
     * @param {string} [o.root]             the training install (default: beside the serving one)
     * @param {number} [o.port]             the training ComfyUI's port (default 8190)
     * @param {Function} [o.fetch]          injected in tests
     * @param {object} [o.proc]             { pidsOnPort, killPid, pidAlive, launchDetached } — injected in tests
     * @param {() => Promise<{usedMb,totalMb}|null>} [o.gpu]
     */
    constructor({ config, mode, blocker = () => null, dataDir, workflowsDir, root = null, port = 8190, fetch: fetchImpl = globalThis.fetch,
        proc = launcher, gpu = null, pollMs = 10000, promptPollMs = 1500, startPollMs = 2000, lostMs = 60000 }) {
        this._config = config;
        this._mode = mode;
        this._blocker = blocker;     // what else has the card or the install now (maintenance/busy.js)
        this.dataDir = dataDir;
        this.workflowsDir = workflowsDir;
        this._root = root;
        this.port = port;
        this.fetch = fetchImpl;
        this.proc = proc;
        this.gpu = gpu || queryGpu;
        this.pollMs = pollMs;
        this.promptPollMs = promptPollMs;
        this.startPollMs = startPollMs;
        this.lostMs = lostMs;        // a picture nobody knows any more is given up after this
        this.task = null;            // { kind, label, done, total, startedAt, stopping?, error? } — one at a time
        this.lastTask = null;        // the last one that ended: its error is shown until the next begins
        this._misses = new Map();    // run id -> polls in a row without an answer
        this.starting = null;        // { pid } while the training ComfyUI boots
        this.startError = null;      // why the last start came to nothing
        this._timer = null;
        // A run left "running" by a previous ComfyQ keeps running in the training ComfyUI
        // (it outlives us): pick its polling back up. A ComfyQ-driven task (evaluation,
        // regularisation) died with that process.
        const runs = this._runs();
        let changed = false;
        for (const r of runs) {
            if (r.status === 'queued') { r.status = 'failed'; r.error = 'ComfyQ restarted before the run was sent'; changed = true; }
        }
        if (changed) this._saveRuns(runs);
        if (runs.some(r => r.status === 'running')) this._schedulePoll(1000);
    }

    // ---- paths -----------------------------------------------------------------------------

    paths() {
        const cfg = this._config();
        const servingRoot = cfg.comfy_ui?.root_path || null;
        const root = this._root || (servingRoot ? path.resolve(servingRoot, '..', '..', 'ComfyUI_windows_training') : null);
        const comfyDir = root ? path.join(root, 'ComfyUI') : null;
        return {
            root, comfyDir,
            python: root ? path.join(root, 'python_embeded', process.platform === 'win32' ? 'python.exe' : 'python') : null,
            mainPy: comfyDir ? path.join(comfyDir, 'main.py') : null,
            omnilora: comfyDir ? path.join(comfyDir, 'custom_nodes', 'ComfyUI-OmniLoRA') : null,
            loraDir: comfyDir ? path.join(comfyDir, 'models', 'loras') : null,
            outputDir: comfyDir ? path.join(comfyDir, 'output') : null,
            datasetsDir: root ? path.join(root, 'datasets') : null,
            logsDir: root ? path.join(root, 'logs') : null,
            servingRoot,
            servingOutput: cfg.comfy_ui?.output_dir || (servingRoot ? path.join(servingRoot, 'output') : null),
            servingLoras: servingRoot ? path.join(servingRoot, 'models', 'loras') : null,
            servingCustomNodes: servingRoot ? path.join(servingRoot, 'custom_nodes') : null,
            servingPort: cfg.comfy_ui?.api_port || 8188,
        };
    }

    get base() { return `http://127.0.0.1:${this.port}`; }

    // ---- status ----------------------------------------------------------------------------

    _version(comfyDir) {
        try {
            const m = /__version__\s*=\s*["']([^"']+)/.exec(fs.readFileSync(path.join(comfyDir, 'comfyui_version.py'), 'utf8'));
            return m ? m[1] : null;
        } catch { return null; }
    }

    /** Problems stop everything; warnings are shown. Never throws. */
    install() {
        const p = this.paths();
        const problems = [];
        const warnings = [];
        if (!p.root) problems.push('The serving ComfyUI path is not set, so the training install cannot be found.');
        else if (!fs.existsSync(p.root)) problems.push(`No training install at ${p.root}. Make one as in PROJECT-HISTORY (2026-11-18): a copy of python_embeded and the ComfyUI code, OmniLoRA as its only custom pack, and an extra_model_paths.yaml that reads the serving models.`);
        else {
            if (!fs.existsSync(p.python)) problems.push(`No python at ${p.python}.`);
            if (!fs.existsSync(p.mainPy)) problems.push(`No ComfyUI at ${p.comfyDir}.`);
            if (!fs.existsSync(p.omnilora)) problems.push('OmniLoRA is not installed in the training ComfyUI (custom_nodes/ComfyUI-OmniLoRA).');
            if (!fs.existsSync(path.join(p.comfyDir || '', 'extra_model_paths.yaml'))) warnings.push('The training ComfyUI has no extra_model_paths.yaml: it will not see the serving models.');
        }
        // ★★ The serving install must never hold OmniLoRA: it changes every LoRA load there.
        let servingHasOmni = false;
        try {
            servingHasOmni = fs.readdirSync(p.servingCustomNodes || '').some(d => /omni.?lora/i.test(d));
        } catch { /* no custom_nodes: nothing installed */ }
        if (servingHasOmni) problems.push(`OmniLoRA is installed in the SERVING ComfyUI (${p.servingCustomNodes}). Remove it from there: it patches torch and ComfyUI's LoRA loading at import, for every card.`);
        const versions = { serving: p.servingRoot ? this._version(p.servingRoot) : null, training: p.comfyDir ? this._version(p.comfyDir) : null };
        if (versions.serving && versions.training && versions.serving !== versions.training) {
            warnings.push(`The training ComfyUI is ${versions.training}, the serving one ${versions.serving}. A LoRA trained on one loads on the other, but update the training copy when you can.`);
        }
        let omnilora = null;
        try {
            const m = /^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(p.omnilora, 'pyproject.toml'), 'utf8'));
            omnilora = m ? m[1] : null;
        } catch { /* reported above */ }
        return { paths: p, problems, warnings, versions, omnilora };
    }

    async _get(url, timeoutMs = 4000) {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), timeoutMs);
        try {
            const res = await this.fetch(url, { signal: ac.signal });
            const body = res.ok ? await res.json() : null;
            return { ok: res.ok, status: res.status, body };
        } catch { return { ok: false, status: 0, body: null }; }
        finally { clearTimeout(t); }
    }
    // ★ Always with a time limit: a ComfyUI hung inside the GPU driver keeps its port open and
    // never answers (2026-11-27: /free on such a 8188 waited forever, and the run with it).
    async _post(url, body, timeoutMs = 30000) {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), timeoutMs);
        try {
            const res = await this.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
            let json = null;
            try { json = await res.json(); } catch { /* empty body */ }
            return { ok: res.ok, status: res.status, body: json };
        } finally { clearTimeout(t); }
    }

    /** Is a ComfyUI WITH OmniLoRA answering on the training port? ("ask the process what it loaded") */
    async _probe() {
        const pids = await this.proc.pidsOnPort(this.port);
        if (!pids.length) return { running: false, pids };
        const m = await this._get(`${this.base}/api/omni_lora/metrics`);
        if (m.ok) return { running: true, training: true, pids, metrics: m.body };
        const s = await this._get(`${this.base}/api/system_stats`);
        return { running: true, training: false, pids, answering: s.ok, silent: m.status === 0 };
    }

    async status() {
        const inst = this.install();
        const probe = await this._probe();
        let gpu = null;
        try { gpu = await this.gpu(); } catch { gpu = null; }
        return {
            mode: this._mode(),
            install: { root: inst.paths.root, problems: inst.problems, warnings: inst.warnings, versions: inst.versions, omnilora: inst.omnilora },
            comfy: {
                port: this.port,
                running: probe.running && probe.training,
                starting: !!this.starting,
                error: this.startError,
                // Something else holds the port: never touched.
                foreign: probe.running && !probe.training && !this.starting,
                pids: probe.pids,
            },
            gpu,
            task: this.task,
            lastTask: this.lastTask?.error ? { label: this.lastTask.label, error: this.lastTask.error, endedAt: this.lastTask.endedAt } : null,
            presets: Object.values(PRESETS).map(p => ({ key: p.key, label: p.label, defaults: p.defaults, secPerStep: p.secPerStep, vramGb: p.vramGb, evalSecPerPicture: p.evalSecPerPicture, publishPrefix: p.publishPrefix, cards: p.cards })),
            runs: this._runs().map(r => this._withCheckpoints(r)),
        };
    }

    /** What is going on here now, as a sentence, or null. Asked by everything else that wants the card (maintenance/busy.js). */
    busyNow() {
        if (this._runs().some(r => r.status === 'running')) return 'A LoRA training run is in progress on this machine. Stop it (or let it finish) in the Training tab, then stop the training ComfyUI.';
        if (this.task) return `The Training tab is busy (${this.task.label}). Wait for it, then stop the training ComfyUI.`;
        if (this.starting) return 'The training ComfyUI is starting. Stop it in the Training tab first.';
        return null;
    }

    /** Why serving must not start now, or null. Called before any switch to student mode. */
    async servingBlocker() {
        const now = this.busyNow();
        if (now) return now;
        const probe = await this._probe();
        if (probe.running && probe.training) return 'The training ComfyUI is running (port ' + this.port + '): it can hold up to 21 GB of the card. Stop it in the Training tab before serving.';
        return null;
    }

    // ---- the training ComfyUI ---------------------------------------------------------------

    _requireAdmin(what) {
        if (this._mode() !== 'admin') throw httpError(409, `${what} only in admin mode: this machine is serving students. Training never runs on a serving machine.`);
    }

    // Pictures, a run, an evaluation: hours of the card. The sweep refuses beside a
    // training run; the other way round nothing did (review of 2026-12-30).
    _requireCard(what) {
        this._requireAdmin(what);
        const busy = this._blocker();
        if (busy) throw httpError(409, busy);
    }

    async start() {
        this._requireCard('The training ComfyUI starts');
        const inst = this.install();
        if (inst.problems.length) throw httpError(409, inst.problems.join(' '));
        if (this.starting) return { ok: true, starting: true };
        // Said before the first wait: two clicks launched two ComfyUIs, and serving could
        // start beside one that was still booting.
        const mine = this.starting = { pid: null };
        this.startError = null;
        try {
            const probe = await this._probe();
            if (probe.running && probe.training) { this.starting = null; return { ok: true, already: true }; }
            if (probe.running) throw httpError(409, `Something else is listening on port ${this.port} and it is not a training ComfyUI (no OmniLoRA). It is left alone.`);
            await this._launch(inst.paths, mine);
        } catch (e) {
            if (this.starting === mine) this.starting = null;
            throw e;
        }
        return { ok: true, pid: mine.pid, starting: this.starting === mine };
    }

    async _launch(p, mine) {
        const args = ['-s', path.join('ComfyUI', 'main.py'), '--windows-standalone-build', '--listen', '127.0.0.1', '--port', String(this.port), '--disable-auto-launch'];
        const logBase = path.join(p.logsDir, `comfyui-${this.port}`);
        const { pid } = await this.proc.launchDetached({ exe: p.python, args, cwd: p.root, env: process.env, logBase });
        mine.pid = pid;
        // Stopped while it was being launched: there was no process to end yet.
        if (this.starting !== mine) { await this.proc.killPid(pid); return; }
        // Until it answers, at most 3 minutes. stop() clears this.starting, which ends the wait:
        // it went on after a stop, and Start then answered "starting" and started nothing.
        (async () => {
            const until = Date.now() + 180000;
            let error = `The training ComfyUI has not answered for 3 minutes. Its log: ${logBase}.err.log`;
            while (Date.now() < until && this.starting === mine) {
                await sleep(this.startPollMs);
                if ((await this._get(`${this.base}/api/omni_lora/metrics`)).ok) { error = null; break; }
                if (!this.proc.pidAlive(pid)) { error = `The training ComfyUI stopped while it was starting. Its log: ${logBase}.err.log`; break; }
            }
            if (this.starting === mine) { this.starting = null; this.startError = error; }
        })();
    }

    async stop() {
        if (this.task || this._runs().some(r => r.status === 'running')) throw httpError(409, 'A run or a task is in progress: stop it first.');
        this.startError = null;
        // Still booting: it may not hold its port yet, but it is ours by its process.
        if (this.starting) {
            const { pid } = this.starting;
            this.starting = null;
            if (pid) await this.proc.killPid(pid);
            return { ok: true, stopped: pid ? [pid] : [] };
        }
        const probe = await this._probe();
        if (!probe.running) return { ok: true, already: true };
        if (!probe.training) throw httpError(409, `Port ${this.port} is held by something that is not the training ComfyUI: left alone.`);
        for (const pid of probe.pids) await this.proc.killPid(pid);
        return { ok: true, stopped: probe.pids };
    }

    async _requireRunning() {
        const probe = await this._probe();
        if (!(probe.running && probe.training)) throw httpError(409, 'Start the training ComfyUI first.');
    }

    // Free what the serving install's ComfyUI holds (admin mode: the calibrator's), then check
    // the card has room. A refusal says who holds what.
    async _makeRoom(needGb) {
        const p = this.paths();
        // Both ComfyUIs drop their models: the serving one's would stay beside ours, and the
        // training one's own leftovers (the last run, the last sheet) would read as "in use".
        for (const port of new Set([p.servingPort, this.port])) {
            try { await this._post(`http://127.0.0.1:${port}/api/free`, { unload_models: true, free_memory: true }, 10000); }
            catch { /* not running: nothing to free */ }
        }
        let gpu = null;
        try { gpu = await this.gpu(); } catch { gpu = null; }
        if (!gpu) return { checked: false };
        await sleep(this.promptPollMs);
        try { gpu = (await this.gpu()) || gpu; } catch { /* keep the first reading */ }
        const freeGb = (gpu.totalMb - gpu.usedMb) / 1024;
        if (freeGb < needGb) {
            throw httpError(409, `The card has ${freeGb.toFixed(1)} GB free and this needs about ${needGb} GB. Close whatever holds the rest (nvidia-smi lists it) and try again.`);
        }
        return { checked: true, freeGb };
    }

    // ---- one picture through a card, on the training ComfyUI ----------------------------------

    // ★ It must end. A training ComfyUI that died here left the task waiting for ever, and the
    // machine "busy" (no serving, no batch, no sweep) until ComfyQ was restarted. An error
    // marked `fatal` ends the whole task; any other is about this picture only.
    async _render(graph, task = {}) {
        const fatal = (message) => Object.assign(new Error(message), { fatal: true });
        const sent = await this._post(`${this.base}/api/prompt`, { prompt: graph, client_id: 'comfyq-training' })
            .catch(e => { throw fatal(`The training ComfyUI did not take the picture: ${e.message}`); });
        if (!sent.ok || !sent.body?.prompt_id) throw new Error(`the training ComfyUI refused the picture: ${JSON.stringify(sent.body?.node_errors || sent.body?.error || sent.status).slice(0, 600)}`);
        const id = sent.body.prompt_id;
        let unknownSince = null;
        for (;;) {
            await sleep(this.promptPollMs);
            if (task.stopping) {
                await this._drop(id);
                throw fatal('Stopped by the admin.');
            }
            const answer = await this._get(`${this.base}/api/history/${id}`);
            const h = answer.body?.[id];
            if (h?.status?.status_str === 'error') {
                const err = (h.status.messages || []).find(m => m[0] === 'execution_error');
                throw new Error(err ? `${err[1].node_type}: ${String(err[1].exception_message).trim()}` : 'the picture failed');
            }
            if (h?.status?.completed) {
                // ★★ ComfyUI accepts a prompt whose only output fails validation (a missing LoRA
                // file) and reports it completed with NO outputs (pilot 2026-11-19): a failure.
                const im = Object.values(h.outputs || {}).flatMap(o => o.images || []).find(i => i.type !== 'temp');
                if (!im) throw new Error(`completed with no picture (prompt ${id}): the training ComfyUI's log says why (often a missing LoRA file)`);
                return path.join(this.paths().outputDir, im.subfolder || '', im.filename);
            }
            if (answer.ok) {
                // Not finished: then it waits or runs. Neither, for a minute: ComfyUI was restarted.
                const q = await this._get(`${this.base}/api/queue`);
                const known = !q.ok || [...(q.body?.queue_running || []), ...(q.body?.queue_pending || [])].some(x => x?.[1] === id);
                unknownSince = known ? null : unknownSince ?? Date.now();
                if (unknownSince && Date.now() - unknownSince > this.lostMs) throw fatal('The training ComfyUI no longer knows this picture: it was restarted meanwhile.');
            } else if (!(await this.proc.pidsOnPort(this.port)).length) throw fatal('The training ComfyUI stopped.');
        }
    }

    /** Out of the queue if it has not started, interrupted if it has. */
    async _drop(promptId) {
        try { await this._post(`${this.base}/api/queue`, { delete: [promptId] }); } catch { /* not queued */ }
        try { await this._post(`${this.base}/api/interrupt`, { prompt_id: promptId }); } catch { /* gone */ }
    }

    /** Regularisation pictures or an evaluation sheet: what is made so far is kept. */
    stopTask() {
        if (!this.task) throw httpError(409, 'Nothing to stop.');
        this.task.stopping = true;
        return { ok: true };
    }

    _beginTask(kind, label, total) {
        if (this.task) throw httpError(409, `The Training tab is busy: ${this.task.label}.`);
        if (this._runs().some(r => r.status === 'running')) throw httpError(409, 'A training run is already in progress: it holds the card until it ends.');
        this.lastTask = null;
        this.task = { kind, label, done: 0, total, startedAt: Date.now() };
        return this.task;
    }

    // ---- datasets --------------------------------------------------------------------------

    _datasetMeta() { return readJson(path.join(this.dataDir, 'datasets.json'), {}); }
    _saveDatasetMeta(m) { writeJson(path.join(this.dataDir, 'datasets.json'), m); }

    _datasetDir(name) {
        if (!NAME_RE.test(String(name || ''))) throw httpError(400, 'A dataset name is 2-40 lower-case letters, digits or _, starting with a letter or digit.');
        const dir = path.join(this.paths().datasetsDir, name);
        return dir;
    }

    listDatasets() {
        const dir = this.paths().datasetsDir;
        let names = [];
        try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && NAME_RE.test(d.name)).map(d => d.name); }
        catch { names = []; }
        const meta = this._datasetMeta();
        return names.sort().map(n => {
            const files = fs.readdirSync(path.join(dir, n)).filter(f => IMAGE_RE.test(f));
            const reg = files.filter(f => f.startsWith('reg_')).length;
            return { name: n, subject: files.length - reg, regularisation: reg, trigger: meta[n]?.trigger || '', subjectClass: meta[n]?.subjectClass || '' };
        });
    }

    createDataset(name, { trigger = '', subjectClass = '' } = {}) {
        this._requireAdmin('Datasets are edited');
        const dir = this._datasetDir(name);
        if (fs.existsSync(dir)) throw httpError(409, `A dataset named ${name} already exists.`);
        fs.mkdirSync(dir, { recursive: true });
        this.setDatasetInfo(name, { trigger, subjectClass });
        return this.getDataset(name);
    }

    setDatasetInfo(name, { trigger, subjectClass }) {
        this._datasetDir(name);
        const t = String(trigger ?? '').trim();
        if (t && !/^[a-z][a-z0-9]{2,23}$/i.test(t)) throw httpError(400, 'A trigger word is one made-up word of 3-24 letters or digits (e.g. zkwatch): a real word would teach the LoRA that word.');
        const meta = this._datasetMeta();
        meta[name] = { ...(meta[name] || {}), ...(trigger !== undefined ? { trigger: t } : {}), ...(subjectClass !== undefined ? { subjectClass: String(subjectClass).trim().slice(0, 80) } : {}) };
        this._saveDatasetMeta(meta);
    }

    getDataset(name) {
        const dir = this._datasetDir(name);
        if (!fs.existsSync(dir)) throw httpError(404, `No dataset named ${name}.`);
        const info = this._datasetMeta()[name] || {};
        const items = fs.readdirSync(dir).filter(f => IMAGE_RE.test(f)).sort().map(file => {
            const txt = path.join(dir, file.replace(IMAGE_RE, '.txt'));
            let caption = '';
            try { caption = fs.readFileSync(txt, 'utf8').trim(); } catch { caption = ''; }
            return { file, role: file.startsWith('reg_') ? 'regularisation' : 'subject', caption };
        });
        return { name, trigger: info.trigger || '', subjectClass: info.subjectClass || '', items, checks: checkCaptions(items, info.trigger || '') };
    }

    // The role is the file name: `reg_…` is a regularisation picture, anything else a subject
    // one, so a subject picture called "Reg-01.png" must not become `reg_01`. And a caption is
    // the picture's name with .txt: photo.jpg beside photo.png would share one.
    _uniqueName(dir, stem, ext, role) {
        const clean = String(stem).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(reg(_+|$))+/, '').slice(0, 40) || 'picture';
        const base = (role === 'regularisation' ? 'reg_' : '') + clean;
        const taken = new Set(fs.readdirSync(dir).map(f => f.replace(/\.[^.]+$/, '').toLowerCase()));
        let n = base;
        for (let i = 2; taken.has(n); i++) n = `${base}_${i}`;
        return n + ext;
    }

    /** Copy pictures from the serving install's output folder (paths relative to it). */
    addFromOutput(name, files, { role = 'subject', caption = '' } = {}) {
        this._requireAdmin('Datasets are edited');
        const dir = this._datasetDir(name);
        if (!fs.existsSync(dir)) throw httpError(404, `No dataset named ${name}.`);
        const out = path.resolve(this.paths().servingOutput || '');
        const added = [];
        for (const rel of files || []) {
            const src = path.resolve(out, String(rel));
            if (!src.startsWith(out + path.sep) || !IMAGE_RE.test(src) || !fs.existsSync(src)) throw httpError(400, `"${rel}" is not a picture in the output folder.`);
            const dest = this._uniqueName(dir, path.basename(src).replace(IMAGE_RE, ''), path.extname(src).toLowerCase(), role);
            fs.copyFileSync(src, path.join(dir, dest));
            fs.writeFileSync(path.join(dir, dest.replace(IMAGE_RE, '.txt')), caption);
            added.push(dest);
        }
        return { added };
    }

    addUpload(name, { buffer, originalName, role = 'subject', caption = '' }) {
        this._requireAdmin('Datasets are edited');
        const dir = this._datasetDir(name);
        if (!fs.existsSync(dir)) throw httpError(404, `No dataset named ${name}.`);
        const ext = path.extname(String(originalName || '')).toLowerCase();
        if (!IMAGE_RE.test(ext)) throw httpError(400, 'Only PNG, JPEG or WebP pictures.');
        const dest = this._uniqueName(dir, path.basename(String(originalName), path.extname(String(originalName))), ext === '.jpeg' ? '.jpg' : ext, role);
        fs.writeFileSync(path.join(dir, dest), buffer);
        fs.writeFileSync(path.join(dir, dest.replace(IMAGE_RE, '.txt')), caption);
        return { added: [dest] };
    }

    setCaption(name, file, caption) {
        this._requireAdmin('Datasets are edited');
        const dir = this._datasetDir(name);
        const f = plainName(file);
        if (!IMAGE_RE.test(f) || !fs.existsSync(path.join(dir, f))) throw httpError(404, `No picture ${f} in ${name}.`);
        fs.writeFileSync(path.join(dir, f.replace(IMAGE_RE, '.txt')), String(caption ?? '').replace(/\r?\n+/g, ' ').trim());
        return { ok: true };
    }

    removeItem(name, file) {
        this._requireAdmin('Datasets are edited');
        const dir = this._datasetDir(name);
        const f = plainName(file);
        if (!IMAGE_RE.test(f)) throw httpError(400, 'Not a picture.');
        for (const x of [f, f.replace(IMAGE_RE, '.txt')]) { try { fs.unlinkSync(path.join(dir, x)); } catch { /* already gone */ } }
        return { ok: true };
    }

    datasetFile(name, file) {
        const dir = this._datasetDir(name);
        const f = plainName(file);
        const full = path.join(dir, f);
        if (!IMAGE_RE.test(f) || !fs.existsSync(full)) throw httpError(404, 'No such picture.');
        return full;
    }

    /** Folders of the serving output that hold pictures, newest first (one level deep). */
    outputFolders() {
        const out = this.paths().servingOutput;
        const rows = [];
        const visit = (rel) => {
            let entries = [];
            try { entries = fs.readdirSync(path.join(out, rel), { withFileTypes: true }); } catch { return; }
            const pics = entries.filter(e => e.isFile() && IMAGE_RE.test(e.name));
            if (pics.length) {
                let mtime = 0;
                for (const e of pics.slice(-20)) { try { mtime = Math.max(mtime, fs.statSync(path.join(out, rel, e.name)).mtimeMs); } catch { /* raced */ } }
                rows.push({ folder: rel, count: pics.length, mtime });
            }
            if (!rel) for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) visit(e.name);
        };
        if (out) visit('');
        return rows.sort((a, b) => b.mtime - a.mtime);
    }

    outputPictures(folder) {
        const out = path.resolve(this.paths().servingOutput || '');
        const dir = path.resolve(out, String(folder || ''));
        if (dir !== out && !dir.startsWith(out + path.sep)) throw httpError(400, 'Not a folder of the output.');
        let names = [];
        try { names = fs.readdirSync(dir).filter(f => IMAGE_RE.test(f)); } catch { throw httpError(404, 'No such folder.'); }
        return names.sort().slice(-600).map(f => path.relative(out, path.join(dir, f)).split(path.sep).join('/'));
    }

    /** Regularisation pictures: the base model itself with no LoRA, one per prompt. */
    async makeRegularisation(name, { preset: presetKey, prompts }) {
        this._requireCard('Pictures are made');
        const preset = PRESETS[presetKey];
        if (!preset) throw httpError(400, 'Unknown base model.');
        const dir = this._datasetDir(name);
        if (!fs.existsSync(dir)) throw httpError(404, `No dataset named ${name}.`);
        const list = (prompts || []).map(s => String(s).trim()).filter(Boolean);
        if (!list.length) throw httpError(400, 'Write one prompt per line.');
        const trigger = this._datasetMeta()[name]?.trigger;
        if (trigger && list.some(s => s.toLowerCase().includes(trigger.toLowerCase()))) {
            throw httpError(400, `A regularisation prompt must not contain the trigger word "${trigger}": these pictures teach what the class looks like WITHOUT it.`);
        }
        await this._requireRunning();
        const task = this._beginTask('regularisation', `making ${list.length} regularisation pictures with ${preset.label}`, list.length);
        (async () => {
            try {
                await this._makeRoom(preset.vramGb - 6);
                for (let i = 0; i < list.length; i++) {
                    const g = cardGraph({ workflowsDir: this.workflowsDir, cardId: preset.evalCard, text: list[i], seed: 1000 + i, lora: null, prefix: `comfyq_training/reg_${name}/reg` });
                    const file = await this._render(g, task);
                    const dest = this._uniqueName(dir, `${preset.key}_${String(i).padStart(2, '0')}`, path.extname(file), 'regularisation');
                    fs.copyFileSync(file, path.join(dir, dest));
                    fs.writeFileSync(path.join(dir, dest.replace(IMAGE_RE, '.txt')), list[i]);
                    task.done = i + 1;
                }
            } catch (e) { task.error = e.message; }
            finally { this._endTask(task); }
        })();
        return { ok: true, task };
    }

    _endTask(task) {
        task.endedAt = Date.now();
        this.lastTask = task;
        if (this.task === task) this.task = null;
    }

    // ---- runs ------------------------------------------------------------------------------

    _runs() { return readJson(path.join(this.dataDir, 'runs.json'), []); }
    _saveRuns(runs) { writeJson(path.join(this.dataDir, 'runs.json'), runs); }
    _updateRun(id, patch) {
        const runs = this._runs();
        const r = runs.find(x => x.id === id);
        if (!r) return null;
        Object.assign(r, typeof patch === 'function' ? patch(r) : patch);
        this._saveRuns(runs);
        return r;
    }
    _run(id) {
        const r = this._runs().find(x => x.id === id);
        if (!r) throw httpError(404, 'No such run.');
        return r;
    }

    /** The copies a run left in the training install's loras folder. */
    checkpoints(run) {
        const dir = this.paths().loraDir;
        let files = [];
        try { files = fs.readdirSync(dir); } catch { files = []; }
        const esc = run.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const step = new RegExp(`^${esc}_step_(\\d+)\\.safetensors$`);
        const broken = new RegExp(`^${esc}_interrupted_step_(\\d+)\\.safetensors$`);
        const out = [];
        for (const f of files) {
            let m = step.exec(f);
            if (m) { out.push({ step: Number(m[1]), file: f, trusted: true }); continue; }
            m = broken.exec(f);
            // Written when a run is stopped (or its loss went NaN): not trusted after a NaN.
            if (m) out.push({ step: Number(m[1]), file: f, trusted: run.status !== 'stopped-nan', interrupted: true });
        }
        // The trainer's own last save carries no step, and the numbered copies stop short of it
        // when the steps are not a multiple of "save a copy every".
        const last = `${run.name}.safetensors`;
        if (run.status === 'done' && files.includes(last) && !out.some(c => c.step === run.steps)) out.push({ step: run.steps, file: last, trusted: true });
        return out.sort((a, b) => a.step - b.step);
    }

    _withCheckpoints(run) { return { ...run, checkpoints: this.checkpoints(run) }; }

    async startRun({ name, dataset, preset: presetKey, steps, learningRate, rank, every = 250, randomFlip = false }) {
        this._requireCard('Training');
        const preset = PRESETS[presetKey];
        if (!preset) throw httpError(400, 'Unknown base model.');
        if (!NAME_RE.test(String(name || ''))) throw httpError(400, 'A run name is 2-40 lower-case letters, digits or _ (it becomes the LoRA file name).');
        const st = Number(steps ?? preset.defaults.steps);
        // Read as it was typed, with a comma too. `null` is what the panel made of "0,0003":
        // it took the default without a word (review of 2026-12-30).
        const lr = learningRate === undefined || learningRate === '' ? preset.defaults.learningRate : Number(String(learningRate).replace(',', '.'));
        const rk = Number(rank ?? preset.defaults.rank);
        const ev = Number(every);
        if (!Number.isInteger(st) || st < 100 || st > 6000) throw httpError(400, 'Steps: a whole number between 100 and 6000.');
        if (!(lr > 0 && lr <= 1e-3)) throw httpError(400, 'Learning rate: between 0 and 0.001 (the pilots used 0.0002 and 0.0004).');
        if (![4, 8, 16, 32, 64].includes(rk)) throw httpError(400, 'Rank: 4, 8, 16, 32 or 64.');
        // ★ The copies are the run's insurance: a NaN mid-run leaves only what was saved.
        if (!Number.isInteger(ev) || ev < 50 || ev > 1000) throw httpError(400, 'Save a copy every 50 to 1000 steps.');
        // One that was never sent left nothing: the same name can be used again.
        if (this._runs().some(r => r.name === name && (r.promptId || r.status !== 'failed'))) throw httpError(409, `A run named ${name} already exists: pick another name.`);
        if (this.checkpoints({ name, status: 'new' }).length || fs.existsSync(path.join(this.paths().loraDir || '', `${name}.safetensors`))) {
            throw httpError(409, `LoRA files named ${name}_… already exist in the training install: pick another name.`);
        }
        const ds = this.getDataset(dataset);
        const subject = ds.items.filter(i => i.role === 'subject').length;
        if (subject < 5) throw httpError(400, `The dataset has ${subject} subject pictures: at least 5 (the pilots used 20-22).`);
        const blocking = ds.checks.filter(c => c.level === 'error');
        if (blocking.length) throw httpError(400, blocking.map(c => c.text).join(' '));
        // Taken before the first wait: two clicks sent two runs, and the first one's row was lost.
        const task = this._beginTask('start', `starting the run ${name}`, 1);
        try { return await this._sendRun({ name, dataset, preset, st, lr, rk, ev, randomFlip, ds, subject }); }
        finally { this._endTask(task); }
    }

    async _sendRun({ name, dataset, preset, st, lr, rk, ev, randomFlip, ds, subject }) {
        await this._requireRunning();
        await this._makeRoom(preset.vramGb);
        const p = this.paths();
        const graph = trainingGraph({ preset, datasetPath: path.join(p.datasetsDir, dataset), name, steps: st, rank: rk, learningRate: lr, every: ev, loraDir: p.loraDir, randomFlip });
        const run = {
            id: `${name}-${Date.now().toString(36)}`, name, dataset, preset: preset.key, steps: st, learningRate: lr, rank: rk, every: ev,
            randomFlip: !!randomFlip, trigger: ds.trigger, subjectClass: ds.subjectClass,
            subjectPictures: subject, regularisationPictures: ds.items.length - subject,
            status: 'queued', createdAt: Date.now(),
        };
        this._saveRuns([...this._runs().filter(r => r.name !== name), run]);
        const sent = await this._post(`${this.base}/api/prompt`, { prompt: graph, client_id: 'comfyq-training' })
            .catch(e => ({ ok: false, status: `no answer (${e.message}). If the card is busy all the same, stop the training ComfyUI before you try again` }));
        if (!sent.ok || !sent.body?.prompt_id) {
            const error = `the training ComfyUI refused the run: ${JSON.stringify(sent.body?.node_errors || sent.body?.error || sent.status).slice(0, 800)}`;
            this._updateRun(run.id, { status: 'failed', error, endedAt: Date.now() });
            throw httpError(502, error);
        }
        this._updateRun(run.id, { status: 'running', promptId: sent.body.prompt_id, startedAt: Date.now() });
        this._schedulePoll(this.pollMs);
        return this._run(run.id);
    }

    async stopRun(id) {
        const run = this._run(id);
        if (run.status !== 'running') throw httpError(409, 'This run is not running.');
        // Interrupted, OmniLoRA writes an `_interrupted_step_N` copy.
        await this._drop(run.promptId);
        this._updateRun(id, { stopRequested: true });
        this._schedulePoll(2000);
        return { ok: true };
    }

    _schedulePoll(ms) {
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this._poll().catch(e => console.warn('[Training] poll failed:', e.message)), ms);
        if (this._timer.unref) this._timer.unref();
    }

    /** Follow every running run: its step and loss from OmniLoRA's tracker, its end from /history. */
    async _poll() {
        const running = this._runs().filter(r => r.status === 'running');
        if (!running.length) return;
        const probe = await this._probe();
        for (const run of running) {
            if (!(probe.running && probe.training)) {
                // ★ One answer that comes late is not a crash (a run was declared lost, and
                // stayed so to its end): three polls in a row, and thirty when something still
                // holds the port and only does not answer.
                const misses = (this._misses.get(run.id) || 0) + 1;
                this._misses.set(run.id, misses);
                if (misses < (probe.silent ? 30 : 3)) continue;
                // The training ComfyUI is gone (crash, reboot, stopped by hand): the copies on
                // disk are what is left.
                this._updateRun(run.id, { status: 'lost', error: 'The training ComfyUI stopped during the run. The copies saved so far are kept.', endedAt: Date.now() });
                continue;
            }
            this._misses.delete(run.id);
            const tracked = (probe.metrics?.runs || [])
                .filter(t => String(t.run_id || '').startsWith(`${run.name}_`) && (t.started_at || 0) * 1000 >= (run.startedAt || 0) - 60000)
                .sort((a, b) => (b.started_at || 0) - (a.started_at || 0))[0];
            const last = tracked?.steps?.[tracked.steps.length - 1];
            const progress = tracked ? {
                step: last?.step ?? tracked.final_step ?? 0, maxSteps: tracked.max_steps, loss: last?.loss ?? null, emaLoss: last?.ema_loss ?? null,
                etaSec: last?.eta_sec ?? null, secPerStep: last?.step_sec ?? null, vramGb: last?.vram_gb ?? null,
                // a thin loss curve for the panel: one point every ~1% of the run
                curve: (tracked.steps || []).filter((s, i, a) => i % Math.max(1, Math.floor(a.length / 100)) === 0).map(s => [s.step, s.ema_loss]),
            } : run.progress;
            const h = (await this._get(`${this.base}/api/history/${run.promptId}`)).body?.[run.promptId];
            if (h?.status?.status_str === 'error') {
                const err = (h.status.messages || []).find(m => m[0] === 'execution_error');
                const interrupted = (h.status.messages || []).some(m => m[0] === 'execution_interrupted');
                const msg = err ? String(err[1].exception_message || '').trim() : (interrupted ? 'stopped' : 'failed');
                const nan = nanStep(msg) ?? nanStep(tracked?.reason);
                this._updateRun(run.id, nan != null
                    ? { status: 'stopped-nan', nanStep: nan, error: `The loss went out of range (NaN) at step ${nan}, so the trainer stopped instead of saving a broken file. The copies saved before it are kept; the one written at the stop is not trusted.`, progress, endedAt: Date.now() }
                    : interrupted || run.stopRequested
                        ? { status: 'stopped', error: 'Stopped by the admin. The copies saved so far are kept.', progress, endedAt: Date.now() }
                        : { status: 'failed', error: msg.slice(0, 1500), progress, endedAt: Date.now() });
                continue;
            }
            if (h?.status?.completed) {
                this._updateRun(run.id, { status: 'done', progress: { ...(progress || {}), step: run.steps }, endedAt: Date.now() });
                continue;
            }
            this._updateRun(run.id, { progress });
        }
        if (this._runs().some(r => r.status === 'running')) this._schedulePoll(this.pollMs);
    }

    // ---- evaluation --------------------------------------------------------------------------

    defaultPrompts(run) {
        const t = run.trigger || 'zkthing';
        const c = run.subjectClass || 'the subject';
        return [
            `${t}, ${c}, product photo on a plain white background, soft studio light`,
            `${t}, ${c}, seen in daily life, natural light, candid photo`,
            `${t}, ${c}, a pencil sketch on paper`,
            `${t}, ${c} in a different colour, close-up`,
            // controls, WITHOUT the trigger: the class itself must not become the subject
            `${c}, product photo on a plain white background`,
            `${c} in a busy everyday scene`,
            'a ceramic vase on a wooden table by a window',
            'a kitchen with a wall clock, morning light',
        ];
    }

    async evaluate(id, { prompts, steps: wanted, strength = 1, seed = 1234, card } = {}) {
        this._requireCard('Evaluation');
        const run = this._run(id);
        const preset = PRESETS[run.preset];
        const cardId = card || preset.evalCard;
        if (!preset.cards.includes(cardId)) throw httpError(400, `${cardId} is not a card this LoRA serves on.`);
        const list = (prompts?.length ? prompts : this.defaultPrompts(run)).map(s => String(s).trim()).filter(Boolean).slice(0, 16);
        const all = this.checkpoints(run).filter(c => c.trusted);
        const chosen = wanted?.length ? all.filter(c => wanted.includes(c.step)) : all;
        if (!chosen.length) throw httpError(400, 'No usable copy to evaluate yet.');
        await this._requireRunning();
        const columns = [{ step: 0, file: null, label: 'no LoRA' }, ...chosen.map(c => ({ step: c.step, file: c.file, label: `step ${c.step}` }))];
        const task = this._beginTask('evaluate', `evaluating ${run.name}: ${list.length} prompts × ${columns.length} columns`, list.length * columns.length);
        const sheet = { card: cardId, seed, strength, prompts: list, columns, cells: columns.map(() => list.map(() => null)), startedAt: Date.now() };
        (async () => {
            try {
                await this._makeRoom(preset.vramGb - 6);
                this._updateRun(id, { eval: sheet });       // not before: a full card would cost the last sheet
                for (let c = 0; c < columns.length; c++) {
                    for (let i = 0; i < list.length; i++) {
                        const g = cardGraph({ workflowsDir: this.workflowsDir, cardId, text: list[i], seed, lora: columns[c].file, strength, prefix: `comfyq_training/eval_${run.name}/s${columns[c].step}_p${i}` });
                        try {
                            const file = await this._render(g, task);
                            sheet.cells[c][i] = path.relative(this.paths().outputDir, file).split(path.sep).join('/');
                        } catch (e) { if (e.fatal) throw e; sheet.cells[c][i] = { error: e.message.slice(0, 300) }; }
                        task.done++;
                        this._updateRun(id, { eval: sheet });
                    }
                }
                sheet.endedAt = Date.now();
                this._updateRun(id, { eval: sheet });
            } catch (e) {
                task.error = e.message;
                // The sheet begun is closed; one that never began leaves the last sheet alone.
                try { this._updateRun(id, r => (r.eval?.startedAt === sheet.startedAt ? { eval: { ...sheet, endedAt: Date.now() } } : {})); }
                catch { /* the disk is full: the error above says enough */ }
            } finally { this._endTask(task); }
        })();
        return { ok: true, task };
    }

    evalFile(rel) {
        const out = path.resolve(this.paths().outputDir || '');
        const full = path.resolve(out, String(rel || ''));
        if (!full.startsWith(path.join(out, 'comfyq_training') + path.sep) || !IMAGE_RE.test(full) || !fs.existsSync(full)) throw httpError(404, 'No such picture.');
        return full;
    }

    // ---- publish -----------------------------------------------------------------------------

    publishName(run, step) {
        return `${PRESETS[run.preset].publishPrefix}${run.name}_s${step}.safetensors`;
    }

    publish(id, step) {
        this._requireAdmin('Publishing');
        const run = this._run(id);
        const ck = this.checkpoints(run).find(c => c.step === Number(step));
        if (!ck) throw httpError(404, `No copy at step ${step}.`);
        if (!ck.trusted) throw httpError(409, 'That copy was written when the loss went out of range: it is not trusted.');
        const p = this.paths();
        if (!p.servingLoras) throw httpError(409, 'The serving install is not set.');
        const dest = this.publishName(run, ck.step);
        const target = path.join(p.servingLoras, dest);
        if (fs.existsSync(target)) throw httpError(409, `${dest} is already in the serving LoRA folder.`);
        fs.mkdirSync(p.servingLoras, { recursive: true });
        // copy to a .part name, then rename: a card never lists a half-written file
        const part = `${target}.part`;
        fs.copyFileSync(path.join(p.loraDir, ck.file), part);
        fs.renameSync(part, target);
        const entry = { step: ck.step, file: dest, at: Date.now() };
        this._updateRun(id, r => ({ published: [...(r.published || []), entry] }));
        return { ok: true, ...entry, cards: PRESETS[run.preset].cards };
    }
}

// What a dataset's captions get wrong, in the pilots' terms. `error` blocks a run.
function checkCaptions(items, trigger) {
    const out = [];
    const subject = items.filter(i => i.role === 'subject');
    const reg = items.filter(i => i.role === 'regularisation');
    const t = String(trigger || '').toLowerCase();
    const noCaption = items.filter(i => !i.caption);
    if (noCaption.length) out.push({ level: 'error', text: `${noCaption.length} picture(s) have no caption.` });
    if (!t) out.push({ level: 'error', text: 'Set the trigger word: the subject captions must carry it (OmniLoRA would otherwise add it to every caption, regularisation included).' });
    else {
        const missing = subject.filter(i => i.caption && !i.caption.toLowerCase().includes(t));
        if (missing.length) out.push({ level: 'error', text: `${missing.length} subject caption(s) lack the trigger word "${trigger}".` });
        const leaking = reg.filter(i => i.caption.toLowerCase().includes(t));
        if (leaking.length) out.push({ level: 'error', text: `${leaking.length} regularisation caption(s) contain the trigger word "${trigger}": they must not.` });
    }
    if (subject.length && subject.length < 15) out.push({ level: 'warning', text: `${subject.length} subject pictures: the pilots used 20-22.` });
    if (!reg.length) out.push({ level: 'warning', text: 'No regularisation pictures: without them "a woman" became the character (pilot 2026-11-18). Make as many as the subject pictures, from the base model itself.' });
    else if (reg.length < subject.length * 0.75) out.push({ level: 'warning', text: `${reg.length} regularisation pictures for ${subject.length} subject pictures: the pilots used as many.` });
    return out;
}

function queryGpu() {
    return new Promise((resolve) => {
        execFile('nvidia-smi', ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
            if (err) return resolve(null);
            const [used, total] = String(stdout).split(/\r?\n/)[0].split(',').map(s => Number(s.trim()));
            resolve(Number.isFinite(used) && Number.isFinite(total) ? { usedMb: used, totalMb: total } : null);
        });
    });
}

module.exports = { TrainingService, checkCaptions, nanStep };
