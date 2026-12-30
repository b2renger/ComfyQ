// node tools/maintenance/wipe_for_clone.test.cjs
//
// The clone wipe, run for real on an invented machine (testMachine.cjs): copies in a
// temporary folder, which cannot reach this machine's install.
//
// The invented drive was J: when its report was made. It no longer is, which is the
// case that deleted the showcase.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { testMachine, SOURCE } = require('./testMachine.cjs');
const Database = require(path.join(SOURCE, 'server', 'node_modules', 'better-sqlite3'));

let passed = 0;
const check = (name, cond, extra = '') => {
    if (cond) { passed++; console.log('  ok  ' + name); }
    else { process.exitCode = 1; console.error('  FAIL ' + name + (extra ? '\n       ' + String(extra).slice(0, 900) : '')); }
};

const m = testMachine();
const { tmp, portable, comfy, data, put, has } = m;
const NAME = 'Zoe-Martin-Unmistakable';
const J = (rel) => `J:\\ComfyUI\\output\\${rel.replace(/\//g, '\\')}`;

/** Everything a used machine has, from scratch. */
function machine(over = {}) {
    m.clear();
    put(path.join(comfy, 'output', 'bench_a_1_.png'), 'showcase');
    put(path.join(comfy, 'output', 'sub', 'bench_b_1_.png'), 'showcase');
    put(path.join(comfy, 'output', 'bench_s_1_.png'), 'speciality');
    put(path.join(comfy, 'output', `${NAME}_2026.png`), 'a student');
    put(path.join(comfy, 'output', `Batch of ${NAME}`, 'shots', '1.png'), 'a student');
    put(path.join(comfy, 'input', 'comfyq_session__1_1__me.png'));
    put(path.join(comfy, 'input', 'comfyq_batchprep_0a1b2c.png'));
    put(path.join(comfy, 'input', 'comfyq_placeholder.png'));
    put(path.join(comfy, 'input', 'owner.png'));
    put(path.join(comfy, 'models', 'loras', 'half.safetensors.part'));
    put(path.join(comfy, 'models', 'loras', 'whole.safetensors'));
    put(path.join(comfy, 'user', 'comfyui.log'), NAME);
    put(path.join(m.training, 'datasets', 'faces', '1.png'));
    put(path.join(data, 'library-sweep-latest.json'), JSON.stringify({ results: [
        { id: 'a', ok: true, startedAt: '2026-11-13T08:00:00Z', outputs: [{ file: 'bench_a_1_.png', path: J('bench_a_1_.png') }, { file: 'node 3', kind: 'text', text: 'hi' }] },
        { id: 'b', ok: true, startedAt: '2026-11-13T08:10:00Z', outputs: [{ file: 'sub/bench_b_1_.png', path: J('sub/bench_b_1_.png') }] },
    ] }));
    put(path.join(data, 'specialities', 'interior', 'library-sweep-latest.json'), JSON.stringify({ results: [
        { id: 's', ok: true, outputs: [{ file: 'bench_s_1_.png', path: J('bench_s_1_.png') }] }] }));
    put(path.join(data, '.serving'), '');
    m.config({ ...over, comfy_ui: { hf_token: 'hf_NEVER_PRINTED', ...over.comfy_ui } });
    history(m.db);
}
function history(file) {
    const h = m.history(file);
    for (let i = 0; i < 400; i++) h.add(`j${i}`, `${NAME}-${i}`, 'a');
    h.add('ex', 'examples', 'a');
    h.close();
}
const names = (file) => {
    let n = 0;
    for (const f of [file, file + '-wal', file + '-journal']) if (fs.existsSync(f)) n += fs.readFileSync(f).toString('latin1').split(NAME).length - 1;
    return n;
};
const rows = (file) => { const db = new Database(file, { readonly: true }); try { return db.prepare('SELECT COUNT(*) c FROM jobs').get().c; } finally { db.close(); } };

const wipe = (...args) => m.run('wipe_for_clone.cjs', ...args);
// (Not SQLite's own -shm and -wal, which even a reader makes.)
const everything = () => fs.readdirSync(tmp, { recursive: true }).filter(f => !/node_modules|-shm$|-wal$/.test(String(f))).sort().join('\n');

(async () => {
    const db = m.db;
    console.log('\na dry run');
    machine();
    let before = everything();
    let r = await wipe('--dry');
    check('it changes nothing', r.code === 0 && everything() === before && rows(db) === 401, r.out);
    check('it finds the showcase under the drive letter there is now', /3 kept as examples/.test(r.out), r.out);

    console.log('\nthe wipe');
    r = await wipe();
    check('it finishes', r.code === 0, r.out);
    check('★ the showcase and the speciality results are kept, although their recorded drive is gone',
        has(comfy, 'output', 'bench_a_1_.png') && has(comfy, 'output', 'sub', 'bench_b_1_.png') && has(comfy, 'output', 'bench_s_1_.png'), r.out);
    check('students\' results are gone, and the folders named after their batches',
        !has(comfy, 'output', `${NAME}_2026.png`) && !has(comfy, 'output', `Batch of ${NAME}`));
    check('uploads and what a cut batch was preparing are gone', !has(comfy, 'input', 'comfyq_session__1_1__me.png') && !has(comfy, 'input', 'comfyq_batchprep_0a1b2c.png'));
    check('the owner\'s inputs, the placeholder and whole models stay',
        has(comfy, 'input', 'owner.png') && has(comfy, 'input', 'comfyq_placeholder.png') && has(comfy, 'models', 'loras', 'whole.safetensors') && !has(comfy, 'models', 'loras', 'half.safetensors.part'));
    check('the job history is empty', rows(db) === 0);
    check('★ and no name can still be read in its file', names(db) === 0, names(db));
    check('it does not boot into serving', !has(data, '.serving'));
    check('★ training pictures are named, and left', /ComfyUI_windows_training/.test(r.out) && has(m.training, 'datasets', 'faces', '1.png'), r.out);
    check('★ so are ComfyUI\'s own logs', /comfyui\*\.log/.test(r.out) && has(comfy, 'user', 'comfyui.log'));
    check('a token still in config.json is named, never shown', /comfy_ui\.hf_token/.test(r.out) && !/NEVER_PRINTED/.test(r.out));
    check('it says the examples have to be made again', /1 seeded examples/.test(r.out));
    r = await wipe();
    check('running it again is harmless', r.code === 0 && has(comfy, 'output', 'bench_a_1_.png'), r.out);

    console.log('\nwhat it refuses, before anything is removed');
    const refused = async (name, says, ...args) => {
        const was = everything();
        const x = await wipe(...args);
        check(name, x.code === 1 && says.test(x.out) && everything() === was && rows(db) === 401 && has(data, '.serving'), x.out);
    };
    machine();
    await refused('an option it does not know', /Unknown option/, '--dryrun');
    await refused('--help', /Usage/, '--help');
    fs.unlinkSync(path.join(comfy, 'output', 'bench_a_1_.png'));
    await refused('★ a showcase file that is not on the disk', /1 of the 3 files the reports name are not in/);
    r = await wipe('--accept-missing');
    check('...unless that is accepted', r.code === 0 && rows(db) === 0 && has(comfy, 'output', 'bench_s_1_.png'), r.out);

    machine();
    const holder = new Database(db);                 // open and idle, as ComfyQ serving has it
    holder.prepare('SELECT COUNT(*) FROM jobs').get();
    await refused('★ a job history another program has open', /has the job history open/);
    holder.close();

    const srv = http.createServer((q, s) => { s.setHeader('content-type', 'application/json'); s.end('{"mode":"admin"}'); });
    await new Promise(res => srv.listen(0, '127.0.0.1', res));
    machine({ top: { server: { port: srv.address().port, host: '127.0.0.1' } } });
    await refused('★ ComfyQ still running', /ComfyQ is running/);
    r = await wipe('--dry');
    check('...while the dry run may look at a running one', r.code === 0, r.out);
    srv.close();

    machine({ comfy_ui: { output_dir: portable } });   // not a folder that holds the node_modules link
    await refused('★ an output folder that holds the install', /holds the install itself/);
    if (process.platform === 'win32') {
        const far = [...'QRSTUVWXYZ'].find(l => !fs.existsSync(`${l}:\\`));
        machine({ comfy_ui: { output_dir: `${far}:\\shared\\output` } });
        await refused('★ an output folder on another drive, the install being here', /an output folder on another drive/);
    }
    machine();
    put(path.join(data, 'specialities', 'interior', 'library-sweep-latest.json'), '{ cut');
    await refused('a speciality report that cannot be read', /cannot be read/);

    console.log('\na job history that is not at the default place');
    machine({ queue: { dbPath: path.join(tmp, 'elsewhere', 'queue.sqlite') } });
    history(path.join(tmp, 'elsewhere', 'queue.sqlite'));
    r = await wipe();
    check('★ the one config.json names is emptied', r.code === 0 && rows(path.join(tmp, 'elsewhere', 'queue.sqlite')) === 0 && names(path.join(tmp, 'elsewhere', 'queue.sqlite')) === 0, r.out);
    check('and the one left behind at the default place', rows(db) === 0);
    machine({ comfy_ui: { output_dir: 'output' } });
    r = await wipe();
    check('a relative output folder is ComfyUI\'s, wherever this is typed', r.code === 0 && !has(comfy, 'output', `${NAME}_2026.png`) && has(comfy, 'output', 'bench_a_1_.png'), r.out);
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => {
    m.remove();
    console.log(`wipe_for_clone: ${passed} checks passed`);
});
