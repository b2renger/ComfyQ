'use strict';
// The student page and the admin panel in a real browser, without ComfyUI: this
// checkout's client, built into a temporary folder, on this checkout's own bus,
// queue, lanes and routes, over a copy of the cards. Everything listens on 127.0.0.1 and writes under one temporary
// folder, which is removed at the end. See check.cjs.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const need = require('module').createRequire(path.join(REPO, 'server', 'index.js'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** Chrome, Edge or Chromium: any of them does. Edge comes with Windows. */
function findBrowser() {
    const win = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
        .flatMap(d => [path.join(d, 'Google/Chrome/Application/chrome.exe'), path.join(d, 'Microsoft/Edge/Application/msedge.exe')]);
    const unix = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
    return [process.env.BROWSER_PATH, ...win, ...unix].find(p => p && fs.existsSync(p)) || null;
}

function buildClient(outDir) {
    const vite = path.join(REPO, 'client', 'node_modules', 'vite', 'bin', 'vite.js');
    execFileSync(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'],
        { cwd: path.join(REPO, 'client'), stdio: 'pipe' });   // what it says is in the error, when it fails
}

/** The pages' server. `set` changes what it is and does while it runs. */
async function startServer(home) {
    const express = need('express');
    const { JobQueue } = need('./queue/jobQueue');
    const { RealtimeBus } = need('./realtime/realtimeBus');
    const { WorkflowRegistry } = need('./workflows/workflowRegistry');
    const { LaneManager } = need('./lanes/laneManager');
    const { NodePackInstaller } = need('./models/nodePackInstaller');
    const { TrainingService } = need('./training/trainingService');
    const { adminGate, setAdminPassword, _resetPasswordLimits } = need('./auth/authGate');
    const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

    // An install of ComfyUI with nothing in it but what the checks use.
    const root = path.join(home, 'comfy'), train = path.join(home, 'training');
    for (const d of ['input', 'output', 'temp', 'models/loras']) fs.mkdirSync(path.join(root, d), { recursive: true });
    put(path.join(root, 'custom_nodes/PackRisky/requirements.txt'), 'torch==2.1\n');
    // The cards are copied: the metadata editor writes into them.
    const cards = path.join(home, 'workflows');
    fs.cpSync(path.join(REPO, 'workflows'), cards, { recursive: true });
    const registry = new WorkflowRegistry(cards, { gpu: 'RTX 5090' });
    registry.discover();

    let config = {
        mode: 'student', auth: {}, server: {}, federation: { enabled: false }, maintenance: {},
        instance: { name: 'ui-check', hostname: 'ui-check', gpu: 'RTX 5090', vramGb: 32 },
        comfy_ui: { root_path: root, python_executable: path.join(home, 'no-python.exe'), output_dir: path.join(root, 'output'), input_dir: path.join(root, 'input'), api_host: '127.0.0.1', api_port: 1 },
        workflows: { activeWorkflowId: 'image_flux3_klein_t2i', extraLaneWorkflowIds: [], favorites: [], dir: cards },
        queue: { dbPath: path.join(home, 'queue.db') }, assets: { dir: root },
    };
    const configManager = {
        load: () => ({ config }), resolvePaths: (c) => c, detectComfyPaths: () => null,
        update: (change) => (config = change(structuredClone(config)) || config),
    };
    const queue = new JobQueue(config.queue.dbPath);
    const executor = { onChange() {}, cancelJob: async () => true };

    // What the checks steer, and what they look at.
    const state = { uploadDelay: 0, previewDelay: 0, calibrating: null, failCard: null, task: null, updates: null, log: [] };

    // The real lanes, each on a ComfyUI that does nothing.
    class InertLanes extends LaneManager {
        async _open(id, { primary = false } = {}) {
            const fit = state.fit && !primary ? this.fit(id) : { ok: true };
            if (!fit.ok) throw new Error(this._fitMessage(id, fit));
            const host = this._hostFor(id);
            host?.workflowIds.push(id);
            const lane = {
                id: id.slice(0, 12), workflowId: id, port: host?.port || 8188 + this.lanes.size, base: !this.lanes.size, primary, vramGb: state.fit ? this.measuredVram(id) : 10, startedAt: Date.now(),
                ...(host ? { host } : { workflowIds: [id] }),
                executor: { stop() {}, _currentJobId: null },
                worker: { getStatus: () => ({ state: 'idle' }), shutdown: async () => {}, rest: { free: async () => {} }, process: { stop: async () => {}, owned: true } },
            };
            this.lanes.set(id, lane);
            this._syncConfig(primary ? id : null);
            return this._describe(lane);
        }
    }
    const lanes = new InertLanes({ queue, registry, configManager, onChange: () => {} });
    const comfy = { running: true, external: false, networkBound: true, port: 8188 };
    const training = new TrainingService({ config: () => config, mode: () => config.mode, dataDir: path.join(home, 'training-data'), workflowsDir: cards, root: train, fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }), proc: { pidsOnPort: async () => [], pidAlive: () => false }, gpu: async () => null });
    const trainingStatus = training.status.bind(training);
    training.status = async () => ({ ...await trainingStatus(), task: state.task });
    const runtime = {
        queue, executor, training,
        get lanes() { return config.mode === 'student' && lanes.lanes.size ? lanes : null; },
        packs: new NodePackInstaller({ config: () => config, mode: () => config.mode, comfyRoot: () => root, root: () => root }),
        comfyBackend: {
            comfyStatus: () => comfy, gauging: () => state.calibrating,
            restartBackend: async () => { state.log.push('restarted'); return { ...comfy, restarted: true }; },
            stopBackend: async () => { state.log.push('stopped'); return { ...comfy, running: false, stopped: true }; },
        },
    };

    const app = express();
    const gate = adminGate(configManager), exitForRestart = (to) => state.log.push(`restart as ${to || 'before'}`);
    const slow = (key) => (q, r, next) => setTimeout(next, state[key]);
    app.use(express.json({ limit: '20mb' }));
    app.use('/access', need('./routes/access').makeRouter({ configManager }));
    app.use('/admin/workflows/:id/edit-data', (q, r, next) => (q.params.id === state.failCard ? r.status(500).json({ error: 'the graph could not be read' }) : next()));
    app.get('/admin/updates', (q, r, next) => (state.updates ? r.json(state.updates) : next()));
    app.use('/admin/training', need('./routes/training').makeRouter({ training, adminGate: gate }));
    app.use('/admin', need('./routes/admin').makeRouter({ configManager, registry, adminGate: gate, exitForRestart, runtime }));
    app.use('/storyboard/preview', slow('previewDelay'));
    app.use('/storyboard', need('./routes/storyboard').makeRouter({ configManager, registry, runtime, adminGate: gate, exitForRestart }));
    app.use('/workflows', need('./routes/workflows').makeRouter({ registry, configManager, adminGate: gate, benchmarkService: { calibrate: async () => { throw new Error(state.gaugeSays); } } }));
    app.use('/upload', slow('uploadDelay'));
    app.use(need('./routes/uploads').makeRouter({ comfyConfig: config.comfy_ui, registry }));
    app.use(need('./media/mediaStore').makeRouter(config.comfy_ui));
    // The guide needs a GPU: an address stands in for it.
    app.post('/preview/guide', (q, r) => r.json({ url: '/no-guide.mp4', seconds: 2 }));
    app.use(express.static(path.join(home, 'client')));
    app.use((q, r) => (/html/.test(q.headers.accept) ? r.sendFile(path.join(home, 'client', 'index.html')) : r.status(404).json({ error: 'not in these checks' })));

    const server = http.createServer(app);
    const bus = new RealtimeBus({ httpServer: server, queue, executor, registry, configManager, worker: { on() {}, getStatus: () => ({ state: 'idle' }) }, lanes: { list: () => lanes.list(), queueOf: (id) => lanes.queueOf(id) }, comfyConfig: config.comfy_ui });
    await new Promise(ok => server.listen(0, '127.0.0.1', ok));
    return {
        url: `http://127.0.0.1:${server.address().port}`, comfy: config.comfy_ui, registry, queue, state, lanes, training,
        config: () => config,
        /** `active`, `mode` and `password` are the config's; the rest is `state`. */
        set({ active, mode, password, ...rest }) {
            if (active) config.workflows.activeWorkflowId = active;
            if (mode) config.mode = mode;
            if (password !== undefined) { setAdminPassword(password, configManager); _resetPasswordLimits(); }
            Object.assign(state, rest);
            bus.broadcast();
        },
        /** A job as the queue stores it; `row` overwrites columns after the insert. */
        job(fields, row = {}) {
            const j = queue.insert({ scheduledAt: Date.now(), paramValues: {}, prompt: '', ...fields });
            const cols = Object.keys(row);
            if (cols.length) queue.db.prepare(`UPDATE jobs SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map(c => row[c]), j.id);
            queue._emit();
            return j;
        },
        close: () => new Promise(ok => { server.closeAllConnections(); server.close(() => { queue.db.close(); ok(); }); }),
    };
}

async function startBrowser(exe, home) {
    const profile = path.join(home, 'browser');
    const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
    // The browser writes the port it took, and the address of its own socket.
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
    await sleep(100);
    if (!fs.existsSync(portFile)) { child.kill(); throw new Error('The browser did not start.'); }
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').split('\n');
    return {
        base: `http://127.0.0.1:${port}`,
        /** Asked, not killed: a killed browser leaves its helper processes. */
        async close() {
            const gone = new Promise(ok => child.once('exit', ok));
            const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
            await new Promise(ok => { ws.onopen = ok; ws.onerror = ok; });
            ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
            await Promise.race([gone, sleep(5000)]);
        },
    };
}

/** One tab, driven as a person would: real mouse, real keys. */
async function openPage(browser, server, route, { width = 1280, height = 900, name = 'ana', ready = "document.querySelector('nav')" } = {}) {
    const target = await (await fetch(`${browser.base}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    const waiting = new Map(), errors = [], alerts = [];
    let page = null;
    let n = 0;
    const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++n, [ok, no]); ws.send(JSON.stringify({ id: n, method, params })); });
    ws.onmessage = (m) => {
        const d = JSON.parse(m.data);
        if (d.id) { const [ok, no] = waiting.get(d.id); waiting.delete(d.id); if (d.error) no(new Error(d.error.message)); else ok(d.result); }
        else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
        else if (d.method === 'Page.javascriptDialogOpening') { alerts.push(d.params.message); send('Page.handleJavaScriptDialog', { accept: page.accept }).catch(() => {}); }
    };
    for (const domain of ['Page', 'Runtime', 'DOM']) await send(`${domain}.enable`);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.getItem('comfyq_username') || localStorage.setItem('comfyq_username', ${JSON.stringify(name)})` });

    const ev = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
    };
    const until = async (expression, ms = 8000) => {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await ev(`!!(${expression})`).catch(() => false)) return;
        throw new Error(`waited ${ms / 1000} s for: ${expression.slice(0, 120)}`);
    };
    const mouse = (type, x, y, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1, ...more });
    const clickAt = async (x, y, times = 1) => {
        await mouse('mouseMoved', x, y);
        for (let i = 1; i <= times; i++) { await mouse('mousePressed', x, y, { clickCount: i }); await mouse('mouseReleased', x, y, { clickCount: i }); }
        await sleep(150);
    };
    /** The box of the first element that matches and contains `text`, scrolled into view. */
    const rect = (selector, text = '', nth = 0) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => e.textContent.includes(${JSON.stringify(text)}))[${nth}]; if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, left: r.x, top: r.y, w: r.width, h: r.height }; })()`);
    const click = async (selector, text, nth) => { const r = await rect(selector, text, nth); if (!r) throw new Error(`nothing to click: ${selector} "${text || ''}"`); await clickAt(r.x, r.y); };
    const key = async (name, code, text) => {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
        await sleep(60);
    };
    page = {
        accept: false,   // the answer to a question of the browser's own; `alerts` keeps what was asked
        send, ev, until, mouse, clickAt, rect, click, errors, alerts,
        has: (text) => ev(`document.body.innerText.includes(${JSON.stringify(text)})`),
        type: async (text) => { for (const c of text) await key(c, 0, c); },
        tab: () => key('Tab', 9), escape: () => key('Escape', 27), enter: () => key('Enter', 13, '\r'), backspace: () => key('Backspace', 8),
        /** Sets a field the way React hears it. */
        set: (selector, value) => ev(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); const proto = i.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement; Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); })()`),
        files: async (selector, list) => { const { root } = await send('DOM.getDocument', { depth: 0 }); const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector }); if (!nodeId) throw new Error(`no ${selector}`); await send('DOM.setFileInputFiles', { nodeId, files: list }); await sleep(400); },
        /** Drops an invented file on the upload box that holds `selector`: the event rises to it. */
        drop: (selector, file, type, bytes = 1) => ev(`(() => { const box = document.querySelector(${JSON.stringify(selector)}); const data = new DataTransfer(); data.items.add(new File([new ArrayBuffer(${bytes})], ${JSON.stringify(file)}, { type: ${JSON.stringify(type)} })); for (const t of ['dragenter', 'dragover', 'drop']) box.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: data })); })()`),
        shot: async (file) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); },
        close: async () => { await send('Page.close').catch(() => {}); ws.close(); },
    };
    await send('Page.navigate', { url: server.url + route });
    await until(ready, 60e3);
    await sleep(700);
    return page;
}

module.exports = { REPO, need, sleep, findBrowser, buildClient, startServer, startBrowser, openPage, tmpHome: () => fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-ui-')) };
