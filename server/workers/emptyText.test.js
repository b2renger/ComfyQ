// A text a person emptied reaches ComfyUI empty (node server/workers/emptyText.test.js).
// It used to be read as "not given", and the graph's own sample stayed: a song
// booked without lyrics, as its label offers, sang the sample's (review of 2026-12-30).
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { LocalComfyUIWorker } = require('./localComfyUIWorker');

const materialize = (wf, exposedParameters, paramValues) =>
    LocalComfyUIWorker.prototype._materializeWorkflow.call({}, wf, { inputs: [], filenamePrefix: 'x', exposedParameters, paramValues });

const graph = { 1: { class_type: 'T', inputs: { lyrics: 'a sample', steps: 20, image: 'a.png', mode: 'fast' } } };
const p = (field, type, extra = {}) => ({ key: field, nodeId: '1', field, type, ...extra });
const all = [p('lyrics', 'textarea'), p('steps', 'number', { default: 20 }), p('image', 'image'), p('mode', 'select', { options: ['fast'] })];

let out = materialize(graph, all, { lyrics: '', steps: '', image: '', mode: '' })[1].inputs;
assert.strictEqual(out.lyrics, '', 'an emptied text is empty');
assert.deepStrictEqual([out.steps, out.image, out.mode], [20, 'a.png', 'fast'], 'an empty number, file or choice keeps the graph\'s value');
out = materialize(graph, all, {})[1].inputs;
assert.strictEqual(out.lyrics, 'a sample', 'a text nobody sent keeps the graph\'s');

// No shipped card opens on an empty text while its graph holds a sample: the form
// sends '' for such a field, and the card would lose the text it was measured with.
const root = path.join(__dirname, '../../workflows');
const bad = [];
let seen = 0;
for (const id of fs.readdirSync(root)) {
    const meta = path.join(root, id, `${id}.meta.json`), api = path.join(root, id, `${id}.api.json`);
    if (!fs.existsSync(meta) || !fs.existsSync(api)) continue;
    const g = JSON.parse(fs.readFileSync(api, 'utf8'));
    for (const q of JSON.parse(fs.readFileSync(meta, 'utf8')).exposedParameters || []) {
        if (q.type !== 'text' && q.type !== 'textarea') continue;
        seen++;
        const inGraph = g[q.nodeId]?.inputs?.[q.field];
        if (!String(q.default ?? '').trim() && typeof inGraph === 'string' && inGraph.trim()) bad.push(`${id} ${q.key}`);
    }
}
assert.ok(seen > 50, `the cards were read (${seen} text fields)`);
assert.deepStrictEqual(bad, [], 'a card whose text opens empty has none in its graph');
console.log(`emptyText: ok (${seen} text fields of the cards)`);
