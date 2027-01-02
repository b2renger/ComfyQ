// ComfyQ Fleet Monitor — Electron main process.
//
// Finds ComfyQ machines and merges them into one list, discovered three ways:
//   1. UDP status beacons (multicast + broadcast) — zero-config on friendly LANs.
//   2. IP-range scan — unicast GET http://<ip>:3000/federation/self across every
//      real local subnet PLUS any seeded/configured extra ranges. This is what
//      finds machines on managed/school Wi-Fi that blocks broadcast/multicast,
//      and servers that live on a different subnet than the client.
//   3. Manually added machines (a machine on another network).
// Peer map + expiry live here; the list is pushed to the renderer over IPC.

const { app, BrowserWindow, ipcMain, shell, clipboard, session, powerMonitor } = require('electron');
const dgram = require('dgram');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');

const GROUP = process.env.COMFYQ_FED_GROUP || '239.255.42.99';
const PORT = Number(process.env.COMFYQ_FED_PORT || 41999);
const DEFAULT_API_PORT = 3000;
const DEFAULT_UI_PORT = 5173;

const POLL_MS = 5_000;          // refresh known machines (added + discovered)
const SCAN_MS = 60_000;         // full range sweep cadence
const SCAN_CONCURRENCY = 48;
const SCAN_TIMEOUT_MS = 1500;   // silence on a probe
const ANSWER_MS = 5000;         // a whole answer, however slowly it trickles in
const MAX_SCAN_HOSTS = 4096;    // safety cap on a single sweep
const DISCOVERED_TTL = 90_000;  // stop polling an auto-found host unseen this long

const STALE_MS = 30_000;
const DROP_MS = 120_000;
const MAX_PEERS = 256;          // cards kept; a flood of made-up machines stops there
const ADDED_DROP_MS = 600_000; // a manually added machine stays listed (as "not responding") longer, but not forever

const RESULTS_MAX = 2000;       // the Gallery keeps the newest results of a machine
const JOBS_PAGE = 500;
const JOBS_ASKS = 40;           // questions for one machine's results, however it answers
const DAY_MS = 86_400_000;
const JOBS_SPANS = [1, 7, 30, 120, 400, Infinity];   // days back, see readJobs()
const LONG_LIST = { silenceMs: 8000, wholeMs: 30_000, maxBytes: 24_000_000 };   // getJson() for a machine's jobs

let win = null;
let autoUpdater = null;          // electron-updater, lazily loaded (see initAutoUpdater)
const RELEASES_URL = 'https://github.com/b2renger/ComfyQ/releases/latest';
let socket = null;
let socketError = null;
const joined = new Set();        // local addresses the beacon group is joined on
const peers = new Map();         // id -> { snap, host, hostSeen, lastSeen, source, entry, kept }
const answered = new Map();      // an added machine as typed -> when it last answered
const discovered = new Map();    // host -> lastResponseTs
let scanning = false;
let scanAgain = false;           // the ranges changed during a sweep: start over
let scanChecked = 0, scanTotal = 0;

// ---- persisted settings ----
let staticPeers = [];
let autoScan = true;
let scanRange = null;            // optional user/extra override range: { base:"10.10", third:[16,17], fourth:[1,254] }
let scanRanges = [];             // extra ranges seeded from fleet-config.json ("scanRanges")
let cfgFile = null;
let userName = null;             // whose results are "Mine": null = never asked, '' = left for later

// Extra subnet(s) EVERY install scans on top of its own local subnet(s), so a
// client on a different network (e.g. an "asus" router hanging off the main LAN)
// still finds the ComfyQ servers it can't reach by broadcast. Deployment-specific:
// this default spans the teaching lab's server subnets, 10.10.14.x → 10.10.18.x
// (the rigs don't all sit on the old 10.10.16.0/23 any more). That's 5 × 254 =
// 1270 probes on top of the local subnet — well under MAX_SCAN_HOSTS, and a
// sweep at 48-way concurrency still finishes inside the 60s SCAN_MS cadence
// (and scanRange_sweep() skips a tick while one is already running anyway).
// Add to it per machine with COMFYQ_FED_SCAN (comma-separated CIDRs/ranges) or a
// "scanRanges" array in fleet-config.json (both are appended in extraRanges();
// neither removes this default — edit this list to change it).
const DEFAULT_EXTRA_SCAN = ['10.10.14-18.1-254'];

// Adapter names we never derive a scan range from: Hyper-V/WSL "Default Switch",
// VM/VPN/container virtuals. Their subnets (e.g. 172.19.240.1/20) are dead ends
// that otherwise hijack the auto range and crowd out the real LAN — the cause of
// machines intermittently not showing up.
const VIRTUAL_IFACE_RX = /(vethernet|default switch|wsl|hyper-v|vmware|virtualbox|vbox|loopback|pseudo|tailscale|zerotier|docker|tap-|tun-)/i;

function localIPv4s() {
    const out = [], all = [];
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
        const virtual = VIRTUAL_IFACE_RX.test(name);
        for (const i of ifs[name] || []) {
            if (i.family !== 'IPv4' || i.internal) continue;
            const rec = { address: i.address, netmask: i.netmask, name };
            all.push(rec);
            if (!virtual) out.push(rec);
        }
    }
    // If everything looked virtual (unusual), fall back to all so we don't go blind.
    return out.length ? out : all;
}

// Derive a scan range {base, third[], fourth[]} covering an interface's whole subnet.
function rangeFromInterface(me) {
    const o = me.address.split('.').map(Number);
    const m = me.netmask.split('.').map(Number);
    const net = o.map((x, i) => x & m[i]);
    const bc = o.map((x, i) => (x & m[i]) | (~m[i] & 255));
    return { base: `${o[0]}.${o[1]}`, third: [net[2], bc[2]], fourth: [Math.max(1, net[3]), Math.min(254, bc[3] || 254)] };
}

// One range per real local interface — the machine scans every subnet it's on.
function localRanges() { return localIPv4s().map(rangeFromInterface); }

// A single representative local range (first real interface) for the UI editor.
function defaultRange() {
    const me = localIPv4s()[0];
    return me ? rangeFromInterface(me) : { base: '192.168', third: [1, 1], fourth: [1, 254] };
}

// { base: "10.10", third: [16, 17], fourth: [1, 254] }, whole and in bounds, or null.
// A saved range with a part missing made every update of the list throw.
function rangeObject(r) {
    const base = String((r && r.base) || '').replace(/\s+/g, '').replace(/\.+$/, '');
    const octet = (n) => Number.isInteger(n) && n >= 0 && n <= 255;
    const pair = (a) => Array.isArray(a) && a.length === 2 && a.map(Number).every(octet);
    if (!/^\d{1,3}\.\d{1,3}$/.test(base) || !base.split('.').map(Number).every(octet) || !pair(r.third) || !pair(r.fourth)) return null;
    return { base, third: r.third.map(Number), fourth: r.fourth.map(Number) };
}

// Parse "10.10.16.0/23", "10.10.16-17.1-254", or "10.10.16.x" → {base, third, fourth}.
function parseRangeSpec(spec) {
    if (spec && typeof spec === 'object') return rangeObject(spec);
    const s = String(spec || '').trim();
    let m = s.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/);
    if (m) {
        const o = m.slice(1, 5).map(Number);
        const bits = Math.max(0, Math.min(32, Number(m[5])));
        const mask = [0, 1, 2, 3].map((i) => (0xff << (8 - Math.max(0, Math.min(8, bits - i * 8)))) & 0xff);
        const net = o.map((x, i) => x & mask[i]);
        const bc = o.map((x, i) => (x & mask[i]) | (~mask[i] & 255));
        return { base: `${net[0]}.${net[1]}`, third: [net[2], bc[2]], fourth: [Math.max(1, net[3]), Math.min(254, bc[3] || 254)] };
    }
    m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-(\d+))?\.(?:(\d+)(?:-(\d+))?|x|\*)$/i);
    if (m) {
        const t0 = Number(m[3]), t1 = m[4] != null ? Number(m[4]) : t0;
        const f0 = m[5] != null ? Number(m[5]) : 1;
        const f1 = m[6] != null ? Number(m[6]) : (m[5] != null ? Number(m[5]) : 254);
        return { base: `${m[1]}.${m[2]}`, third: [t0, t1], fourth: [f0, f1] };
    }
    return null;
}

// All extra ranges scanned on top of the local subnets: built-in deployment
// default + COMFYQ_FED_SCAN env + fleet-config.json "scanRanges".
function extraRanges() {
    const specs = [...DEFAULT_EXTRA_SCAN, ...(process.env.COMFYQ_FED_SCAN || '').split(','), ...scanRanges];
    const out = [];
    for (const s of specs) { const r = parseRangeSpec(s); if (r) out.push(r); }
    return out;
}

function loadConfig() {
    try {
        cfgFile = path.join(app.getPath('userData'), 'fleet-config.json');
        if (fs.existsSync(cfgFile)) {
            // (without the mark Notepad may put at the start of the file)
            const c = JSON.parse(fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, ''));
            if (Array.isArray(c.staticPeers)) staticPeers = [...new Set(c.staticPeers.map(s => normaliseHost(s)).filter(Boolean))];
            if (typeof c.autoScan === 'boolean') autoScan = c.autoScan;
            if (c.scanRange) scanRange = rangeObject(c.scanRange);
            if (Array.isArray(c.scanRanges)) scanRanges = c.scanRanges.map(parseRangeSpec).filter(Boolean);
            if (typeof c.name === 'string') userName = checkName(c.name).name || '';
        }
    } catch (e) {
        // Unreadable: start with the defaults, but keep the file, which holds the
        // machines somebody added; the next change would have written over it.
        console.warn('[FleetMonitor] fleet-config.json cannot be read, kept as .bak:', e.message);
        try { fs.copyFileSync(cfgFile, `${cfgFile}.bak`); } catch { /* best effort */ }
    }
    const env = (process.env.COMFYQ_FED_PEERS || '').split(',').map(s => normaliseHost(s)).filter(Boolean);
    for (const h of env) if (!staticPeers.includes(h)) staticPeers.push(h);
}
function saveConfig() {
    // Written beside, then moved over: a computer switched off halfway keeps the old one.
    try {
        if (!cfgFile) return;
        fs.writeFileSync(`${cfgFile}.tmp`, JSON.stringify({ staticPeers, autoScan, scanRange, scanRanges, name: userName }, null, 2));
        fs.renameSync(`${cfgFile}.tmp`, cfgFile);
    }
    catch (e) { console.warn('[FleetMonitor] could not save config:', e.message); }
}

// ---- the name of the person ----
// Somebody gives their name once, here. Every ComfyQ page opened in a tab books under it,
// and the Gallery finds their results by it. The same rules as on the page
// (client/src/components/UsernameModal.jsx): ComfyQ's own two names are refused.
function checkName(text) {
    const name = typeof text === 'string' ? text.trim() : '';
    if (!name || name.length > 80) return { ok: false, error: name ? 'This name is too long.' : 'Type your name.' };      // (80: what is kept of a job's)
    if (['examples', 'storyboard'].includes(name.toLowerCase())) return { ok: false, error: `"${name}" is reserved for ComfyQ's own jobs. Choose another name.` };
    return { ok: true, name };
}
// `text` null: not now. Discovery does not ask again by itself. `from`: 'page' when it was typed in a tab.
function setName(text, from = '') {
    const got = text === null ? { ok: true, name: userName || '' } : checkName(text);
    if (got.ok) { userName = got.name; saveConfig(); pushName(from); }
    return got;
}
function pushName(from = '') {
    if (win && !win.isDestroyed()) win.webContents.send('name', { name: userName || '', asked: userName !== null, from });
}

// Every version of the page keeps the name in its localStorage, by address. It is written
// there as soon as the page arrives in the tab, before its scripts read it; a page that was
// quicker is loaded once more.
// ★ The name can be changed in the page ("Not you?", for the next person at a shared
// computer). It is then theirs for the rest as well: written over, it would book and delete
// under the name of the person before them. So it is looked at every second, and a page
// where it was changed or taken away is never written over.
const tabNames = new Map();      // tab -> { origin, name: the one in its page when last looked at, busy }
async function lookAtName(tab, arrived) {
    const old = tabNames.get(tab);
    if (!arrived && (!old || old.busy)) return;
    const origin = (() => { try { return new URL(tab.getURL()).origin; } catch { return ''; } })();
    const known = old && old.origin === origin ? old.name : undefined;      // another address keeps a name of its own
    const seen = { origin, name: known, busy: true };
    tabNames.set(tab, seen);
    try {
        const now = await tab.mainFrame.executeJavaScript(`(() => {
            const { write, known } = ${JSON.stringify({ write: arrived ? userName : '', known })}, key = 'comfyq_username';
            const had = localStorage.getItem(key) || '';
            if (!write || had === write || (known !== undefined && had !== known)) return had;
            localStorage.setItem(key, write);
            if (document.readyState !== 'loading') location.reload();
            return write;
        })()`);
        if (typeof now !== 'string') return;
        if (now || !known) seen.name = now;               // taken away: what it was stays, so that it is not put back
        if (now && now !== userName && (known === undefined ? !userName : now !== known)) setName(now, 'page');
    } catch { /* no page there: it did not load, or it is leaving */ }
    finally { seen.busy = false; }
}

// What somebody types to add a machine → "host" or "host:port", or null. They paste
// the page's address as often as not (http://10.10.16.174:5173/user): the page's
// port stands for the machine's, which is the one that answers.
function normaliseHost(text) {
    const m = /^\s*(?:https?:\/\/)?([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?(?:[/?#]\S*)?\s*$/i.exec(String(text || ''));
    if (!m) return null;
    const port = m[2] ? Number(m[2]) : DEFAULT_API_PORT;
    if (port < 1 || port > 65535) return null;
    if (/^[\d.]+$/.test(m[1]) && !isIPv4(m[1])) return null;       // "10.10.16" is no address
    return port === DEFAULT_API_PORT || port === DEFAULT_UI_PORT ? m[1] : `${m[1]}:${port}`;
}

function parseHost(entry) {
    const [host, port] = String(entry).split(':');
    return { host: host.trim(), port: Number(port) || DEFAULT_API_PORT };
}

// The part of an interface's subnet that shares its third octet: its own /24
// (or the whole subnet when that is smaller than a /24).
function ownSliceFromInterface(me) {
    const r = rangeFromInterface(me);
    const t = Number(me.address.split('.')[2]);
    return { ...r, third: [t, t] };
}

// Candidate IPs to probe, de-duplicated (own IPs excluded) and capped at
// MAX_SCAN_HOSTS, in this order:
//   1. the /24 around each local address — always probed, whatever else is set;
//   2. the user's Search range;
//   3. the seeded extra ranges (built-in default, COMFYQ_FED_SCAN, scanRanges);
//   4. the rest of each local subnet.
// A list past the cap is cut short at its end, so the order decides what a
// sweep loses: a /20 or wider local network no longer pushes the explicit
// ranges out, and a huge Search range no longer pushes out the machine's own
// /24. What can be cut is the far part of a big local subnet, or of an
// oversized Search range.
function scanCandidates() {
    const mine = new Set(localIPv4s().map(i => i.address));
    const set = new Set();
    const ranges = [
        ...localIPv4s().map(ownSliceFromInterface),
        ...(scanRange ? [scanRange] : []),
        ...extraRanges(),
        ...localRanges()
    ];
    for (const r of ranges) {
        const [t0, t1] = r.third, [f0, f1] = r.fourth;
        for (let t = Math.min(t0, t1); t <= Math.max(t0, t1); t++) {
            for (let f = Math.min(f0, f1); f <= Math.max(f0, f1); f++) {
                const ip = `${r.base}.${t}.${f}`;
                if (!mine.has(ip)) set.add(ip);
                if (set.size >= MAX_SCAN_HOSTS) return [...set];
            }
        }
    }
    return [...set];
}

// How this app names itself when it looks at a machine by itself (its lists, its pictures),
// so that the machine does not take that for a person at work (server/index.js, activity).
// The pages in the tabs keep the browser's own name: there, somebody is.
const OWN_AGENT = 'ComfyQ-Discovery';

// What a machine sends, read. An object in it can have a `toString` that is no function: every
// Number() and every `${}` made of it throws then. Left out here, once, for all that follows.
const parseJson = (text) => JSON.parse(text, (k, v) => (k === 'toString' || k === 'valueOf' ? undefined : v));

// One JSON answer of a machine: { status, json, from }, with status 0 when none came
// whole. Three limits: silence, the whole time, the size.
function getJson(host, port, path, { silenceMs = ANSWER_MS, wholeMs = ANSWER_MS, maxBytes = 1_000_000, method = 'GET' } = {}) {
    return new Promise((settle) => {
        let deadline = null;
        const resolve = (status, json = null, from = host) => { clearTimeout(deadline); settle({ status, json, from }); };
        // IPv4, as machines announce themselves: "localhost" and a name then give the address the machine is heard at.
        const req = http.request({ host, port, path, method, family: 4, timeout: silenceMs, headers: { 'User-Agent': OWN_AGENT } }, (res) => {
            if (res.statusCode !== 200 || method === 'HEAD') { res.resume(); return resolve(res.statusCode); }
            const from = String(res.socket.remoteAddress || '').replace(/^::ffff:/, '');
            let b = '';
            res.setEncoding('utf8');     // an accent cut between two packets stays whole
            res.on('data', (c) => { b += c; if (b.length > maxBytes) req.destroy(); });
            res.on('end', () => { try { resolve(200, parseJson(b), from); } catch { resolve(0); } });
        });
        // `timeout` counts silence only: an answer sent one letter at a time never
        // ended, and the search stayed "searching".
        deadline = setTimeout(() => req.destroy(), wholeMs);
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(0));
        // A response cut off after its headers (body over the limit, an idle stall
        // past the timeout, a dropped connection) ends with 'close' and no
        // 'end' or 'error' — without this the probe never settled and the
        // sweep stayed "searching" until the app restarted. On a normal reply
        // 'close' comes after 'end', and a second resolve() is a no-op.
        req.on('close', () => resolve(0));
        req.end();
    });
}

async function fetchSelf(host, port, timeoutMs) {
    const { json: s, from } = await getJson(host, port, '/federation/self', { silenceMs: timeoutMs });
    // The address that answered: a machine added by its name is known by it.
    return s && s.v != null ? { ...s, _from: isIPv4(from) ? from : host } : null;
}

const isIPv4 = (s) => typeof s === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split('.').every(n => Number(n) <= 255);

// ★ What another device says is data, not instructions. Any laptop can send a
// status, and the card's link is built from it: a `uiPort` of "5173@evil.example"
// sent the click, and the copied student link, to another site, and one empty entry
// in a list stopped the whole page (review of 2026-12-30). Read here, once, into the
// shape the page draws; null for something that is no status.
function cleanSnap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.v == null) return null;
    const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : null);
    const list = (x, max) => (Array.isArray(x) ? x.filter(obj).slice(0, max) : undefined);
    const port = (x, usual) => { const n = Number(x); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : usual; };
    const jobs = obj(raw.jobs) || {};
    const { _from, ...snap } = raw;
    return {
        ...snap,
        id: typeof raw.id === 'string' && /^[\w.-]{1,64}$/.test(raw.id) ? raw.id : '',
        name: typeof raw.name === 'string' ? raw.name.slice(0, 120) : '',
        hostname: typeof raw.hostname === 'string' ? raw.hostname.slice(0, 120) : '',
        ips: (Array.isArray(raw.ips) ? raw.ips : []).filter(isIPv4).slice(0, 16),
        uiPort: port(raw.uiPort, DEFAULT_UI_PORT),
        apiPort: port(raw.apiPort, DEFAULT_API_PORT),
        comfy: obj(raw.comfy), usage: obj(raw.usage), activeWorkflow: obj(raw.activeWorkflow),
        servedWorkflows: list(raw.servedWorkflows, 32),
        jobs: { ...jobs, running: obj(jobs.running), scheduled: list(jobs.scheduled, 200) || [], runningAll: list(jobs.runningAll, 32) },
    };
}

// ---- what a machine shows: its cards, and the results made on it ----
// Read like a status: into a fixed shape, every text cut, nothing else let through. A
// picture is a file NAME here, never an address; the page adds the address the machine
// was heard from (`_media`), and mediaAllowed() stops anything else.
const objects = (x, max) => (Array.isArray(x) ? x.filter(o => o && typeof o === 'object').slice(0, max) : []);
const words = (x, max) => (typeof x === 'string' ? x.slice(0, max) : '');
const seconds = (x) => (typeof x === 'number' && x > 0 && x < 1e6 ? x : null);
const cardId = (x) => (typeof x === 'string' && /^[\w.-]{1,160}$/.test(x) ? x : '');

// "3d/chair~v2_00001_.glb": plain names, a folder allowed (ComfyQ folds one into a
// result's name), never a way up or out. Null for anything else.
function fileName(x) {
    const part = '[\\w~-][\\w~. ()+,@=-]*';
    return typeof x === 'string' && x.length <= 300 && new RegExp(`^${part}(/${part})*$`).test(x) ? x : null;
}

// What the page shows a file with. Read from its name: what the machine calls it
// ("binary" for a .txt) does not say what a window can draw.
const FILE_KINDS = {
    image: 'png jpg jpeg webp gif bmp avif svg', video: 'mp4 webm mov mkv avi', audio: 'mp3 wav flac ogg opus aac m4a',
    model3d: 'glb gltf obj fbx ply stl usdz spz splat ksplat', text: 'txt srt md csv json py'
};
function kindOf(file) {
    const ext = file.split('.').pop().toLowerCase();
    return Object.keys(FILE_KINDS).find(k => FILE_KINDS[k].split(' ').includes(ext)) || 'file';
}

// One thing of an example or of a job: a file, or a text. Null for neither.
function cleanThing(o) {
    const file = fileName(o.file || o.filename);
    if (file) return { kind: kindOf(file), file, text: '' };
    const text = words(o.text, 200_000).trim();      // the subtitles of a long film are whole
    return text ? { kind: 'text', file: null, text } : null;
}

// GET /federation/cards: what each card served needs, does and gives, and its example.
const CARD_KINDS = ['image', 'video', 'audio', 'model3d', 'splat', 'mask', 'text', 'table'];
const cardKind = (x) => (CARD_KINDS.includes(x) ? x : 'file');
// The kinds as ComfyQ names them (server/media/mediaTypes.js): its components ask for these.
const asComfyQ = (t) => ({ ...t, kind: /\.svg$/i.test(t.file || '') ? 'svg' : /\.(spz|splat|ksplat)$/i.test(t.file || '') ? 'splat' : t.kind });
function cleanExample(e) {
    if (!e || typeof e !== 'object') return null;
    const things = (x) => objects(x, 24).map((o) => {
        const t = cleanThing(o);
        // The machine's picture of a 3D model, a result file like any other.
        const still = t && t.kind === 'model3d' && fileName((o.still || {}).file);
        return t && { ...asComfyQ(t), key: words(o.key, 120), from: o.from === 'input' ? 'input' : 'output', ...(still && kindOf(still) === 'image' ? { still } : {}) };
    }).filter(Boolean);
    const gets = things(e.gets);
    return gets.length ? { caption: words(e.caption, 600), needs: things(e.needs), gets } : null;
}
function cleanCards(raw) {
    return objects(raw && raw.cards, 32).filter(c => cardId(c.id)).map((c) => {
        const ing = c.ingredients && typeof c.ingredients === 'object' ? c.ingredients : {};
        return {
            id: c.id, name: words(c.name, 200), title: words(c.title, 200), summary: words(c.summary, 600),
            description: words(c.description, 8000), category: words(c.category, 40), estimatedDurationSec: seconds(c.estimatedDurationSec),
            promptGuides: objects(c.promptGuides, 12).filter(g => webLink(g.url)).map(g => ({ label: words(g.label, 160), url: webLink(g.url), tip: words(g.tip, 600) })),
            needs: objects(ing.needs, 24).map(n => ({ key: words(n.key, 120), kind: cardKind(n.kind), label: words(n.label, 160), hint: words(n.hint, 400), required: n.required !== false })),
            does: words(ing.does, 1200), resultViewer: c.resultViewer === 'layers' ? 'layers' : '',
            gets: objects(ing.gets, 12).map(g => ({ kind: cardKind(g.kind), label: words(g.label, 160) })),
            example: cleanExample(c.example),
        };
    });
}

// What a card needs, read from its booking form (GET /workflows/<id>/parameters): the
// files it takes, its prompt, and the words it insists on. For a server older than
// /federation/cards, which says it better (server/workflows/cardIngredients.js).
const FILE_FIELDS = ['image', 'mask', 'video', 'audio', 'model3d'];
function formNeeds(raw) {
    const fields = objects(raw && raw.parameters, 200).filter(f => f.enabled !== false).sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    const isFile = (f) => FILE_FIELDS.includes(f.type);
    const prompt = fields.find(f => f.type === 'textarea' && !/negative/i.test(`${f.key} ${f.label}`));
    return fields.filter(f => isFile(f) || f === prompt || (['text', 'textarea'].includes(f.type) && f.required === true))
        .map(f => ({ key: f.key, kind: isFile(f) ? f.type : 'text', label: words(f.label, 400).replace(/^optional:\s*/i, '').split(/ \u2014 |: | \(/)[0], required: isFile(f) ? f.required !== false : f.required === true }))
        .sort((a, b) => b.required - a.required);
}

// The examples of a machine, one for each card, one without a speciality first: what went
// into each field and what came out.
// ★ `params` names the files that went in, so whose job it is, is checked here as well: a
// server that does not understand `user_id` answers with everybody's. And the name `examples`
// could be taken by anybody before it was kept for them: a file counts only under the name
// the example maker gives it (an upload carries a time in place of the 0).
const exampleInput = (v) => (/^comfyq_session__0_\d+__[^/\\]+$/.test(words(v, 300)) ? fileName(v) : null);
function cleanExamples(raw) {
    const out = new Map();
    for (const j of objects(raw && raw.jobs, 5000)) {
        const { card, speciality, caption, outputs: made } = (j.user_id === 'examples' && cleanJob(j)) || {};
        if (!card || (out.has(card) && (speciality || !out.get(card).speciality))) continue;
        out.set(card, { speciality, caption, made, params: new Map(Object.entries(j.params && typeof j.params === 'object' ? j.params : {})) });
    }
    return out;
}
// One of those, told like the example of /federation/cards.
function exampleOf(ex, card) {
    if (!ex) return null;
    const seen = ex.made.filter(m => m.kind !== 'text');    // the text some cards save beside their picture is not what they are for
    return cleanExample({
        caption: ex.caption,
        needs: card.needs.map(({ key, kind }) => {
            const v = ex.params.get(key);
            return kind === 'text' || kind === 'table' ? { key, text: v, from: 'input' }
                : { key, file: exampleInput(v), from: 'input' };
        }),
        gets: seen.length ? seen : ex.made.map(m => (m.text ? { text: m.text } : m)),
    });
}

// A link of the web, or null.
function webLink(url) {
    try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
}

// One row of GET /jobs: what one job gave, or null. Of a person's job only what came out:
// the names of the files they sent (`input_files`, `params`) go no further than here. An
// example is nobody's, so what went in comes along.
function cleanJob(j) {
    if (typeof j.id !== 'string' || !/^[\w.:-]{1,120}$/.test(j.id) || (j.status && j.status !== 'completed')) return null;
    const slot = Number(j.time_slot) || 0, example = j.user_id === 'examples';
    // Of an example: the field of study it was made for, if any, and what to look at in it.
    const speciality = example && /^[a-z][a-z-]{0,40}$/.test(words(j.speciality, 99)) ? j.speciality : '';
    // The 3D models of the examples may have a picture (tools/maintenance/example_stills.cjs): readResults() looks.
    const still = (file) => (example && /\.(glb|gltf)$/i.test(file || '') ? { still: `comfyq_stills/${file.split('/').pop()}.webp` } : {});
    const made = objects(j.outputs, 64).map(o => ({ node: o.nodeId, size: Number(o.sizeBytes) || 0, temp: o.type === 'temp', thing: o.type === 'input' ? null : cleanThing(o) }));
    // Words that one box of the card both shows and saves in a text file are one result.
    for (const m of made) {
        const saved = m.node && m.thing && !m.thing.file && made.find(s => s.node === m.node && s.thing && s.thing.file && s.thing.kind === 'text' && !s.thing.text);
        if (saved) { saved.thing.text = m.thing.text; m.thing = null; }
    }
    const outputs = made.map(({ thing, size, temp }, n) => thing && { ...asComfyQ(thing), ...still(thing.file), key: `${j.id}:${n}`, size, temp }).filter(Boolean);
    if (!outputs.length) return null;
    const sent = example && j.params && typeof j.params === 'object' ? Object.values(j.params).map(exampleInput).filter(Boolean) : [];
    return {
        key: j.id, slot, at: Number(j.finished_at) || slot, prompt: words(j.prompt, 4000), person: words(j.user_id, 80),
        example, speciality, caption: example ? words(j.batch_label, 600) : '', card: cardId(j.workflow_id), title: '', model: '', resultViewer: '',
        inputs: [...new Set(sent)].slice(0, 24).map(file => ({ ...asComfyQ({ kind: kindOf(file), file, text: '' }), ...still(file), from: 'input' })), outputs,
    };
}

// ★ /jobs gives its OLDEST rows first: a plain `limit` on a machine used all year leaves
// out this morning. So it is asked in spans going back (a day, a week…) until there are
// enough results, and a span that fills a page is read on from its last row.
// `recent`: the last day only, to bring a list up to date without reading it all again.
async function readJobs(ask, recent) {
    const found = new Map();
    const done = (state, whole, from) => ({ state, whole, from, items: [...found.values()].sort((a, b) => b.at - a.at).slice(0, RESULTS_MAX) });
    const now = Date.now();
    let asks = 0, until = '';
    for (const days of recent ? [1] : JOBS_SPANS) {
        const start = Math.max(0, now - days * DAY_MS);
        for (let from = start; ;) {
            if (asks++ >= JOBS_ASKS) return done('ok', false, start);
            const { status, json } = await ask(`/jobs?status=completed&limit=${JOBS_PAGE}&since=${from}${until}`);
            const rows = json && Array.isArray(json.jobs) ? json.jobs : null;
            if (!rows) return found.size ? done('ok', false, start) : done({ 401: 'locked', 403: 'locked', 404: 'none' }[status] || 'silent', false, start);
            for (const r of objects(rows, JOBS_PAGE).map(cleanJob)) if (r) found.set(r.key, r);
            const last = Number((rows[JOBS_PAGE - 1] || {}).time_slot);
            if (rows.length < JOBS_PAGE || !(last > from)) break;
            from = last;                 // that one again: two jobs may share a time
        }
        until = `&until=${start - 1}`;
        if (found.size > RESULTS_MAX) return done('ok', false, start);
    }
    return done('ok', true, now - DAY_MS);
}

async function readResults(key, recent) {
    const rec = peers.get(key);
    if (!rec) return { state: 'silent', items: [] };
    const ask = (path) => getJson(rec.host, rec.snap.apiPort, path, LONG_LIST);
    const got = await readJobs(ask, !!recent);
    // A busy machine has more than the newest that are kept. The examples, and what this
    // person made, are asked by name, or they would be gone after a few weeks of classes.
    if (got.state === 'ok' && !got.whole && !recent) {
        const there = new Set(got.items.map(r => r.key));
        for (const who of ['examples', userName].filter(Boolean)) {
            const { json } = await ask(`/jobs?status=completed&limit=5000&user_id=${encodeURIComponent(who)}`);
            for (const r of objects(json && json.jobs, 5000).map(cleanJob)) if (r && r.person === who && !there.has(r.key)) { there.add(r.key); got.items.push(r); }
        }
    }
    // /jobs names a card by its id only. The machine's library has the names; it is asked
    // when a card is met for the first time, and one that left the library keeps its id.
    const names = rec.kept.names || (rec.kept.names = new Map());
    if (got.items.some(r => !names.has(r.card))) {
        const { json } = await ask('/workflows');
        if (json) {
            for (const w of objects(json.workflows, 2000)) if (cardId(w.id)) names.set(w.id, { title: words(w.title || w.name, 200), model: words(w.name, 200), resultViewer: w.resultViewer === 'layers' ? 'layers' : '' });
            for (const r of got.items) if (!names.has(r.card)) names.set(r.card, null);
        }
    }
    for (const r of got.items) Object.assign(r, names.get(r.card) || { title: r.card.replace(/[_-]+/g, ' ') || 'A result' });
    // The picture of a 3D model is the name it would have: one that is not there is left out.
    const stills = rec.kept.stills || (rec.kept.stills = new Set()), models = got.items.flatMap(r => [...r.inputs, ...r.outputs]).filter(t => t.still);
    await Promise.all([...new Set(models.map(t => t.still))].filter(f => !stills.has(f)).map(async (f) => {
        if ((await getJson(rec.host, rec.snap.apiPort, `/images/${f.split('/').map(encodeURIComponent).join('/')}`, { method: 'HEAD' })).status === 200) stills.add(f);
    }));
    for (const t of models) if (!stills.has(t.still)) delete t.still;
    return { ...got, recent: !!recent };
}

// Ask what the served cards look like: when the machine appears, when it serves another
// card, and when it comes back from a silence, not at every announcement. An older
// server has no such address: its cards are put together from their forms, and it is
// asked again later, for it may have been updated.
async function askCards(key) {
    const rec = peers.get(key);
    if (!rec) return;
    const kept = rec.kept, ids = (rec.snap.servedWorkflows || [rec.snap.activeWorkflow || {}]).map(w => w.id).filter(cardId);
    const served = JSON.stringify([rec.snap.mode, ids]);        // in admin mode it has no example to give
    if (!ids.length || (kept.served === served && Date.now() < kept.askAgain)) return;
    kept.served = served;
    kept.askAgain = Infinity;
    const { status, json } = await getJson(rec.host, rec.snap.apiPort, '/federation/cards', { maxBytes: 4_000_000 });
    if (kept.served !== served) return;          // it serves something else by now, and was asked again
    // (every hour also when it answered: its examples are renewed now and then)
    kept.askAgain = Date.now() + (status === 200 ? 3_600_000 : status === 404 ? 600_000 : 60_000);
    if (status !== 200 && status !== 404) return;      // no answer, or not now: what was known stays
    kept.current = status === 200;
    if (kept.current) { kept.cards = cleanCards(json); pushCards(); }
    const ask = (path) => getJson(rec.host, rec.snap.apiPort, path, LONG_LIST);
    const [made, forms] = await Promise.all([
        ask('/jobs?status=completed&user_id=examples&limit=5000'),
        kept.current ? [] : Promise.all(ids.map(async id => ({ id, ...await ask(`/workflows/${id}/parameters`) }))),
    ]);
    if (kept.served !== served) return;
    // A question that came to nothing says nothing: what was known stays, and it is asked again soon.
    const heard = (a) => [200, 401, 403, 404].includes(a.status);
    if (heard(made)) kept.examples = cleanExamples(made.json);
    if (!kept.current && (forms.every(heard) || !kept.cards)) kept.cards = cleanCards({ cards: forms.map(f => ({ id: f.id, ingredients: { needs: formNeeds(f.json) } })) });
    if (![made, ...forms].every(heard)) kept.askAgain = Date.now() + 60_000;
    pushCards();
}

// The cards as the page shows them. One without an example to look at (none, or a 3D file
// nobody drew) shows one of the same card, made on this machine or on another: `at` is the
// machine that has the files. Only ever an example, never a person's job.
function shownCards() {
    const now = Date.now();
    const all = [...peers].map(([key, rec]) => ({
        key, cards: rec.kept.cards, current: rec.kept.current, examples: !rec.snap.accessLocked && rec.kept.examples,
        here: now - rec.lastSeen <= STALE_MS && rec.snap.mode !== 'admin',
    }));
    const canBeSeen = (ex) => ex.gets.some(g => g.still || !['model3d', 'file'].includes(g.kind));
    const show = (m, card) => {
        const found = [m, ...all.filter(x => x !== m && x.here)].flatMap((x) => {
            const same = (x.cards || []).find(c => c.id === card.id);
            // What a machine says of a card it serves comes before its history: it looks whether the files are still there.
            const ex = same && x.current ? same.example : x.examples && exampleOf(x.examples.get(card.id), card);
            return !ex ? [] : x === m ? [ex] : [{ ...ex, at: x.key }];
        });
        const example = found.find(canBeSeen) || found[0] || null;
        // What comes out, when the machine does not say: the kinds its example has.
        const gets = card.gets.length || !example ? card.gets : [...new Set(example.gets.map(g => g.kind))].map(kind => ({ kind, label: '' }));
        return { ...card, example, gets };
    };
    return Object.fromEntries(all.filter(m => m.cards).map(m => [m.key, m.cards.map(c => show(m, c))]));
}
function pushCards() {
    if (win && !win.isDestroyed()) win.webContents.send('cards', shownCards());
}

// ★ The only addresses this window may load: a file of a machine in the list, from the
// address the machine was heard from. Checked for every request, so that a machine
// cannot send the window elsewhere by answering "it moved" (limitWindow).
function mediaAllowed(url) {
    let u;
    try { u = new URL(url); } catch { return false; }
    // And what made one result, in a zip: to be saved, never read by the page.
    if (u.protocol !== 'http:' || !/^\/((images|input-media)\/.|jobs\/[\w.:-]+\/ingredients\.zip$)/.test(u.pathname)) return false;
    return [...peers.values()].some(rec => u.hostname === rec.host.toLowerCase() && Number(u.port || 80) === rec.snap.apiPort);
}

// Whether what came from `host` is the machine of this card. The same address, or
// two addresses of one machine (two network cards): then EACH lists the other. One
// side alone is not enough: a device can claim any address, but a real machine never
// lists the claimant's. (Cloned machines that share a virtual address used to be
// folded into one card that way too.)
// 127.0.0.1 is this computer, and no machine lists it: added by hand, this computer was
// there twice as soon as its own announcement came in.
const loopback = (host) => /^127\./.test(host);
const isThisComputer = (host) => loopback(host) || Object.values(os.networkInterfaces()).flat().some(i => i && i.address === host);
function sameMachine(rec, host, ips) {
    return rec.host === host || ((rec.snap.ips || []).includes(host) && (ips || []).includes(rec.host))
        || ((loopback(host) || loopback(rec.host)) && isThisComputer(host) && isThisComputer(rec.host));
}

// Key a snapshot in the peer map.
//
// Normally that's the server's instance uuid. But the workshop rigs are cloned
// from one drive image, so several machines can broadcast the SAME uuid (their
// copied config.json carries it). Keyed naively, they overwrite each other in a
// single card that flips between machines every few seconds — the "the name
// shown is wrong / cached" symptom. So: an incoming snapshot only reuses an
// existing uuid entry when it is the same machine (sameMachine), or when that
// entry went silent (the machine just changed IP); otherwise it gets its own
// `uuid#ip` slot.
function keyFor(snap, host) {
    const id = snap.id || '';
    if (!id) return `ip:${host}`;

    const base = peers.get(id);
    if (base && sameMachine(base, host, snap.ips)) return id;

    // Already-disambiguated sibling for this machine? Looked up BEFORE the
    // takeover below: a clone that already has its own `uuid#ip` card keeps it,
    // so when the other clone holding the plain uuid goes quiet, that card dims
    // ("Not responding") and expires instead of being overwritten — and this
    // machine is not listed twice (its sibling card plus the taken-over slot).
    const prefix = id + '#';
    for (const [k, rec] of peers) {
        if (k.startsWith(prefix) && sameMachine(rec, host, snap.ips)) return k;
    }
    // The uuid's slot is free, or its holder is a different box that has gone
    // quiet (a plain DHCP address change): take it rather than duplicating it.
    if (!base || Date.now() - base.lastSeen > STALE_MS) return id;
    return prefix + host;
}

// `host`: the address it was heard from, or that answered. It is where the card's
// link goes, never an address written inside the message. A machine heard at two of
// its addresses keeps the one it was first heard at, while it is heard there.
// `entry`: the added machine this answer is for, as typed.
function mergeSnap(raw, host, source, entry = null) {
    const snap = cleanSnap(raw);
    if (!snap || !host) return;
    if (!snap.ips.length) snap.ips = [host];
    const key = keyFor(snap, host);
    const now = Date.now();
    const old = peers.get(key);
    if (!old && peers.size >= MAX_PEERS) return;
    const keep = old && old.host !== host && now - old.hostSeen <= STALE_MS;
    const kept = (old && old.kept) || { cards: null, current: false, examples: null, names: null, served: null, askAgain: 0 };
    if (old && now - old.lastSeen > STALE_MS) kept.served = null;    // back from a silence, perhaps updated
    peers.set(key, {
        snap, source, lastSeen: now, entry: entry || (old && old.entry) || null, kept,
        host: keep ? old.host : host, hostSeen: keep ? old.hostSeen : now,
    });
    askCards(key);
}

function staticHostSet() { return new Set(staticPeers.map(e => parseHost(e).host)); }

async function pollKnown() {
    const statics = staticHostSet();
    const targets = new Set([...staticPeers, ...discovered.keys()]);
    await Promise.all([...targets].map(async (entry) => {
        const { host, port } = parseHost(entry);
        if (!host) return;
        const snap = await fetchSelf(host, port, SCAN_TIMEOUT_MS);
        if (snap) {
            if (discovered.has(host)) discovered.set(host, Date.now());
            const added = staticPeers.includes(entry) ? entry : null;
            if (added) answered.set(added, Date.now());
            mergeSnap(snap, snap._from || host, added || statics.has(host) ? 'added' : 'scan', added);
            pushToRenderer();
        }
    }));
}

async function scanRange_sweep() {
    if (scanning || !autoScan) return;
    const all = scanCandidates();
    if (!all.length) return;
    scanning = true; scanChecked = 0; scanTotal = all.length; pushToRenderer();
    const statics = staticHostSet();
    let idx = 0;
    const worker = async () => {
        while (idx < all.length && !scanAgain) {
            const host = all[idx++];
            const snap = await fetchSelf(host, DEFAULT_API_PORT, SCAN_TIMEOUT_MS);
            scanChecked++;
            if (snap) {
                discovered.set(host, Date.now());
                mergeSnap(snap, snap._from || host, statics.has(host) ? 'added' : 'scan');
            }
            if (scanChecked % 16 === 0 || snap) pushToRenderer();
        }
    };
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, all.length) }, worker));
    scanning = false; pushToRenderer();
    if (scanAgain) { scanAgain = false; await scanRange_sweep(); }
}

// The ranges changed: the sweep under way is of the old ones, so it starts over.
function scanNow() {
    if (scanning) scanAgain = autoScan; else scanRange_sweep();
}

let lentFor = '';                // the machines there when the cards were last sent
function pushToRenderer() {
    if (!win || win.isDestroyed()) return;
    const now = Date.now();
    const list = [];
    for (const [key, rec] of peers) {
        const age = now - rec.lastSeen;
        // _key, not id: two cloned machines can share an id, so the renderer
        // must address cards by the disambiguated map key.
        list.push({ ...rec.snap, _key: key, _host: rec.host, _media: `http://${rec.host}:${rec.snap.apiPort}`, _lastSeen: rec.lastSeen, _ageMs: age, _stale: age > STALE_MS, _source: rec.source });
    }
    // Flag machines that broadcast an id another machine is also using, so the
    // card can warn instead of quietly showing one of two identical names.
    const byId = new Map();
    // Among the machines heard now: one that has just changed address is not two.
    for (const p of list) if (p.id && !p._stale) byId.set(p.id, (byId.get(p.id) || 0) + 1);
    for (const p of list) p._idClash = !!(p.id && !p._stale && byId.get(p.id) > 1);
    win.webContents.send('peers', {
        peers: list,
        staticPeers: staticPeers.slice(),
        staticLive: staticPeers.filter(e => now - (answered.get(e) ?? -Infinity) <= STALE_MS),
        selfIps: localIPv4s().map(i => i.address),   // to mark "this machine"
        socketError, group: GROUP, port: PORT,
        scan: {
            enabled: autoScan,
            scanning,
            range: scanRange || defaultRange(),
            candidateCount: scanCandidates().length,
            discoveredCount: discovered.size,
            checked: scanChecked,
            total: scanTotal
        }
    });
    // An example can be another machine's: who is there has changed, so may what is shown.
    const there = JSON.stringify(list.map(p => [p._key, p._stale, p.mode, !!p.accessLocked]));
    if (there !== lentFor) { lentFor = there; pushCards(); }
}

function startSocket() {
    socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', (e) => {
        socketError = e.message;
        pushToRenderer();
        try { socket.close(); } catch { /* ignore */ }
        setTimeout(startSocket, 3000);
    });
    socket.on('message', (msg, rinfo) => {
        let snap;
        try { snap = parseJson(msg.toString()); } catch { return; }
        mergeSnap(snap, rinfo.address, 'beacon');
        pushToRenderer();
    });
    socket.bind(PORT, () => {
        try { socket.addMembership(GROUP); } catch { /* default join may fail */ }
        joined.clear();
        joinGroup();
        socketError = null;
        console.log(`[FleetMonitor] listening on ${GROUP}:${PORT} (multicast joins: ${joined.size}; broadcast: on)`);
        pushToRenderer();
    });
}

// Join on every local address, also those that came after the start: a laptop that
// changes Wi-Fi or wakes up heard nothing on its new network until a restart.
function joinGroup() {
    const now = new Set(localIPv4s().map(i => i.address));
    for (const a of joined) if (!now.has(a)) joined.delete(a);
    for (const a of now) {
        if (joined.has(a)) continue;
        try { socket.addMembership(GROUP, a); } catch { /* already joined */ }
        joined.add(a);
    }
}

// Prune dead auto-discovered hosts + drop stale peers (added machines stay).
setInterval(() => {
    const now = Date.now();
    for (const [host, ts] of discovered) if (now - ts > DISCOVERED_TTL) discovered.delete(host);
    for (const [id, rec] of peers) {
        // Added-by-IP machines linger longer (they're in the user's own list and
        // stay useful as "not responding"), but they DO expire — a card that
        // outlives the machine is another way a stale name sticks around.
        const ttl = rec.source === 'added' ? ADDED_DROP_MS : DROP_MS;
        if (now - rec.lastSeen > ttl) peers.delete(id);
    }
    if (socket && !socketError) joinGroup();
    pushToRenderer();
}, 5000);

function createWindow() {
    win = new BrowserWindow({
        width: 1100, height: 800, minWidth: 720, minHeight: 480,
        backgroundColor: '#09090b',
        title: 'ComfyQ – Discovery',
        icon: path.join(__dirname, 'assets', 'icon.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: true            // machine UIs open in embedded <webview> tabs
        }
    });
    // Embedded machine UIs are LAN ComfyQ instances — keep every <webview>
    // sandboxed (no preload, no node integration).
    win.webContents.on('will-attach-webview', (_e, webPreferences) => {
        delete webPreferences.preload;
        webPreferences.nodeIntegration = false;
        webPreferences.contextIsolation = true;
    });
    win.removeMenu();
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    win.webContents.on('did-finish-load', () => { pushToRenderer(); pushCards(); pushName(); });
}

// ---- Auto-update (electron-updater, GitHub provider; see electron-builder.yml) ----
// Forward updater lifecycle to the renderer over a single channel (mirrors the
// 'peers' push). The renderer surfaces these through its toast + a settings row.
function sendUpdate(status, payload = {}) {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('update-status', { status, ...payload });
}

// Loaded lazily (and only when packaged): requiring electron-updater eagerly
// constructs the updater, which reads app.getVersion() at construction time, so
// we defer it until the app is ready and packaged. Idempotent.
function initAutoUpdater() {
    if (autoUpdater) return autoUpdater;
    autoUpdater = require('electron-updater').autoUpdater;
    // An unsigned Mac app cannot install an update: it downloads, then fails with
    // what reads as "Update check failed". On a Mac, say a version is out instead.
    const canInstall = process.platform !== 'darwin';
    autoUpdater.autoDownload = canInstall;    // download in the background as soon as found
    autoUpdater.autoInstallOnAppQuit = true;  // apply on next quit if the user doesn't restart now
    let found = null;      // the version being downloaded: an error then is not a failed check
    autoUpdater.on('checking-for-update', () => { found = null; sendUpdate('checking'); });
    autoUpdater.on('update-available',     (info) => { found = info && info.version; sendUpdate(canInstall ? 'available' : 'manual', { version: found }); });
    autoUpdater.on('update-not-available', (info) => sendUpdate('not-available', { version: info && info.version }));
    autoUpdater.on('download-progress',    (p)    => sendUpdate('downloading',   { percent: Math.round((p && p.percent) || 0) }));
    autoUpdater.on('update-downloaded',    (info) => sendUpdate('downloaded',    { version: info && info.version }));
    autoUpdater.on('error',                (err)  => sendUpdate('error',         { version: found, message: String((err && err.message) || err) }));
    return autoUpdater;
}

ipcMain.handle('app:get-version', () => app.getVersion());
ipcMain.handle('app:check-for-updates', async () => {
    if (!app.isPackaged) { sendUpdate('not-available', { dev: true }); return { dev: true }; }
    try {
        const r = await initAutoUpdater().checkForUpdates();
        return { ok: true, version: r && r.updateInfo && r.updateInfo.version };
    } catch (e) {
        sendUpdate('error', { message: String((e && e.message) || e) });
        return { ok: false, error: String((e && e.message) || e) };
    }
});
// A window.open from this window would open a second app window, not the browser.
ipcMain.handle('app:open-releases', () => shell.openExternal(RELEASES_URL));
ipcMain.handle('app:quit-and-install', () => { if (autoUpdater) autoUpdater.quitAndInstall(); });

ipcMain.handle('copy-text', async (_e, text) => {
    if (typeof text !== 'string') return false;
    await clipboard.writeText(text);
    return true;
});
ipcMain.handle('read-results', (_e, key, recent) => readResults(key, recent));
ipcMain.handle('save-result', (_e, url) => {
    if (!mediaAllowed(url)) return false;
    win.webContents.downloadURL(`${url}?download=1`);      // Electron asks where to save it
    return true;
});
ipcMain.handle('set-name', (_e, name) => setName(name));
ipcMain.handle('open-link', (_e, url) => { if (webLink(url)) shell.openExternal(webLink(url)); });
ipcMain.handle('get-static-peers', () => staticPeers.slice());
ipcMain.handle('add-static-peer', (_e, host) => {
    const h = normaliseHost(host);
    if (!h) return { ok: false, error: 'That is not an address. Type it like 10.10.16.174.' };
    if (!staticPeers.includes(h)) { staticPeers.push(h); saveConfig(); }
    pollKnown();
    pushToRenderer();
    return { ok: true, added: h };
});
ipcMain.handle('remove-static-peer', (_e, host) => {
    staticPeers = staticPeers.filter(h => h !== host); saveConfig();
    answered.delete(host);
    // Its card goes too. A machine that is on this network is found again by itself.
    for (const [k, rec] of peers) if (rec.entry === host) peers.delete(k);
    pushToRenderer();
    return staticPeers.slice();
});
ipcMain.handle('rescan', () => { scanRange_sweep(); return true; });
ipcMain.handle('set-auto-scan', (_e, on) => {
    autoScan = !!on; saveConfig(); pushToRenderer();
    if (autoScan) scanRange_sweep();
    return autoScan;
});
ipcMain.handle('set-scan-range', (_e, r) => {
    const range = rangeObject(r);
    if (!range) return { ok: false, error: 'That range cannot be searched: two numbers first (10.10), then 0 to 255 in each box.' };
    scanRange = range;
    saveConfig();
    scanNow();
    pushToRenderer();
    return { ok: true, range };
});

// A popup or external link opened from inside an embedded machine UI goes to the
// system browser instead of spawning an uncontrolled in-app window. So does a link
// that would take the tab itself to another site: a tab shows one machine (its page
// and its API are two ports of one host, and a download link goes to the second).
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return null; } };
app.on('web-contents-created', (_e, contents) => {
    // The app's own window stays on its own page: it holds the bridge to this file.
    if (contents.getType && contents.getType() !== 'webview') {
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        contents.on('will-navigate', (e) => e.preventDefault());
    }
    if (contents.getType && contents.getType() === 'webview') {
        contents.setWindowOpenHandler(({ url }) => {
            if (/^https?:\/\//i.test(url)) shell.openExternal(url);
            return { action: 'deny' };
        });
        contents.on('will-navigate', (e, url) => {
            if (/^https?:/i.test(url) && hostOf(url) === hostOf(contents.getURL())) return;
            e.preventDefault();
            if (/^https?:\/\//i.test(url)) shell.openExternal(url);
        });
        contents.on('did-navigate', () => lookAtName(contents, true));
        contents.on('destroyed', () => tabNames.delete(contents));
    }
});
setInterval(() => { for (const tab of tabNames.keys()) lookAtName(tab, false); }, 1000);

// ★ Electron grants a page everything it asks for when nobody answers: camera,
// microphone, place, and starting another program by its own kind of link. The tabs
// show pages from the network, and a ComfyQ page needs three things only.
const TAB_MAY = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write']);
function limitTabs() {
    const ses = session.fromPartition('persist:comfyq');
    ses.setPermissionRequestHandler((_wc, permission, answer) => answer(TAB_MAY.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => TAB_MAY.has(permission));
}

// The app's own window: its own files, and the media of the machines in the list.
function limitWindow() {
    session.defaultSession.setUserAgent(OWN_AGENT);
    session.defaultSession.on('will-download', (_e, item) => item.once('done', (_e2, state) => {
        if (state === 'interrupted' && win && !win.isDestroyed()) win.webContents.send('said', 'The file could not be downloaded.');
    }));
    session.defaultSession.webRequest.onBeforeRequest((d, answer) => answer({ cancel: !/^(file|devtools):/i.test(d.url) && !mediaAllowed(d.url) }));
    // ComfyQ's viewers read a file themselves (a 3D model, a sound's wave, a layer): a page on
    // the disk may do that only with a file that says so, and a machine does not.
    session.defaultSession.webRequest.onHeadersReceived((d, answer) => answer(!mediaAllowed(d.url) ? {} : { responseHeaders: {
        ...Object.fromEntries(Object.entries(d.responseHeaders || {}).filter(([k]) => k.toLowerCase() !== 'access-control-allow-origin')), 'Access-Control-Allow-Origin': ['*'],
    } }));
}

// One copy at a time: two would each write their own list of machines over the other's.
const firstCopy = app.requestSingleInstanceLock();
if (!firstCopy) app.quit();
app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
});

app.whenReady().then(() => {
    if (!firstCopy) return;
    loadConfig();
    limitTabs();
    limitWindow();
    startSocket();
    pollKnown();
    setInterval(pollKnown, POLL_MS);
    setTimeout(scanRange_sweep, 800);
    setInterval(scanRange_sweep, SCAN_MS);
    // After a sleep every card is old: ask and search at once, not in a minute.
    powerMonitor.on('resume', () => { pollKnown(); scanNow(); });
    createWindow();

    // Look for a new release on GitHub at startup. Guarded to packaged builds:
    // electron-updater throws ("not packed") in dev and has no manifest to read.
    // The short delay lets the window load so it can receive update-status events.
    if (app.isPackaged) {
        initAutoUpdater();
        setTimeout(() => { autoUpdater.checkForUpdates().catch(() => {}); }, 3000);
    }

    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
