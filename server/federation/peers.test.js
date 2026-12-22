// The peer list behind the MCP server's network-wide view (node server/federation/peers.test.js).
//
// Datagrams are fed in directly, the clock is a variable, and "the network" is a
// stand-in fetch that answers for the addresses a test sets up: nothing is
// sent, nothing listens.
'use strict';

const { PeerList, readSnapshot, parseAdded } = require('./peers');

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

    console.log('\nmoving and going quiet');
    answers.set('10.0.0.3:3000', snap(B));
    datagram(snap(B), '10.0.0.3');
    check('a machine heard at a new address is checked again before use', !list.get('11111111'));
    await settle();
    check('...then used at the new address', list.get('11111111')?.url === 'http://10.0.0.3:3000');
    clock += 31_000;
    check('stale after 30 s', list.get('11111111')?.stale === true);
    clock += 100_000;
    await list.tick();
    check('dropped after 120 s', !list.list().some(x => x.id === B));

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

    console.log(`\npeers: ${fails ? `${fails} FAILED, ` : ''}${passes} checks passed`);
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
