// fork_watch: the decision rules, and a real search on a throwaway git repo (no network).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseArgs, evaluate, exitCode, gitGrep, gitFiles, fetchUpstream } = require('./fork_watch.cjs');

let passed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { console.error('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; }
}
console.log('fork_watch');

check('an unknown flag, --help included, is refused', () => {
    assert.ok(parseArgs(['--help']).error);
    assert.ok(parseArgs(['--fetch']).error);
    assert.deepStrictEqual(parseArgs([]), { fetch: true });
    assert.deepStrictEqual(parseArgs(['--no-fetch']), { fetch: false });
});

check('ComfyUI: in the installed release is a signal, on master only is "coming", nowhere is quiet', () => {
    const s = { where: 'comfy' };
    assert.strictEqual(evaluate(s, { release: true, master: true }).state, 'signal');
    assert.strictEqual(evaluate(s, { release: false, master: true }).state, 'coming');
    assert.strictEqual(evaluate(s, { release: false, master: false }).state, 'quiet');
});

check('expect "absent": the code we work around disappearing is the signal', () => {
    const s = { where: 'comfy', expect: 'absent' };
    assert.strictEqual(evaluate(s, { release: true, master: true }).state, 'quiet');
    assert.strictEqual(evaluate(s, { release: true, master: false }).state, 'coming');
    assert.strictEqual(evaluate({ where: 'upstream', expect: 'absent' }, { upstream: false }).state, 'signal');
});

check('a search that could not run is UNKNOWN, never quiet', () => {
    assert.strictEqual(evaluate({ where: 'comfy' }, { release: null, master: false }).state, 'unknown');
    assert.strictEqual(evaluate({ where: 'upstream' }, { upstream: null }).state, 'unknown');
    assert.strictEqual(exitCode([{ state: 'quiet' }, { state: 'unknown' }, { state: 'signal' }]), 1);
    assert.strictEqual(exitCode([{ state: 'quiet' }, { state: 'coming' }]), 2);
    assert.strictEqual(exitCode([{ state: 'quiet' }]), 0);
});

check('git searches find, miss, and fail loudly on a ref that does not exist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-watch-'));
    try {
        const g = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
        g('init', '-q');
        fs.mkdirSync(path.join(dir, 'lib'));
        fs.writeFileSync(path.join(dir, 'lib', 'nodes.py'), 'class TrainGaussianSplat:\n    pass\n');
        fs.writeFileSync(path.join(dir, 'lib', 'csrc.cp312-win_amd64.pyd'), 'x');
        g('add', '.');
        g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'fixture');
        assert.strictEqual(gitGrep(dir, 'HEAD', 'class\\s+\\w*Train\\w*Splat\\b', ['lib']), true);
        assert.strictEqual(gitGrep(dir, 'HEAD', '\\bvggt\\b', ['lib']), false);
        assert.strictEqual(gitGrep(dir, 'no-such-ref', 'class', ['lib']), null);
        assert.strictEqual(gitGrep(dir, 'HEAD', '\\bvggt\\b', ['lib/']), false);
        assert.strictEqual(gitGrep(dir, 'HEAD', '\\bvggt\\b', ['*.py', ':(exclude)lib']), false);
        // Upstream moved the file: nothing was searched, so nothing was "not found".
        assert.strictEqual(gitGrep(dir, 'HEAD', '\\bvggt\\b', ['lib/moved.py']), null);
        assert.strictEqual(gitGrep(dir, 'HEAD', 'TrainGaussian', ['lib', 'lib/moved.py']), true);
        // A clone made by the panel: it has an origin and no "upstream".
        const fork = path.join(dir, 'fork');
        spawnSync('git', ['init', '-q', fork]);
        g('branch', '-f', 'main');
        assert.strictEqual(fetchUpstream(fork, { upstream: dir, upstreamRef: 'upstream/main' }).ok, true);
        assert.strictEqual(gitGrep(fork, 'upstream/main', 'TrainGaussian', ['lib']), true);
        assert.strictEqual(gitFiles(dir, 'HEAD', '\\.pyd$'), true);
        assert.strictEqual(gitFiles(dir, 'HEAD', '\\.so$'), false);
        assert.strictEqual(gitFiles(dir, 'no-such-ref', '\\.pyd$'), null);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

check('the watch list is well formed: every signal says where, what and what it means', () => {
    const w = JSON.parse(fs.readFileSync(path.join(__dirname, 'fork-watch.json'), 'utf8'));
    assert.ok(w.comfyControl && w.comfyControl.pattern);
    for (const p of w.packs) {
        assert.ok(p.name && p.dir && p.pinned && Array.isArray(p.changes) && p.changes.length, p.name);
        if (p.upstream) assert.ok(p.upstreamRef && p.upstreamControl && p.upstreamControl.pattern, `${p.name}: upstream needs a ref and a control`);
        for (const c of p.changes) {
            assert.ok(c.what && c.why && c.dropWhen && c.signals.length, `${p.name}: ${c.what}`);
            for (const s of c.signals) {
                assert.ok(['comfy', 'upstream', 'upstream-files'].includes(s.where), `${p.name}: where ${s.where}`);
                assert.ok(s.pattern && s.means, `${p.name}: ${s.means}`);
                assert.ok(!s.where.startsWith('upstream') || p.upstream, `${p.name}: an upstream signal on a pack with no upstream`);
                assert.ok(!s.expect || s.expect === 'absent', `${p.name}: expect ${s.expect}`);
            }
        }
    }
});

check('every signal pattern matches its own example (a pattern that can never match cannot hide as "quiet")', () => {
    const w = JSON.parse(fs.readFileSync(path.join(__dirname, 'fork-watch.json'), 'utf8'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-watch-ex-'));
    try {
        const g = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
        g('init', '-q');
        const sigs = w.packs.flatMap(p => p.changes.flatMap(c => c.signals));
        sigs.forEach((s, i) => fs.writeFileSync(path.join(dir, `s${i}.txt`), (s.example || '') + '\n'));
        fs.writeFileSync(path.join(dir, 'neutral.txt'), 'class KSampler:\n    pass\n');
        g('add', '.');
        g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'examples');
        sigs.forEach((s, i) => {
            assert.ok(s.example, `no example for: ${s.means}`);
            if (s.where === 'upstream-files') {
                assert.ok(new RegExp(s.pattern, 'm').test(s.example), `files pattern misses its example: ${s.means}`);
                assert.ok(!new RegExp(s.pattern, 'm').test('lib/gsplat/__init__.py'), `files pattern matches anything: ${s.means}`);
            } else {
                assert.strictEqual(gitGrep(dir, 'HEAD', s.pattern, [`s${i}.txt`]), true, `pattern misses its example: ${s.means}`);
                assert.strictEqual(gitGrep(dir, 'HEAD', s.pattern, ['neutral.txt']), false, `pattern matches anything: ${s.means}`);
            }
        });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

console.log(`${passed} passed`);
