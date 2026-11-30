// modelOptions — what a `lora` menu offers, and the MOSS-Image cards' optional
// LoRA slot: "No LoRA" must give the graph the card had before the slot existed
// (the loader out, the model wired straight through), a chosen LoRA must reach
// the loader. Run: node server/workflows/modelOptions.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loraChoices } = require('./modelOptions');
const { unlinkEmptyMedia, applyWhenEmptySet } = require('../workers/optionalMedia');

let pass = 0;
const ok = (what, cond) => { assert.ok(cond, what); pass++; };
const eq = (what, a, b) => { assert.deepStrictEqual(a, b, what); pass++; };

// ---- loraChoices
eq('files of the family, labels without the extension',
    loraChoices({}, ['krea2_a.safetensors', 'krea2_b.safetensors']),
    { options: ['krea2_a.safetensors', 'krea2_b.safetensors'], labels: ['krea2_a', 'krea2_b'] });
eq('a default that is not installed stays selectable, first',
    loraChoices({ default: 'krea2_x.safetensors' }, ['krea2_a.safetensors']).options,
    ['krea2_x.safetensors', 'krea2_a.safetensors']);
eq('off-rig (no files): only the default',
    loraChoices({ default: 'krea2_x.safetensors' }, []).options, ['krea2_x.safetensors']);
eq('noneLabel: "" first with its label, even with no file installed',
    loraChoices({ default: '', noneLabel: 'No LoRA' }, []),
    { options: [''], labels: ['No LoRA'] });
eq('noneLabel with files',
    loraChoices({ default: '', noneLabel: 'No LoRA' }, ['moss_zk.safetensors']),
    { options: ['', 'moss_zk.safetensors'], labels: ['No LoRA', 'moss_zk'] });
eq('a hint is added after a file label, never after "No LoRA"',
    loraChoices({ noneLabel: 'No LoRA' }, ['a.safetensors'], () => ' — tw').labels, ['No LoRA', 'a — tw']);
eq('without noneLabel an empty default adds nothing',
    loraChoices({ default: '' }, ['a.safetensors']).options, ['a.safetensors']);

// ---- the MOSS-Image cards' slot, on the real bundles
const repo = path.resolve(__dirname, '../..');
for (const [id, sw] of [['image_moss_image_base_t2i', '132'], ['image_moss_image_t2i', '124']]) {
    const dir = path.join(repo, 'workflows', id);
    const api = JSON.parse(fs.readFileSync(path.join(dir, `${id}.api.json`), 'utf8'));
    const meta = JSON.parse(fs.readFileSync(path.join(dir, `${id}.meta.json`), 'utf8'));
    const p = meta.exposedParameters.find(x => x.key === 'lora_900');
    ok(`${id}: has the lora_900 param`, p && p.type === 'lora' && p.default === '' && p.noneLabel);
    ok(`${id}: the api literal is the default ("no LoRA")`, api['900'].inputs.lora_name === p.default);
    const readers = (g, nodeId) => Object.entries(g).flatMap(([k, n]) => Object.entries(n.inputs || {})
        .filter(([, v]) => Array.isArray(v) && String(v[0]) === nodeId).map(([f]) => `${k}.${f}`)).sort();

    for (const booked of [{}, { lora_900: '' }]) {
        const pruned = unlinkEmptyMedia({ apiWorkflow: api, exposedParameters: meta.exposedParameters, paramValues: booked });
        const g = applyWhenEmptySet({ apiWorkflow: pruned.workflow, exposedParameters: meta.exposedParameters, paramValues: booked }).workflow;
        ok(`${id} ${JSON.stringify(booked)}: the loader is out of the graph`, !g['900'] && readers(g, '900').length === 0);
        eq(`${id} ${JSON.stringify(booked)}: the model goes straight to SLG and the switch`, readers(g, '101'), ['115.model', `${sw}.on_false`]);
        ok(`${id}: the bundle's own graph is untouched`, api['900'] && api['115'].inputs.model[0] === '900');
    }
    const chosen = { lora_900: 'moss_zkwatch.safetensors' };
    const pruned = unlinkEmptyMedia({ apiWorkflow: api, exposedParameters: meta.exposedParameters, paramValues: chosen });
    const g = applyWhenEmptySet({ apiWorkflow: pruned.workflow, exposedParameters: meta.exposedParameters, paramValues: chosen }).workflow;
    ok(`${id} with a LoRA: the loader stays, fed by the model`, g['900'] && g['900'].inputs.model[0] === '101');
    eq(`${id} with a LoRA: SLG and the switch read the LoRA`, readers(g, '900'), ['115.model', `${sw}.on_false`]);
    const strength = meta.exposedParameters.find(x => x.key === 'lora_strength_900');
    eq(`${id}: strength greys out with no LoRA`, strength.disabledWhen, { param: 'lora_900', equals: '' });
}

console.log(`modelOptions: ${pass} checks passed`);
