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

let win = null;
let autoUpdater = null;          // electron-updater, lazily loaded (see initAutoUpdater)
const RELEASES_URL = 'https://github.com/b2renger/ComfyQ/releases/latest';
let socket = null;
let socketError = null;
const joined = new Set();        // local addresses the beacon group is joined on
const peers = new Map();         // id -> { snap, host, hostSeen, lastSeen, source, entry }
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
        fs.writeFileSync(`${cfgFile}.tmp`, JSON.stringify({ staticPeers, autoScan, scanRange, scanRanges }, null, 2));
        fs.renameSync(`${cfgFile}.tmp`, cfgFile);
    }
    catch (e) { console.warn('[FleetMonitor] could not save config:', e.message); }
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

function fetchSelf(host, port, timeoutMs) {
    return new Promise((settle) => {
        let deadline = null;
        const resolve = (v) => { clearTimeout(deadline); settle(v); };
        const req = http.get({ host, port, path: '/federation/self', timeout: timeoutMs }, (res) => {
            if (res.statusCode !== 200) { res.resume(); return resolve(null); }
            // The address that answered: a machine added by its name is known by it.
            const from = String(res.socket.remoteAddress || '').replace(/^::ffff:/, '');
            let b = '';
            res.setEncoding('utf8');     // an accent cut between two packets stays whole
            res.on('data', (c) => { b += c; if (b.length > 1_000_000) req.destroy(); });
            res.on('end', () => { try { const s = JSON.parse(b); resolve(s && s.v != null ? { ...s, _from: isIPv4(from) ? from : host } : null); } catch { resolve(null); } });
        });
        // `timeout` counts silence only: an answer sent one letter at a time never
        // ended, and the search stayed "searching".
        deadline = setTimeout(() => req.destroy(), ANSWER_MS);
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(null));
        // A response cut off after its headers (body over 1 MB, an idle stall
        // past the timeout, a dropped connection) ends with 'close' and no
        // 'end' or 'error' — without this the probe never settled and the
        // sweep stayed "searching" until the app restarted. On a normal reply
        // 'close' comes after 'end', and a second resolve() is a no-op.
        req.on('close', () => resolve(null));
    });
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
    const port = Number(raw.uiPort);
    const jobs = obj(raw.jobs) || {};
    const { _from, ...snap } = raw;
    return {
        ...snap,
        id: typeof raw.id === 'string' && /^[\w.-]{1,64}$/.test(raw.id) ? raw.id : '',
        name: typeof raw.name === 'string' ? raw.name.slice(0, 120) : '',
        hostname: typeof raw.hostname === 'string' ? raw.hostname.slice(0, 120) : '',
        ips: (Array.isArray(raw.ips) ? raw.ips : []).filter(isIPv4).slice(0, 16),
        uiPort: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_UI_PORT,
        comfy: obj(raw.comfy), usage: obj(raw.usage), activeWorkflow: obj(raw.activeWorkflow),
        servedWorkflows: list(raw.servedWorkflows, 32),
        jobs: { ...jobs, running: obj(jobs.running), scheduled: list(jobs.scheduled, 200) || [], runningAll: list(jobs.runningAll, 32) },
    };
}

// Whether what came from `host` is the machine of this card. The same address, or
// two addresses of one machine (two network cards): then EACH lists the other. One
// side alone is not enough: a device can claim any address, but a real machine never
// lists the claimant's. (Cloned machines that share a virtual address used to be
// folded into one card that way too.)
function sameMachine(rec, host, ips) {
    return rec.host === host || ((rec.snap.ips || []).includes(host) && (ips || []).includes(rec.host));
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
    peers.set(key, {
        snap, source, lastSeen: now, entry: entry || (old && old.entry) || null,
        host: keep ? old.host : host, hostSeen: keep ? old.hostSeen : now,
    });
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

function pushToRenderer() {
    if (!win || win.isDestroyed()) return;
    const now = Date.now();
    const list = [];
    for (const [key, rec] of peers) {
        const age = now - rec.lastSeen;
        // _key, not id: two cloned machines can share an id, so the renderer
        // must address cards by the disambiguated map key.
        list.push({ ...rec.snap, _key: key, _host: rec.host, _lastSeen: rec.lastSeen, _ageMs: age, _stale: age > STALE_MS, _source: rec.source });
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
        try { snap = JSON.parse(msg.toString()); } catch { return; }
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
    win.webContents.on('did-finish-load', pushToRenderer);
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
    }
});

// ★ Electron grants a page everything it asks for when nobody answers: camera,
// microphone, place, and starting another program by its own kind of link. The tabs
// show pages from the network, and a ComfyQ page needs three things only.
const TAB_MAY = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write']);
function limitTabs() {
    const ses = session.fromPartition('persist:comfyq');
    ses.setPermissionRequestHandler((_wc, permission, answer) => answer(TAB_MAY.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => TAB_MAY.has(permission));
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
