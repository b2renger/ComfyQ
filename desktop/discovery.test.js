// ComfyQ – Discovery: the parts of main.js and renderer.js that read what
// OTHER machines send. Neither file can be required outside Electron, so each
// is loaded into a vm with the Electron / DOM pieces stubbed, and the real
// functions are called.
//
// What this pins (review of 2026-11-05):
//   - a beacon field never reaches the card's HTML unescaped (any LAN host can
//     send a beacon);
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
// And of 2026-12-31 (pictures on the cards, "More information", the Gallery):
//   - the window loads files of the machines in its list and nothing else, and asks for
//     no data itself; what a machine answers is cut to a fixed shape in main.js, a file
//     is a checked name and never an address, and an uploaded file is never passed on;
//   - the cards are asked for once, and again when the machine serves another one;
//   - the newest results are read although /jobs gives its oldest first;
//   - an opened "Machine and queue", the button under the finger and a film are the same
//     elements after an update, and only the card itself opens the machine;
//   - the Gallery's filters combine, and a result that comes in does not push the page.
//
// And of 2027-01-01 (the filters of the cards, the pictures of older machines):
//   - a card of an older server has its pictures from that machine's own examples, and a
//     card without one shows the same card's example of another machine: never anything of
//     a person's job, also when the machine answers with everybody's;
//   - the filters of the cards combine (what one gives, "and nothing else", what one gets,
//     the machine), and a card filtered out comes back as it was left;
//   - every speciality can be chosen in the Gallery, also one without an example yet.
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
// `net`: it may really ask. Without it every question gets no answer, and is written in
// `__asked`: the addresses in these tests are somebody's.
function loadMain({ ifaces = {}, env = {}, userData = '.', only = true, clipboard = {}, net = false, setTimeout: later = () => {} } = {}) {
    const noop = () => {};
    const seen = { ipc: {}, on: {}, opened: [], quit: 0, session: {} };
    const electron = {
        app: {
            whenReady: () => ({ then: noop }), on: (ev, fn) => { seen.on[ev] = fn; }, getPath: () => userData, isPackaged: false,
            getVersion: () => '0.0.0', requestSingleInstanceLock: () => only, quit: () => { seen.quit++; }
        },
        BrowserWindow: function () {}, ipcMain: { handle: (ch, fn) => { seen.ipc[ch] = fn; } },
        shell: { openExternal: (url) => { seen.opened.push(url); } }, clipboard, powerMonitor: { on: noop },
        session: {
            fromPartition: (name) => ({
                setPermissionRequestHandler: (fn) => { seen.session.request = fn; seen.session.name = name; },
                setPermissionCheckHandler: (fn) => { seen.session.check = fn; }
            }),
            defaultSession: { webRequest: { onBeforeRequest: (fn) => { seen.session.before = fn; } }, setUserAgent: (a) => { seen.session.agent = a; }, on: (ev, fn) => { seen.session[ev] = fn; } }
        }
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
    ctx.__asked = [];
    if (!net) ctx.getJson = async (host, port, url) => { ctx.__asked.push(`${host}:${port}${url}`); return { status: 0, json: null, from: host }; };
    return ctx;
}

// ---- the page itself (gallery.js, renderer.js), on a small DOM: enough for what is
// typed, pressed and shown. HTML stays text in it; elements put in a list are real.
function openPage(answers = {}) {
    const el = () => {
        const classes = new Set(), on = {}, attrs = {};
        return {
            value: '', textContent: '', innerHTML: '', style: {}, disabled: false, checked: false, scrollTop: 0, on, attrs, children: [], isConnected: false,
            insertBefore(c, before) {
                c.remove(); c.parent = this; c.isConnected = true;
                this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, c);
            },
            appendChild(c) { this.insertBefore(c, null); },
            remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; this.isConnected = false; },
            contains: () => false, focus: () => {}, scrollIntoView: () => {}, matches: () => false, closest: () => null,
            showModal() { this.open = true; }, close() { this.open = false; if (on.close) on.close(); },
            classList: {
                add: (...c) => c.forEach(x => classes.add(x)), remove: (...c) => c.forEach(x => classes.delete(x)),
                contains: (c) => classes.has(c),
                toggle: (c, want) => { const yes = want === undefined ? !classes.has(c) : want; if (yes) classes.add(c); else classes.delete(c); return yes; }
            },
            addEventListener: (ev, fn) => { on[ev] = fn; },
            setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => (k in attrs ? attrs[k] : null),
            querySelectorAll: () => [], querySelector: () => null
        };
    };
    const els = {}, made = [], win = {}, bridge = {}, asked = {};
    const fleet = new Proxy({}, { get: (_t, k) => (/^on[A-Z]/.test(k)
        ? (fn) => { bridge[k] = fn; }
        : (...a) => { (asked[k] = asked[k] || []).push(a); return Promise.resolve(typeof answers[k] === 'function' ? answers[k](...a) : answers[k]); }) });
    const window = {
        fleet, addEventListener: (ev, fn) => { win[ev] = fn; },
        matchMedia: () => ({ matches: false, addEventListener: () => {} }), IntersectionObserver: function () { this.observe = () => {}; }
    };
    const document = {
        documentElement: el(), activeElement: null, addEventListener: () => {}, querySelectorAll: () => [],
        getElementById: (id) => (els[id] = els[id] || el()),
        createElement: () => { const e = el(); e.loaded = []; e.loadURL = (u) => { e.loaded.push(u); return Promise.resolve(); }; made.push(e); return e; }
    };
    const ctx = vm.createContext({ document, window, localStorage: { getItem: () => 'dark', setItem: () => {} }, setInterval: () => {}, setTimeout, clearTimeout, console: { ...console, warn: () => {} } });
    for (const name of ['gallery.js', 'renderer.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, 'renderer', name), 'utf8'), ctx, { filename: name });
    els.controls.classList.add('hidden');
    return {
        ctx, els, made, win, asked, push: (d) => bridge.onPeers(d), cards: (d) => bridge.onCards(d), update: (d) => bridge.onUpdateStatus(d),
        run: (code) => vm.runInContext(code, ctx), shown: () => textOf(els.app) + textOf(els.othersGrid)
    };
}
const textOf = (e) => `${e.innerHTML} ${e.textContent} ${e.children.map(textOf).join(' ')}`;
// A click on something inside `card`; `own`: the button, link or folded part it falls on.
const clickOn = (card, own) => ({ target: { closest: (sel) => (sel.startsWith('.card') ? card : own || null) } });
const button = (attrs) => ({ getAttribute: (k) => (k in attrs ? attrs[k] : null) });
const soon = (ms = 20) => new Promise(ok => setTimeout(ok, ms));

(async () => {
    // ------------------------------------------------------------------ renderer
    const r = openPage().ctx;
    const cardHtml = (p, selfIps, wf) => Object.values(r.cardParts(p, selfIps, wf && wf.id ? wf : null)).join('');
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
        const html = cardHtml(p, [], p.servedWorkflows[0]);
        assert.ok(!/<img/i.test(html), `raw markup in the card: ${html.match(/.{0,40}<img.{0,40}/i)}`);
        assert.ok(!/data-start=/.test(html), 'a non-numeric start time still got a live timer');
    });

    await test('renderer: normal values still render (GPU memory, users, running timer)', () => {
        const p = serving({});
        const html = cardHtml(p, [], p.servedWorkflows[0]);
        assert.ok(html.includes('RTX 5090 · 32 GB'), 'GPU memory missing');
        assert.ok(html.includes('<b>3</b> connected'), 'connected count missing');
        assert.ok(html.includes('data-start="1700000000000"'), 'running timer missing');
    });

    await test('renderer: an id clash points at the fix that changes the id, not at renaming', () => {
        const p = serving({ _idClash: true });
        const html = cardHtml(p, [], p.servedWorkflows[0]);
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
        const flux = cardHtml(p, [], p.servedWorkflows[0]);
        const sam = cardHtml(p, [], p.servedWorkflows[1]);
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
            const html = cardHtml(p, [], wf);
            assert.ok(html.includes('ana') && html.includes('cleo') && html.includes('Queue · 1 waiting'), `card ${wf.id} lost the queue`);
        }
    });

    await test('renderer: each card copies the student link of its own lane, never the admin panel', () => {
        const p = serving({
            servedWorkflows: [{ id: 'flux', name: 'FLUX.3', title: 'Make a picture' }, { id: 'sam', name: 'SAM 3', title: 'Cut out an object' }],
            jobs: { scheduled: [] }
        });
        const copied = (html) => (html.match(/class="copy-btn" data-act="copy" data-copy="([^"]*)"/) || [])[1];
        const flux = cardHtml(p, [], p.servedWorkflows[0]);
        const sam = cardHtml(p, [], p.servedWorkflows[1]);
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
        assert.strictEqual(copied(cardHtml(idle, [], {})), undefined, 'a machine serving nothing still offers a link');
    });

    await test('renderer: a job starting on one model redraws its card', () => {
        const before = twoLanes({ running: null, runningAll: [], scheduled: [job('s2', 'dan', 'sam')] });
        const after = twoLanes({ running: job('s2', 'dan', 'sam', { startedAt: 1 }), runningAll: [job('s2', 'dan', 'sam', { startedAt: 1 })], scheduled: [] });
        const sam = (p) => cardHtml(p, [], p.servedWorkflows[1]);
        assert.notStrictEqual(sam(before), sam(after));
        const moved = twoLanes({ running: null, runningAll: [], scheduled: [job('s2', 'dan', 'flux')] });
        assert.notStrictEqual(sam(before), sam(moved), 'a job moving to the other model does not redraw');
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
        assert.ok(g.shown().includes('Before'));
        if (g.els.app.on.pointerdown) g.els.app.on.pointerdown();
        if (g.win.blur) g.win.blur();                        // another window takes the focus meanwhile
        await soon();
        g.push({ peers: [serving({ name: 'After' })] });
        assert.ok(g.shown().includes('Before'), 'the card under the pointer was replaced: the click is lost');
        g.win.pointerup();
        await soon();
        assert.ok(g.shown().includes('After'), 'the update never came');
    });

    await test('page: a machine heard two ways does not redraw its card each time', () => {
        const wf = { id: 'wf', name: 'WF' };
        assert.strictEqual(cardHtml(serving({ _source: 'beacon', _lastSeen: 1 }), [], wf), cardHtml(serving({ _source: 'scan', _lastSeen: 2 }), [], wf));
    });

    await test('page: a card that cannot be drawn does not take the others with it', () => {
        const g = openPage();
        const bad = serving({ _key: 'bad', name: 'Bad', servedWorkflows: [{ id: '\ud800', name: 'x' }] });   // no URL can hold it
        g.push({ peers: [bad, serving({ name: 'Good' })] });
        assert.ok(g.shown().includes('Good'));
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
        const { main, actions } = r.cardParts(serving({ _stale: true }), [], { id: 'wf', name: 'WF' });
        assert.ok(main.includes('Not responding') && !/Ready|Free now/.test(main), 'a silent machine still says it is ready');
        assert.ok(!actions.includes('data-act="open"'), 'it still offers to open it');
    });

    await test('page: an icon has a size wherever it is drawn, a scrolled list its own background', () => {
        const css = fs.readFileSync(path.join(__dirname, 'renderer', 'styles.css'), 'utf8');
        assert.ok(/^\.ico\s*\{[^}]*width/m.test(css), 'an <svg> without a size fills the card');
        for (const id of ['machinesView', 'galleryView']) assert.ok(new RegExp(`^#${id} \\{[^}]*background`, 'm').test(css), `#${id} has no layer of its own: old tiles stay painted`);
        const all = cardHtml(serving({ accessLocked: true }), [], { id: 'wf', name: 'WF' }).match(/<svg[^>]*>/g);
        assert.ok(all.length > 2 && all.every(s => s.includes('class="ico"')), String(all));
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

    // ------------------------------------------- pictures, "More information", Gallery
    const evil = '"><img src=x onerror=alert(1)>';
    const cardInfo = (over) => ({
        id: 'wf', name: 'WF', title: '', summary: '', description: 'Long words.', category: 'image', estimatedDurationSec: 170, promptGuides: [{ label: 'Guide', url: 'https://example.org/g', tip: 'Short.' }],
        needs: [{ key: 'a', kind: 'image', label: 'First picture', hint: '', required: true }, { key: 'b', kind: 'text', label: 'What happens', hint: 'Say it.', required: false }], does: 'It draws.', gets: [{ kind: 'video', label: 'A film' }],
        example: { caption: 'About a kite.', needs: [{ key: 'a', kind: 'image', from: 'input', file: 'comfyq_kite 1.png', text: '' }, { key: 'b', kind: 'text', file: null, text: 'The wind rises.' }], gets: [{ key: 'x', kind: 'video', from: 'output', file: '3d/kite~v2.mp4', text: '' }] }, ...over
    });
    const seenAt = { _media: 'http://10.10.17.9:3000', _host: '10.10.17.9' };

    await test('card: what goes in and what comes out are files of the address it was heard from', () => {
        const g = openPage();
        g.cards({ m1: [cardInfo()] });
        g.push({ peers: [serving({ ...seenAt })] });
        const html = g.shown();
        assert.deepStrictEqual([...html.matchAll(/ (?:data-)?src="([^"]*)"/g)].map(m => m[1]),
            ['http://10.10.17.9:3000/input-media/comfyq_kite%201.png', 'http://10.10.17.9:3000/images/3d/kite~v2.mp4']);
        assert.ok(/<video[^>]* data-src=[^>]* muted loop[^>]* data-auto/.test(html), 'the film of a card has a source of its own, or a sound');
        assert.ok(html.includes('The wind rises.') && html.includes('about 3 min') && html.includes('Busy, nobody waiting'));
        // what goes in is known, what comes out is not: its category
        g.cards({ m1: [cardInfo({ gets: [], example: null })] });
        assert.ok(g.shown().includes('First picture') && g.shown().includes('flow-arrow') && /flow-out box"><span class="m-none">.*?<b>Other</.test(g.shown()));
        // nothing is known: the icon of its category, and still both buttons
        g.cards({});
        assert.ok(!/<(img|video)/.test(g.shown()) && /data-act="open"/.test(g.shown()) && /data-act="info"/.test(g.shown()));
    });

    await test('card: a 3D model is drawn by its still, as a picture is; without one, by its icon', () => {
        const model = (over) => ({ key: 'm', kind: 'model3d', from: 'output', file: '3d/chair.glb', text: '', ...over }), sound = { key: 's', kind: 'audio', from: 'output', file: 'a.mp3', text: '' };
        const draw = (big, needs, gets) => { const g = openPage(); g.cards({ m1: [cardInfo({ needs: [], gets: [], example: { caption: '', needs, gets } })] }); return g.ctx.flowHtml(serving(seenAt), { id: 'wf' }, big); };
        const still = model({ still: 'comfyq_stills/chair 1.glb.webp' }), at = 'src="http://10.10.17.9:3000/images/comfyq_stills/chair%201.glb.webp"';
        const card = draw(false, [{ ...still, from: 'input' }], [sound, still]);
        assert.strictEqual(card.split(at).length, 3, 'the one that goes in, or the one that comes out, is not drawn');
        assert.ok(card.includes('<i class="tag">3D</i>') && card.includes('<i class="tag">3D · + 1</i>') && !card.includes('<audio'), 'the still does not come before a sound, or has no tag');
        assert.ok(card.split('<b>GLB</b>').length === 3, 'nothing is under a still that does not load');
        assert.ok(draw(true, [], [sound, still]).includes(at));
        const bare = draw(false, [], [sound, model()]);
        assert.ok(bare.includes('<audio') && !bare.includes('<img'));
    });

    await test('card: what one must know before booking is outside of the folded part', () => {
        const parts = r.cardParts(serving({ name: 'Rig 7', gpu: 'RTX 5090', accessLocked: true, _idClash: true, _stale: true }), [], { id: 'wf', name: 'WF' });
        for (const says of ['Rig 7', 'Password required', 'Not responding', 'Shares its identity']) assert.ok(parts.main.includes(says), `"${says}" is hidden`);
        assert.ok(parts.machine.includes('RTX 5090') && !parts.main.includes('RTX 5090') && !parts.main.includes('10.10.17.9'));
    });

    await test('card: how long, and how many wait', () => {
        assert.deepStrictEqual([null, 'x', 3, 17, 170, 7200].map(r.aboutTime), ['', '', 'a few seconds', 'about 15 s', 'about 3 min', 'about 2 h']);
        const waits = (running, n) => r.waitText({ jobs: { running, scheduled: Array(n).fill({ id: 'j' }) } }, null);
        assert.deepStrictEqual([waits(null, 0), waits({ id: 'j' }, 0), waits({ id: 'j' }, 3), waits(null, 25)], ['Free now', 'Busy, nobody waiting', 'Busy, 3 waiting', '25 or more waiting']);
    });

    await test('card: after an update the opened part and the film are the same elements', () => {
        const g = openPage();
        g.cards({ m1: [cardInfo()] });
        g.push({ peers: [serving({ ...seenAt })] });
        const card = g.els.app.children[0], [media, main, , more] = card.children;
        more.open = true;
        let filmDrawn = 0, html = media.innerHTML;
        Object.defineProperty(media, 'innerHTML', { get: () => html, set: (v) => { html = v; filmDrawn++; } });
        g.push({ peers: [serving({ ...seenAt, usage: { usersConnected: 9 }, jobs: { scheduled: [{ id: 's', user: 'zoe', prompt: 'p' }] } }), serving({ _key: 'a', name: 'A new one, first in the list' })] });
        assert.strictEqual(g.els.app.children[1], card, 'the card was made again');
        assert.ok(card.children[3] === more && more.open && textOf(more).includes('zoe'), 'the opened part was closed, or shows the old queue');
        assert.ok(main.innerHTML.includes('1 waiting'));
        assert.strictEqual(filmDrawn, 0, 'the film started again');
        g.push({ peers: [] });
        assert.strictEqual(g.els.app.children.length, 0);
    });

    await test('card: it opens as a whole, but not from its buttons, its folded part or a player', () => {
        const g = openPage();
        g.push({ peers: [serving({ ...seenAt })] });
        const card = g.els.app.children[0], click = (own) => { g.els.app.on.click(clickOn(card, own)); return g.run('tabs.size'); };
        assert.strictEqual(click(button({})), 0, 'the folded part or a player opened the machine');
        assert.strictEqual(click(button({ 'data-act': 'copy', 'data-copy': 'http://x' })), 0);
        assert.deepStrictEqual(g.asked.copyText[0], ['http://x']);
        assert.strictEqual(click(button({ 'data-act': 'info' })), 0);
        assert.ok(g.els.info.open);
        assert.strictEqual(click(null), 1, 'a click on the card does nothing');
        assert.strictEqual(g.made.find(e => e.className === 'tabview').attrs.src, 'http://10.10.17.9:5173/user?workflow=wf');
    });

    await test('more information: what one gives, what one gets, the guides; and it stays through an update', () => {
        const g = openPage();
        g.cards({ m1: [cardInfo()] });
        g.push({ peers: [serving({ ...seenAt })] });
        g.ctx.openInfo('m1::wf');
        const main = g.els.infoMain, html = main.innerHTML;
        for (const says of ['About a kite.', 'You give', 'First picture', 'What happens', 'if you like', 'ComfyQ does', 'It draws.', 'You get', 'A film', 'Long words.', 'href="https://example.org/g"']) assert.ok(html.includes(says), `"${says}" is missing`);
        let drawn = 0;
        Object.defineProperty(main, 'innerHTML', { get: () => html, set: () => { drawn++; } });
        g.push({ peers: [serving({ ...seenAt, jobs: { scheduled: [{ id: 's' }] } })] });
        assert.strictEqual(drawn, 0, 'its film started again');
        assert.ok(g.els.infoHead.innerHTML.includes('1 waiting'));
        let stopped = 0;
        g.els.info.on.click({ preventDefault: () => { stopped++; }, target: { closest: (s) => (s === '[data-link]' ? button({ href: 'https://example.org/g' }) : null) } });
        assert.deepStrictEqual([stopped, g.asked.openLink], [1, [['https://example.org/g']]], 'a guide opens in the window itself');
    });

    await test('more information: the marks of the explanation are drawn, and only those', () => {
        assert.strictEqual(openPage().run("marked('**Time.** 2 * 3 * 4, `gap: 4`, *Edit a picture · FLUX.3* **<img>**')"),
            '<b>Time.</b> 2 * 3 * 4, <code>gap: 4</code>, <i>Edit a picture · FLUX.3</i> <b>&lt;img&gt;</b>');
        const ofPage = (f) => /\/(\\\*\\\*.*?)\/g/.exec(fs.readFileSync(path.join(__dirname, f), 'utf8'))[1];
        assert.strictEqual(ofPage('renderer/renderer.js'), ofPage('../client/src/utils/marks.js'), 'the student page reads other marks');
    });

    await test('page: nothing a machine says of its cards or results becomes markup', () => {
        const info = cardInfo({ description: evil, promptGuides: [{ label: evil, url: 'https://example.org/', tip: evil }], needs: [{ key: 'a', kind: 'image', label: evil, hint: evil, required: false }], does: evil, gets: [{ kind: 'text', label: evil }], example: { caption: evil, needs: [{ key: 'a', kind: 'text', text: evil }], gets: [{ kind: 'text', text: evil }] } });
        const g = openPage();
        const p = serving({ ...seenAt, name: evil, hostname: evil, servedWorkflows: [{ id: 'wf', name: evil, title: evil, summary: evil }] });
        g.cards({ m1: [info] });
        g.push({ peers: [p] });
        g.ctx.openInfo('m1::wf');
        const it = g.ctx.mergeResults(null, { state: 'ok', items: [{ kind: 'text', text: evil, file: null, key: 'j:0', at: 5, slot: 5, prompt: evil, person: evil, card: 'wf', title: evil, model: evil }] }, 'm1', 0).items[0];
        g.ctx.view(it);
        const all = [g.shown(), g.els.infoHead.innerHTML, g.els.infoMain.innerHTML, g.els.infoFoot.innerHTML, g.ctx.tileHtml(it, p), g.els.vMedia.innerHTML, g.els.vText.innerHTML, g.els.vFoot.innerHTML];
        all.forEach((html, i) => { assert.ok(html.length > 20, `nothing drawn at ${i}`); assert.ok(!/<img/i.test(html), `raw markup at ${i}: ${html.match(/.{0,60}<img.{0,40}/i)}`); });
    });

    await test('tabs: Machines and workflows, and Gallery, are always there', () => {
        const g = openPage();
        const named = () => [...g.els.tabbar.innerHTML.matchAll(/<button class="tab tab-home[^>]*>.*?<\/svg>([^<]+)</g)].map(m => m[1]);
        assert.deepStrictEqual(named(), ['Machines and workflows', 'Gallery']);
        g.push({ peers: [] });
        assert.deepStrictEqual(named(), ['Machines and workflows', 'Gallery']);
        assert.ok(!/id="tabbar"[^>]*hidden/.test(fs.readFileSync(path.join(__dirname, 'renderer', 'index.html'), 'utf8')));
    });

    // The buttons of a filter: their words, with a star before the ones that are on. And a press on one.
    const buttonsOf = (e) => [...e.innerHTML.matchAll(/aria-pressed="(\w+)"[^>]*>(.*?)<\/button>/g)].map(m => (m[1] === 'true' ? '*' : '') + m[2].replace(/<[^>]*>/g, '').replace(/&amp;/g, '&'));
    const press = (e, attrs) => e.on.click({ target: { closest: () => button(attrs) } });

    await test('cards: what goes in, what comes out and the machine combine to choose from', () => {
        const need = (kind, required = true) => ({ key: kind, kind, label: '', hint: '', required });
        const card = (id, needs, gets) => cardInfo({ id, needs, gets: gets.map(kind => ({ kind, label: '' })), example: null });
        const g = openPage();
        const peers = [
            serving({ ...seenAt, _key: 'a', name: 'Alba', servedWorkflows: ['t2i', 'edit', 'i2v'].map(id => ({ id, name: id })) }),
            serving({ ...seenAt, _key: 'b', name: 'Bora', servedWorkflows: [{ id: 'talk', name: 'talk' }, { id: 'tatami', name: 'tatami', category: '3d' }, { id: 'old_video', name: 'old', category: 'i2v' }] }),
            { _key: 'c', name: 'Cer', mode: 'admin' }
        ];
        g.cards({
            a: [card('t2i', [need('text')], ['image']), card('edit', [need('mask'), need('text')], ['image']), card('i2v', [need('image'), need('text', false), need('audio', false)], ['video', 'audio'])],
            b: [card('talk', [need('image'), need('audio')], ['video']), card('tatami', [need('text'), need('image', false)], ['image'])]
        });
        g.push({ peers });
        const seen = () => g.els.app.children.map(c => c.attrs['data-id'].split('::')[1]).join(' ');
        const give = (k) => { press(g.els.mNeeds, { 'data-kind': k }); return seen(); }, get = (k) => { press(g.els.mGets, { 'data-kind': k }); return seen(); };
        const on = (key) => { g.els.mMachine.value = key; g.els.mMachine.on.change(); return seen(); };
        assert.strictEqual(seen(), 't2i edit i2v talk tatami old_video');
        assert.ok(!g.els.mBar.classList.contains('hidden') && g.els.mClear.classList.contains('hidden') && !g.els.others.classList.contains('hidden'));
        // The two rows are the same buttons in the same order, and work alike.
        assert.deepStrictEqual(buttonsOf(g.els.mNeeds), ['*All 6', 'Prompt or text 4', 'Picture 4', 'Film 0', 'Sound 2', '3D model 0']);
        assert.deepStrictEqual(buttonsOf(g.els.mGets), ['*All 6', 'Text 0', 'Picture 3', 'Film 3', 'Sound 1', '3D model 1']);
        const kinds = (e) => [...e.innerHTML.matchAll(/data-kind="(\w*)"/g)].map(m => m[1]).join();
        assert.strictEqual(kinds(g.els.mNeeds), kinds(g.els.mGets));
        // What takes words; what needs nothing but words; what takes a picture, painted on or not.
        assert.deepStrictEqual([give('text'), give('alone'), give('text')], ['t2i edit i2v tatami', 't2i tatami', 't2i edit i2v talk tatami old_video']);
        assert.strictEqual(give('image'), 'edit i2v talk tatami', '"nothing else" outlived what it was said of');
        assert.deepStrictEqual(buttonsOf(g.els.mNeeds), ['All 6', 'Prompt or text 3', '*Picture 4', 'Film 0', 'Sound 2', '3D model 0']);
        assert.deepStrictEqual([buttonsOf(g.els.mAlone), kinds(g.els.mNeeds)], [['Only cards that ask for nothing else 1'], kinds(g.els.mGets)]);
        assert.ok(g.els.others.classList.contains('hidden'), 'a machine that serves nothing fits a filter of kinds');
        assert.strictEqual(g.els.mSaid.textContent, '4 of 6 cards');
        assert.deepStrictEqual([give('alone'), give('audio'), give('alone')], ['i2v', 'i2v talk', 'i2v talk']);
        assert.strictEqual(on('b'), 'talk');
        assert.strictEqual(give(''), 'talk tatami old_video', '"All" left something chosen');
        give('audio');
        assert.strictEqual(get('image'), '');
        assert.ok(!g.els.mEmpty.classList.contains('hidden'));
        g.push({ peers: [] });
        assert.ok(g.els.mEmpty.classList.contains('hidden'), 'with no machine at all, the filters are blamed');
        g.push({ peers });
        g.els.mClear.on.click();
        assert.ok(seen() === 't2i edit i2v talk tatami old_video' && g.els.mMachine.value === '' && g.els.mEmpty.classList.contains('hidden'));
        assert.strictEqual(get('model3d'), 'tatami', 'a card of the 3D category is not found under 3D');
        assert.deepStrictEqual([get('model3d'), get('video'), get('audio'), on('a')], ['t2i edit i2v talk tatami old_video', 'i2v talk old_video', 'i2v', 'i2v'], 'two results wanted are not added up');
        assert.strictEqual(get(''), 't2i edit i2v');
        assert.ok(g.els.others.classList.contains('hidden'), "another machine's empty card is shown");
    });

    await test('cards: one filtered out comes back as it was left, and a press on a filter is not lost', async () => {
        const g = openPage();
        g.cards({ m1: [cardInfo()] });
        g.push({ peers: [serving({ ...seenAt })] });
        const card = g.els.app.children[0];
        card.children[3].open = true;
        // As a mouse does it: an update comes between press and release.
        const html = g.els.mGets.innerHTML;
        g.els.mBar.on.pointerdown();
        g.push({ peers: [serving({ ...seenAt }), serving({ ...seenAt, _key: 'm2', name: 'Two' })] });
        assert.strictEqual(g.els.mGets.innerHTML, html, 'the button under the finger was made again');
        g.win.pointerup();
        press(g.els.mGets, { 'data-kind': 'text' });
        await soon();
        assert.strictEqual(g.els.app.children.length, 0);
        press(g.els.mGets, { 'data-kind': '' });
        assert.ok(g.els.app.children[0] === card && card.children[3].open);
    });

    await test('card: an example made on another machine is taken there, and only while that one is in the list', () => {
        const g = openPage(), ex = cardInfo().example;
        g.cards({ m1: [cardInfo({ example: { ...ex, at: 'm2' } })] });
        const two = serving({ _key: 'm2', name: 'Two', _host: '10.10.17.20', _media: 'http://10.10.17.20:3000', servedWorkflows: [{ id: 'other', name: 'o' }] });
        const files = () => [...g.els.app.children[0].children[0].innerHTML.matchAll(/ (?:data-)?src="([^"]*)"/g)].map(m => new URL(m[1]).host);
        g.push({ peers: [serving({ ...seenAt, name: 'A' }), two] });
        assert.deepStrictEqual(files(), ['10.10.17.20:3000', '10.10.17.20:3000']);
        g.ctx.openInfo('m1::wf');
        assert.ok(g.els.infoMain.innerHTML.includes('http://10.10.17.20:3000/') && g.els.infoMain.innerHTML.includes('This example was made on Two.</b> About a kite.'));
        g.push({ peers: [serving({ ...seenAt, name: 'A' })] });
        assert.ok(!files().length && g.els.app.children[0].children[0].innerHTML.includes('A film'), 'without its example a card shows the kinds');
        assert.ok(!g.els.infoMain.innerHTML.includes('About a kite.'));
    });

    const result = (n, over = {}) => ({ kind: 'image', file: `r${n}.png`, text: '', key: `j${n}:0`, slot: n * 1000, at: n * 1000, size: 0, prompt: `prompt ${n}`, person: 'Ana', example: false, card: 'wf', title: 'Make a picture', model: 'FLUX.3', ...over });

    await test('gallery: the filters combine, and a word is found without its accent', () => {
        const items = r.mergeResults(null, { state: 'ok', whole: true, items: [
            result(1, { person: 'Éloïse', prompt: 'a red kite' }), result(2, { kind: 'video', prompt: 'a red boat' }), result(3, { card: 'sam', title: 'Cut out', model: 'SAM 3' }), result(4, { example: true, person: 'examples' }),
            result(5, { example: true, person: 'examples', speciality: 'uxui' }), result(6, { example: true, person: 'examples', speciality: 'interior', caption: 'Look at the lamp.' })
        ] }, 'm1', 0).items;
        const all = { words: '', kind: '', machine: '', card: '', person: '', examples: '', field: '' };
        const ids = (f) => [...r.pickResults(items, { ...all, ...f })].map(it => it.key[1]).join('');
        assert.deepStrictEqual([ids({}), ids({ examples: '+' }), ids({ words: 'eloise RED' }), ids({ words: 'red', kind: 'video' }), ids({ words: 'sam' }), ids({ card: 'wf', person: 'Ana' }), ids({ machine: 'other' })], ['123', '123456', '1', '2', '3', '2', '']);
        assert.deepStrictEqual([ids({ examples: '!' }), ids({ examples: '!', field: 'uxui' }), ids({ examples: '+', field: 'uxui' }), ids({ examples: '+', words: 'architecture lamp' }), ids({ examples: '!', field: 'uxui', words: 'lamp' })], ['456', '5', '1235', '6', '']);
    });

    await test("gallery: one field's examples read from the start of its project, the rest from the newest", async () => {
        const g = openPage({ readResults: { state: 'ok', whole: true, items: [result(1, { example: true, speciality: 'uxui' }), result(2, { example: true, speciality: 'uxui' }), result(2, { key: 'j2:1', example: true, speciality: 'uxui' }), result(3)] } });
        g.push({ peers: [serving({ ...seenAt })] });
        g.ctx.switchTab('__gallery__');
        await soon();
        const order = () => g.run('found.map(it => it.key).join()');
        const show = (v) => { press(g.els.gExamples, { 'data-examples': v }); return order(); }, field = (v) => { press(g.els.gFields, { 'data-field': v }); return order(); };
        assert.deepStrictEqual([show('+'), show('!'), field('uxui'), show('+'), field(''), show('')], ['j3:0,j2:0,j2:1,j1:0', 'j2:0,j2:1,j1:0', 'j1:0,j2:0,j2:1', 'j3:0,j2:0,j2:1,j1:0', 'j3:0,j2:0,j2:1,j1:0', 'j3:0']);
    });

    await test('gallery: the examples by speciality, in the words of the student page', async () => {
        const g = openPage({ readResults: { state: 'ok', whole: true, items: [result(1), result(2, { example: true }), result(3, { example: true, speciality: 'uxui', caption: evil }), result(4, { example: true, speciality: 'new-field' })] } });
        g.push({ peers: [serving({ ...seenAt })] });
        g.ctx.switchTab('__gallery__');
        await soon();
        const count = () => g.els.gGrid.children.length, on = (e) => buttonsOf(e).filter(b => b[0] === '*').join();
        const show = (v) => { press(g.els.gExamples, { 'data-examples': v }); return count(); }, field = (v) => { press(g.els.gFields, { 'data-field': v }); return count(); };
        assert.deepStrictEqual(buttonsOf(g.els.gExamples), ['*Hidden', 'With the rest', 'Only examples']);
        assert.deepStrictEqual(buttonsOf(g.els.gFields), ['All 3', 'Scenography 0', 'Interior architecture 0', 'Industrial design 0', 'Transportation design 0', 'UX/UI design 1', 'Graphic & motion design 0', 'new-field 1']);
        assert.deepStrictEqual([show('+'), show('!'), on(g.els.gFields), field('interior')], [4, 3, '*All 3', 0]);
        assert.ok(/shows an example for Interior architecture right now/.test(g.els.gEmpty.innerHTML) && /data-act="clear"/.test(g.els.gEmpty.innerHTML));
        assert.deepStrictEqual([field('uxui'), on(g.els.gFields), g.els.gExSaid.textContent], [1, '*UX/UI design 1', 'UX/UI design \u00b7 nothing else is shown']);
        assert.deepStrictEqual([show('+'), on(g.els.gFields)], [2, '*UX/UI design 1'], 'with the rest: those of the field, and the work of people');
        assert.deepStrictEqual([show(''), on(g.els.gFields), g.els.gExSaid.textContent], [1, '', 'hidden'], 'hidden, a speciality is still marked');
        assert.deepStrictEqual([field('uxui'), on(g.els.gExamples)], [1, '*Only examples'], 'a speciality pressed while they are hidden shows nothing');
        g.ctx.view(g.run('found[0]'));
        assert.ok(g.els.vText.innerHTML.includes('An example for UX/UI design.</b> &quot;&gt;&lt;img') && !g.els.vText.innerHTML.includes('Made by'));
        const clear = () => { g.els.gEmpty.on.click({ target: { closest: () => button({ 'data-act': 'clear' }) } }); return count(); };
        assert.deepStrictEqual([clear(), on(g.els.gExamples), on(g.els.gFields)], [3, '*Only examples', '*All 3'], 'cleared, the speciality is still chosen');
        // A field no machine here has now stays in reach while it is the one chosen.
        field('new-field');
        g.push({ peers: [] });
        assert.ok(on(g.els.gFields).startsWith('*new-field'), buttonsOf(g.els.gFields).join());
        assert.deepStrictEqual([clear(), on(g.els.gExamples)], [0, '*Hidden'], 'no example anywhere, and only examples are asked for');
        const theirs = [...fs.readFileSync(path.join(__dirname, '..', 'client', 'src', 'utils', 'specialities.js'), 'utf8').matchAll(/key: '([^']*)', label: '([^']*)'/g)].map(m => [m[1], m[2]]);
        assert.ok(theirs.length > 5);
        assert.deepStrictEqual(JSON.parse(g.run('JSON.stringify([...SPECIALITIES])')), theirs, 'the student page calls them something else');
    });

    await test('gallery: a day read again replaces that day only; silence keeps what was read, a password does not', () => {
        const old = r.mergeResults(null, { state: 'ok', whole: true, items: [result(9), result(8), result(2)] }, 'm1', 0);
        const keys = (x) => [...x.items].map(it => it.key[1]).join('');
        const day = r.mergeResults(old, { state: 'ok', recent: true, from: 5000, items: [result(10, { key: 'A:0' }), result(9)] }, 'm1', 0);
        assert.strictEqual(keys(day).slice(-2), '92', `a result deleted on the machine is still shown, or an old one is lost: ${keys(day)}`);
        assert.strictEqual(day.items.length, 3);
        assert.strictEqual(keys(r.mergeResults(old, { state: 'ok', recent: true, whole: false, from: 5000, items: [result(9)] }, 'm1', 0)), '982', 'a read that stopped half way took a result away');
        assert.strictEqual(keys(r.mergeResults(old, { state: 'silent', items: [] }, 'm1', 0)), '982');
        assert.strictEqual(keys(r.mergeResults(old, { state: 'locked', items: [] }, 'm1', 0)), '');
    });

    await test('gallery: asked when it is opened and not before; a page at a time; the reasons in words', async () => {
        const answer = { m1: { state: 'ok', whole: true, items: Array.from({ length: 70 }, (_, i) => result(100 - i)) }, m2: { state: 'locked', items: [] }, m3: { state: 'silent', items: [] } };
        const g = openPage({ readResults: (key) => answer[key] });
        const peers = [serving({ ...seenAt }), serving({ _key: 'm2', name: 'Locked rig' }), serving({ _key: 'm3', name: 'Quiet rig' })];
        g.push({ peers });
        assert.strictEqual(g.asked.readResults, undefined);
        g.ctx.switchTab('__gallery__');
        assert.ok(/Reading the results/.test(g.els.gEmpty.innerHTML));
        await soon();
        assert.deepStrictEqual(g.asked.readResults, [['m1', false], ['m2', false], ['m3', false]]);
        assert.strictEqual(g.els.gGrid.children.length, 60);
        assert.strictEqual(g.els.gCount.textContent, '60 of 70 results shown');
        assert.ok(/Locked rig: password required/.test(g.els.gNotes.innerHTML) && /Quiet rig did not answer/.test(g.els.gNotes.innerHTML));
        // As a mouse does it: pressed, released, then the click, while redraws are held.
        const press = async (then) => { g.els.galleryView.on.pointerdown(); g.win.pointerup(); then(); await soon(); return g.els.gGrid.children.length; };
        assert.strictEqual(await press(() => g.els.gMore.on.click()), 70, 'Load more does nothing under a mouse');
        const kind = (k) => g.els.gKinds.on.click({ target: { closest: () => button({ 'data-kind': k }) } });
        assert.deepStrictEqual([await press(() => kind('video')), await press(() => kind(''))], [0, 60], 'a filter does nothing under a mouse');
        await press(() => g.els.gMore.on.click());
        // Scrolled down: a new result waits, and the tiles stay the same elements.
        const first = g.els.gGrid.children[0];
        g.els.galleryView.scrollTop = 500;
        answer.m1 = { state: 'ok', recent: true, from: 90_000, items: [result(101), ...answer.m1.items.slice(0, 11)] };
        g.ctx.askAll(false);
        await soon();
        assert.strictEqual(g.els.gGrid.children[0], first, 'the page moved under somebody who reads it');
        assert.strictEqual(g.els.gNew.textContent, '1 new result: show');
        g.els.gNew.on.click();
        assert.ok(g.els.gGrid.children[0].innerHTML.includes('r101.png') && g.els.gGrid.children[1] === first);
        // Nothing left: said, with the way back.
        g.ctx.filterBy({ words: 'zebra' });
        assert.ok(/Nothing matches/.test(g.els.gEmpty.innerHTML) && /data-act="clear"/.test(g.els.gEmpty.innerHTML));
    });

    await test('gallery: a machine that answers late moves nothing under a reader; after a day asleep the list is read whole', async () => {
        let late;
        const g = openPage({ readResults: (key) => (key === 'm1' ? { state: 'ok', whole: true, items: Array.from({ length: 70 }, (_, i) => result(2 * (100 - i))) } : new Promise((ok) => { late = ok; })) });
        g.push({ peers: [serving({ ...seenAt }), serving({ _key: 'm2', name: 'Slow rig' })] });
        g.ctx.switchTab('__gallery__');
        await soon();
        const before = [...g.els.gGrid.children];
        g.els.galleryView.scrollTop = 500;
        late({ state: 'ok', whole: true, items: Array.from({ length: 40 }, (_, i) => result(2 * (100 - i) - 1, { key: `s${i}:0` })) });
        await soon();
        assert.ok(before.every((el, i) => g.els.gGrid.children[i] === el), 'the tiles were shuffled');
        assert.strictEqual(g.els.gNew.textContent, '40 new results: show');
        g.asked.readResults.length = 0;
        g.ctx.askAll(false);
        await soon();
        g.run("results.get('m1').at -= 25 * 3600e3");
        g.ctx.askAll(false);
        assert.deepStrictEqual(g.asked.readResults.filter(a => a[0] === 'm1').map(a => a[1]), [true, false], 'the last day only, after more than a day');
    });

    await test('gallery: a choice with nothing left keeps its name; a text tile is not read out whole', async () => {
        const g = openPage({ readResults: { state: 'ok', whole: true, items: [result(1), result(2, { example: true, card: 'wan', title: 'Animate a picture' }), result(3, { kind: 'text', file: null, text: 'word '.repeat(900) })] } });
        g.push({ peers: [serving({ ...seenAt })] });
        g.ctx.switchTab('__gallery__');
        await soon();
        g.ctx.filterBy({ examples: '+' });
        g.ctx.filterBy({ card: 'wan', examples: '' });
        assert.ok(g.els.gCard.innerHTML.includes('Animate a picture (nothing now)'), g.els.gCard.innerHTML);
        g.ctx.filterBy({ card: '' });
        const tile = g.els.gGrid.children[0];
        assert.ok(/^Text, Make a picture, Ana/.test(tile.getAttribute('aria-label')) && tile.innerHTML.length < 1500, 'the tile holds the whole text');
        g.ctx.view(g.run('found[0]'));
        assert.ok(g.els.vMedia.innerHTML.length > 4400, 'the text is cut in the large view');
    });

    await test('settings: opened from another tab, they are on the page', () => {
        const g = openPage();
        g.push({ peers: [] });
        g.ctx.switchTab('__gallery__');
        g.els.settingsBtn.on.click();
        assert.ok(!g.els.controls.classList.contains('hidden') && !g.els.machinesView.classList.contains('hidden'));
        g.els.settingsBtn.on.click();
        assert.ok(g.els.controls.classList.contains('hidden'));
    });

    await test('more information: a card that went and came back is found again', () => {
        const g = openPage();
        g.push({ peers: [serving({ ...seenAt })] });
        g.ctx.openInfo('m1::wf');
        g.push({ peers: [] });
        assert.ok(g.els.infoHead.innerHTML.includes('has left the list'));
        g.push({ peers: [serving({ ...seenAt })] });
        assert.ok(!g.els.infoHead.innerHTML.includes('has left the list') && g.els.infoFoot.innerHTML.includes('data-act="open"'));
    });

    await test('page file: it may load pictures and films, fetch nothing, and run no script written in it', () => {
        const page = fs.readFileSync(path.join(__dirname, 'renderer', 'index.html'), 'utf8');
        const policy = (page.match(/Content-Security-Policy" content="([^"]*)"/) || [])[1] || '';
        for (const rule of ["connect-src 'none'", "script-src-attr 'none'", 'img-src http:', 'media-src http:', "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(policy.split('; ').includes(rule), `the policy lost: ${rule}`);
        assert.ok(!/<script(?![^>]*\ssrc=)/.test(page) && !/\son\w+=/.test(page.replace(/<!--[\s\S]*?-->/g, '')), 'a script inside the page');
        for (const name of ['gallery.js', 'renderer.js']) assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/.test(fs.readFileSync(path.join(__dirname, 'renderer', name), 'utf8')), `${name} asks the network itself`);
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
    const m = loadMain({ setTimeout, net: true });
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
        vm.runInContext('win = { isDestroyed: () => false, webContents: { send: (c, d) => { globalThis[`__${c}`] = d; }, downloadURL: (u) => { globalThis.__saved = u; } } }', k2);
        k2.pushToRenderer();
        return k2.__peers.peers;
    };
    const linkOf = (p) => (cardHtml(p, [], p.servedWorkflows[0]).match(/data-url="([^"]*)"/) || [])[1];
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
        cardHtml(list[0], [], list[0].servedWorkflows[0]);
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

    await test('window: it stays on its own page and opens no other', () => {
        const m2 = loadMain(), on = {};
        let opens;
        m2.__seen.on['web-contents-created'](null, { getType: () => 'window', setWindowOpenHandler: (fn) => { opens = fn; }, on: (ev, fn) => { on[ev] = fn; } });
        let stopped = 0;
        on['will-navigate']({ preventDefault: () => { stopped++; } }, 'http://10.10.17.9:5173/');
        assert.deepStrictEqual([stopped, opens({ url: 'http://10.10.17.9:5173/' }).action, m2.__seen.opened.length], [1, 'deny', 0]);
    });

    await test('window: it may load the files of the machines in the list, and nothing else', async () => {
        const m2 = loadMain();
        m2.mergeSnap(status({ apiPort: 3000 }), '10.10.17.9', 'beacon');
        m2.limitWindow();
        // server/index.js knows it by this name, and does not count it as a person at work.
        assert.ok(fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8').includes(`startsWith('${m2.__seen.session.agent}')`));
        const may = (url) => { let a; m2.__seen.session.before({ url }, (x) => { a = !x.cancel; }); return a; };
        for (const url of ['file:///C:/app/renderer/index.html', 'http://10.10.17.9:3000/images/a.png', 'http://10.10.17.9:3000/input-media/comfyq_a.png']) assert.strictEqual(may(url), true, url);
        for (const url of ['http://10.10.17.66:3000/images/a.png', 'http://10.10.17.9:3001/images/a.png', 'http://10.10.17.9:3000/jobs', 'http://10.10.17.9:3000/images/../jobs', 'https://10.10.17.9:3000/images/a.png', 'http://10.10.17.9:3000@evil.example/images/a.png', 'http://evil.example/images/a.png']) assert.strictEqual(may(url), false, url);
        listOf(m2);
        const save = (url) => m2.__seen.ipc['save-result'](null, url);
        assert.strictEqual(save('http://evil.example/images/a.exe'), false);
        assert.strictEqual(save('http://10.10.17.9:3000/images/a.png'), true);
        assert.strictEqual(m2.__saved, 'http://10.10.17.9:3000/images/a.png?download=1');
        for (const url of ['file:///C:/Windows/notepad.exe', 'ms-settings:privacy', 'javascript:alert(1)', 5, 'https://example.org/guide']) await m2.__seen.ipc['open-link'](null, url);
        assert.deepStrictEqual(m2.__seen.opened, ['https://example.org/guide']);
    });

    await test('files: a checked name, a folder allowed, never an address or a way out', () => {
        const m2 = loadMain();
        for (const ok of ['a.png', 'test 0.50~Ana_00001_.png', '3d/chair~v2_00001_.glb', 'comfyq_photo (1).jpg']) assert.strictEqual(m2.fileName(ok), ok);
        for (const bad of ['../config.json', 'a/../../x.png', '..\\x.png', 'a\\b.png', '/etc/x.png', 'http://evil.example/a.png', '//evil.example/a.png', 'a.png?x=1', 'a.png#x', '%2e%2e/a.png', 'a"b.png', 'a<b.png', '', null, 7, {}, 'x'.repeat(400)]) assert.strictEqual(m2.fileName(bad), null, String(bad));
        assert.deepStrictEqual(['a.PNG', 'a.mp4', 'a.flac', 'a.glb', 'a.srt', 'a.exr', 'noend'].map(m2.kindOf), ['image', 'video', 'audio', 'model3d', 'text', 'file', 'file']);
    });

    await test('cards: read into a fixed shape, whatever a machine sends', () => {
        const m2 = loadMain();
        const plain = (x) => JSON.parse(JSON.stringify(x));
        for (const junk of [null, 5, 'x', {}, { cards: 'x' }, { cards: [null, 4, {}, { id: '../x' }] }]) assert.deepStrictEqual(plain(m2.cleanCards(junk)), []);
        const [bare] = plain(m2.cleanCards({ cards: [{ id: 'wf', ingredients: 'x', example: { gets: [{ kind: 'image', file: 'http://evil.example/a.png' }] } }] }));
        assert.deepStrictEqual([bare.example, bare.needs, bare.gets, bare.promptGuides, bare.title, bare.estimatedDurationSec], [null, [], [], [], '', null]);
        const [c] = plain(m2.cleanCards({ cards: [{
            id: 'wf', extra: 'x', title: { a: 1 }, summary: 'x'.repeat(9999), estimatedDurationSec: '9e99', promptGuides: [{ label: 'a', url: 'javascript:alert(1)' }, { label: 'b', url: 'https://example.org/' }],
            ingredients: { needs: [{ kind: '__proto__', label: 5 }, { kind: 'audio', label: 'Song', required: false }], does: 7, gets: [{ kind: 'constructor' }] },
            example: { needs: [{ key: 'a', kind: 'image', from: 'input', file: 'comfyq_a.png' }, { from: 'input', file: '../secret' }], gets: [{ kind: 'image', from: 'evil', file: 'a.mp4', url: 'http://evil.example', still: { file: 'x.webp' } }, ...['comfyq_stills/a.glb.webp', '../a.webp', 'http://evil.example/a.webp', 'a.mp4', 7].map(file => ({ kind: 'model3d', file: 'a/b.glb', still: { file, from: 'input' } })), { file: 'c.glb', still: 'x.webp' }] }
        }] }));
        assert.deepStrictEqual([c.extra, c.title, c.summary.length, c.estimatedDurationSec, c.promptGuides.map(g => g.url)], [undefined, '', 600, null, ['https://example.org/']]);
        assert.deepStrictEqual([c.needs.map(n => [n.kind, n.label, n.required]), c.does, c.gets], [[['file', '', true], ['audio', 'Song', false]], '', [{ kind: 'file', label: '' }]]);
        assert.deepStrictEqual(c.example, { caption: '', needs: [{ kind: 'image', file: 'comfyq_a.png', text: '', key: 'a', from: 'input' }], gets: [
            { kind: 'video', file: 'a.mp4', text: '', key: '', from: 'output' }, { kind: 'model3d', file: 'a/b.glb', text: '', key: '', from: 'output', still: 'comfyq_stills/a.glb.webp' },
            ...Array(4).fill({ kind: 'model3d', file: 'a/b.glb', text: '', key: '', from: 'output' }), { kind: 'model3d', file: 'c.glb', text: '', key: '', from: 'output' }
        ] });
    });

    await test('cards: asked when a machine appears and when it serves another card, not at every announcement', async () => {
        const m2 = loadMain(), asked = [];
        let answer = { status: 200, json: { cards: [{ id: 'wf', title: 'T' }] } };
        m2.getJson = async (host, port, url) => { if (url !== '/federation/cards') return { status: 404, json: null }; asked.push(`${host}:${port}${url}`); return answer; };
        listOf(m2);
        const heard = async (over, now = 0) => { m2.__now = now; m2.mergeSnap(status(over), '10.10.17.9', 'beacon'); await soon(0); return asked.length; };
        m2.mergeSnap(status(), '10.10.17.9', 'beacon');       // twice before the first answer
        assert.deepStrictEqual([await heard(), await heard({}, 5000), await heard({ name: 'Renamed' }, 9000)], [1, 1, 1]);
        assert.strictEqual(asked[0], '10.10.17.9:3000/federation/cards');
        assert.strictEqual(m2.__cards.real[0].title, 'T');
        assert.strictEqual(await heard({ servedWorkflows: [{ id: 'other' }] }, 12_000), 2);
        answer = { status: 0, json: null };
        assert.strictEqual(await heard({ servedWorkflows: [{ id: 'other' }] }, 60_000), 3, 'it came back from a silence, perhaps updated');
        assert.strictEqual(m2.__cards.real[0].title, 'T', 'no answer took the pictures away');
        answer = { status: 404, json: null };                 // an older server
        assert.deepStrictEqual([await heard({ servedWorkflows: [{ id: 'x' }] }, 65_000), await heard({ servedWorkflows: [{ id: 'x' }] }, 70_000)], [4, 4], 'an older server is asked at every announcement');
        assert.deepStrictEqual([m2.__cards.real[0].id, m2.__cards.real[0].title, m2.__cards.real[0].example], ['x', '', null]);
        assert.strictEqual(loadMain().cleanSnap(status({ apiPort: '80@evil.example' })).apiPort, 3000);
    });

    // Machines by address: what each answers, by the start of the question.
    const fleetOf = async (machines) => {
        const m2 = loadMain();
        m2.getJson = async (host, port, url) => { const got = machines[host][Object.keys(machines[host]).find(k => url.startsWith(k))]; return got === undefined ? { status: 404, json: null } : typeof got === 'number' ? { status: got, json: null } : { status: 200, json: got }; };
        listOf(m2);
        for (const [host, { serves = ['wf'], ...own }] of Object.entries(machines)) m2.mergeSnap(status({ id: host, ips: [host], servedWorkflows: serves.map(id => ({ id, name: id })), accessLocked: !!own.locked }), host, 'beacon');
        await soon();
        return JSON.parse(JSON.stringify(m2.__cards));
    };
    const form = { parameters: [
        { key: 'seed', type: 'number', label: 'Seed', order: 0 }, { key: 'off', type: 'image', label: 'Hidden', enabled: false, order: 1 },
        { key: 'style', type: 'image', label: 'Optional: Style', required: false, order: 2 }, { key: 'negative', type: 'textarea', label: 'Negative prompt', order: 3 },
        { key: 'words', type: 'textarea', label: 'What to change \u2014 in a sentence', required: true, order: 5 }, { key: 'photo', type: 'image', label: 'Picture to edit (any size)', order: 4 }
    ] };
    const made = (over) => ({ id: 'e1', status: 'completed', user_id: 'examples', workflow_id: 'wf', time_slot: 5, prompt: 'p', batch_label: 'Look at the sky.', params: { photo: 'comfyq_session__0_1__in.png', style: '../../config.json', words: 'make it blue', seed: 4 }, outputs: [{ type: 'output', filename: 'out.png' }, { type: 'text', text: 'the prompt it wrote' }], ...over });

    await test('cards: those of an older server are put together from its forms and its own examples', async () => {
        const jobs = { jobs: [made({ id: 'ana', user_id: 'Ana', params: { photo: 'comfyq_ana.png', words: 'my sister' }, outputs: [{ type: 'output', filename: 'ana.png' }] }), made({ id: 'e0', speciality: 'uxui', batch_label: 'of a field' }), made(), made({ id: 'e2', batch_label: 'later' })] };
        const { '10.0.0.1': [c] } = await fleetOf({ '10.0.0.1': { '/workflows/wf/parameters': form, '/jobs?': jobs } });
        assert.deepStrictEqual(c.needs.map(n => [n.key, n.kind, n.label, n.required]), [['photo', 'image', 'Picture to edit', true], ['words', 'text', 'What to change', true], ['style', 'image', 'Style', false]]);
        assert.deepStrictEqual(c.gets, [{ kind: 'image', label: '' }]);
        assert.deepStrictEqual(c.example, { caption: 'Look at the sky.', needs: [{ kind: 'image', file: 'comfyq_session__0_1__in.png', text: '', key: 'photo', from: 'input' }, { kind: 'text', file: null, text: 'make it blue', key: 'words', from: 'input' }], gets: [{ kind: 'image', file: 'out.png', text: '', key: 'e1:0', from: 'output' }] });
        assert.ok(!/ana|sister/i.test(JSON.stringify(c)), "something of a person's job is shown");
        // Before the name was kept for the examples anybody could book under it: what they uploaded has a time in its name.
        const uploaded = await fleetOf({ '10.0.0.1': { '/workflows/wf/parameters': form, '/jobs?': { jobs: [made({ params: { photo: 'comfyq_session__1790000000000_1__my sister.png', words: 'w' } })] } } });
        assert.ok(!/sister/.test(JSON.stringify(uploaded['10.0.0.1'])), "a person's upload is shown as an example");
        const words = await fleetOf({ '10.0.0.1': { '/jobs?': { jobs: [made({ outputs: [{ type: 'text', text: 'A cat.' }] })] } } });
        assert.deepStrictEqual([words['10.0.0.1'][0].example.gets.map(x => x.text), words['10.0.0.1'][0].gets], [['A cat.'], [{ kind: 'text', label: '' }]]);
    });

    await test('cards: one with nothing to look at shows the same card made on another machine', async () => {
        const needs = [{ key: 'photo', kind: 'image' }], out = (file, over) => ({ caption: file, needs: [], gets: [{ file, ...over }] });
        const own = (id, example = null) => ({ id, ingredients: { needs, gets: [{ kind: 'image', label: 'A picture' }] }, example });
        const pool = { jobs: [made({ workflow_id: 'bare' }), made({ id: 'e5', workflow_id: 'mine', outputs: [{ type: 'output', filename: 'theirs.png' }] })] };
        const got = await fleetOf({
            '10.0.0.1': { serves: ['mine', 'bare', 'chair', 'none'], '/federation/cards': { cards: [own('mine', out('mine.png')), own('bare'), own('chair', out('chair.glb')), own('none')] } },
            '10.0.0.2': { serves: ['chair'], '/federation/cards': { cards: [own('chair', out('chair2.glb', { still: { file: 'comfyq_stills/c.webp' } }))] }, '/jobs?': pool },
        });
        const say = ({ example: e }) => e && [e.at, e.gets[0].still || e.gets[0].file, e.needs.map(n => n.file).join()];
        assert.deepStrictEqual(got['10.0.0.1'].map(say), [[undefined, 'mine.png', ''], ['10.0.0.2', 'out.png', 'comfyq_session__0_1__in.png'], ['10.0.0.2', 'comfyq_stills/c.webp', ''], null]);
        assert.deepStrictEqual(got['10.0.0.2'].map(say), [[undefined, 'comfyq_stills/c.webp', '']]);
        // A server that says itself that a card has no example has looked: its files are gone.
        const gone = await fleetOf({ '10.0.0.1': { '/federation/cards': { cards: [own('wf')] }, '/jobs?': { jobs: [made()] } }, '10.0.0.2': { serves: ['wf'], '/federation/cards': { cards: [own('wf')] } } });
        assert.deepStrictEqual([gone['10.0.0.1'][0].example, gone['10.0.0.2'][0].example], [null, null], 'an example whose files are gone is shown from the history');
        // One that asks for its password would give no file.
        const locked = await fleetOf({ '10.0.0.1': { '/federation/cards': { cards: [own('wf')] } }, '10.0.0.2': { locked: true, serves: ['x'], '/federation/cards': { cards: [own('x')] }, '/jobs?': { jobs: [made()] } } });
        assert.strictEqual(locked['10.0.0.1'][0].example, null);
    });

    await test('cards: a question that came to nothing takes nothing away and is asked again in a minute; an hour later the examples are read anew', async () => {
        const m2 = loadMain(), asked = [];
        let cards = { status: 200, json: { cards: [{ id: 'wf', title: 'T' }] } }, jobs = { status: 200, json: { jobs: [made()] } }, forms = { status: 200, json: form };
        m2.getJson = async (host, port, url) => { asked.push(url); return url === '/federation/cards' ? cards : url.startsWith('/jobs') ? jobs : forms; };
        listOf(m2);
        let clock = 0;                                                        // it announces itself every five seconds
        const at = async (now, over) => { asked.length = 0; for (; clock < now; clock += 5000) { m2.__now = clock; m2.mergeSnap(status(over), '10.10.17.9', 'beacon'); } m2.__now = now; m2.mergeSnap(status(over), '10.10.17.9', 'beacon'); await soon(0); return asked.length; };
        const title = () => m2.__cards.real[0].title, example = () => (m2.__cards.real[0].example || {}).caption;
        assert.deepStrictEqual([await at(0), title()], [2, 'T']);
        cards = { status: 503, json: null };
        assert.deepStrictEqual([await at(3_500_000), await at(3_700_000), title()], [0, 1, 'T'], 'busy is taken for old');
        assert.deepStrictEqual([await at(3_730_000), await at(3_765_000)], [0, 1]);
        cards = { status: 404, json: null };                                 // an older server took its place
        assert.deepStrictEqual([await at(3_830_000), title(), example()], [3, '', 'Look at the sky.']);
        jobs = { status: 0, json: null }; forms = { status: 500, json: null };
        await at(4_500_000);
        assert.deepStrictEqual([example(), m2.__cards.real[0].needs.length], ['Look at the sky.', 3], 'a silence emptied the card');
        assert.deepStrictEqual([await at(4_530_000), await at(4_565_000)], [0, 3]);
        // Served again after the admin had it: what it has to show may be another.
        jobs = { status: 200, json: { jobs: [] } };
        assert.ok(await at(4_570_000, { mode: 'admin' }) > 0 && await at(4_575_000) > 0);
        assert.strictEqual(example(), undefined);
    });

    await test('cards: an example lent by a machine that leaves, or goes to its admin, is taken back', async () => {
        const m2 = loadMain();
        m2.getJson = async (host, port, url) => (url === '/federation/cards' ? { status: 200, json: { cards: [{ id: 'wf', example: host === '10.0.0.2' ? { caption: 'lent', needs: [], gets: [{ kind: 'image', file: 'a.png' }] } : null }] } } : { status: 200, json: { jobs: [] } });
        listOf(m2);
        const here = (host, over) => m2.mergeSnap(status({ id: host, ips: [host], ...over }), host, 'beacon');
        const shown = () => JSON.parse(JSON.stringify((m2.__cards['10.0.0.1'][0].example || {}).at || ''));
        here('10.0.0.1'); here('10.0.0.2');
        await soon(0);
        assert.strictEqual(shown(), '10.0.0.2');
        here('10.0.0.2', { mode: 'admin' });
        await soon(0);
        assert.strictEqual(shown(), '', 'a machine in admin mode gives no file');
        here('10.0.0.2', { mode: 'student' });
        await soon(0);
        assert.strictEqual(shown(), '10.0.0.2');
    });

    await test('whatever a machine sends, an object that cannot be read as words stops nothing', () => {
        const m2 = loadMain(), bad = vm.runInContext(`parseJson('{"toString":5,"valueOf":{},"a":1}')`, m2);
        assert.ok(`${bad}` && Number.isNaN(Number(bad)) && bad.a === 1);
        const source = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/const parseJson[^\n]*/, '');
        assert.deepStrictEqual(source.match(/.*JSON\.parse\(.*/g).filter(l => !/readFileSync/.test(l)), [], 'something from the network is read without it');
    });

    await test('cards: an answer for what a machine served before does not replace the new one', async () => {
        const m2 = loadMain(), late = [];
        m2.getJson = (host, port, url) => (url === '/federation/cards' ? Promise.resolve({ status: 404, json: null }) : new Promise((ok) => { late.push(() => ok({ status: 200, json: url.startsWith('/jobs') ? { jobs: [] } : form })); }));
        listOf(m2);
        m2.mergeSnap(status({ servedWorkflows: [{ id: 'first' }] }), '10.10.17.9', 'beacon');
        await soon(0);
        m2.mergeSnap(status({ servedWorkflows: [{ id: 'second' }] }), '10.10.17.9', 'beacon');
        await soon(0);
        const [a, b, c, d] = late;
        c(); d(); await soon(0);
        a(); b(); await soon(0);
        assert.strictEqual(m2.__cards.real[0].id, 'second');
    });

    // A machine's /jobs, as the server answers it: the oldest first, `limit` rows.
    const jobsOf = (rows, asked = []) => async (url) => {
        asked.push(url);
        const q = new URL(url, 'http://x').searchParams, n = (k, none) => Number(q.get(k) ?? none);
        return { status: 200, json: { jobs: rows.filter(j => j.time_slot >= n('since', 0) && j.time_slot <= n('until', Infinity)).sort((a, b) => a.time_slot - b.time_slot).slice(0, n('limit', 1000)) } };
    };
    const DAY = 86_400_000, NOW = 1000 * DAY;
    const row = (i, ago, over = {}) => ({ id: `j${i}`, status: 'completed', time_slot: NOW - ago, finished_at: NOW - ago + 1000, user_id: 'Ana', prompt: 'p', workflow_id: 'wf', outputs: [{ kind: 'image', type: 'output', filename: `r${i}.png`, sizeBytes: 5 }], ...over });
    const reads = async (ask, recent) => { const m2 = loadMain(); m2.__now = NOW; return JSON.parse(JSON.stringify(await m2.readJobs(ask, recent))); };

    await test('results: a card met for the first time is asked its name, one that left the library only once', async () => {
        const m2 = loadMain(), asked = [];
        let rows = [row(1, 5)], library = [{ id: 'wf', title: 'Make a picture', name: 'FLUX.3' }];
        m2.__now = NOW;
        m2.mergeSnap(status(), '10.10.17.9', 'beacon');
        m2.getJson = async (host, port, url) => { if (url === '/workflows') { asked.push(url); return { status: 200, json: { workflows: library } }; } return jobsOf(rows)(url); };
        const titles = async () => [(await m2.readResults('real', true)).items.map(i => i.title).join(), asked.length];
        assert.deepStrictEqual([await titles(), await titles()], [['Make a picture', 1], ['Make a picture', 1]]);
        rows = [row(2, 4, { workflow_id: 'new_card' }), row(3, 6, { workflow_id: 'gone' })];
        library = [{ id: 'new_card', title: 'Make a film', name: 'Wan' }];
        assert.deepStrictEqual([await titles(), await titles()], [['Make a film,gone', 2], ['Make a film,gone', 2]]);
    });

    await test('results: the newest are read, however many there are, in a bounded number of questions', async () => {
        const asked = [];
        const many = await reads(jobsOf(Array.from({ length: 30_000 }, (_, i) => row(i, i * DAY / 50)), asked));
        assert.deepStrictEqual([many.items[0].file, many.items[1999].file, many.items.length, many.whole], ['r0.png', 'r1999.png', 2000, false]);
        assert.ok(asked.length <= 40, `${asked.length} questions`);
        const few = await reads(jobsOf([row(1, 5), row(2, 3 * DAY), row(3, 900 * DAY)]));
        assert.deepStrictEqual([few.items.map(i => i.file), few.whole], [['r1.png', 'r2.png', 'r3.png'], true]);
        const today = await reads(jobsOf([row(1, 5), row(2, 3 * DAY)]), true);
        assert.deepStrictEqual([today.items.map(i => i.file), today.from], [['r1.png'], NOW - DAY]);
        const stuck = [];                                       // one that gives the same full page for ever
        await reads(async (url) => { stuck.push(url); return { status: 200, json: { jobs: Array.from({ length: 500 }, (_, i) => row(i, i, { time_slot: Number(new URL(url, 'http://x').searchParams.get('since')) + 1 })) } }; });
        assert.ok(stuck.length <= 40);
    });

    await test('gallery: words a card shows and saves in a file are one result, with both', async () => {
        const words = (nodeId, text) => ({ type: 'text', nodeId, text }), saved = (nodeId, filename) => ({ type: 'output', nodeId, filename });
        const got = await reads(jobsOf([row(1, 5, { outputs: [saved('3', 'film.mp4'), saved('5', 'said.txt'), words('5', 'Good morning.'), words('6', 'a prompt'), saved('7', 'other.txt'), words('3', 'about the film')] })]));
        assert.deepStrictEqual(got.items.map(it => [it.key, it.file, it.text]), [['j1:0', 'film.mp4', ''], ['j1:1', 'said.txt', 'Good morning.'], ['j1:3', null, 'a prompt'], ['j1:4', 'other.txt', ''], ['j1:5', null, 'about the film']]);
    });

    await test('results: a file somebody uploaded is never passed on, nor anything else of the job', async () => {
        const { items } = await reads(jobsOf([row(1, 5, {
            params: { image: 'comfyq_face.png' }, input_files: [{ name: 'face.png' }], error: 'x',
            outputs: [{ type: 'input', filename: 'comfyq_face.png' }, { type: 'output', filename: 'ok.png', url: 'http://evil.example' }, { type: 'output', filename: '../../config.json' }, { type: 'text', text: ' words ' }, null, 7]
        }), row(2, 6, { status: 'failed' }), row(3, 7, { id: '"><img>' }), row(4, 8, { outputs: 'x', user_id: 9 })]));
        assert.deepStrictEqual(items.map(i => [i.kind, i.file, i.text]), [['image', 'ok.png', ''], ['text', null, 'words']]);
        assert.ok(!/face|evil|config/.test(JSON.stringify(items)), JSON.stringify(items));
    });

    await test('results: the speciality and the caption of an example are kept, those of a booking are not', async () => {
        const ex = (i, over) => row(i, i, { user_id: 'examples', batch_label: 'Look at the light.', ...over });
        const { items } = await reads(jobsOf([ex(1, { speciality: 'graphic-motion' }), ex(2, { speciality: null }), ex(3, { speciality: '"><img>' }), ex(4, { speciality: ['uxui'] }), ex(5, { batch_label: { a: 1 } }), row(6, 6, { speciality: 'uxui', batch_label: 'my batch' })]));
        assert.deepStrictEqual(items.map(i => [i.example, i.speciality, i.caption]), [[true, 'graphic-motion', 'Look at the light.'], ...Array(3).fill([true, '', 'Look at the light.']), [true, '', ''], [false, '', '']]);
    });

    await test('results: the 3D model of an example has its picture, one of a person has the 3D sign', async () => {
        const model = { outputs: [{ type: 'output', filename: '3d/a b.glb' }, { type: 'output', filename: 'a.spz' }] };
        const { items } = await reads(jobsOf([row(1, 1, { user_id: 'examples', ...model }), row(2, 2, model)]));
        assert.deepStrictEqual(items.map(i => [i.example, i.file, i.still]), [[true, '3d/a b.glb', 'comfyq_stills/a b.glb.webp'], [true, 'a.spz', undefined], [false, '3d/a b.glb', undefined], [false, 'a.spz', undefined]]);
        const g = openPage(), [drawn, , sign] = items.map(it => g.ctx.tileHtml(it, serving({ ...seenAt })));
        assert.ok(/<img class="m"[^>]*comfyq_stills\/a%20b\.glb\.webp/.test(drawn) && />3D</.test(drawn), drawn);
        assert.ok(!/<img/.test(sign) && /m-none/.test(sign), sign);
    });

    await test('results: a machine with a password, one being set up and one that is silent are told apart', async () => {
        const states = [];
        for (const status of [401, 404, 0, 500]) states.push((await reads(async () => ({ status, json: null }))).state);
        assert.deepStrictEqual(states, ['locked', 'none', 'silent', 'silent']);
        assert.strictEqual((await reads(async () => ({ status: 200, json: { jobs: 'x' } }))).state, 'silent');
        const m2 = loadMain();
        assert.strictEqual((await m2.__seen.ipc['read-results'](null, 'nobody', false)).state, 'silent');
        // The names of the cards come from the machine's library, asked once.
        const asked = [];
        m2.mergeSnap(status(), '10.10.17.9', 'beacon');
        m2.getJson = async (_h, _p, url) => { asked.push(url.split('?')[0]); return url === '/workflows' ? { status: 200, json: { workflows: [{ id: 'wf', name: 'FLUX.3', title: 'Make a picture' }] } } : { status: 200, json: { jobs: [row(1, NOW - 5)] } }; };
        const got = await m2.__seen.ipc['read-results'](null, 'real', true);
        await m2.__seen.ipc['read-results'](null, 'real', true);
        assert.deepStrictEqual([got.items[0].title, got.items[0].model, asked.filter(u => u === '/workflows').length], ['Make a picture', 'FLUX.3', 1]);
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
        assert.deepStrictEqual([...(m2.__peers.staticLive || [])], ['192.168.9.9'], 'an added machine that answered is not said to');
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
