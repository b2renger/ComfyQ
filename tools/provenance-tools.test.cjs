// The command-line tools about models and links (node tools/provenance-tools.test.cjs):
// exclusive.cjs, harvest.cjs, verify.cjs, card-links/check.cjs and the two graph
// converters. Each runs as a person runs it, in a small copy of the repo in the temp
// folder: an invented library, a fetch that answers from a table, a browser that is a
// stand-in. Nothing here reaches the network, ComfyUI or the real library.
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provenance-tools-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

const at = (...p) => path.join(root, ...p);
const write = (rel, v) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
const read = (rel) => JSON.parse(fs.readFileSync(at(rel), 'utf8'));
for (const dir of ['tools/model-provenance', 'tools/card-links', 'tools/api-to-ui', 'tools/ui-to-api', 'server/workflows', 'server/batch']) {
    fs.mkdirSync(at(dir), { recursive: true });
    for (const f of fs.readdirSync(path.join(REPO, dir))) {
        if (/\.(c?js|mjs)$/.test(f) && !/\.test\./.test(f)) fs.copyFileSync(path.join(REPO, dir, f), at(dir, f));
    }
}

let passes = 0;
const fails = [];
const check = (name, fn) => {
    try { fn(); passes++; console.log('  ok   ' + name); }
    catch (e) { fails.push(name); console.error(`  FAIL ${name}\n       ${String(e.message).split('\n').slice(0, 6).join('\n       ')}`); }
};
// The answers of the pretend network, by url: { status, headers }. Anything else: no network.
write('net.cjs', `const t = JSON.parse(process.env.NET || '{}');
globalThis.fetch = async (u) => { const r = t[u]; if (!r) throw new Error('no network'); const res = new Response(null, r); Object.defineProperty(res, 'url', { value: u }); return res; };
const real = setTimeout; globalThis.setTimeout = (f, ms, ...a) => real(f, Math.min(ms, 5), ...a);`);
const run = (rel, args = [], env = {}) => {
    const r = spawnSync(process.execPath, ['--require', at('net.cjs'), at(rel), ...args], {
        cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, COMFY_ROOT: at('comfy'), MODEL_AUDIT_CSV: '', ...env },
    });
    return { code: r.status, out: r.stdout + r.stderr };
};

// ---------------------------------------------------------------- an invented library
const HF = 'https://huggingface.co';
const loader = (name) => ({ 1: { class_type: 'UNETLoader', inputs: { unet_name: name } } });
const ui = (name, notes = []) => ({ nodes: [{ id: 1, type: 'UNETLoader', widgets_values: [name] }, ...notes.map((t, i) => ({ id: 10 + i, type: 'Note', widgets_values: [t] }))] });
const card = (id, models, { notes, graph = models[0].file } = {}) => {
    write(`workflows/${id}/${id}.api.json`, loader(graph));
    write(`workflows/${id}/${id}_template.json`, ui(graph, notes));
    write(`workflows/${id}/${id}.meta.json`, { name: id, requirements: { models } });
};
const models = 'comfy/models/diffusion_models';
const OLD = new Date('2026-01-01');
const weight = (rel) => { write(rel, 'x'); fs.utimesSync(at(rel), OLD, OLD); };
const reset = () => {
    for (const d of ['workflows', 'comfy', 'demo', '.comfyq-lanes']) fs.rmSync(at(d), { recursive: true, force: true });
    fs.rmSync(at('config.json'), { force: true });
    write('tools/model-provenance/known-sources.json', { _README: 'x' });
    write('tools/model-provenance/dead-links.json', { dead: [] });
    card('card_a', [{ file: 'alpha.safetensors' }]);
    card('card_b', [{ file: 'beta.safetensors' }]);
    weight(`${models}/alpha.safetensors`);
    weight(`${models}/beta.safetensors`);
    fs.mkdirSync(at('comfy/user/default/workflows'), { recursive: true });
    fs.mkdirSync(at('demo'), { recursive: true });
};
const config = (maintenance) => ({ schemaVersion: 2, comfy_ui: { root_path: at('comfy') }, maintenance });

// ---------------------------------------------------------------- exclusive.cjs
console.log('\nexclusive.cjs: what the panel doubts, the command line doubts');
const SAFE = (out) => (/safe to delete[^\n]*\n([\s\S]*?)\n\n/.exec(out) || ['', ''])[1];
const exclusive = (...a) => run('tools/model-provenance/exclusive.cjs', a.length ? a : ['card_a']);

reset(); write('config.json', config({ workflowScanDirs: [at('demo')] }));
check('a model only the removed card uses is safe', () => { const r = exclusive(); assert.strictEqual(r.code, 0, r.out); assert.match(SAFE(r.out), /alpha\.safetensors/); });
check('--unused says the same of a model nothing names', () => {
    weight(`${models}/gamma.safetensors`);
    const r = exclusive('--unused');
    assert.match(SAFE(r.out), /gamma\.safetensors/); assert.doesNotMatch(SAFE(r.out), /alpha/);
});
check('a saved workflow that cannot be read: nothing is safe, and the file is named', () => {
    write('demo/half.json', '{"nodes":[{"type":"UNETLoader","widgets_values":["alpha.saf');
    const r = exclusive();
    assert.doesNotMatch(SAFE(r.out), /alpha/, r.out); assert.match(r.out, /INCOMPLETE/); assert.match(r.out, /half\.json/);
    fs.rmSync(at('demo/half.json'));
});
check('a folder that is switched off is said, and what it names is not safe', () => {
    write('demo/mine.json', ui('alpha.safetensors'));
    write('config.json', config({ workflowScanDirs: [at('demo')], scanDirsOff: [at('demo')] }));
    const r = exclusive();
    assert.doesNotMatch(SAFE(r.out), /alpha/, r.out); assert.match(r.out, /switched off/); assert.match(r.out, /mine\.json/);
});
check('a configured folder that is not there', () => {
    write('config.json', config({ workflowScanDirs: [at('gone')] }));
    const r = exclusive();
    assert.doesNotMatch(SAFE(r.out), /alpha/, r.out); assert.match(r.out, /gone/);
});
check('a second file of the same name', () => {
    write('config.json', config({ workflowScanDirs: [at('demo')] })); fs.rmSync(at('demo/mine.json'));
    weight('comfy/models/checkpoints/alpha.safetensors');
    const r = exclusive();
    assert.doesNotMatch(SAFE(r.out), /alpha/, r.out); assert.match(r.out, /also exists at/);
    fs.rmSync(at('comfy/models/checkpoints'), { recursive: true });
});
check('a config.json with a comma too many stops it', () => {
    write('config.json', JSON.stringify(config({ workflowScanDirs: [at('demo')] })).replace(/}$/, ',}'));
    const r = exclusive(); assert.strictEqual(r.code, 2, r.out); assert.doesNotMatch(r.out, /safe to delete/);
});
check('a config.json saved by Notepad with its mark is read', () => {
    write('demo/mine.json', ui('alpha.safetensors'));
    write('config.json', '\ufeff' + JSON.stringify(config({ workflowScanDirs: [at('demo')] })));
    const r = exclusive(); assert.strictEqual(r.code, 0, r.out); assert.match(r.out, /still used by the workflow .*mine\.json/);
});
check('an argument it does not know stops it', () => assert.strictEqual(exclusive('--unusd', 'card_a').code, 2));
check('a COMFY_ROOT that holds no models is refused, not reported as empty', () => {
    const r = run('tools/model-provenance/exclusive.cjs', ['card_a'], { COMFY_ROOT: root });
    assert.strictEqual(r.code, 2, r.out);
});

// ---------------------------------------------------------------- harvest.cjs
console.log('\nharvest.cjs: a correction is never lost in silence');
const harvest = (args = [], env) => run('tools/model-provenance/harvest.cjs', args, env);
const link = (repo, f) => `${HF}/${repo}/resolve/main/${f}`;
check('a comma too many in known-sources.json changes nothing', () => {
    reset();
    card('card_a', [{ file: 'alpha.safetensors', url: link('right/repo', 'alpha.safetensors') }], { notes: [link('wrong/repo', 'alpha.safetensors')] });
    write('tools/model-provenance/known-sources.json', `{"alpha.safetensors":{"override":true,"url":"${link('right/repo', 'alpha.safetensors')}"},}`);
    const r = harvest(['--write']);
    assert.strictEqual(r.code, 2, r.out);
    assert.strictEqual(read('workflows/card_a/card_a.meta.json').requirements.models[0].url, link('right/repo', 'alpha.safetensors'));
});
check('a broken meta stops it before the first is written', () => {
    reset();
    card('card_a', [{ file: 'alpha.safetensors' }], { notes: [link('some/repo', 'alpha.safetensors')] });
    write('workflows/card_b/card_b.meta.json', '{');
    const r = harvest(['--write']);
    assert.strictEqual(r.code, 2, r.out); assert.ok(!read('workflows/card_a/card_a.meta.json').requirements.models[0].url);
});
check('a dead link in one note does not hide the good one in another', () => {
    reset();
    card('card_a', [{ file: 'alpha.safetensors' }], { notes: [link('dead/repo', 'alpha.safetensors')] });
    card('card_b', [{ file: 'alpha.safetensors' }], { notes: [link('live/repo', 'alpha.safetensors')] });
    write('tools/model-provenance/dead-links.json', { dead: [link('dead/repo', 'alpha.safetensors')] });
    const r = harvest(['--write']);
    for (const id of ['card_a', 'card_b']) assert.strictEqual(read(`workflows/${id}/${id}.meta.json`).requirements.models[0].url, link('live/repo', 'alpha.safetensors'), r.out);
});
check('a dead link alone: the hand-written source is used, and with none it is said to have none', () => {
    reset();
    const page = `${HF}/dead/repo`;
    card('card_a', [{ file: 'alpha.safetensors' }], { notes: [link('dead/repo', 'alpha.safetensors')] });
    write('tools/model-provenance/dead-links.json', { dead: [link('dead/repo', 'alpha.safetensors'), page] });
    assert.match(harvest().out, /STILL UNSOURCED\s+:\s+2/);          // alpha, and card_b's beta
    write('tools/model-provenance/known-sources.json', { 'alpha.safetensors': { url: link('hand/repo', 'alpha.safetensors') } });
    harvest(['--write']);
    assert.strictEqual(read('workflows/card_a/card_a.meta.json').requirements.models[0].url, link('hand/repo', 'alpha.safetensors'));
});
check('a folder model with a source is not listed as needing one', () => {
    reset();
    card('card_a', [{ file: 'blip3d/BLIP-3D', source: `${HF}/x/y` }], { graph: 'alpha.safetensors' });
    assert.doesNotMatch(harvest().out, /BLIP-3D/);
});
check('a wrong MODEL_AUDIT_CSV and an unknown argument stop it', () => {
    assert.strictEqual(harvest([], { MODEL_AUDIT_CSV: at('none.csv') }).code, 2);
    assert.strictEqual(harvest(['--wirte']).code, 2);
});

// ---------------------------------------------------------------- the link checkers
console.log('\nverify.cjs and card-links: gated, gone, dead');
const GATED = { status: 401, headers: { 'x-error-code': 'GatedRepo' } }, GONE = { status: 401 }, DEAD = { status: 404 }, OK = { status: 200 };
const U = { gated: link('g/g', 'alpha.safetensors'), gone: link('n/n', 'beta.safetensors'), dead: link('d/d', 'delta.safetensors'), page: `${HF}/d/d` };
const NET = JSON.stringify({ [U.gated]: GATED, [U.gone]: GONE, [U.dead]: DEAD, [U.page]: OK });
const linked = () => {
    reset();
    card('card_a', [{ file: 'alpha.safetensors', url: U.gated }, { file: 'delta.safetensors', url: U.dead, source: U.page }]);
    card('card_b', [{ file: 'beta.safetensors', url: U.gone }]);
};
const verify = (args = [], net = NET) => run('tools/model-provenance/verify.cjs', args, { NET: net });
const links = (args = [], net = NET) => run('tools/card-links/check.cjs', args, { NET: net });
check('verify: gated and gone are told apart, and a dead link is exit 1', () => {
    linked(); const r = verify();
    assert.match(r.out, /gated\s+1 /, r.out); assert.match(r.out, /norepo\s+1 /); assert.match(r.out, /missing\s+1/); assert.strictEqual(r.code, 1);
});
check('verify: a mistyped --only does not run on the whole library', () => {
    linked(); const r = verify(['--fix', '--olny', 'g/g']);
    assert.strictEqual(r.code, 2, r.out); assert.strictEqual(read('workflows/card_a/card_a.meta.json').requirements.models[1].url, U.dead);
    for (const a of [['--fix', '--only'], ['--fix', '--only', ''], ['--help']]) assert.strictEqual(verify(a).code, 2, a.join(' '));
});
check('verify --fix drops the dead one only', () => {
    linked(); verify(['--fix']);
    const [alpha, delta] = read('workflows/card_a/card_a.meta.json').requirements.models;
    assert.deepStrictEqual([alpha.url, delta.url, delta.source], [U.gated, undefined, U.page]);
    assert.strictEqual(read('workflows/card_b/card_b.meta.json').requirements.models[0].url, U.gone, 'a repo that is gone is for a person');
});
check('both say so when nothing could be checked', () => { linked(); assert.strictEqual(verify([], '{}').code, 2); assert.strictEqual(links([], '{}').code, 2); });
check('card-links: a repo that is gone is listed and is not marked gated', () => {
    linked(); const r = links(['--mark-gated']);
    assert.match(r.out, /NOREPO/, r.out); assert.strictEqual(r.code, 1);
    assert.strictEqual(read('workflows/card_a/card_a.meta.json').requirements.models[0].gated, true);
    assert.ok(!('gated' in read('workflows/card_b/card_b.meta.json').requirements.models[0]));
});
check('card-links --mark-gated --only: a flag whose link was not checked stays', () => {
    linked();
    card('card_a', [{ file: 'delta.safetensors', url: U.gated, source: U.page, gated: true }]);
    links(['--mark-gated', '--only', U.page]);
    assert.strictEqual(read('workflows/card_a/card_a.meta.json').requirements.models[0].gated, true);
    assert.strictEqual(links(['--mark-gatd']).code, 2);
});

// ---------------------------------------------------------------- the converters
// A browser whose page answers like ComfyUI's frontend: the graph built from an api.json,
// and the api.json exported from a graph. No real frontend is tested here.
console.log('\nthe graph converters: a template made by hand is kept');
write('tools/node_modules/puppeteer-core/package.json', { name: 'puppeteer-core', version: '0.0.0', main: 'index.js' });
write('tools/node_modules/puppeteer-core/index.js', `let api = null;
const page = { on() {}, async goto() {}, async waitForFunction() {}, async evaluate(fn, a) {
    if (!Array.isArray(a.nodes)) { api = a; return { ok: true, bad: [], graph: { nodes: [{ id: 1, type: 'UNETLoader', pos: [0, 0] }], last_node_id: 1 } }; }
    return { ok: true, output: api || { 1: { class_type: 'UNETLoader', inputs: {} }, 2: { inputs: {} } } };
} };
module.exports = { launch: async () => ({ newPage: async () => page, close: async () => {} }) };`);
const toUi = (...a) => run('tools/api-to-ui/convert.mjs', a, { CHROME: process.execPath });
const T = 'workflows/card_a/card_a_template.json';
check('api-to-ui: a mistyped --check writes nothing', () => {
    reset(); const before = fs.readFileSync(at(T), 'utf8');
    for (const a of [['--chek', 'card_a'], ['card_a', '--out'], ['card_a', '--out', '']]) assert.strictEqual(toUi(...a).code, 2, a.join(' '));
    assert.strictEqual(fs.readFileSync(at(T), 'utf8'), before);
});
check('api-to-ui: a template it did not make is kept, unless --force', () => {
    const before = fs.readFileSync(at(T), 'utf8');
    const r = toUi('card_a');
    assert.strictEqual(r.code, 1, r.out); assert.match(r.out, /not made by this tool/); assert.strictEqual(fs.readFileSync(at(T), 'utf8'), before);
    assert.strictEqual(toUi('--force', 'card_a').code, 0); assert.ok(read(T).nodes.some(n => n.title === 'ComfyQ bundle'));
    assert.strictEqual(toUi('card_a').code, 0, 'its own template is written again without asking');
});
check('api-to-ui: --check and --out still work beside a hand-made template', () => {
    reset();
    assert.strictEqual(toUi('--check', 'card_a').code, 0); assert.strictEqual(toUi('--out', at('elsewhere'), 'card_a').code, 0);
    assert.ok(fs.existsSync(at('elsewhere/card_a_template.json')));
});
check('ui-to-api: a node this ComfyUI does not know is a failure', () => {
    const r = run('tools/ui-to-api/convert.mjs', [at('out'), at(T)], { CHROME: process.execPath });
    assert.strictEqual(r.code, 1, r.out); assert.match(r.out, /node\(s\) 2 are not known/); assert.ok(!fs.existsSync(at('out/card_a_template.api.json')));
});

console.log(`\nprovenance-tools: ${fails.length ? `${fails.length} FAILED, ` : ''}${passes} checks passed`);
process.exitCode = fails.length ? 1 : 0;
