// node tools/test-suite/standard.test.cjs
// The standard files (tools/test-suite/standard) let any machine measure and test every
// card after a `git pull`. That holds only while each card names one of them for every
// input it needs, and each file named is here, whole and small enough for git.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { WorkflowRegistry } = require('../../server/workflows/workflowRegistry');
const { MEDIA_TYPES, STANDARD_DIR, assetFile, loadSuite, parseMediaSpec } = require('../../server/benchmark/suitePlan');
const { classify } = require('../../server/media/mediaTypes');

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`ok  ${name}`); };

const WORKFLOWS = path.join(__dirname, '..', '..', 'workflows');
const registry = new WorkflowRegistry(WORKFLOWS);
const files = fs.readdirSync(STANDARD_DIR).filter(f => f !== 'README.md');
const used = new Set();

check('every input of every card names a standard file, or is left empty on purpose', () => {
    const wrong = [];
    let slots = 0;
    for (const { id } of registry.list()) {
        const { meta, effective } = registry.get(id);
        for (const p of (effective?.exposedParameters || []).filter(x => MEDIA_TYPES.includes(x.type))) {
            slots++;
            const v = meta.warmupParams?.[p.key];
            const say = (why) => wrong.push(`${id}, "${p.key}" (${p.type}): ${why}`);
            if (v === null) { if (p.required !== false) say('null, and the card needs this input'); continue; }
            if (v === undefined) { say('not in warmupParams: name a file, or null to leave an optional one empty'); continue; }
            if (!/^asset:standard\//.test(v)) { say(`${v} is not a standard file (asset:standard/…)`); continue; }
            const file = v.slice('asset:standard/'.length);
            used.add(file);
            if (!assetFile(null, v)) { say(`${file} is not in tools/test-suite/standard`); continue; }
            const kind = p.type === 'mask' ? 'image' : p.type;
            if (classify(file).kind !== kind) say(`${file} is not a ${kind}`);
        }
    }
    assert.ok(slots > 150, `only ${slots} inputs were read: the check did not see the library`);
    assert.deepStrictEqual(wrong, []);
});

// The sources of the examples of a field of study are here too (2027-01-02): named by its table, not by a card.
check('every standard file a speciality names is here', () => {
    const missing = [];
    for (const f of fs.readdirSync(__dirname).filter(x => /^speciality-[a-z-]+\.suite\.csv$/.test(x))) {
        for (const run of loadSuite(f.replace(/\.suite\.csv$/, '')).runs) for (const v of Object.values(run.params)) {
            const m = parseMediaSpec(v) || {};
            for (const asset of (m.from || [m.asset]).filter(x => /^asset:standard\//.test(x || ''))) {
                used.add(asset.slice('asset:standard/'.length));
                if (!assetFile(null, asset)) missing.push(`${run.id}: ${asset}`);
            }
        }
    }
    assert.deepStrictEqual(missing, []);
});

check('no file is there for nothing, and the page beside them names each one', () => {
    const page = fs.readFileSync(path.join(STANDARD_DIR, 'README.md'), 'utf8');
    assert.deepStrictEqual(files.filter(f => !used.has(f)), [], 'named by no card and no speciality');
    assert.deepStrictEqual(files.filter(f => !page.includes(`\`${f}\``)), [], 'not in README.md');
});

check('they stay small, since git keeps every version for good', () => {
    const mb = (f) => fs.statSync(path.join(STANDARD_DIR, f)).size / 1e6;
    assert.deepStrictEqual(files.filter(f => mb(f) > 5), [], 'over 5 MB');
    const total = files.reduce((n, f) => n + mb(f), 0);
    assert.ok(total <= 32, `${total.toFixed(1)} MB in all, over 32`);
});

console.log(`\nstandard: ${passed} checks passed`);
