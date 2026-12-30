#!/usr/bin/env node
// Which model files are EXCLUSIVE to a set of bundles — i.e. safe to delete if
// those bundles go — and which are shared with workflows that stay.
//
// ★ Never read a bundle's requirements.models as "its own" models. Marigold
// declared the 19 GB Qwen-Image-Edit UNET because it is BUILT ON it, and that
// file serves a production bundle; the Viggle adapter's bundle declared the
// whole shared Qwen 2.1 base. Taken literally, "remove the models for X" would
// have deleted 35 GB that four live bundles need. This exists so that cannot
// happen by hand.
//
// ★ It asks the same function as the admin panel's Maintenance tab
// (usageWithConfidence in server/workflows/modelConfidence.js), deliberately: if the
// command line and the panel disagreed about what is unused, one of them would be
// inviting someone to delete a model that is needed. So a doubt the panel shows (a
// folder or a workflow file that could not be read, a folder switched off, a second
// file of the same name) is printed here too, and only a file with no doubt is
// called safe. modelUsage.js says what "used" covers.
//
// Usage: node exclusive.cjs <bundle-id> [<bundle-id>…]
//        --unused   list everything unused on the disk instead
// The ComfyUI folder comes from config.json; COMFY_ROOT=<folder> names another.
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');

const ROOT = path.resolve(__dirname, '..', '..');
const WF = path.join(ROOT, 'workflows');
const fail = (why) => { console.error(why); process.exit(2); };
const USAGE = 'usage: node exclusive.cjs <bundle-id> [<bundle-id>…]\n       node exclusive.cjs --unused';
let args;
try { args = parseArgs({ options: { unused: { type: 'boolean' } }, allowPositionals: true }); }
catch (e) { fail(`${e.message}\n${USAGE}`); }
const UNUSED_MODE = !!args.values.unused;
const REMOVE = args.positionals;
if (!REMOVE.length && !UNUSED_MODE) fail(USAGE);

// ★ No config.json is normal (a fresh checkout). One that cannot be read is not: it
// names the extra workflow folders, and without them their models look unused.
const CONFIG = path.join(ROOT, 'config.json');
let cfg = {};
if (fs.existsSync(CONFIG)) {
    const { decodeText } = require(path.join(ROOT, 'server', 'batch', 'csv'));
    try { cfg = JSON.parse(decodeText(fs.readFileSync(CONFIG))); }
    catch (e) { fail(`config.json cannot be read (${e.message}), so the workflow folders it names are not known. Nothing is said about any model.`); }
}
const comfyRoot = process.env.COMFY_ROOT || cfg.comfy_ui?.root_path;
if (!comfyRoot || !fs.existsSync(path.join(comfyRoot, 'models'))) fail('ComfyUI install not found — set COMFY_ROOT to the folder that holds models/ and custom_nodes/');
const config = { ...cfg, comfy_ui: { ...(cfg.comfy_ui || {}), root_path: comfyRoot } };

const { usageWithConfidence } = require(path.join(ROOT, 'server', 'workflows', 'modelConfidence'));
const usage = (ignoreBundles) => usageWithConfidence(config, { repoRoot: ROOT, workflowsDir: WF, ignoreBundles });
const gb = (n) => `${n.toFixed(2)} GB`.padStart(10);
const sum = (rows) => rows.reduce((t, m) => t + m.gb, 0);

for (const id of REMOVE) {
    if (!fs.existsSync(path.join(WF, id))) { console.error(`no such bundle: ${id}`); process.exit(2); }
}

const report = usage(REMOVE);
console.log(`scanned ${report.scanned.bundles} bundles and ${report.scanned.files} workflow files`);
for (const d of report.scanned.dirs) console.log(`   also: ${d}`);
for (const f of report.folders.filter(f => !f.on)) console.log(`   switched off, so it protects nothing: ${f.path}`);
const blind = report.scanned.blind;
if (blind.length) {
    console.log('\n⚠ THIS SCAN IS INCOMPLETE, so no file below can be called safe to delete:');
    for (const why of blind) console.log(`   ${why}`);
    for (const d of report.scanned.missingDirs) console.log(`      ${d}`);
    for (const f of report.scanned.unreadable) console.log(`      ${f}`);
}

// Files nothing references, in two lists: no doubt at all, and look first (with why).
function printUnused(rows, title) {
    const sure = rows.filter(m => m.confidence === 'high'), doubt = rows.filter(m => m.confidence !== 'high');
    console.log(`\n${title} — safe to delete (${sum(sure).toFixed(2)} GB):`);
    for (const m of sure) console.log(`   ${gb(m.gb)}  ${m.rel}`);
    if (!sure.length) console.log('   (none)');
    if (!doubt.length) return;
    console.log(`\n${title}, BUT LOOK FIRST (${sum(doubt).toFixed(2)} GB):`);
    for (const m of doubt) {
        console.log(`   ${gb(m.gb)}  ${m.rel}`);
        for (const r of m.confidenceReasons) {
            if (r.effect === 'lowers' && r.code !== 'scan-incomplete') console.log(`               ${r.detail}`);
        }
    }
}

if (UNUSED_MODE) {
    const unused = report.models.filter(m => m.unused);
    console.log(`\n${report.totals.all} model files, ${report.totals.allGb} GB in all`);
    console.log(`UNUSED: ${unused.length} files, ${report.totals.unusedGb} GB`);
    printUnused(unused, 'UNUSED');
    const review = report.models.filter(m => !m.unused && m.textOnly);
    if (review.length) {
        console.log(`\nKEPT, but every mention is text rather than a loader (${report.totals.reviewGb} GB):`);
        for (const m of review) {
            console.log(`   ${gb(m.gb)}  ${m.rel}`);
            console.log(`               ${m.nodeTypes.map(t => `${t.type}x${t.count}`).join(', ')}`);
        }
    }
    console.log('\nNothing was deleted — this tool only reports.');
    process.exit(0);
}

// What the doomed bundles reference is whatever became unused by ignoring them,
// plus anything of theirs that is still held by something else.
const full = usage();
const theirs = new Set();
for (const m of full.models) {
    const mine = [...m.usedBy, ...m.templateOnly, ...m.dropdowns].some(b => REMOVE.includes(b));
    if (mine) theirs.add(m.name);
}

const after = new Map(report.models.map(m => [m.name, m]));
const exclusive = [], shared = [];
for (const name of [...theirs].sort()) {
    const m = after.get(name);
    if (!m) continue;
    (m.unused ? exclusive : shared).push(m);
}
exclusive.sort((a, b) => b.gb - a.gb);
shared.sort((a, b) => b.gb - a.gb);

console.log(`\nremoving: ${REMOVE.join(', ')}`);
console.log(`they reference ${theirs.size} model files\n`);

console.log(`SHARED with workflows that stay — KEEP (${sum(shared).toFixed(2)} GB):`);
for (const m of shared) {
    const who = m.usedBy.length ? m.usedBy.join(', ')
        : m.templateOnly.length ? `template of ${m.templateOnly.join(', ')}`
            : m.dropdowns.length ? `dropdown in ${m.dropdowns.join(', ')}`
                // ★ Name the real signal. This used to print "a workflow outside the
                // bundles" for an observed load and a pack's own code too, which
                // sent people grepping folders that were never involved.
                : m.external.length ? `the workflow ${m.external[0]}${m.external.length > 1 ? ` (+${m.external.length - 1} more)` : ''}`
                    : m.packCode.length ? `the code of node pack ${m.packCode.join(', ')}`
                        : m.observedAt ? `nothing named — ComfyUI was seen loading it (last ${new Date((m.observedLastAt || m.observedAt) * 1000).toISOString().slice(0, 10)}) after any removal on record`
                            : 'something unidentified';
    console.log(`   ${gb(m.gb)}  ${m.name}`);
    console.log(`               still used by ${who}`);
}
if (!shared.length) console.log('   (none)');

printUnused(exclusive, 'EXCLUSIVE');

console.log('\nNothing was deleted — this tool only reports.');
