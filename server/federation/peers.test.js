// The peer list behind the MCP server's network-wide view (node server/federation/peers.test.js).
//
// Datagrams are fed in directly, the clock is a variable, and "the network" is a
// stand-in fetch that answers for the addresses a test sets up: nothing is
// sent, nothing listens.
'use strict';

const { PeerList, readSnapshot, parseAdded, DROP_MS, MAX_PEERS, MAX_VERIFYING } = require('./peers');

let fails = 0, passes = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passes++; console.log('  ok   ' + name); }
    else { fails++; console.error('  FAIL ' + name + (extra ? '  ' + extra : '')); }
};

const SELF = '00000000-aaaa-bbbb-cccc-000000000000';
const B = '11111111-aaaa-bbbb-cccc-111111111111';
const C = '22222222-aaaa-bbbb-cccc-222222222222';
const snap = (id, extra = {}) => ({ v: 1, id, name: `machine ${id.slice(0, 4)}`, apiPort: 3000, mode: 'student', accessLocked: false, mcp: true, ...extra });

let clock = 1_000_000;
const answers = new Map();    // "host:port" → snapshot object, or an Error to throw
const asked = [];
const fetchImpl = async (url) => {
    asked.push(url);
    const m = /^http:\/\/([^/]+)\/federation\/self$/.exec(url);
    const a = m && answers.get(m[1]);
    if (!a) throw new Error('connect ECONNREFUSED');
    if (a instanceof Error) throw a;
    const body = typeof a === 'string' ? a : JSON.stringify(a);
    return { ok: true, status: 200, text: async () => body };
};
const config = { instance: { id: SELF }, federation: { enabled: true, peers: [] } };
const list = new PeerList({ configManager: { load: () => ({ config }) }, fetchImpl, now: () => clock, log: {} });
const datagram = (obj, from = '10.0.0.2') => list.onDatagram(Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)), { address: from, family: 'IPv4' });
const settle = () => new Promise(r => setTimeout(r, 0));

(async () => {
    console.log('\nreading a status');
    check('a real status is read', readSnapshot(snap(B))?.short === '11111111');
    check('one with no id, a bad port or an unknown mode is not',
        !readSnapshot({ v: 1, apiPort: 3000, mode: 'student' }) && !readSnapshot(snap(B, { apiPort: 70000 })) &&
        !readSnapshot(snap(B, { mode: 'root' })) && !readSnapshot(snap('../../x')) && !readSnapshot([1]));
    check('"mcp" only when it says true', readSnapshot(snap(B, { mcp: 'yes' })).mcp === false);
    check('an added address: host, host:port; never a URL', parseAdded('10.0.0.9')?.port === 3000 && parseAdded('10.0.0.9:3100')?.port === 3100 &&
        !parseAdded('http://10.0.0.9') && !parseAdded('10.0.0.9/x') && !parseAdded('10.0.0.9:99999'));

    console.log('\nhearing a machine');
    answers.set('10.0.0.2:3000', snap(B));
    datagram(snap(B));
    check('heard but not yet checked: not listed', list.list().length === 0);
    await settle();
    let p = list.list()[0];
    check('checked at the address the datagram came from, then listed', p?.id === B && p.url === 'http://10.0.0.2:3000' && asked.includes('http://10.0.0.2:3000/federation/self'), JSON.stringify(list.list()));
    check('found by its short id', list.get('11111111')?.id === B);
    datagram(snap(SELF), '10.0.0.1');
    check('its own beacon is ignored', !list.list().some(x => x.id === SELF));

    console.log('\nforged datagrams');
    asked.length = 0;
    datagram(snap(C), '10.0.0.66');                 // nobody answers there
    await settle();
    check('a machine that does not answer at its address is never listed', !list.list().some(x => x.id === C));
    answers.set('10.0.0.77:3000', snap(B));           // the address answers, as ANOTHER machine
    datagram(snap(C), '10.0.0.77');
    await settle();
    check('an address that answers with another id is not taken for the one announced, nor listed at all', !list.list().some(x => x.id === C || x.url === 'http://10.0.0.77:3000'));
    asked.length = 0;
    datagram(snap(C), '10.0.0.77');
    await settle();
    check('a failed check is not retried at every datagram', asked.length === 0, asked.join(' '));
    datagram(snap(B, { host: '10.9.9.9', url: 'http://10.9.9.9' }), '10.0.0.2');
    check('an address written inside a datagram is never used', list.get('11111111')?.url === 'http://10.0.0.2:3000');
    datagram('{not json');
    datagram(Buffer.alloc(70000).toString());
    check('junk and oversized datagrams change nothing', list.list().length === 1);
    answers.set('10.0.0.88:3000', 'x'.repeat(300 * 1024));
    datagram(snap(C), '10.0.0.88');
    await settle();
    check('an oversized answer to the check is refused', !list.list().some(x => x.id === C));

    console.log('\nimpostors, and moving (2026-12-23 review)');
    // Another device claims B's id from its own address, and answers the check with it.
    answers.set('10.0.0.3:3000', snap(B));
    asked.length = 0;
    datagram(snap(B), '10.0.0.3');
    await settle();
    p = list.get('11111111');
    check('a checked machine still heard does not move to an address that claims its id', p?.url === 'http://10.0.0.2:3000', JSON.stringify(p));
    check('...it is marked in conflict, so no call goes to it', !!p?.conflict, JSON.stringify(p));
    check('...and the claiming address is not even asked', asked.length === 0, asked.join(' '));
    // What a datagram says about a checked machine is not taken.
    datagram(snap(B, { mode: 'admin', accessLocked: true }), '10.0.0.2');
    check('a datagram does not change a checked machine\'s mode or lock', list.get('11111111')?.mode === 'student' && list.get('11111111')?.locked === false);
    clock += DROP_MS + 1000;                          // the conflict ends; B was quiet meanwhile
    await list.tick();
    check('dropped after 120 s without a beacon', !list.list().some(x => x.id === B));
    // A machine that really moves: heard at a new address once the old one is quiet.
    datagram(snap(B), '10.0.0.2');
    await settle();
    clock += 31_000;
    check('stale after 30 s', list.get('11111111')?.stale === true);
    datagram(snap(B), '10.0.0.3');
    check('a machine heard at a new address after going quiet is checked again before use', !list.get('11111111'));
    await settle();
    check('...then used at the new address, with no conflict', list.get('11111111')?.url === 'http://10.0.0.3:3000' && !list.get('11111111')?.conflict, JSON.stringify(list.list()));
    // The check is repeated: a machine that goes into admin mode is seen as such.
    answers.set('10.0.0.3:3000', snap(B, { mode: 'admin' }));
    clock += 31_000;
    datagram(snap(B), '10.0.0.3');
    await settle();
    check('a checked machine is asked again every 30 s, and its answer is what counts', list.get('11111111')?.mode === 'admin', JSON.stringify(list.get('11111111')));
    answers.set('10.0.0.3:3000', snap(B));
    // Two ids that begin alike share a short id: neither is called.
    const B2 = '11111111-ffff-ffff-ffff-ffffffffffff';
    answers.set('10.0.0.4:3000', snap(B2));
    clock += 31_000;
    datagram(snap(B), '10.0.0.3');
    datagram(snap(B2), '10.0.0.4');
    await settle();
    check('two machines with the same short id are both in conflict', list.list().filter(x => x.short === '11111111').every(x => x.conflict) && list.list().filter(x => x.short === '11111111').length === 2, JSON.stringify(list.list()));
    clock += DROP_MS + 60_000;
    await list.tick();

    console.log('\na flood of datagrams');
    asked.length = 0;
    for (let i = 0; i < 500; i++) datagram(snap(`f${String(i).padStart(7, '0')}-aaaa-bbbb-cccc-000000000000`), `10.2.${i >> 8}.${i & 255}`);
    check(`at most ${MAX_PEERS} machines are remembered`, list.peers.size <= MAX_PEERS, list.peers.size);
    check(`at most ${MAX_VERIFYING} checks run at once`, asked.length <= MAX_VERIFYING, asked.length);
    await settle();
    asked.length = 0;
    clock += 31_000;
    for (let port = 3001; port < 3201; port++) datagram(snap(C, { apiPort: port }), '10.0.0.99');
    await settle();
    check('one address rotating ids or ports is asked at most once per 30 s', asked.length <= 1, asked.length);
    clock += DROP_MS + 60_000;
    await list.tick();

    console.log('\naddresses added by hand');
    config.federation.peers = ['10.1.0.5', '10.1.0.6:3100', 'http://evil'];
    answers.set('10.1.0.5:3000', snap(C, { accessLocked: true }));
    clock += 20_000;
    await list.tick();
    p = list.get('22222222');
    check('an added address is asked directly and listed, locked as it says', p?.url === 'http://10.1.0.5:3000' && p.locked === true && p.source === 'added', JSON.stringify(list.list()));
    const silent = list.list().find(x => x.id === 'added:10.1.0.6:3100');
    check('an added address that does not answer is named, with no address to call', silent && silent.stale && silent.url === null && !list.get('10.1.0.6:3100'));
    check('an entry that is not an address is ignored', !list.list().some(x => /evil/.test(x.id)));
    answers.delete('10.1.0.5:3000');                  // it stops answering
    clock += 200_000;
    await list.tick();
    check('an added machine that stops answering stays listed past 120 s (stale)', list.list().some(x => x.id === C && x.stale));
    clock += 500_000;
    await list.tick();
    check('...and is dropped after 10 min', !list.list().some(x => x.id === C));
    config.federation.peers = [];
    clock += 20_000;
    await list.tick();
    check('an address taken off the list is no longer named', !list.list().some(x => x.id.startsWith('added:')));
    answers.set('10.1.0.9:3000', snap(SELF));
    config.federation.peers = ['10.1.0.9'];
    clock += 20_000;
    await list.tick();
    check('an added address that is this machine is not listed', !list.list().some(x => x.id === SELF || x.id === 'added:10.1.0.9:3000'));

    console.log('\none machine at two addresses, and a slow one (2026-12-30 review)');
    const lastB = () => list.list().find(x => x.id === B);
    config.federation.peers = [];
    clock += 700_000;
    await list.tick();
    answers.set('10.0.0.2:3000', snap(B, { ips: ['10.0.0.2', '10.7.0.2'] }));
    datagram(snap(B), '10.0.0.2');
    await settle();
    datagram(snap(B), '10.7.0.2');
    check('its beacon from its second network card is not an impostor', lastB() && !lastB().conflict && lastB().url === 'http://10.0.0.2:3000', JSON.stringify(list.list()));
    clock += 25_000;
    datagram(snap(B), '10.7.0.2');
    clock += 10_000;
    check('...and keeps it heard', lastB()?.stale === false, JSON.stringify(lastB()));
    config.federation.peers = ['lab-pc-3'];
    answers.set('lab-pc-3:3000', snap(B, { ips: ['10.0.0.2', '10.7.0.2'] }));
    clock += 11_000;
    await list.tick();
    datagram(snap(B), '10.0.0.2');
    check('a machine added by its host name is not in conflict with its own beacon', lastB()?.url === 'http://lab-pc-3:3000' && !lastB().conflict, JSON.stringify(list.list()));
    answers.delete('lab-pc-3:3000');
    clock += 35_000;
    await list.tick();
    check('an added machine that stops is listed once, with why', list.list().length === 1 && lastB()?.stale && /ECONNREFUSED/.test(lastB().why || ''), JSON.stringify(list.list()));
    config.federation.peers = [];
    clock += 11_000;
    await list.tick();
    clock += 121_000;
    await list.tick();
    check('taken off the list, it is dropped as any machine is (120 s, not 10 min)', !lastB(), JSON.stringify(list.list()));

    datagram(snap(B), '10.0.0.2');
    await settle();
    answers.set('10.0.0.2:3000', new Error('busy'));
    clock += 31_000; datagram(snap(B), '10.0.0.2'); await settle();
    check('a checked machine that misses one check, still heard, stays listed', !!lastB() && !lastB().stale, JSON.stringify(list.list()));
    for (let i = 0; i < 2; i++) { clock += 31_000; datagram(snap(B), '10.0.0.2'); await settle(); }
    check('...and is no longer after three in a row', !lastB());
    answers.set('10.0.0.3:3000', snap(B));
    asked.length = 0;
    datagram(snap(B), '10.0.0.3');
    await settle();
    check('...but its address does not go to another device while it is heard', !lastB() && !asked.some(u => u.includes('10.0.0.3')), asked.join(' '));
    answers.set('10.0.0.2:3000', snap(B));
    clock += 31_000; datagram(snap(B), '10.0.0.2'); await settle();
    check('...and it comes back by itself', lastB()?.url === 'http://10.0.0.2:3000', JSON.stringify(list.list()));
    clock += 700_000;
    await list.tick();

    console.log('\nfederation switched off');
    answers.set('10.0.0.2:3000', snap(B));
    datagram(snap(B), '10.0.0.2');
    await settle();
    check('(a machine is listed while it is on)', list.list().some(x => x.id === B));
    config.federation.enabled = false;
    check('switched off: nothing is listed', list.list().length === 0);
    await list.tick();
    clock += 31_000;
    datagram(snap(B), '10.0.0.2');
    asked.length = 0;
    config.federation.peers = ['10.1.0.5'];
    clock += 20_000;
    await list.tick();
    check('switched off: no datagram is taken and no added address is asked', list.peers.size === 0 && asked.length === 0, asked.join(' '));
    const off = new PeerList({ configManager: { load: () => ({ config }) }, fetchImpl, now: () => clock, log: {},
        dgramImpl: { createSocket: () => { throw new Error('listened while switched off'); } } });
    let started = true;
    try { off.start(); } catch { started = false; }
    check('switched off: start() does not listen', started && off.socket === null);
    // Switched on while it runs: it listens from the next tick, and stops when switched off.
    const socks = [];
    const live = { instance: { id: SELF }, federation: { enabled: false, peers: [] } };
    const later = new PeerList({ configManager: { load: () => ({ config: live }) }, fetchImpl, now: () => clock, log: {},
        dgramImpl: { createSocket: () => { const s = { on() {}, bind(port) { s.port = port; }, close() { s.closed = true; } }; socks.push(s); return s; } } });
    later.start();
    live.federation = { enabled: true, port: 41999, peers: [] };
    await later.tick();
    check('switched on while it runs: it listens at the next tick', socks.length === 1 && socks[0].port === 41999, socks.length);
    live.federation = { enabled: true, port: 42000, peers: [] };
    await later.tick();
    check('...on the new port when the port changes', socks.length === 2 && socks[0].closed && socks[1].port === 42000, socks.length);
    live.federation = { enabled: false, peers: [] };
    await later.tick();
    check('...and no more once switched off', socks.length === 2 && socks[1].closed && later.socket === null);
    later.stop();
    off.stop();

    console.log(`\npeers: ${fails ? `${fails} FAILED, ` : ''}${passes} checks passed`);
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
