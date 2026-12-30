// node server/benchmark/reportPaths.test.js
//
// A report made as J: and read on a drive that is now E:. Its recorded paths are all
// gone; the files are not.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { followRows } = require('./reportPaths');
const { LibrarySweep } = require('./librarySweep');
const { sameRun } = require('../../tools/maintenance/exampleRules.cjs');

let passed = 0;
const check = (name, cond) => { assert.ok(cond, name); passed++; console.log('  ok  ' + name); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comfyq-report-'));
const root = path.join(tmp, 'ComfyUI');
const out = path.join(root, 'output');
fs.mkdirSync(path.join(out, 'sub'), { recursive: true });
fs.writeFileSync(path.join(out, 'bench_a_1_.png'), 'a');
fs.writeFileSync(path.join(out, 'sub', 'bench_b_1_.png'), 'b');
const asset = path.join(tmp, 'asset.png');
fs.writeFileSync(asset, 'x');

// A drive letter this computer does not have, for the drive the report was made on.
const gone = [...'QRSTUVWXYZ'].find(l => !fs.existsSync(`${l}:\\`));
const old = (p) => (process.platform === 'win32' ? gone + p.slice(1) : '/gone' + p);
const comfy = { root_path: root };
const rows = [
    // `b` takes a's result and comes first: the order of a report is alphabetical.
    { id: 'b', ok: true, outputs: [{ kind: 'image', file: 'sub/bench_b_1_.png', path: old(path.join(out, 'sub', 'bench_b_1_.png')) }, { kind: 'text', file: 'node 3', text: 'hi' }],
        ingredients: [{ key: 'img', type: 'image', sourcePath: old(path.join(out, 'bench_a_1_.png')) }, { key: 'n', value: 3 }],
        suite: { name: 's', inputs: { img: { from: 'a', source: old(path.join(out, 'bench_a_1_.png')), path: old(path.join(out, 'bench_a_1_.png')) } } } },
    { id: 'a', ok: true, outputs: [{ kind: 'image', file: 'bench_a_1_.png', path: old(path.join(out, 'bench_a_1_.png')) }],
        ingredients: [{ key: 'img', type: 'image', sourcePath: old(asset) }], suite: { name: 's', inputs: {} } },
    { id: 'c', ok: true, outputs: [{ kind: 'image', file: 'deleted.png', path: old(path.join(out, 'deleted.png')) }] },
];

try {
    const now = followRows(rows, comfy);
    const [b, a, c] = now;
    check('a result is found in the output folder there is now', a.outputs[0].path === path.join(out, 'bench_a_1_.png'));
    check('in a sub-folder too', b.outputs[0].path === path.join(out, 'sub', 'bench_b_1_.png'));
    check('a text result is untouched', b.outputs[1].text === 'hi' && !b.outputs[1].path);
    check('a result that is nowhere keeps its recorded path', c.outputs[0].path === rows[2].outputs[0].path);
    check('an input that was another row\'s result follows it', b.ingredients[0].sourcePath === a.outputs[0].path && b.suite.inputs.img.source === a.outputs[0].path);
    if (process.platform === 'win32') check('an input of its own follows the drive letter', a.ingredients[0].sourcePath === asset);
    check('the caption rule still sees one run feeding the other', sameRun(
        { params: { img: 'output:a' } }, b, { rows: now, fileRuns: new Map([['a', { params: {} }]]) }));
    check('the rows given are not changed', rows[1].outputs[0].path.startsWith(old(out).slice(0, 2)) && rows[1].outputs[0].path !== a.outputs[0].path);

    const other = path.join(tmp, 'elsewhere');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'bench_a_1_.png'), 'a');
    check('a configured output folder is the one that is looked in',
        followRows(rows, { root_path: root, output_dir: other })[1].outputs[0].path === path.join(other, 'bench_a_1_.png'));

    // Through the sweep: what the card, a partial suite run and the examples read.
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(dataDir, 'library-sweep-latest.json'), JSON.stringify({ results: rows }));
    const sweep = new LibrarySweep({ registry: null, calibrator: () => null, config: () => ({ comfy_ui: comfy }), mode: () => 'admin', dataDir });
    check('★ the published report is read with the paths of this drive', fs.existsSync(sweep.lastReport().results[1].outputs[0].path));
    sweep._run = { results: [], prevRows: sweep.lastReport().results };
    check('★ a part of the suite run alone finds the earlier result it needs', sweep._suiteOutput('a', 'image') === path.join(out, 'bench_a_1_.png'));
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`reportPaths: all ${passed} checks passed`);
