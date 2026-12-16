// node server/workflows/addedDates.test.js
// The added-date source of the admin library's newest / oldest sort. git is never
// called: `run` is a stub, and the bundles live in a temporary folder.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AddedDates, parseGitLog } = require('./addedDates');

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };

// What `git log --no-renames --diff-filter=A --format=%x00%at --name-only` prints: newest first.
const LOG = [
    '\u00001797300000', '', 'workflows/new_card/new_card.meta.json', 'workflows/new_card/new_card.api.json',
    '\u00001790000000', '', 'workflows/old_card/old_card.meta.json',
    '\u00001780000000', '', 'workflows/old_card/old_card.meta.json',   // deleted and re-added: keep the first
    '\u00001785000000', '', 'workflows/_candidate_workflows/x/x.meta.json', 'other/thing/thing.meta.json',
    'workflows/a/b.meta.json',                                          // not <id>/<id>.meta.json
].join('\n');

console.log('addedDates');
check('parses ids from <dir>/<id>/<id>.meta.json and keeps the oldest add', () => {
    const m = parseGitLog(LOG, 'workflows');
    assert.strictEqual(m.get('new_card'), 1797300000);
    assert.strictEqual(m.get('old_card'), 1780000000);
    assert.ok(!m.has('a') && !m.has('thing'));
});
check('a folder outside the workflows dir is ignored', () => {
    assert.ok(!parseGitLog(LOG, 'workflows').has('x'), 'a bundle nested in a staging folder is not a card');
    assert.ok(!parseGitLog(LOG, 'elsewhere').has('new_card'));
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'added-'));
const wf = path.join(tmp, 'workflows');
for (const id of ['new_card', 'old_card', 'local_card']) {
    fs.mkdirSync(path.join(wf, id), { recursive: true });
    fs.writeFileSync(path.join(wf, id, `${id}.meta.json`), '{}');
}
const stub = (calls) => (args) => {
    calls.push(args[0]);
    if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return tmp + '\n';
    if (args[0] === 'rev-parse') return 'abc\n';
    if (args[0] === 'log') return LOG;
    throw new Error('unexpected ' + args.join(' '));
};
try {
    check('a committed bundle gets its git date, an uncommitted one its file date, labelled', () => {
        const a = new AddedDates(wf, { run: stub([]) });
        assert.deepStrictEqual(a.get('old_card'), { at: new Date(1780000000 * 1000).toISOString(), from: 'git' });
        const local = a.get('local_card');
        assert.strictEqual(local.from, 'file');
        assert.ok(Math.abs(Date.parse(local.at) - Date.now()) < 60000, local.at);
    });
    check('a missing bundle has no date', () => {
        assert.strictEqual(new AddedDates(wf, { run: stub([]) }).get('nope'), null);
    });
    check('git failing falls back to file dates instead of throwing', () => {
        const a = new AddedDates(wf, { run: () => { throw new Error('fatal: detected dubious ownership'); } });
        const warn = console.warn; console.warn = () => {};
        try { assert.strictEqual(a.get('old_card').from, 'file'); } finally { console.warn = warn; }
    });
    check('a listing asks git once, not once per card; HEAD is rechecked after the interval', () => {
        const calls = [];
        let t = 0;
        const a = new AddedDates(wf, { run: stub(calls), now: () => t, recheckMs: 1000 });
        a.get('new_card'); a.get('old_card'); a.get('local_card');
        assert.strictEqual(calls.filter(c => c === 'log').length, 1);
        const before = calls.length;
        a.get('new_card');
        assert.strictEqual(calls.length, before, 'no git call inside the interval');
        t = 5000; a.get('new_card');
        assert.ok(calls.length > before, 'HEAD asked again after the interval');
        assert.strictEqual(calls.filter(c => c === 'log').length, 1, 'same HEAD: the log is not reread');
    });
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`${passed} passed`);
