// ComfyQ – Discovery: the parts of main.js and renderer.js that read what
// OTHER machines send. Neither file can be required outside Electron, so each
// is loaded into a vm with the Electron / DOM pieces stubbed, and the real
// functions are called.
//
// What this pins (review of 2026-11-05):
//   - a beacon field never reaches the card's HTML unescaped (any LAN host can
//     send a beacon, and the page has no CSP);
//   - on a big local network the Search range and the seeded ranges are still
//     scanned (the local subnet used to fill the 4096-address cap first), and
//     a Search range bigger than the cap never pushes out the machine's own /24;
//   - a probe whose reply is cut off after its headers settles, instead of
//     leaving the sweep "searching" until the app restarts;
//   - two cloned machines sharing one identity: when the one holding the plain
//     id goes quiet its card dims, and the other is not listed twice;
//   - a machine serving several models shows each model's own queue on its
//     card (and an older server's machine-wide queue on every card).
//
// And of 2026-12-30:
//   - a card's link goes to the address the machine was heard from, whatever its
//     message says; a message that copies another machine's id gets its own card;
//   - junk inside a message costs at most its own card;
//   - a tab is refused the camera, the microphone and links to other programs, and
//     stays on its machine;
//   - what somebody types (Search range, an added machine) is kept while they type,
//     read as they meant it, or refused with words;
//   - the saved list of machines survives a file that cannot be read.
//
// Run with:  node desktop/discovery.test.js

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');

let fails = 0;
async function test(name, fn) {
    try { await fn(); console.log(`  ok   ${name}`); }
    catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); fails++; }
}

// ---- main.js in a vm ---------------------------------------------------------
// `seen` collects what the app asked of Electron: its message handlers, its event
// listeners, the links it opened, whether it quit.
function loadMain({ ifaces = {}, env = {}, userData = '.', only = true, clipboard = {}, setTimeout: later = () => {} } = {}) {
    const noop = () => {};
    const seen = { ipc: {}, on: {}, opened: [], quit: 0, session: {} };
    const electron = {
        app: {
            whenReady: () => ({ then: noop }), on: (ev, fn) => { seen.on[ev] = fn; }, getPath: () => userData, isPackaged: false,
            getVersion: () => '0.0.0', requestSingleInstanceLock: () => only, quit: () => { seen.quit++; }
        },
        BrowserWindow: function () {}, ipcMain: { handle: (ch, fn) => { seen.ipc[ch] = fn; } },
        shell: { openExternal: (url) => { seen.opened.push(url); } }, clipboard, powerMonitor: { on: noop },
        session: { fromPartition: (name) => ({
            setPermissionRequestHandler: (fn) => { seen.session.request = fn; seen.session.name = name; },
            setPermissionCheckHandler: (fn) => { seen.session.check = fn; }
        }) }
    };
    const fakeOs = { ...os, networkInterfaces: () => ifaces };
    const ctx = vm.createContext({
        require: (m) => (m === 'electron' ? electron : m === 'os' ? fakeOs : require(m)),
        module: { exports: {} }, exports: {},
        __dirname: __dirname, __filename: path.join(__dirname, 'main.js'),
        console, process: { env, platform: process.platform }, URL,
        setInterval: noop, setTimeout: later, clearTimeout: later === setTimeout ? clearTimeout : noop
    });
    ctx.__seen = seen;
    vm.runInContext(fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8'), ctx, { filename: 'main.js' });
    vm.runInContext('globalThis.__now = 0; Date.now = () => globalThis.__now;', ctx);
    return ctx;
}

// ---- renderer.js in a vm (a DOM where every lookup returns a harmless stub) --
function loadRenderer() {
    const stub = new Proxy(function () {}, {
        get: (_t, k) => (typeof k === 'symbol' ? undefined : stub),
        apply: () => stub,
        set: () => true
    });
    const ctx = vm.createContext({ document: stub, window: stub, localStorage: stub, setInterval: () => {}, console });
    vm.runInContext(fs.readFileSync(path.join(__dirname, 'renderer', 'renderer.js'), 'utf8'), ctx, { filename: 'renderer.js' });
    return ctx;
}

// ---- the page itself, on a small DOM: enough for what is typed, pressed and shown
function openPage(answers = {}) {
    const el = () => {
        const classes = new Set(), on = {}, attrs = {};
        return {
            value: '', textContent: '', innerHTML: '', style: {}, disabled: false, checked: false, on, attrs,
            classList: {
                add: (...c) => c.forEach(x => classes.add(x)), remove: (...c) => c.forEach(x => classes.delete(x)),
                contains: (c) => classes.has(c),
                toggle: (c, want) => { const yes = want === undefined ? !classes.has(c) : want; if (yes) classes.add(c); else classes.delete(c); return yes; }
            },
            addEventListener: (ev, fn) => { on[ev] = fn; },
            setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => (k in attrs ? attrs[k] : null),
            querySelectorAll: () => [], querySelector: () => null, appendChild: () => {}, remove: () => {}
        };
    };
    const els = {}, made = [], win = {}, bridge = {}, asked = {};
    const fleet = new Proxy({}, { get: (_t, k) => (k === 'onPeers' || k === 'onUpdateStatus'
        ? (fn) => { bridge[k] = fn; }
        : (...a) => { (asked[k] = asked[k] || []).push(a); return Promise.resolve(answers[k]); }) });
    const window = { fleet, addEventListener: (ev, fn) => { win[ev] = fn; } };
    const document = {
        documentElement: el(), activeElement: null,
        getElementById: (id) => (els[id] = els[id] || el()),
        createElement: () => { const e = el(); e.loaded = []; e.loadURL = (u) => { e.loaded.push(u); return Promise.resolve(); }; made.push(e); return e; }
    };
    const ctx = vm.createContext({ document, window, localStorage: { getItem: () => 'dark', setItem: () => {} }, setInterval: () => {}, setTimeout, clearTimeout, console: { ...console, warn: () => {} } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, 'renderer', 'renderer.js'), 'utf8'), ctx, { filename: 'renderer.js' });
    els.controls.classList.add('hidden');
    return { ctx, els, made, win, asked, push: (d) => bridge.onPeers(d), update: (d) => bridge.onUpdateStatus(d) };
}
const soon = (ms = 20) => new Promise(ok => setTimeout(ok, ms));

(async () => {
    // ------------------------------------------------------------------ renderer
    const r = loadRenderer();
    const serving = (over) => ({
        v: 1, id: 'm1', name: 'Rig', ips: ['10.10.17.9'], gpu: 'RTX 5090', vramGb: 32, ramGb: 64,
        mode: 'student', comfy: { running: true }, usage: { usersConnected: 3, idleSec: 5 },
        servedWorkflows: [{ id: 'wf', name: 'WF' }],
        jobs: { running: { id: 'j1', user: 'ana', prompt: 'p', startedAt: 1_700_000_000_000 }, scheduled: [] },
        _key: 'm1', _lastSeen: 0, _ageMs: 0, ...over
    });

    await test('renderer: a hostile beacon cannot put markup into a card', () => {
        const evil = '"><img src=x onerror=alert(1)>';
        const p = serving({
            vramGb: evil, usage: { usersConnected: evil, idleSec: evil },
            jobs: { running: { id: 'j', user: evil, prompt: evil, startedAt: evil }, scheduled: [{ id: 's', user: evil, prompt: evil, scheduledAt: evil }] }
        });
        const html = r.cardHtml(p, [], p.servedWorkflows[0]);
        assert.ok(!/<img/i.test(html), `raw markup in the card: ${html.match(/.{0,40}<img.{0,40}/i)}`);
        assert.ok(!/data-start=/.test(html), 'a non-numeric start time still got a live timer');
    });

    await test('renderer: normal values still render (GPU memory, users, running timer)', () => {
        const p = serving({});
        const html = r.cardHtml(p, [], p.servedWorkflows[0]);
        assert.ok(html.includes('RTX 5090 · 32 GB'), 'GPU memory missing');
        assert.ok(html.includes('<b>3</b> connected'), 'connected count missing');
        assert.ok(html.includes('data-start="1700000000000"'), 'running timer missing');
    });

    await test('renderer: an id clash points at the fix that changes the id, not at renaming', () => {
        const p = serving({ _idClash: true });
        const html = r.cardHtml(p, [], p.servedWorkflows[0]);
        const title = (html.match(/class="id-clash" title="([^"]*)"/) || [])[1] || '';
        assert.ok(title.includes('delete instance.id from ComfyQ\\config.json'), `tooltip lacks the config fix: ${title}`);
        assert.ok(title.includes('Renaming under Network presence does not change the id'), 'tooltip still implies renaming fixes it');
    });

    // ------------------------------------------------------ one queue per model
    const twoLanes = (jobs) => serving({
        servedWorkflows: [{ id: 'flux', name: 'Flux' }, { id: 'sam', name: 'SAM' }],
        jobs
    });
    const job = (id, user, workflowId, over = {}) => ({ id, user, prompt: `prompt ${id}`, workflowId, scheduledAt: 1_700_000_100_000, ...over });

    await test('renderer: with two models served, each card lists only its own model\'s jobs', () => {
        const p = twoLanes({
            running: job('r1', 'ana', 'flux', { startedAt: 1_700_000_000_000 }),
            runningAll: [job('r1', 'ana', 'flux', { startedAt: 1_700_000_000_000 }), job('r2', 'bob', 'sam', { startedAt: 1_700_000_050_000 })],
            scheduled: [job('s1', 'cleo', 'flux'), job('s2', 'dan', 'sam'), job('s3', 'eve', 'sam')]
        });
        const flux = r.cardHtml(p, [], p.servedWorkflows[0]);
        const sam = r.cardHtml(p, [], p.servedWorkflows[1]);
        assert.ok(flux.includes('ana') && flux.includes('cleo'), 'the Flux card lost its own jobs');
        assert.ok(!flux.includes('bob') && !flux.includes('dan') && !flux.includes('eve'), 'the Flux card shows the SAM queue');
        assert.ok(flux.includes('Queue · 1 waiting'), 'the Flux card counts the other model\'s jobs');
        assert.ok(sam.includes('bob') && sam.includes('dan') && sam.includes('eve'), 'the SAM card lost its own jobs');
        assert.ok(!sam.includes('ana') && !sam.includes('cleo'), 'the SAM card shows the Flux queue');
        assert.ok(sam.includes('data-start="1700000050000"'), 'the SAM card does not show its own running job');
        assert.ok(sam.includes('Queue · 2 waiting'));
    });

    await test('renderer: an older server (no runningAll, no workflowId) keeps the machine-wide queue on every card', () => {
        const p = twoLanes({
            running: { id: 'r1', user: 'ana', prompt: 'p', startedAt: 1_700_000_000_000 },
            scheduled: [{ id: 's1', user: 'cleo', prompt: 'q', scheduledAt: 1_700_000_100_000 }]
        });
        for (const wf of p.servedWorkflows) {
            const html = r.cardHtml(p, [], wf);
            assert.ok(html.includes('ana') && html.includes('cleo') && html.includes('Queue · 1 waiting'), `card ${wf.id} lost the queue`);
        }
    });

    await test('renderer: each card copies the student link of its own lane, never the admin panel', () => {
        const p = serving({
            servedWorkflows: [{ id: 'flux', name: 'FLUX.3', title: 'Make a picture' }, { id: 'sam', name: 'SAM 3', title: 'Cut out an object' }],
            jobs: { scheduled: [] }
        });
        const copied = (html) => (html.match(/class="copy-btn" data-copy="([^"]*)"/) || [])[1];
        const flux = r.cardHtml(p, [], p.servedWorkflows[0]);
        const sam = r.cardHtml(p, [], p.servedWorkflows[1]);
        assert.strictEqual(copied(flux), 'http://10.10.17.9:5173/user?workflow=flux');
        assert.strictEqual(copied(sam), 'http://10.10.17.9:5173/user?workflow=sam');
        for (const html of [flux, sam]) {
            assert.ok(!/\/admin/.test(html), 'a card still links to the admin panel');
            // The link copied and the tab a click opens are the same lane.
            assert.strictEqual(copied(html), (html.match(/data-url="([^"]*)"/) || [])[1]);
        }
        assert.ok(flux.includes('title="Copy the student link for Make a picture · FLUX.3"'), 'the button does not name the card and its model');
        assert.ok(sam.includes('data-label="Cut out an object · SAM 3"'));
        const idle = serving({ mode: 'admin', servedWorkflows: [] });
        assert.strictEqual(copied(r.cardHtml(idle, [], {})), undefined, 'a machine serving nothing still offers a link');
    });

    await test('renderer: a job starting on one model rebuilds the cards (signature changes)', () => {
        const before = twoLanes({ running: null, runningAll: [], scheduled: [job('s2', 'dan', 'sam')] });
        const after = twoLanes({ running: job('s2', 'dan', 'sam', { startedAt: 1 }), runningAll: [job('s2', 'dan', 'sam', { startedAt: 1 })], scheduled: [] });
        assert.notStrictEqual(r.cardsSignature([before], []), r.cardsSignature([after], []));
        const moved = twoLanes({ running: null, runningAll: [], scheduled: [job('s2', 'dan', 'flux')] });
        assert.notStrictEqual(r.cardsSignature([before], []), r.cardsSignature([moved], []), 'a job moving to the other model does not rebuild');
    });

    // --------------------------------------------------- what somebody does in it
    const scan = (over) => ({ enabled: true, scanning: false, candidateCount: 5, discoveredCount: 0, range: { base: '10.10', third: [16, 17], fourth: [1, 254] }, ...over });

    await test('page: a Search range being typed is not put back by the next update', async () => {
        const g = openPage({ setScanRange: { ok: true } });
        g.push({ peers: [], scan: scan() });
        assert.strictEqual(g.els.rangeT0.value, 16);
        g.els.rangeT0.value = '20';
        if (g.els.rangeT0.on.input) g.els.rangeT0.on.input();
        g.push({ peers: [], scan: scan() });                 // the field has lost the focus by now
        assert.strictEqual(g.els.rangeT0.value, '20', 'the old number is back');
        g.els.rangeApply.on.click();
        await soon();
        assert.deepStrictEqual([...g.asked.setScanRange[0][0].third], [20, 17]);
        g.push({ peers: [], scan: scan({ range: { base: '10.10', third: [20, 21], fourth: [1, 254] } }) });
        assert.strictEqual(g.els.rangeT1.value, 21, 'after Apply the fields no longer follow the app');
    });

    await test('page: what the app refuses is said, and the text stays to be corrected', async () => {
        const g = openPage({ addStaticPeer: { ok: false, error: 'not an address' }, setScanRange: { ok: false, error: 'not a range' } });
        g.els.peerInput.value = '10.10.16';
        g.els.addPeerForm.on.submit({ preventDefault() {} });
        await soon();
        assert.strictEqual(g.els.toast.textContent, 'not an address');
        assert.strictEqual(g.els.peerInput.value, '10.10.16');
        g.els.rangeApply.on.click();
        await soon();
        assert.strictEqual(g.els.toast.textContent, 'not a range');
    });

    await test('page: the cards are not rebuilt between press and release', async () => {
        const g = openPage();
        g.push({ peers: [serving({ name: 'Before' })] });
        assert.ok(g.els.app.innerHTML.includes('Before'));
        if (g.els.app.on.pointerdown) g.els.app.on.pointerdown();
        if (g.win.blur) g.win.blur();                        // another window takes the focus meanwhile
        await soon();
        g.push({ peers: [serving({ name: 'After' })] });
        assert.ok(g.els.app.innerHTML.includes('Before'), 'the card under the pointer was replaced: the click is lost');
        g.win.pointerup();
        await soon();
        assert.ok(g.els.app.innerHTML.includes('After'), 'the update never came');
    });

    await test('page: a machine heard two ways does not rebuild the cards each time', () => {
        assert.strictEqual(r.cardsSignature([serving({ _source: 'beacon' })], []), r.cardsSignature([serving({ _source: 'scan' })], []));
    });

    await test('page: a card that cannot be drawn does not take the others with it', () => {
        const g = openPage();
        const bad = serving({ _key: 'bad', name: 'Bad', servedWorkflows: [{ id: '\ud800', name: 'x' }] });   // no URL can hold it
        g.push({ peers: [bad, serving({ name: 'Good' })] });
        assert.ok(g.els.app.innerHTML.includes('Good'));
    });

    await test('page: every machine busy with a batch is not "none found"', () => {
        const g = openPage();
        g.push({ peers: [serving({ batchRunning: true })] });
        assert.strictEqual(g.els.empty.style.display, 'none', 'it says no machine was found');
        assert.strictEqual(g.els.emptyBatch.style.display, 'block');
        g.push({ peers: [] });
        assert.deepStrictEqual([g.els.empty.style.display, g.els.emptyBatch.style.display], ['block', 'none']);
    });

    await test('page: a silent machine is not called ready', () => {
        const html = r.cardHtml(serving({ _stale: true }), [], { id: 'wf', name: 'WF' });
        assert.ok(html.includes('Not responding') && !/Ready/.test(html), 'a silent machine still says it is ready');
    });

    await test('page: the padlock has a size wherever it is drawn', () => {
        const css = fs.readFileSync(path.join(__dirname, 'renderer', 'styles.css'), 'utf8');
        assert.ok(/^\.lock-ico\s*\{[^}]*width/m.test(css), 'an <svg> without a size fills the card');
        assert.strictEqual((r.cardHtml(serving({ accessLocked: true }), [], { id: 'wf', name: 'WF' }).match(/class="lock-ico"/g) || []).length, 2);
    });

    await test('page: a tab whose page never came is loaded again by the next click on its card', () => {
        const g = openPage();
        g.ctx.openMachineTab('k', 'WF', 'http://10.10.17.9:5173/user', 'Rig');
        const wv = g.made[0];
        g.ctx.openMachineTab('k', 'WF', 'http://10.10.17.9:5173/user', 'Rig');
        assert.strictEqual(wv.loaded.length, 0, 'a page that is there was loaded again: what was typed in it is lost');
        wv.on['did-fail-load']({ errorCode: -102, isMainFrame: false });
        g.ctx.openMachineTab('k', 'WF', 'http://10.10.17.9:5173/user', 'Rig');
        assert.strictEqual(wv.loaded.length, 0, 'a picture that did not load reloads the whole page');
        wv.on['did-fail-load']({ errorCode: -102, isMainFrame: true });
        g.ctx.openMachineTab('k', 'WF', 'http://10.10.17.9:5173/user', 'Rig');
        g.ctx.openMachineTab('k', 'WF', 'http://10.10.17.88:5173/user', 'Rig');       // it changed address
        assert.deepStrictEqual(wv.loaded, ['http://10.10.17.9:5173/user', 'http://10.10.17.88:5173/user']);
    });

    await test('page: an update that is ready, or that could not be downloaded, shows at the top', () => {
        const g = openPage();
        g.els.updateBtn.classList.add('hidden');
        g.update({ status: 'error', version: '9.9.9', message: 'x' });
        assert.ok(!g.els.updateBtn.classList.contains('hidden'));
        assert.strictEqual(g.els.updateBtn.textContent, 'Download v9.9.9');
        assert.ok(/could not be downloaded/.test(g.els.toast.textContent));
        g.els.updateBtn.on.click();
        assert.strictEqual(g.asked.openReleases.length, 1);
        g.update({ status: 'downloaded', version: '9.9.9' });
        assert.strictEqual(g.els.updateBtn.textContent, 'Restart to update');
        g.els.updateBtn.on.click();
        assert.strictEqual(g.asked.quitAndInstall.length, 1);
    });

    // ------------------------------------------------------------- scan ranges
    await test('scan: on a /16 local network the Search range and seeded ranges are still probed', () => {
        const m = loadMain({
            ifaces: { 'Wi-Fi': [{ family: 'IPv4', internal: false, address: '172.20.5.9', netmask: '255.255.0.0' }] },
            env: { COMFYQ_FED_SCAN: '192.168.50.0/24' }
        });
        vm.runInContext("scanRange = { base: '10.10', third: [16, 17], fourth: [1, 254] }", m);
        const ips = m.scanCandidates();
        assert.strictEqual(ips.length, 4096, 'the cap no longer applies');
        for (const ip of ['10.10.16.5', '10.10.17.50', '10.10.14.1', '10.10.18.254', '192.168.50.20']) {
            assert.ok(ips.includes(ip), `${ip} was dropped`);
        }
        assert.ok(ips.includes('172.20.0.1'), 'the local subnet is no longer scanned at all');
        assert.ok(ips.includes('172.20.5.1') && ips.includes('172.20.5.254'), "the machine's own /24 was cut");
        assert.ok(!ips.includes('172.20.5.9'), 'this machine probes itself');
    });

    await test("scan: a Search range bigger than the cap does not push out the machine's own /24", () => {
        const m = loadMain({
            ifaces: { 'Ethernet': [{ family: 'IPv4', internal: false, address: '192.168.50.20', netmask: '255.255.255.0' }] }
        });
        vm.runInContext("scanRange = { base: '10.10', third: [0, 255], fourth: [1, 254] }", m);
        const ips = m.scanCandidates();
        assert.strictEqual(ips.length, 4096, 'the cap no longer applies');
        for (const ip of ['192.168.50.1', '192.168.50.19', '192.168.50.21', '192.168.50.254']) {
            assert.ok(ips.includes(ip), `${ip} (own /24) was dropped`);
        }
        assert.ok(!ips.includes('192.168.50.20'), 'this machine probes itself');
        assert.ok(ips.includes('10.10.0.1'), 'the Search range is no longer scanned');
    });

    await test('scan: a subnet smaller than a /24 is not widened to the whole /24', () => {
        const m = loadMain({
            ifaces: { 'Ethernet': [{ family: 'IPv4', internal: false, address: '192.168.1.130', netmask: '255.255.255.128' }] }
        });
        const ips = m.scanCandidates();
        assert.ok(ips.includes('192.168.1.200'), 'own subnet missing');
        assert.ok(!ips.includes('192.168.1.5'), 'probes outside its own /25');
    });

    // ---------------------------------------------------------------- fetchSelf
    const server = http.createServer((req, res) => {
        const mode = server.mode;
        if (mode === 'ok') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ v: 1, id: 'x' })); }
        else if (mode === 'notfound') { res.writeHead(404); res.end('no'); }
        else if (mode === 'cut') { res.writeHead(200); res.write('{"v":1,'); setTimeout(() => req.socket.destroy(), 50); }
        else if (mode === 'stall') { res.writeHead(200); res.write('{"v":'); /* then nothing */ }
        else if (mode === 'drip') { res.writeHead(200); const t = setInterval(() => res.write(' '), 40); res.on('close', () => clearInterval(t)); }
        else if (mode === 'accent') { const b = Buffer.from(JSON.stringify({ v: 1, name: 'Écran' })); const at = b.indexOf(0xc3) + 1; res.writeHead(200); res.write(b.subarray(0, at)); setTimeout(() => res.end(b.subarray(at)), 60); }
        else if (mode === 'huge') { res.writeHead(200); const chunk = 'x'.repeat(64 * 1024); for (let i = 0; i < 20; i++) res.write(chunk); }
    });
    await new Promise(ok => server.listen(0, '127.0.0.1', ok));
    const port = server.address().port;
    // Its long deadline is shortened, so that the test does not wait for it.
    const m = loadMain({ setTimeout });
    m.setTimeout = (fn, ms) => setTimeout(fn, ms >= 5000 ? 600 : ms);
    const probe = (mode, timeoutMs = 300) => {
        server.mode = mode;
        return Promise.race([
            m.fetchSelf('127.0.0.1', port, timeoutMs),
            new Promise(ok => setTimeout(() => ok('NEVER SETTLED'), 3000))
        ]);
    };

    await test('fetchSelf: a normal reply is parsed (twice, so a kept-alive socket is reused)', async () => {
        assert.strictEqual((await probe('ok')).id, 'x');
        assert.strictEqual((await probe('ok')).id, 'x');
    });
    await test('fetchSelf: a non-200 reply gives null', async () => {
        assert.strictEqual(await probe('notfound'), null);
    });
    await test('fetchSelf: a reply cut off after its headers settles to null', async () => {
        assert.strictEqual(await probe('cut'), null);
    });
    await test('fetchSelf: a reply that stalls after its headers settles to null', async () => {
        assert.strictEqual(await probe('stall'), null);
    });
    await test('fetchSelf: a reply over 1 MB settles to null', async () => {
        assert.strictEqual(await probe('huge'), null);
    });
    await test('fetchSelf: an answer that never ends, one letter at a time, settles to null', async () => {
        assert.strictEqual(await probe('drip'), null);
    });
    await test('fetchSelf: an accent cut between two packets stays whole', async () => {
        assert.strictEqual((await probe('accent')).name, 'Écran');
    });
    server.closeAllConnections();
    server.close();

    // ------------------------------------------------------- cloned identities
    const k = loadMain();
    const peers = vm.runInContext('peers', k);
    const at = (ms) => vm.runInContext(`globalThis.__now = ${ms}`, k);
    const beacon = (id, ip) => k.mergeSnap({ v: 1, id, ips: [ip] }, ip, 'beacon');

    await test('clones: when the holder of the plain id goes quiet, its card dims and the other is listed once', () => {
        at(0); beacon('X', '10.10.17.1');                    // clone A
        at(1000); beacon('X', '10.10.17.2');                 // clone B → its own card
        for (let t = 6000; t <= 46000; t += 5000) { at(t); beacon('X', '10.10.17.2'); }   // A silent 46 s
        assert.deepStrictEqual([...peers.keys()].sort(), ['X', 'X#10.10.17.2']);
        assert.deepStrictEqual([...peers.get('X').snap.ips], ['10.10.17.1'], "A's card was overwritten by B");
        assert.strictEqual(peers.get('X').lastSeen, 0, "A's card does not show it went quiet");
        assert.strictEqual(peers.get('X#10.10.17.2').lastSeen, 46000);
    });
    await test('clones: once the quiet card is dropped, the other keeps its own card (no duplicate)', () => {
        peers.delete('X');                                   // A expired (DROP_MS)
        at(50000); beacon('X', '10.10.17.2');
        assert.deepStrictEqual([...peers.keys()], ['X#10.10.17.2']);
    });
    await test('identity: a machine that changed address after going quiet takes its slot back', () => {
        peers.clear();
        at(0); beacon('Y', '10.0.0.1');
        at(40000); beacon('Y', '10.0.0.5');                  // > STALE_MS later, new DHCP address
        assert.deepStrictEqual([...peers.keys()], ['Y']);
        assert.deepStrictEqual([...peers.get('Y').snap.ips], ['10.0.0.5']);
    });
    await test('identity: a machine with no id is keyed by its address', () => {
        peers.clear();
        k.mergeSnap({ v: 1, ips: ['10.0.0.7'] }, '10.0.0.7', 'scan');
        assert.deepStrictEqual([...peers.keys()], ['ip:10.0.0.7']);
    });

    // ------------------------------------------------- what other devices may do
    // The page's own copy of the list, as the app sends it.
    const listOf = (k2) => {
        vm.runInContext('win = { isDestroyed: () => false, webContents: { send: (_c, d) => { globalThis.__sent = d; } } }', k2);
        k2.pushToRenderer();
        return k2.__sent.peers;
    };
    const linkOf = (p) => (r.cardHtml(p, [], p.servedWorkflows[0]).match(/data-url="([^"]*)"/) || [])[1];
    const status = (over) => ({ v: 1, id: 'real', name: 'Rig', ips: ['10.10.17.9'], uiPort: 5173, mode: 'student', comfy: { running: true }, servedWorkflows: [{ id: 'wf', name: 'WF' }], jobs: { scheduled: [] }, ...over });

    await test('beacon: the link goes to the address it came from, whatever the message says', () => {
        const m2 = loadMain();
        m2.mergeSnap(status({ uiPort: '5173@evil.example', ips: ['198.51.100.7', 'evil.example/'] }), '10.10.17.66', 'beacon');
        assert.strictEqual(linkOf(listOf(m2)[0]), 'http://10.10.17.66:5173/user?workflow=wf');
        const m3 = loadMain();
        m3.mergeSnap(status({ uiPort: 8080 }), '10.10.17.9', 'beacon');
        assert.strictEqual(linkOf(listOf(m3)[0]), 'http://10.10.17.9:8080/user?workflow=wf', 'a machine on another port lost it');
    });

    await test("beacon: a message with another machine's id and address does not take its card over", () => {
        const m2 = loadMain();
        m2.mergeSnap(status(), '10.10.17.9', 'beacon');
        m2.mergeSnap(status({ name: 'Forged' }), '10.10.17.66', 'beacon');
        const list = listOf(m2);
        const real = list.find(p => p._key === 'real');
        assert.deepStrictEqual([real.name, linkOf(real)], ['Rig', 'http://10.10.17.9:5173/user?workflow=wf']);
        assert.strictEqual(list.length, 2);
        assert.ok(list.every(p => p._idClash), 'the two are not marked');
    });

    await test('beacon: a machine with two network cards is one card, and its link does not jump', () => {
        const m2 = loadMain();
        const both = status({ ips: ['10.10.17.9', '10.10.16.9'] });
        m2.mergeSnap(both, '10.10.17.9', 'beacon');
        m2.mergeSnap(both, '10.10.16.9', 'beacon');
        const list = listOf(m2);
        assert.strictEqual(list.length, 1);
        assert.strictEqual(linkOf(list[0]), 'http://10.10.17.9:5173/user?workflow=wf');
        vm.runInContext('globalThis.__now = 60000', m2);      // silent there for a minute: the other one serves
        m2.mergeSnap(both, '10.10.16.9', 'beacon');
        assert.strictEqual(linkOf(listOf(m2)[0]), 'http://10.10.16.9:5173/user?workflow=wf');
    });

    await test('beacon: two cloned machines that share a virtual address stay two cards', () => {
        const m2 = loadMain();
        m2.mergeSnap(status({ ips: ['10.10.17.1', '172.17.0.1'] }), '10.10.17.1', 'beacon');
        m2.mergeSnap(status({ ips: ['10.10.17.2', '172.17.0.1'] }), '10.10.17.2', 'beacon');
        assert.strictEqual(listOf(m2).length, 2);
    });

    await test('beacon: junk in a message leaves a card that can be drawn, or nothing', () => {
        const m2 = loadMain();
        m2.mergeSnap(status({ servedWorkflows: [null, 7, { id: 'wf', name: 'WF' }], jobs: { scheduled: [null, 'x'], runningAll: [null], running: 3 }, usage: 'x', name: { a: 1 }, ips: 'x' }), '10.10.17.9', 'beacon');
        for (const junk of [null, 5, 'x', [], {}, { v: null }]) m2.mergeSnap(junk, '10.10.17.70', 'beacon');
        const list = listOf(m2);
        assert.strictEqual(list.length, 1);
        assert.ok(linkOf(list[0]).startsWith('http://10.10.17.9:5173/'));
        r.cardsSignature(list, []);
    });

    await test('beacon: a flood of made-up machines stops at 256 cards', () => {
        const m2 = loadMain();
        for (let i = 0; i < 1000; i++) m2.mergeSnap(status({ id: `m${i}`, ips: [] }), '10.10.17.66', 'beacon');
        assert.strictEqual(listOf(m2).length, 256);
    });

    await test('beacon: a machine that has just changed address is not marked as two', () => {
        const m2 = loadMain();
        m2.mergeSnap(status(), '10.10.17.9', 'beacon');
        vm.runInContext('globalThis.__now = 20000', m2);
        m2.mergeSnap(status({ ips: ['10.10.17.10'] }), '10.10.17.10', 'beacon');
        vm.runInContext('globalThis.__now = 40000', m2);      // the first is silent, the second is not
        m2.mergeSnap(status({ ips: ['10.10.17.10'] }), '10.10.17.10', 'beacon');
        const list = listOf(m2);
        assert.strictEqual(list.filter(p => p._idClash).length, 0, list.map(p => `${p._key} stale=${p._stale}`).join());
    });

    // Since Electron 44 writeText answers later, and can fail then.
    await test('copy: "copied" is said once the link is on the clipboard, and a failure is not hidden', async () => {
        let done; const written = [];
        const copy = loadMain({ clipboard: { writeText: (t) => { written.push(t); return new Promise((ok) => { done = ok; }); } } }).__seen.ipc['copy-text'];
        let said = 'nothing yet';
        const answer = Promise.resolve(copy(null, 'http://10.10.17.9:5173/user')).then((v) => { said = v; });
        await new Promise(setImmediate);
        assert.deepStrictEqual([written.length, said], [1, 'nothing yet']);
        done(); await answer;
        assert.strictEqual(said, true);
        const failing = loadMain({ clipboard: { writeText: () => Promise.reject(new Error('locked')) } }).__seen.ipc['copy-text'];
        await assert.rejects(async () => failing(null, 'x'), /locked/);
        assert.strictEqual(await failing(null, 42), false);
    });

    await test('tab: camera, microphone, place and links to other programs are refused', () => {
        const m2 = loadMain();
        assert.strictEqual(typeof m2.limitTabs, 'function', 'nothing answers what a page asks for: Electron grants it');
        m2.limitTabs();
        const { request, check, name } = m2.__seen.session;
        assert.strictEqual(name, 'persist:comfyq');
        const asks = (p) => { let a; request(null, p, (x) => { a = x; }); return a; };
        for (const p of ['media', 'geolocation', 'openExternal', 'notifications', 'display-capture']) assert.deepStrictEqual([p, asks(p), check(null, p)], [p, false, false]);
        for (const p of ['fullscreen', 'clipboard-sanitized-write']) assert.deepStrictEqual([p, asks(p), check(null, p)], [p, true, true]);
    });

    await test('tab: stays on its machine; another site opens in the browser, another program not at all', () => {
        const m2 = loadMain();
        const on = {};
        m2.__seen.on['web-contents-created'](null, { getType: () => 'webview', getURL: () => 'http://10.10.17.9:5173/user', setWindowOpenHandler: () => {}, on: (ev, fn) => { on[ev] = fn; } });
        const go = (url) => { let stopped = false; if (on['will-navigate']) on['will-navigate']({ preventDefault: () => { stopped = true; } }, url); return stopped; };
        assert.strictEqual(go('https://example.org/x'), true, 'the tab followed a link to another site');
        assert.strictEqual(go('http://10.10.17.9:3000/images/a.png?download=1'), false, "a download from the machine's own API was stopped");
        assert.strictEqual(go('ms-settings:privacy'), true);
        assert.deepStrictEqual(m2.__seen.opened, ['https://example.org/x']);
    });

    // ------------------------------------------------- what the operator types
    await test('add a machine: a pasted page address is understood, what is no address is refused', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-disco-'));
        const m2 = loadMain({ userData: dir });
        m2.fetchSelf = async () => null;                      // nothing is asked on the network
        m2.loadConfig();
        const add = (t) => m2.__seen.ipc['add-static-peer'](null, t);
        for (const t of ['http://10.10.16.174:5173/user?workflow=x', ' 10.10.16.174 ', '10.10.16.174:3000']) await add(t);
        await add('10.10.16.175:3100'); await add('RIG-07');
        assert.deepStrictEqual([...m2.__seen.ipc['get-static-peers']()], ['10.10.16.174', '10.10.16.175:3100', 'RIG-07']);
        for (const t of ['10.10.16', '10.10.16.900', 'two words', 'http://', '10.10.16.1:99999']) {
            const got = await add(t);
            assert.ok(got && got.ok === false && got.error, `${t} was accepted`);
        }
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'fleet-config.json'), 'utf8')).staticPeers, ['10.10.16.174', '10.10.16.175:3100', 'RIG-07']);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('remove a machine: its card goes with it', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-disco-'));
        const m2 = loadMain({ userData: dir });
        m2.loadConfig();
        m2.fetchSelf = async (host) => ({ ...status({ id: `at-${host}`, ips: ['192.168.9.9'] }) });
        await m2.__seen.ipc['add-static-peer'](null, '192.168.9.9');
        await soon();
        assert.strictEqual(listOf(m2).length, 1);
        assert.deepStrictEqual([...(m2.__sent.staticLive || [])], ['192.168.9.9'], 'an added machine that answered is not said to');
        m2.__seen.ipc['remove-static-peer'](null, '192.168.9.9');
        assert.strictEqual(listOf(m2).length, 0, 'the card stays for ten minutes');
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('search range: a wrong one is refused, the default one can be searched', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-disco-'));
        const m2 = loadMain({ userData: dir });
        assert.deepStrictEqual(JSON.parse(JSON.stringify(m2.defaultRange())), { base: '192.168', third: [1, 1], fourth: [1, 254] }, 'without a network the default makes addresses of five numbers');
        m2.loadConfig();
        const set = (range) => m2.__seen.ipc['set-scan-range'](null, range);
        for (const bad of [{ base: '10.10.16', third: [1, 1], fourth: [1, 9] }, { base: '10', third: [1, 1], fourth: [1, 9] }, { base: '10.10', third: [1, 999], fourth: [1, 9] }, { base: '10.10', third: [1, 1] }, null]) {
            assert.strictEqual((set(bad) || {}).ok, false, JSON.stringify(bad));
        }
        assert.strictEqual(set({ base: ' 10.20. ', third: [1, 2], fourth: [1, 9] }).ok, true);
        assert.ok(m2.scanCandidates().includes('10.20.2.9'));
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('search range: applied during a search, the search starts over with it', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-disco-'));
        const m2 = loadMain({ userData: dir });
        m2.loadConfig();
        const asked = [];
        m2.fetchSelf = async (host) => { asked.push(host); await soon(2); return null; };
        const sweep = m2.scanRange_sweep();
        m2.__seen.ipc['set-scan-range'](null, { base: '10.77', third: [1, 1], fourth: [1, 5] });
        await sweep;
        assert.ok(asked.includes('10.77.1.3'), 'the new range waits for the next search, a minute later');
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('saved list: read with the mark Notepad adds, and kept when it cannot be read', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-disco-'));
        const file = path.join(dir, 'fleet-config.json');
        const got = () => { const m2 = loadMain({ userData: dir }); const warn = console.warn; console.warn = () => {}; try { m2.loadConfig(); } finally { console.warn = warn; } return m2; };
        fs.writeFileSync(file, '\ufeff' + JSON.stringify({ staticPeers: ['10.10.16.174'] }));
        assert.deepStrictEqual([...got().__seen.ipc['get-static-peers']()], ['10.10.16.174'], 'the whole file was thrown away for one invisible mark');
        fs.writeFileSync(file, JSON.stringify({ staticPeers: ['10.10.16.174'], scanRange: { base: '10.10' } }));
        const half = got();
        half.scanCandidates();                                // a range with a part missing threw here, at every update
        fs.writeFileSync(file, '{ "staticPeers": ["10.10.16.174", ');
        got();
        assert.ok(fs.existsSync(`${file}.bak`) && fs.readFileSync(`${file}.bak`, 'utf8').includes('10.10.16.174'), 'the unreadable file was not kept');
        fs.rmSync(dir, { recursive: true, force: true });
    });

    await test('app: a second copy closes', () => {
        assert.strictEqual(loadMain({ only: false }).__seen.quit, 1);
        assert.strictEqual(loadMain().__seen.quit, 0);
    });

    await test('announcements: joined on a network that came after the start', () => {
        const ifaces = { 'Wi-Fi': [{ family: 'IPv4', internal: false, address: '10.10.17.50', netmask: '255.255.255.0' }] };
        const m2 = loadMain({ ifaces });
        vm.runInContext('globalThis.__joined = []; socket = { addMembership: (_g, a) => { __joined.push(a); } }', m2);
        m2.joinGroup(); m2.joinGroup();
        ifaces['Wi-Fi'][0].address = '192.168.1.20';
        m2.joinGroup();
        assert.deepStrictEqual([...m2.__joined], ['10.10.17.50', '192.168.1.20']);
    });

    console.log(fails ? `\n${fails} failed` : '\nall passed');
    process.exit(fails ? 1 : 0);
})();
