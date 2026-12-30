#!/usr/bin/env node
/**
 * Run a library test suite from the command line.
 *
 *   node tools/test-suite/run-suite.cjs [suite] [--check] [--dry] [--only a,b] [--from <id>]
 *
 *   suite     a name in tools/test-suite (default "library"), or a path
 *   --check   validate the suite against the library, list every asset it names
 *             that is not in the assets folder, and stop
 *   --dry     validate, then print every run and where each input will come from
 *   --only    run just these bundles and their variants, in the suite's order;
 *             <bundle>@<variant> names one run alone
 *   --from    start at this run (a bundle or <bundle>@<variant>) and run the rest
 *             of the suite: only the runs after it, not the earlier main runs of
 *             cards whose variants come later
 *   --data-dir write the report somewhere else (an experiment that must not
 *             replace the published report, and so the examples). Inputs from
 *             earlier results then come from THAT folder's last report, so in
 *             an empty folder only from bundles in this run. It still
 *             calibrates: the runtime.json (timings and VRAM peak) of every
 *             bundle it runs is rewritten. Runs marked keepRuntime leave the
 *             timings; their VRAM peak can still go up. To leave no trace,
 *             discard those changes afterwards (git checkout the bundles'
 *             .runtime.json files; see the README)
 *
 * It runs the SAME sweep the admin panel's "Run the whole library" card runs — one bundle
 * at a time through AdminCalibrator, so each workflow's `disabledPerfFlags` are
 * masked — and publishes to the same server/data/library-sweep-latest.json, so
 * the card shows the result and tools/maintenance/seed_examples.cjs can turn it
 * into examples. From the command line because a suite takes hours and the
 * panel's route sits behind the admin password; it refuses unless the machine
 * is in admin mode (not serving), exactly as the panel does.
 *
 * The ComfyUI already running is used as it is, unless a workflow needs a flag off
 * that it runs with, or the graphics card has more than 32 GB and it is not held to
 * a 5090's room (docs/context/cards.md, Calibration): then this process starts another,
 * or says to close it when somebody started it by hand. The one it starts is
 * left running at the end: ComfyUI outlives the process that started it (see
 * server/workers/comfyLauncher.js), and ComfyQ adopts it on its next start
 * instead of cold-booting another.
 *
 * While it runs, the panel's ComfyQ refuses to serve, update, train or sweep
 * (server/data/.sweep-running). The other way round only a sweep is seen: do not
 * start this while the panel updates ComfyUI or trains a LoRA.
 */
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const configManager = require(path.join(REPO, 'server', 'config', 'configManager'));
const { WorkflowRegistry } = require(path.join(REPO, 'server', 'workflows', 'workflowRegistry'));
const { AdminCalibrator } = require(path.join(REPO, 'server', 'benchmark', 'adminCalibrator'));
const { LibrarySweep, LOCK_FILE } = require(path.join(REPO, 'server', 'benchmark', 'librarySweep'));
const { loadSuite, validateSuite, parseMediaSpec, MEDIA_TYPES } = require(path.join(REPO, 'server', 'benchmark', 'suitePlan'));
const { suiteAssets, missingAssetLines } = require(path.join(__dirname, 'suiteAssets.cjs'));

const args = process.argv.slice(2);
// Running is the default, so a flag this script does not know (a typo, --help)
// must stop it rather than start a suite of several hours.
const KNOWN_FLAGS = ['--check', '--dry', '--only', '--from', '--data-dir'];
const unknown = args.filter(a => a.startsWith('-') && !KNOWN_FLAGS.includes(a));
if (unknown.length) {
    console.error(`Unknown option ${unknown.join(', ')}. Nothing was run.`);
    console.error('Usage: node tools/test-suite/run-suite.cjs [suite] [--check] [--dry] [--only a,b] [--from <id>] [--data-dir <dir>]');
    process.exit(1);
}
for (const name of ['--only', '--from', '--data-dir']) {
    const i = args.indexOf(name);
    if (i >= 0 && (!args[i + 1] || args[i + 1].startsWith('-'))) {
        console.error(`${name} needs a value. Nothing was run.`);
        process.exit(1);
    }
}
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const positional = args.filter((a, i) => !a.startsWith('--') && !['--only', '--from', '--data-dir'].includes(args[i - 1]));
const suiteArg = positional[0] || 'library';

const { config } = configManager.load();
const registry = new WorkflowRegistry(path.resolve(REPO, config.workflows.dir), { gpu: config.instance?.gpu });
registry.discover();
const suite = loadSuite(suiteArg, registry);
const check = validateSuite(suite, registry);

// ★ A speciality suite has its own report (server/data/specialities/<key>), where
// its chained inputs come from and where seed_examples --speciality reads. Run
// without --data-dir, it read the LIBRARY's report, found none of its earlier
// results, skipped, and published its header over the library's report
// (2026-12-14). Refuse before anything runs; --check reads no report.
const specialityKey = /^speciality-([a-z][a-z-]*)$/.exec(suite.name || '')?.[1];
if (specialityKey && !value('--data-dir') && !flag('--check')) {
    console.error(`${suite.name} has its own report: add --data-dir server/data/specialities/${specialityKey} `
        + '(or another folder for an experiment). Nothing was run.');
    process.exit(1);
}

console.log(`suite      ${suite.name} — ${suite.runs.length} runs (${path.relative(REPO, suite.file)})`);
for (const w of check.warnings) console.log(`  warning  ${w}`);
for (const e of check.errors) console.log(`  ERROR    ${e}`);
if (check.errors.length) { console.log(`\n${check.errors.length} error(s) — nothing was run.`); process.exit(1); }

// Assets the suite names that are not in the assets folder: the sweep would skip
// those runs, so say it now rather than hours into the run.
const assetsDir = config.assets?.dir || null;
const assetList = suiteAssets(suite, id => registry.get(id)?.effective?.exposedParameters, assetsDir);
for (const line of missingAssetLines(assetList, assetsDir)) console.log(`  ${line}`);
const assetsMissing = assetList.filter(a => !a.found && a.required).length;
if (flag('--check')) {
    if (assetsMissing) {
        console.log(`\n${assetsMissing} asset(s) missing from ${assetsDir || 'the assets folder (none is set)'} — the runs that need them would be skipped.`);
        process.exit(1);
    }
    console.log(`suite is valid (${assetList.length} asset uses, all found where needed).`);
    process.exit(0);
}

// --only names cards (each with its variants) or single runs (<card>@<variant>).
// --from takes the suite's tail by RUN: by card it brought back the main run of
// every card whose variants come later, runs that had already finished (21 extra
// on 2026-11-10, resuming after a lost GPU).
let ids = null;
let runIds = null;
if (value('--only')) {
    ids = value('--only').split(',').map(s => s.trim()).filter(Boolean);
    const unknownRuns = ids.filter(id => !suite.runs.some(r => (r.id || r.workflow) === id || r.workflow === id));
    if (unknownRuns.length) { console.error(`--only: not a run of the suite: ${unknownRuns.join(', ')}. Nothing was run.`); process.exit(1); }
}
if (value('--from')) {
    const from = value('--from');
    const i = suite.runs.findIndex(r => (r.id || r.workflow) === from || r.workflow === from);
    if (i < 0) { console.error(`--from: "${from}" is not in the suite`); process.exit(1); }
    runIds = suite.runs.slice(i).map(r => r.id || r.workflow);
}
const selected = (r) => LibrarySweep.selectsRun(r, { ids, runIds });

if (flag('--dry')) {
    let stage = null;
    for (const r of suite.runs) {
        if (!selected(r)) continue;
        if (r.stage !== stage) { stage = r.stage; console.log(`\n== ${stage}`); }
        const entry = registry.get(r.workflow);
        const exposed = new Map((entry?.effective?.exposedParameters || []).map(p => [p.key, p]));
        const media = Object.entries(r.params).filter(([k]) => MEDIA_TYPES.includes(exposed.get(k)?.type));
        const est = entry?.runtime?.coldDurationSec || entry?.meta?.estimatedDurationSec || '?';
        console.log(`  ${r.id || r.workflow}  (~${est}s)`);
        for (const [k, spec] of media) {
            const m = parseMediaSpec(spec);
            const desc = m.empty ? 'left empty' : m.asset ? m.asset
                : `${m.from.join(' | ')}${m.pick ? ` #${m.pick + 1}` : ''}${m.derive.length ? ` → ${m.derive.map(o => o.op).join(' + ')}` : ''}${m.fallback ? ` (else ${m.fallback})` : ''}`;
            console.log(`      ${k} ← ${desc}`);
        }
    }
    process.exit(0);
}

if (config.mode !== 'admin') {
    console.error('This machine is serving students. Stop serving (admin mode) before running a suite.');
    process.exit(1);
}

const cal = new AdminCalibrator({ configManager, registry });
const dataDir = value('--data-dir') ? path.resolve(value('--data-dir')) : undefined;
const sweep = new LibrarySweep({
    dataDir,
    lockFile: LOCK_FILE,
    registry,
    calibrator: () => cal,
    config: () => configManager.load().config,
    mode: () => configManager.load().config.mode,
});

let stopping = false;
process.on('SIGINT', () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.log('\n[Suite] stopping after the workflow now running (Ctrl-C again to quit at once)');
    sweep.stop();
});

(async () => {
    const started = await sweep.start({ suite, ids: ids || undefined, runIds: runIds || undefined });
    if (!started.ok) { console.error(`[Suite] ${started.error}`); process.exit(1); }
    console.log(`[Suite] running ${started.total} workflow(s)`);
    let last = 0;
    for (;;) {
        await new Promise(r => setTimeout(r, 5000));
        const st = sweep.status();
        if (!st) break;
        if (st.done !== last) {
            last = st.done;
            const eta = st.etaSec ? `, about ${Math.round(st.etaSec / 60)} min left` : '';
            console.log(`[Suite] ${st.done}/${st.total} done${eta}`);
        }
        if (st.state !== 'running' && st.state !== 'stopping') break;
    }
    const st = sweep.status();
    const s = st?.summary || {};
    const skipped = (st?.results || []).filter(r => r.skipped).map(r => r.id);
    console.log(`[Suite] ${st?.state}: ${s.succeeded}/${s.ran} ran clean, ${s.failed} failed${skipped.length ? ` (${skipped.length} skipped for a missing input)` : ''}, `
        + `${s.withFlaggedOutput} with suspect output, ${s.noOutput} produced nothing`);
    for (const r of (st?.results || []).filter(x => !x.ok)) console.log(`  FAIL ${r.id} — ${r.error}`);
    console.log(`[Suite] report: ${path.join(dataDir || path.join(REPO, 'server', 'data'), 'library-sweep-latest.json')}`);
    // Leave ComfyUI up: ComfyQ adopts it on its next start (no cold boot).
    if (!cal._external && cal.worker) console.log('[Suite] the ComfyUI this run started is left running — ComfyQ reuses it');
    try { await cal.shutdown(); } catch { /* closing a websocket */ }
    process.exit(s.failed ? 2 : 0);
})().catch(e => { console.error(`[Suite] ${e.stack || e.message}`); process.exit(1); });
