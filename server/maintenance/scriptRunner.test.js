// The Maintenance tab's script runner: Stop is a cancel, not a failure, and a
// stopped run never carries on inside the next one.
// (node server/maintenance/scriptRunner.test.js)
//
// ★ Two things went wrong before this test existed. Pressing Stop killed the
// child, the child exited non-zero, and the run then reported itself as
// "failed — rescan.py exited with code 1", a cause that was never true. And a
// run stopped during its object-info fetch (no child to kill yet) checked the
// SHARED run slot when the fetch came back — which by then held the next task,
// status 'running' — so it went on to rescan and rebuild model-audit.csv inside
// a task the admin had started for something else.
//
// Python and the fetch are stubbed: what is under test is the runner's own
// bookkeeping, and it needs neither ComfyUI nor an interpreter.
const assert = require('assert');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');

// One check below feeds a step's output by hand. Before the runner is loaded: it keeps `spawn`.
const cp = require('child_process');
const realSpawn = cp.spawn;
let fake = null;
cp.spawn = (...a) => fake || realSpawn(...a);

const { ScriptRunner, TASKS } = require('./scriptRunner');

const ok = [];
const check = (label, cond) => { assert.ok(cond, label); ok.push(label); };

/** A promise the test resolves by hand. */
function deferred() {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
}

function runner() {
    const r = new ScriptRunner({ config: () => ({}) });
    r._python = () => 'python';
    r.calls = [];
    return r;
}

const tick = () => new Promise(r => setTimeout(r, 10));

(async () => {
    // 1. the whitelist
    const r0 = runner();
    check('an unknown task is refused', (await r0.start('rm -rf /')).ok === false);
    const portable = TASKS.find(t => t.key === 'portablize-paths');
    // The card used to promise a drive-letter repair the script never does.
    check('the TRELLIS2 path task says what it really touches',
        /TRELLIS2/.test(portable.label) && !/drive letter so it survives/i.test(portable.blurb));

    // 2. ★ Stop during a python step leaves the run CANCELLED, with no invented cause
    const r1 = runner();
    r1._python_step = (py, script) => new Promise((resolve) => {
        r1.calls.push(script);
        // Killing the child makes it exit non-zero, the way a real kill does.
        r1._child = { kill: () => resolve(1) };
    });
    await r1.start('audit-verify');
    await tick();
    check('the task is running', r1.status().status === 'running');
    check('Stop is accepted', r1.stop().ok === true);
    await tick();
    check('★ a stopped run reads as cancelled, not failed', r1.status().status === 'cancelled');
    check('...and carries no made-up exit-code error', r1.status().error === null);

    // 3. ★ a run stopped mid-fetch does not continue inside the next task
    const r2 = runner();
    const fetchGate = deferred();
    const verifyGate = deferred();
    r2._fetchObjectInfo = (writes, run) => fetchGate.promise;
    r2._python_step = (py, script, run) => {
        r2.calls.push(script);
        if (run) run.output.push(`ran ${script}`);
        return script === 'model-audit/verify_audit.py' ? verifyGate.promise : Promise.resolve(0);
    };
    await r2.start('audit-rebuild');
    await tick();
    check('the rebuild is fetching the node list', r2.status().step === 'object-info');
    r2.stop();                       // no child yet: only the flag changes
    check('a new task may start once the old one is stopped', (await r2.start('audit-verify')).ok === true);
    fetchGate.resolve();             // the old fetch finally comes back
    await tick();
    check('★ the stopped rebuild does not go on to rescan',
        !r2.calls.some(s => /rescan|build_csv|scan_links/.test(s)));
    verifyGate.resolve(0);
    await tick();
    const st = r2.status();
    check('the new task finishes as itself', st.key === 'audit-verify' && st.status === 'done');
    check('...with only its own output', st.output.every(l => !/rescan|build_csv/.test(l)));

    // 4. a real failure is still a failure
    const r3 = runner();
    r3._python_step = () => Promise.resolve(2);
    await r3.start('audit-verify');
    await tick();
    check('a step that exits non-zero on its own is reported as failed',
        r3.status().status === 'failed' && /exited with code 2/.test(r3.status().error));

    // 5. a task that writes into the install does not run under a class or an update
    const guarded = (opts) => Object.assign(new ScriptRunner({ config: () => ({}), ...opts }), { _python: () => 'py.exe', _python_step: () => Promise.resolve(0) });
    const serving = guarded({ mode: () => 'student' });
    check('★ a repair is refused while students are served', /serving students/.test((await serving.start('install-repair')).error || ''));
    check('...but the audit can still be verified', (await serving.start('audit-verify')).ok === true);
    const held = guarded({ blocker: () => 'ComfyUI is being updated' });
    check('★ a repair is refused while ComfyUI is being updated', (await held.start('install-repair')).error === 'ComfyUI is being updated');
    check('...and says it is a task that writes, for the routes that ask', await (async () => {
        const r = guarded({}); await r.start('install-repair'); return r.status().mutating === true;
    })());

    // 6. what the scripts print reaches the page whole
    fake = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), pid: 0 });
    const said = runner();
    await said.start('audit-verify');
    const text = Buffer.from('  OK   mod\u00e8les pr\u00e9sents\n  FAIL last line');
    fake.stdout.write(text.subarray(0, 11));      // in the middle of the "\u00e8"
    await tick();
    fake.stdout.end(text.subarray(11)); fake.stderr.end();
    await tick();
    fake.emit('exit', 0); fake.emit('close', 0);
    await tick();
    fake = null;
    check('\u2605 a line that arrives in two pieces is one line, its accents whole',
        said.status().output.some(l => /OK   mod\u00e8les pr\u00e9sents$/.test(l)) && said.status().output.some(l => /FAIL last line$/.test(l)));

    // The node report needs ComfyUI running; the sheet does not.
    const rebuild = TASKS.find(t => t.key === 'audit-rebuild').steps.map(s => s.script);
    check('\u2605 the step that can stop without ComfyUI comes after the sheet', rebuild.indexOf('model-audit/rescan_nodes.py') > rebuild.indexOf('model-audit/build_csv.py'));

    // Every python step names a script that is really in tools/maintenance: a
    // typo would otherwise surface only when an admin presses the button.
    const { MAINT_DIR } = require('./scriptRunner');
    const fsx = require('fs'); const pathx = require('path');
    const missing = TASKS.flatMap(t => t.steps.filter(s => s.kind === 'python' && !fsx.existsSync(pathx.join(MAINT_DIR, s.script))).map(s => `${t.key}: ${s.script}`));
    check(`every task's python script exists (${missing.join(', ') || 'all found'})`, missing.length === 0);
    check('the comfy-kitchen fixes are a task that modifies the install',
        TASKS.some(t => t.key === 'kitchen-fixes' && t.mutating === true && t.steps[0].script === 'fix_comfy_kitchen.py'));

    console.log(`scriptRunner: all ${ok.length} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
