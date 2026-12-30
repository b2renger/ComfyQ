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
//
// ★ A machine id is not a secret (the beacon carries it), so the check above
// proves only that an address answers with that id. Since the review of
// 2026-12-23: a machine that is checked and still heard never moves to another
// address (a second address claiming its id marks it in CONFLICT, and no call
// goes to it until that stops); what a datagram says about a checked machine
// (mode, lock, mcp) is taken only from the check, repeated every 30 s; the list
// is capped, and so are the checks (4 at a time, one per address per 30 s).
// Since the review of 2026-12-30: a datagram from ANOTHER ADDRESS OF THE SAME
// MACHINE is not a conflict (two network cards, or a host name added by hand: the
// check's own answer lists the machine's addresses), and a checked machine that is
// still heard keeps its place through two failed checks (it is slow while it loads
// a model) and its address through any number of them.
// With federation switched off, nothing listens, polls or is listed; switching it
// on or off, or changing its group or port, takes effect at the next tick.
'use strict';

const dgram = require('dgram');
const os = require('os');
const { readLimited } = require('./readLimited');

const STALE_MS = 30_000;
const DROP_MS = 120_000;
const ADDED_DROP_MS = 600_000;
const POLL_ADDED_MS = 10_000;
const VERIFY_TIMEOUT_MS = 3000;
const VERIFY_RETRY_MS = 30_000;       // a failed check is not retried before this
const REFRESH_MS = 30_000;            // a checked machine is asked again this often
const MAX_FAILS = 3;                  // failed checks in a row before a checked machine is no longer used
const RELISTEN_MS = 30_000;           // after a listener error
const MAX_PEERS = 64;                 // machines remembered; unchecked ones make room first
const MAX_VERIFYING = 4;              // checks in flight at once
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
        batch: snap.batchRunning === true,
        bookingId: snap.mcpBookingId === true,
        ips: (Array.isArray(snap.ips) ? snap.ips : []).filter(ip => typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)).slice(0, 16),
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
        this._listeningOn = null;
        this._listenAfter = 0;
        this.hostTry = new Map();       // host → when it was last asked
        this._verifying = 0;
    }

    _fed() {
        try { return this.configManager.load().config.federation || {}; } catch { return {}; }
    }
    _enabled() { return this._fed().enabled !== false; }
    _selfId() {
        try { return this.configManager.load().config.instance?.id || ''; } catch { return ''; }
    }

    start() {
        if (!this._enabled()) this.log.log?.('[Peers] federation is switched off: no other machine is listed');
        this.timer = setInterval(() => this.tick(), 5000);
        if (this.timer.unref) this.timer.unref();
        this.tick();
    }

    // The listener the settings ask for, or none. Only between start() and stop().
    _syncListener() {
        if (!this.timer) return;
        const fed = this._fed();
        const group = fed.group || '239.255.42.99', port = fed.port || 41999;
        const wanted = this._enabled() ? `${group}:${port}` : null;
        if (this.socket && this._listeningOn !== wanted) this._closeSocket();
        if (!this.socket && wanted && this.now() >= this._listenAfter) { this._listeningOn = wanted; this._listen(group, port); }
    }
    _closeSocket() {
        const s = this.socket;
        this.socket = null;
        if (s) { try { s.close(); } catch { /* ignore */ } }
    }

    _listen(group, port) {
        const socket = this.dgram.createSocket({ type: 'udp4', reuseAddr: true });
        socket.on('error', (e) => {
            this.log.warn?.(`[Peers] beacon listener: ${e.message} (retrying in 30 s)`);
            try { socket.close(); } catch { /* ignore */ }
            if (this.socket === socket) this.socket = null;
            this._listenAfter = this.now() + RELISTEN_MS;      // the next tick after that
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
        if (!this._enabled()) return;
        let snap;
        try { snap = readSnapshot(JSON.parse(msg.toString('utf8'))); } catch { return; }
        if (!snap || snap.id === this._selfId()) return;
        const host = rinfo.address;
        const now = this.now();
        let rec = this.peers.get(snap.id);
        // Its own other addresses, as its checked answer lists them, are the same place.
        const elsewhere = rec && (rec.port !== snap.apiPort || (rec.host !== host && !(rec.pinned && rec.ips.includes(host))));
        if (rec && rec.pinned && now - rec.lastSeen <= STALE_MS && elsewhere) {
            // A checked machine still heard at its address does not move: a second
            // address claiming its id is a conflict, and nobody gets calls.
            rec.conflictUntil = now + DROP_MS;
            return;
        }
        if (rec && rec.source === 'added' && rec.verified) {
            // An address added by hand is checked on its own schedule; a beacon only keeps it fresh.
            if (!elsewhere) rec.lastSeen = now;
            return;
        }
        if (!rec || elsewhere) {
            // New, or moved after going quiet (stale): start over at this address.
            if (!rec && this.peers.size >= MAX_PEERS && !this._evictUnchecked()) return;
            rec = { ...snap, host, port: snap.apiPort, source: 'beacon', verified: false, lastTry: 0, lastSeen: now };
            this.peers.set(snap.id, rec);
        } else {
            rec.lastSeen = now;
            // Unchecked: listed nowhere, so its words cost nothing. Checked: its
            // mode, lock and MCP are what the check at its address says.
            if (!rec.verified) Object.assign(rec, { name: snap.name, mode: snap.mode, locked: snap.locked, mcp: snap.mcp });
        }
        const due = now - rec.lastTry >= (rec.verified ? REFRESH_MS : VERIFY_RETRY_MS);
        if (due) this._verify(rec);
    }

    // Room for a new machine: the unchecked one heard longest ago goes.
    _evictUnchecked() {
        let oldest = null;
        for (const [id, r] of this.peers) if (!r.verified && r.source !== 'added' && (!oldest || r.lastSeen < oldest[1].lastSeen)) oldest = [id, r];
        if (!oldest) return false;
        this.peers.delete(oldest[0]);
        return true;
    }

    async _fetchSelf(host, port) {
        const res = await this.fetchImpl(`http://${host}:${port}/federation/self`, {
            signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS), redirect: 'error',
        });
        if (!res.ok) throw new Error(`answered ${res.status}`);
        const snap = readSnapshot(JSON.parse(await readLimited(res, MAX_SNAPSHOT_BYTES)));
        if (!snap) throw new Error('not a ComfyQ status');
        return snap;
    }

    async _verify(rec) {
        const now = this.now();
        // At most MAX_VERIFYING at once, and one per address per 30 s: a flood of
        // datagrams (new ids, new ports) starts no flood of requests.
        if (this._verifying >= MAX_VERIFYING) return;
        if (now - (this.hostTry.get(rec.host) || 0) < VERIFY_RETRY_MS) return;
        this.hostTry.set(rec.host, now);
        rec.lastTry = now;
        rec.verifying = true;
        this._verifying++;
        try {
            const snap = await this._fetchSelf(rec.host, rec.port);
            // The machine at that address must be the one that announced itself.
            if (snap.id !== rec.id) { rec.verified = rec.pinned = false; throw new Error('another machine answers at that address'); }
            // `pinned`: checked at this address once; it keeps it while it is heard.
            Object.assign(rec, snap, { verified: true, pinned: true, fails: 0, why: null });
        } catch (e) {
            rec.fails = (rec.fails || 0) + 1;
            if (rec.fails >= MAX_FAILS) rec.verified = false;
            rec.why = e.name === 'TimeoutError' ? 'timed out' : e.cause?.code || e.message;
        } finally {
            rec.verifying = false;
            this._verifying--;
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
                this.peers.set(snap.id, { ...rec, ...snap, host, port, source: 'added', verified: true, pinned: true, fails: 0, why: null, lastSeen: this.now() });
                Object.assign(st, { ok: true, id: snap.id, why: null });
            } catch (e) {
                Object.assign(st, { ok: false, why: e.name === 'TimeoutError' ? 'timed out' : e.cause?.code || e.message });
                const rec = this.peers.get(st.id);
                if (rec) rec.why = st.why;
            }
            this.addedState.set(key, st);
        }));
        for (const key of [...this.addedState.keys()]) {
            if (list.some(e => { const a = parseAdded(e); return a && `${a.host}:${a.port}` === key; })) continue;
            // Taken off the list: from now on it is a machine like the others, there
            // as long as its beacon is heard.
            const rec = this.peers.get(this.addedState.get(key).id);
            if (rec && `${rec.host}:${rec.port}` === key) rec.source = 'beacon';
            this.addedState.delete(key);
        }
    }

    // Prune, and ask the added addresses again when it is time. Returns when done (tests await it).
    async tick() {
        const now = this.now();
        this._syncListener();
        if (!this._enabled()) { this.peers.clear(); this.addedState.clear(); return; }
        for (const [h, t] of this.hostTry) if (now - t > DROP_MS) this.hostTry.delete(h);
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
        if (!this._enabled()) return [];
        const now = this.now();
        const out = [];
        // Two machines whose ids begin alike would share a short id, the one a
        // card reference names: neither is called (an id is not a secret).
        const shorts = new Map([[shortOf(this._selfId()), 1]]);
        for (const rec of this.peers.values()) if (rec.verified) shorts.set(rec.short, (shorts.get(rec.short) || 0) + 1);
        for (const rec of this.peers.values()) {
            if (!rec.verified || rec.id === this._selfId()) continue;
            const conflict = (rec.conflictUntil || 0) > now ? 'another device on the network claims to be this machine'
                : shorts.get(rec.short) > 1 ? 'another machine has the same short id' : null;
            out.push({
                id: rec.id, short: rec.short, name: rec.name, url: `http://${rec.host}:${rec.port}`,
                mode: rec.mode, locked: rec.locked, mcp: rec.mcp, batch: rec.batch === true, bookingId: rec.bookingId === true, stale: now - rec.lastSeen > STALE_MS,
                source: rec.source, ...(rec.why ? { why: rec.why } : {}), ...(conflict ? { conflict } : {}),
            });
        }
        // An address added by hand that does not answer is still named, so the person learns why.
        for (const [key, st] of this.addedState) {
            // (a machine that answered before is in the list above already, as stale)
            if (st.ok || (st.id && this.peers.get(st.id)?.verified)) continue;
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
        this._closeSocket();
    }
}

module.exports = { PeerList, readSnapshot, parseAdded, shortOf, STALE_MS, DROP_MS, MAX_PEERS, MAX_VERIFYING };
