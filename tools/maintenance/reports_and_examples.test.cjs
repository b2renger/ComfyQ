// node tools/maintenance/reports_and_examples.test.cjs
//
// seed_examples, publish_partial_sweep and recover_sweep, run for real on an invented
// machine (testMachine.cjs). All three write by default or replace something that
// took hours to make: what they must not lose is checked here.
const fs = require('fs');
const path = require('path');
const { testMachine, SOURCE } = require('./testMachine.cjs');
const Database = require(path.join(SOURCE, 'server', 'node_modules', 'better-sqlite3'));

let passed = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passed++; console.log('  ok  ' + name); }
    else { process.exitCode = 1; console.error('  FAIL ' + name + (extra ? '\n       ' + String(extra).slice(0, 900) : '')); }
};

const m = testMachine();
const report = path.join(m.data, 'library-sweep-latest.json');
const J = (file) => 'J:\\ComfyUI\\output\\' + file;
const row = (id, over = {}) => ({ id, ok: true, startedAt: '2026-11-13T08:00:00Z', finishedAt: '2026-11-13T08:01:00Z', ingredients: [],
    outputs: [{ kind: 'image', file: `bench_${id}_1_.png`, path: J(`bench_${id}_1_.png`) }], ...over });
const examples = () => {
    const db = new Database(m.db, { readonly: true });
    try { return db.prepare("SELECT id, workflow_id, created_by FROM jobs WHERE user_id = 'examples' ORDER BY workflow_id, id").all(); } finally { db.close(); }
};
const kept = (id) => examples().some(e => e.id === id);

(async () => {
    console.log('\nseeding the examples');
    m.clear();
    m.config();
    for (const id of ['a', 'b']) m.put(path.join(m.comfy, 'output', `bench_${id}_1_.png`));
    // c's result is not on the disk; d's run failed.
    m.put(report, JSON.stringify({ results: [row('a'), row('b'), row('c'), row('d', { ok: false, outputs: [] })] }));
    const h = m.history();
    for (const id of ['a', 'b', 'c', 'd']) h.add('old-' + id, 'examples', id, 'library-sweep');
    h.add('spec-a', 'examples', 'a', 'speciality:interior');
    h.add('student', 'Zoe', 'a');
    h.close();

    let r = await m.run('seed_examples.cjs', '--dry', '--replace');
    check('a dry run writes nothing', r.code === 0 && examples().length === 5, r.out);
    check('and says what the real one would replace', /replaced\s+2 earlier example job\(s\) would go/.test(r.out), r.out);
    r = await m.run('seed_examples.cjs', '--replace');
    check('★ the results are found under the drive letter there is now', /examples\s+2 jobs written/.test(r.out), r.out);
    check('the cards that got a new example lost the old one', !kept('old-a') && !kept('old-b') && examples().filter(e => ['a', 'b'].includes(e.workflow_id) && e.created_by === 'library-sweep').length === 2);
    check('★ a card whose result is not on the disk keeps the example it had', kept('old-c'), r.out);
    check('so does one whose run failed', kept('old-d') && /kept\s+2 earlier/.test(r.out), r.out);
    check('a speciality\'s example is not the showcase\'s to touch', kept('spec-a'));

    console.log('\na speciality');
    for (const id of ['b', 'c']) {
        m.put(path.join(m.repo, 'workflows', id, id + '.meta.json'), JSON.stringify({ schemaVersion: 1, id, name: id, category: 't2i', version: '1.0.0', workflowFile: id + '.api.json', apiFormat: true, exposedParameters: [] }));
        m.put(path.join(m.repo, 'workflows', id, id + '.api.json'), '{"1":{"class_type":"SaveImage","inputs":{"images":["2",0],"filename_prefix":"x"}},"2":{"class_type":"EmptyImage","inputs":{}}}');
    }
    const table = path.join(m.repo, 'tools', 'test-suite', 'speciality-interior.suite.csv');
    m.put(table, 'id,workflow\nb@first,b\nb@second,b\nc,c\n');
    const made = (id, hour) => row(id, { ...(id.includes('@') ? { variantOf: id.split('@')[0] } : {}), startedAt: `2026-11-13T${hour}:00:00Z`, finishedAt: `2026-11-13T${hour}:01:00Z`,
        outputs: [{ kind: 'image', file: 'bench_b_1_.png', path: J('bench_b_1_.png') }] });
    // "first" was run again after "second"; "gone" was taken out of the table since.
    m.put(path.join(m.data, 'specialities', 'interior', 'library-sweep-latest.json'), JSON.stringify({ results: [made('b@gone', '07'), made('b@second', '08'), made('b@first', '09'), row('c')] }));
    const h2 = m.history();
    h2.add('spec-b', 'examples', 'b', 'speciality:interior');
    h2.add('spec-c', 'examples', 'c', 'speciality:interior');
    h2.close();
    r = await m.run('seed_examples.cjs', '--speciality', 'interior', '--replace');
    check('★ the card that got no new example keeps its old one', kept('spec-c') && !kept('spec-b'), r.out);
    check('one of a card its suite no longer has goes', !kept('spec-a'));
    check('★ a run taken out of the table is not seeded', /left out\s+1 run\(s\) the table no longer has: b@gone/.test(r.out) && /examples\s+2 jobs written/.test(r.out), r.out);
    const db = new Database(m.db, { readonly: true });
    const dates = db.prepare("SELECT scheduled_at AS at, finished_at AS fin FROM jobs WHERE created_by = 'speciality:interior' AND workflow_id = 'b' ORDER BY rowid").all();
    db.close();
    check('★ the examples are dated in the order of the table, whatever ran last', dates.length === 2 && dates[1].at > dates[0].at && dates.every(d => d.fin > d.at), JSON.stringify(dates));
    const before = examples().length;
    m.put(table, 'id,workflow\nb@first,b\nb@second,no_such_card\nc,c\n');
    r = await m.run('seed_examples.cjs', '--speciality', 'interior', '--replace');
    check('★ a row that cannot be read stops it, and costs no example', r.code === 1 && /no_such_card/.test(r.out) && examples().length === before, r.out);
    m.put(table, 'id,workflow\n');
    r = await m.run('seed_examples.cjs', '--speciality', 'interior', '--replace');
    check('★ a table with no row empties nothing', r.code === 1 && examples().length === before, r.out);
    for (const id of ['b', 'c']) fs.rmSync(path.join(m.repo, 'workflows', id), { recursive: true });

    console.log('\npublishing a run that was killed');
    const jsonl = path.join(m.data, 'library-sweep-x.jsonl');
    m.put(path.join(m.repo, 'workflows', 'a', 'a.meta.json'), '{}');
    m.put(path.join(m.repo, 'workflows', 'b', 'b.meta.json'), '{}');
    m.put(jsonl, [{ type: 'start', at: '2026-11-14T08:00:00Z', bundles: 2, ids: ['a', 'b'] }, { type: 'bundle', ...row('a', { wallSec: 7 }) }].map(l => JSON.stringify(l)).join('\n') + '\n{"type":"bundle","id":"b","ok":tr');
    const was = fs.readFileSync(report, 'utf8');
    for (const flag of ['--dry-run', '--help', '-n']) {
        r = await m.run('publish_partial_sweep.cjs', jsonl, flag);
        check(`★ ${flag} publishes nothing`, r.code === 1 && fs.readFileSync(report, 'utf8') === was, r.out);
    }
    r = await m.run('publish_partial_sweep.cjs', jsonl);
    check('★ a last line cut in half is left out, and the rest published', r.code === 0 && /skipped\s+1 line/.test(r.out) && JSON.parse(fs.readFileSync(report, 'utf8')).results[0].wallSec === 7, r.out);
    check('★ the report it replaced is kept beside it', fs.readFileSync(report + '.bak', 'utf8') === was);

    console.log('\nrebuilding a report from the traces');
    fs.writeFileSync(report, was);
    fs.rmSync(report + '.bak');
    r = await m.run('recover_sweep.cjs', '--write');
    check('★ --write alone is refused: it would look back 6 h and publish what it sees', r.code === 1 && fs.readFileSync(report, 'utf8') === was, r.out);
    r = await m.run('recover_sweep.cjs', '--since', '2026-12-01T00:00', '--write');
    check('★ nothing found is not published as an empty report', r.code === 1 && fs.readFileSync(report, 'utf8') === was, r.out);
    // Two graphics cards' figures: the sweep is the one that wrote the newest.
    m.put(path.join(m.repo, 'workflows', 'a', 'a.rtx-4090.runtime.json'), JSON.stringify({ gpu: 'RTX 4090', calibratedAt: '2026-11-02T10:00:00Z', durationMs: 90000 }));
    m.put(path.join(m.repo, 'workflows', 'a', 'a.rtx-5090.runtime.json'), JSON.stringify({ gpu: 'RTX 5090', calibratedAt: '2026-12-02T10:00:00Z', durationMs: 60000 }));
    r = await m.run('recover_sweep.cjs', '--since', '2026-12-01T00:00', '--write');
    const now = fs.existsSync(report) && JSON.parse(fs.readFileSync(report, 'utf8')).results;
    check('★ what it found replaces its row, and the published rows it did not find stay', r.code === 0 && now.length === 2
        && now.find(x => x.id === 'a').recovered === true && now.find(x => x.id === 'b').recovered === undefined, r.out);
    check('its rows say when they started, which the wipe reads', now && now.find(x => x.id === 'a').startedAt === '2026-12-02T09:59:00.000Z');
    check('and the report before it is kept', fs.existsSync(report + '.bak'));
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => {
    m.remove();
    console.log(`reports_and_examples: ${passed} checks passed`);
});
