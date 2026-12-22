// The other ComfyQ machines this one can reach, for the MCP server's
// network-wide list and its forwarding (docs/mcp-plan.md).
//
// Two sources, as in the Discovery app (desktop/main.js):
//   - the status beacon every ComfyQ sends (./beacon.js), heard on its group and
//     port. Announcements do not cross the school's two subnets;
//   - `config.federation.peers`: addresses added by hand ("10.10.17.20" or
//     "10.10.17.20:3000"), asked `GET /federation/self` every 10 s, which does
//     cross them.
// What a datagram says is not trusted: any device can send one. It is read with
// a size limit and a strict shape, and a machine heard is used only after
// `GET /federation/self` at the address the datagram CAME FROM (never an address
// written inside it) answers with the same id. Memory only, nothing on disk.
// Timings are the Discovery app's: stale after 30 s, dropped after 120 s
// (10 min for an address added by hand).
'use strict';

const dgram = require('dgram');
const os = require('os');

const STALE_MS = 30_000;
const DROP_MS = 120_000;
const ADDED_DROP_MS = 600_000;
const POLL_ADDED_MS = 10_000;
const VERIFY_TIMEOUT_MS = 3000;
const VERIFY_RETRY_MS = 30_000;       // a failed check is not retried before this
const MAX_SNAPSHOT_BYTES = 256 * 1024;
const DEFAULT_API_PORT = 3000;

const shortOf = (id) => String(id || '').replace(/-/g, '').slice(0, 8).toLowerCase();

// The fields used here, read strictly. Returns null for anything else.
function readSnapshot(snap) {
    if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return null;
    if (typeof snap.v !== 'number') return null;
    if (typeof snap.id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(snap.id)) return null;
    if (!Number.isInteger(snap.apiPort) || snap.apiPort < 1 || snap.apiPort > 65535) return null;
    if (snap.mode !== 'admin' && snap.mode !== 'student') return null;
    const name = typeof snap.name === 'string' ? snap.name.slice(0, 120) : '';
    return {
        id: snap.id,
        short: shortOf(snap.id),
        name,
        apiPort: snap.apiPort,
        mode: snap.mode,
        locked: snap.accessLocked === true,
        mcp: snap.mcp === true,
    };
}

// "host" or "host:port" → { host, port }, or null. IPv4 or a plain host name.
function parseAdded(entry) {
    const m = /^\s*([A-Za-z0-9.-]+)(?::(\d{1,5}))?\s*$/.exec(String(entry || ''));
    if (!m) return null;
    const port = m[2] ? Number(m[2]) : DEFAULT_API_PORT;
    if (port < 1 || port > 65535) return null;
    return { host: m[1], port };
}

function localIPv4s() {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
    }
    return out;
}

class PeerList {
    constructor({ configManager, fetchImpl = globalThis.fetch, now = () => Date.now(), dgramImpl = dgram, log = console }) {
        this.configManager = configManager;
        this.fetchImpl = fetchImpl;
        this.now = now;
        this.dgram = dgramImpl;
        this.log = log;
        this.peers = new Map();         // id → record
        this.addedState = new Map();    // "host:port" → { ok, lastTry, id }
        this.socket = null;
        this.timer = null;
        this._lastPoll = 0;
    }

    _fed() {
        try { return this.configManager.load().config.federation || {}; } catch { return {}; }
    }
    _selfId() {
        try { return this.configManager.load().config.instance?.id || ''; } catch { return ''; }
    }

    start() {
        const fed = this._fed();
        if (fed.enabled !== false) this._listen(fed.group || '239.255.42.99', fed.port || 41999);
        this.timer = setInterval(() => this.tick(), 5000);
        if (this.timer.unref) this.timer.unref();
        this.tick();
    }

    _listen(group, port) {
        const socket = this.dgram.createSocket({ type: 'udp4', reuseAddr: true });
        socket.on('error', (e) => {
            this.log.warn?.(`[Peers] beacon listener: ${e.message} (retrying in 30 s)`);
            try { socket.close(); } catch { /* ignore */ }
            if (this.socket === socket) this.socket = null;
            const t = setTimeout(() => { if (!this.socket && this.timer) this._listen(group, port); }, 30_000);
            if (t.unref) t.unref();
        });
        socket.on('message', (msg, rinfo) => this.onDatagram(msg, rinfo));
        socket.bind(port, () => {
            try { socket.addMembership(group); } catch { /* the default join may fail */ }
            for (const ip of localIPv4s()) {
                try { socket.addMembership(group, ip); } catch { /* already joined */ }
            }
            this.log.log?.(`[Peers] listening for other ComfyQ machines on ${group}:${port}`);
        });
        this.socket = socket;
    }

    onDatagram(msg, rinfo) {
        if (!msg || msg.length > 65507 || rinfo?.family !== 'IPv4') return;
        let snap;
        try { snap = readSnapshot(JSON.parse(msg.toString('utf8'))); } catch { return; }
        if (!snap || snap.id === this._selfId()) return;
        const host = rinfo.address;
        const now = this.now();
        let rec = this.peers.get(snap.id);
        if (rec && rec.source === 'added' && rec.verified) {
            // An address added by hand is checked on its own schedule; a beacon only keeps it fresh.
            if (rec.host === host) rec.lastSeen = now;
            return;
        }
        if (!rec || rec.host !== host || rec.port !== snap.apiPort) {
            rec = { ...snap, host, port: snap.apiPort, source: 'beacon', verified: false, lastTry: 0, lastSeen: now };
            this.peers.set(snap.id, rec);
        } else {
            Object.assign(rec, { name: snap.name, mode: snap.mode, locked: snap.locked, mcp: snap.mcp, lastSeen: now });
        }
        if (!rec.verified && now - rec.lastTry >= VERIFY_RETRY_MS) this._verify(rec);
    }

    async _fetchSelf(host, port) {
        const res = await this.fetchImpl(`http://${host}:${port}/federation/self`, {
            signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS), redirect: 'error',
        });
        if (!res.ok) throw new Error(`answered ${res.status}`);
        const text = await res.text();
        if (text.length > MAX_SNAPSHOT_BYTES) throw new Error('answer too large');
        const snap = readSnapshot(JSON.parse(text));
        if (!snap) throw new Error('not a ComfyQ status');
        return snap;
    }

    async _verify(rec) {
        rec.lastTry = this.now();
        rec.verifying = true;
        try {
            const snap = await this._fetchSelf(rec.host, rec.port);
            // The machine at that address must be the one that announced itself.
            if (snap.id !== rec.id) throw new Error('another machine answers at that address');
            Object.assign(rec, snap, { verified: true });
        } catch (e) {
            rec.verified = false;
            rec.why = e.message;
        } finally {
            rec.verifying = false;
        }
    }

    async _pollAdded() {
        const list = Array.isArray(this._fed().peers) ? this._fed().peers : [];
        const now = this.now();
        await Promise.all(list.map(parseAdded).filter(Boolean).map(async ({ host, port }) => {
            const key = `${host}:${port}`;
            const st = this.addedState.get(key) || { ok: false, lastTry: 0, id: null };
            st.lastTry = now;
            try {
                const snap = await this._fetchSelf(host, port);
                if (snap.id === this._selfId()) { st.ok = true; st.self = true; this.addedState.set(key, st); return; }
                const rec = this.peers.get(snap.id) || {};
                this.peers.set(snap.id, { ...rec, ...snap, host, port, source: 'added', verified: true, lastSeen: this.now() });
                Object.assign(st, { ok: true, id: snap.id, why: null });
            } catch (e) {
                Object.assign(st, { ok: false, why: e.message });
            }
            this.addedState.set(key, st);
        }));
        for (const key of [...this.addedState.keys()]) {
            if (!list.some(e => { const a = parseAdded(e); return a && `${a.host}:${a.port}` === key; })) this.addedState.delete(key);
        }
    }

    // Prune, and ask the added addresses again when it is time. Returns when done (tests await it).
    async tick() {
        const now = this.now();
        for (const [id, rec] of this.peers) {
            const ttl = rec.source === 'added' ? ADDED_DROP_MS : DROP_MS;
            if (now - rec.lastSeen > ttl) this.peers.delete(id);
        }
        if (now - this._lastPoll >= POLL_ADDED_MS) {
            this._lastPoll = now;
            await this._pollAdded();
        }
    }

    // The machines a call may go to: only those checked at their address.
    list() {
        const now = this.now();
        const out = [];
        for (const rec of this.peers.values()) {
            if (!rec.verified || rec.id === this._selfId()) continue;
            out.push({
                id: rec.id, short: rec.short, name: rec.name, url: `http://${rec.host}:${rec.port}`,
                mode: rec.mode, locked: rec.locked, mcp: rec.mcp, stale: now - rec.lastSeen > STALE_MS,
                source: rec.source,
            });
        }
        // An address added by hand that does not answer is still named, so the person learns why.
        for (const [key, st] of this.addedState) {
            if (st.ok) continue;
            out.push({ id: `added:${key}`, short: key, name: `${key} (added by hand)`, url: null, mode: null, locked: false, mcp: false, stale: true, source: 'added', why: st.why });
        }
        return out;
    }

    get(short) {
        const s = String(short || '').toLowerCase();
        return this.list().find(p => p.short === s && p.url) || null;
    }

    stop() {
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
        if (this.socket) { try { this.socket.close(); } catch { /* ignore */ } this.socket = null; }
    }
}

module.exports = { PeerList, readSnapshot, parseAdded, shortOf, STALE_MS, DROP_MS };
