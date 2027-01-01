const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { readAccessLog, invalidateAccessLog, namesOpenedBetween } = require('../workflows/modelAccessLog');
const { flagsFromArgv } = require('../workers/perfFlags');
const { classify } = require('../media/mediaTypes');
const { parseMediaSpec, kindForParam, assetFile, MEDIA_TYPES } = require('./suitePlan');
const { isSeedParam, raiseVram } = require('./benchmarkService');
const { recordFor } = require('../workflows/runtimes');
const { followRows } = require('./reportPaths');

// Run every workflow in the library once, and write down what happened.
//
// WHY. Two questions the rest of ComfyQ cannot answer on its own:
//
// 1. DOES EACH BUNDLE STILL WORK? 61 bundles, many promoted experimentally, and
//    the only honest test is to run one and look at what came out. This rig has
//    twice shipped a bundle that reported success and saved BLACK images (Qwen
//    Image-Edit under Sage, SeedVR2 7B under fp16 accumulation) and once passed a
//    broken 4-step default because the check was a sharpness statistic that
//    cannot tell detail from structured noise. So every output of every run is
//    measured — size, luminance, spread, frame count — and anything black, flat,
//    empty or single-framed is listed by name for a human to open.
//
// 2. WHICH MODELS DOES THE LIBRARY ACTUALLY OPEN? Every protection class in the
//    prune tool is an inference: this graph names that file, this pack's source
//    mentions that name. Each inference has been wrong at least once, and one of
//    them cost a deleted VAE. The recorder in ComfyQ's own node logs every weight
//    ComfyUI resolves or loads, so a sweep turns "nothing references this" into
//    the far stronger "we ran all 61 workflows and ComfyUI never opened it."
//    ⚠ Still only ever a reason to KEEP: a setting nobody exercised (Fast mode
//    off, the second LoRA in a dropdown) leaves no trace either.
//
// HOW IT RUNS. Through AdminCalibrator, one bundle at a time, because that is
// what masks each workflow's `disabledPerfFlags` and restarts ComfyUI when they
// change — running the Qwen edit bundles with Sage on would produce exactly the
// black output this sweep exists to detect, and would blame the bundle for it.
// It therefore requires admin mode, and refuses while the rig is serving.
//
// Measured cost on this rig (RTX 5090, 2026-12-11): 103 cards in 3 h 15 min, and the
// 140 runs of the test suite in 5 h 2 min.

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const STATS_SCRIPT = path.resolve(__dirname, '..', '..', 'tools', 'maintenance', 'output_stats.py');
const { deriveInput, derivedExt, comfyPython } = require('./deriveInput');
const STATS_TIMEOUT_MS = 120000;
// Held by the sweep that runs on this machine, whichever process runs it: the panel's
// server, or run-suite.cjs in a terminal. Neither saw the other (review of 2026-12-30).
const LOCK_FILE = path.join(DATA_DIR, '.sweep-running');
const LOCK_TOUCH_MS = 30000;
const LOCK_STALE_MS = 2 * 60000;    // a process that died stops touching it
// The longest value an ingredient row records whole (see _ingredients).
const MAX_RECORDED_CHARS = 64 * 1024;

class LibrarySweep {
    /**
     * @param {object} opts
     * @param {object} opts.registry
     * @param {() => object|null} opts.calibrator  AdminCalibrator, read lazily
     * @param {() => object} opts.config
     * @param {() => string} opts.mode             'admin' | 'student'
     */
    /**
     * @param {string} [opts.dataDir]  where reports are written. Injectable ONLY so a
     *   test can point it at a temp directory — it writes a `…-latest.json` that the
     *   report route serves, and a test that wrote into server/data would publish a
     *   fixture as if it were a real sweep of this machine. It did, once.
     * @param {string} [opts.lockFile]  LOCK_FILE, from the two programs that run sweeps
     */
    constructor({ registry, calibrator, config, mode, dataDir, lockFile = null }) {
        this.registry = registry;
        this._calibrator = calibrator;
        this._config = config;
        this._mode = mode;
        this._dataDir = dataDir || DATA_DIR;
        this._run = null;
        this._cancelled = false;
        this._hold = null;          // the calibrator, for the length of a sweep
        this._lockFile = lockFile;
        this._lockId = `${process.pid} ${Math.random().toString(36).slice(2)}`;
        this._lockTimer = null;
    }

    /** Another process of this machine is running a sweep now. */
    elsewhere() {
        if (!this._lockFile) return false;
        try {
            return Date.now() - fs.statSync(this._lockFile).mtimeMs < LOCK_STALE_MS
                && fs.readFileSync(this._lockFile, 'utf8') !== this._lockId;
        } catch { return false; }
    }

    _lock() {
        if (!this._lockFile) return;
        fs.mkdirSync(path.dirname(this._lockFile), { recursive: true });
        fs.writeFileSync(this._lockFile, this._lockId);
        this._lockTimer = setInterval(() => {
            try { fs.utimesSync(this._lockFile, new Date(), new Date()); } catch { /* removed by hand */ }
        }, LOCK_TOUCH_MS);
        this._lockTimer.unref?.();
    }

    /** The sweep is over, or never began: give back the calibrator and the lock. */
    _letGo() {
        this._hold?.release();
        this._hold = null;
        clearInterval(this._lockTimer);
        if (!this._lockFile || this.elsewhere()) return;
        try { fs.unlinkSync(this._lockFile); } catch { /* none was taken */ }
    }

    status() {
        if (!this._run) return null;
        const r = this._run;
        return {
            state: r.state,
            startedAt: r.startedAt,
            finishedAt: r.finishedAt,
            total: r.ids.length,
            done: r.results.length,
            current: r.current,
            etaSec: this._eta(),
            // ★ Without this the live report has NO machine block at all. The route
            // prefers the running sweep over the file on disk and copied
            // `machine: run.machine` from it — a line that reads as if it handled the
            // field while always copying undefined, so a complete 61-bundle report
            // went out saying nothing about the host, the GPU, the ComfyUI version or
            // the commit, while both files on disk held all of it.
            machine: r.machine,
            suite: r.suite ? { name: r.suite.name, file: r.suite.file } : null,
            reportPath: path.relative(path.resolve(__dirname, '..', '..'), r.reportPath)
                .split(path.sep).join('/'),
            results: r.results,
            summary: this._summary(),
        };
    }

    _eta() {
        const r = this._run;
        if (!r || r.state !== 'running' || !r.results.length) return null;
        const spent = (Date.now() - Date.parse(r.startedAt)) / 1000;
        const per = spent / r.results.length;
        return Math.round(per * (r.ids.length - r.results.length));
    }

    _summary() {
        const r = this._run;
        if (!r) return null;
        return LibrarySweep.summarize(r.results, r.recorderAvailable);
    }

    /** Counts over any set of rows — the live run's, or a merged report's. */
    /**
     * Whether a suite run is in a narrowed sweep. `ids` names cards, or single
     * runs: a card id takes the card's run and all its variants; `<card>@<variant>`
     * takes that run alone. `runIds` takes exactly the runs it names (a card id
     * there is the card's own run, not its variants): `--from` resumes with it,
     * since a card id would also bring back the main run of every card whose
     * variants come later, a run that already finished. Both given: both must hold.
     * The CLI's --dry prints with this too, so a preview cannot disagree with the run.
     */
    static selectsRun(run, { ids = null, runIds = null } = {}) {
        const id = run.id || run.workflow;
        if (Array.isArray(ids) && ids.length && !ids.includes(run.workflow) && !ids.includes(id)) return false;
        if (Array.isArray(runIds) && !runIds.includes(id)) return false;
        return true;
    }

    /**
     * The one line a result gets in the log. It names what is wrong: "ok … 1 flagged" was
     * read as a clean run, and a completely black film was reported as good (2027-01-01).
     */
    static logLine(rec) {
        const what = [...new Set(rec.flagged.flatMap(f => (f.flags.length ? f.flags : ['unreadable'])))];
        return `[Sweep] ${!rec.ok ? 'FAIL' : what.length ? 'SUSPECT' : 'ok '} ${rec.id} — ${rec.wallSec}s`
            + `${rec.outputs.length ? `, ${rec.outputs.length} output(s)` : ', NO OUTPUT'}`
            + `${what.length ? `, ${what.join(' + ').toUpperCase()}` : ''}`
            + `${rec.observedModels.length ? `, opened ${rec.observedModels.length} model file(s)` : ''}`
            + `${rec.error ? ` — ${rec.error}` : ''}`;
    }

    static summarize(results, recorderAvailable) {
        const ok = results.filter(x => x.ok);
        const flagged = results.filter(x => (x.flagged || []).length);
        const observed = new Set();
        for (const x of results) for (const n of (x.observedModels || [])) observed.add(n);
        return {
            ran: results.length,
            succeeded: ok.length,
            failed: results.length - ok.length,
            withFlaggedOutput: flagged.length,
            // ★★ A text-output workflow (the Gemma captioners) saves no file, so it was
            // exempted BY CATEGORY so as not to cry wolf on correct behaviour. That
            // exemption then hid the real thing: a stamp guard stopped collecting their
            // captions, both reported zero outputs, and this counter said nothing because
            // it had been taught never to speak about them. **The exemption that silences a
            // false alarm silences the true one too.** The honest form is to count a
            // caption as an output — which it now is, since text lands in `outputs` — so a
            // captioner that produced nothing is reported like anything else.
            noOutput: results.filter(x => x.ok && !(x.outputs || []).length).length,
            distinctModelsOpened: observed.size,
            recorderAvailable,
        };
    }

    /**
     * Fold this run's rows into whatever the last report held.
     *
     * ★ Because a SUBSET run otherwise destroys the full report. Re-running one
     * bundle to check a fix — or pressing "Run the remaining N" after a stop — wrote
     * a `…-latest.json` containing only those rows, so a two-hour 61-bundle record
     * became a one-line file and the report route then served that as the machine's
     * verdict on its library. The whole point of the report is that it is the record.
     *
     * A full run replaces every row, so merging is a no-op for it. Each row already
     * carries its own `finishedAt`, so a merged report stays honest about when each
     * line was measured.
     */
    _merged() {
        const prev = this.lastReport();
        const fresh = this._run.results;
        if (!prev || !Array.isArray(prev.results) || !prev.results.length) return fresh;
        const now = new Set(fresh.map(r => r.id));
        // A workflow deleted since the last report has no row worth carrying.
        let exists = null;
        try {
            exists = new Set(this.registry.list({ includeUnavailable: true, includeHidden: true }).map(e => e.id));
        } catch { /* a registry that cannot list keeps everything */ }
        const kept = prev.results.filter(r => !now.has(r.id) && (!exists || exists.has(r.variantOf || r.id)));
        return [...kept, ...fresh].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    }

    /**
     * A report as it stands for the library that EXISTS now.
     *
     * ★ Rows for workflows that have since been deleted are dropped and the
     * summary recomputed, so a library slimmed for a workshop does not go on
     * reading "64 of 64 ran" — which is how the card looked after workflows were
     * deleted from the library. Pure: returns a new object, never writes.
     */
    static forLibrary(report, liveIds) {
        if (!report || !Array.isArray(report.results)) return report;
        const live = new Set(liveIds);
        const isLive = (r) => live.has(r.variantOf || r.id);
        const kept = report.results.filter(isLive);
        if (kept.length === report.results.length) return report;
        const removed = report.results.filter(r => !isLive(r)).map(r => r.id);
        return {
            ...report,
            results: kept,
            summary: LibrarySweep.summarize(kept, report.recorderAvailable ?? report.summary?.recorderAvailable),
            removedSince: removed,
        };
    }

    /**
     * Drop the given bundles' rows from the published report on disk — called
     * when a workflow is deleted, so the record and the library agree. The
     * summary is recomputed by summarize(), never counted here.
     */
    forgetBundles(ids) {
        const gone = new Set(ids);
        const p = path.join(this._dataDir, 'library-sweep-latest.json');
        const prev = this.lastReport();
        let dropped = 0;
        if (prev && Array.isArray(prev.results)) {
            const kept = prev.results.filter(r => !gone.has(r.variantOf || r.id));
            dropped = prev.results.length - kept.length;
            if (dropped) {
                prev.results = kept;
                prev.summary = LibrarySweep.summarize(kept, prev.recorderAvailable ?? prev.summary?.recorderAvailable);
                fs.writeFileSync(p, JSON.stringify(prev, null, 1));
            }
        }
        // A finished run still held in memory would otherwise be served instead.
        if (this._run && this._run.state !== 'running' && Array.isArray(this._run.results)) {
            this._run.results = this._run.results.filter(r => !gone.has(r.variantOf || r.id));
        }
        return { dropped };
    }

    /**
     * The report of the last sweep, read off disk — survives a restart, and a
     * change of drive letter: its paths are where the files are now.
     */
    lastReport() {
        try {
            const p = path.join(this._dataDir, 'library-sweep-latest.json');
            const report = JSON.parse(fs.readFileSync(p, 'utf8'));
            if (Array.isArray(report?.results)) report.results = followRows(report.results, this._config()?.comfy_ui);
            return report;
        } catch { return null; }
    }

    /**
     * @param {object} [opts]
     * @param {string[]} [opts.ids]  a subset, default every available bundle
     * @param {object}   [opts.suite]  a loaded test suite (suitePlan.loadSuite): runs
     *   its bundles in ITS order with its inputs; `ids` then narrows it
     * @param {string[]} [opts.runIds]  with a suite: exactly these runs, by run id
     *   (see selectsRun)
     */
    async start(opts = {}) {
        // ★ 'stopping' is still running: the loop finishes the workflow it is on.
        // Accepting a start then reset the cancel flag and swapped the run under
        // the old loop, which carried on with ITS remaining bundles into the new
        // run while the new loop calibrated beside it — busy refusals, restarts
        // that killed each other's runs, and a report with duplicate rows.
        if (this._busy()) {
            return { ok: false, error: this._busyReason() };
        }
        if (this.elsewhere()) {
            return { ok: false, error: 'Another program on this machine is running a sweep (run-suite.cjs in a terminal, or a second ComfyQ). Wait for it, or stop it there.' };
        }
        // ★ Admin mode only, and this is not timidity. The sweep holds the GPU for
        // hours and restarts ComfyUI whenever the next bundle needs a
        // different perf flag — both of which would break a class mid-booking.
        if (this._mode() !== 'admin') {
            return {
                ok: false,
                error: 'This machine is serving students. A sweep takes several hours of the GPU '
                    + 'and restarts ComfyUI between workflows that need different performance flags, '
                    + 'so run it from admin mode — Stop serving first.',
            };
        }
        const cal = this._calibrator();
        if (!cal) return { ok: false, error: 'the ComfyUI backend is not available' };

        const entries = this.registry.list({ includeUnavailable: false, includeHidden: true })
            .filter(e => e.apiWorkflow);
        const narrow = Array.isArray(opts.ids) && opts.ids.length ? opts.ids : null;
        let wanted;
        let notInSuite = [];
        if (opts.suite) {
            // The suite's order IS the point: a result has to exist before the
            // workflow that is fed it runs.
            const byId = new Map(entries.map(e => [e.id, e]));
            wanted = opts.suite.runs
                .filter(r => LibrarySweep.selectsRun(r, { ids: narrow, runIds: opts.runIds }))
                .filter(r => byId.has(r.workflow))
                .map(r => ({ entry: byId.get(r.workflow), run: r }));
            // ★ A remainder ("Run the remaining N") is computed from the LIBRARY, so
            // it can name a bundle the suite file does not — a workflow added after
            // the suite was written. Filtering by the suite alone skipped it in
            // silence, or refused the whole run as "no workflows to run" when it was
            // the only one left. Such a bundle runs after the suite, as a plain
            // calibration with no suite inputs, and is named as such.
            if (narrow) {
                notInSuite = [...new Set(narrow)]
                    .filter(id => !opts.suite.runs.some(r => r.workflow === id) && byId.has(id));
                for (const id of notInSuite) wanted.push({ entry: byId.get(id), run: null });
                if (notInSuite.length) {
                    console.log(`[Sweep] not in suite "${opts.suite.name}", run as a plain calibration: ${notInSuite.join(', ')}`);
                }
            }
        } else {
            wanted = (narrow ? entries.filter(e => narrow.includes(e.id)) : entries)
                .map(entry => ({ entry, run: null }));
        }
        if (!wanted.length) return { ok: false, error: 'no workflows to run' };
        // ★ Hold the calibrator from here to the last bundle. Between two bundles
        // nothing is running, so a gauge click there was accepted, and the next
        // bundle was then refused as busy and recorded as FAILED, in the report that
        // decides whether a drive is worth imaging. Taken before anything is written:
        // a sweep started DURING a gauge run failed every card the same way, over
        // the rows of the last good one (review of 2026-12-30).
        try { this._hold = typeof cal.reserve === 'function' ? cal.reserve('the library sweep') : null; }
        catch (e) { return { ok: false, error: e.message }; }

        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.mkdirSync(this._dataDir, { recursive: true });
        this._cancelled = false;
        this._run = {
            state: 'running',
            startedAt: new Date().toISOString(),
            finishedAt: null,
            ids: wanted.map(w => w.run?.id || w.entry.id),
            suite: opts.suite ? { name: opts.suite.name, file: opts.suite.file, description: opts.suite.description } : null,
            results: [],
            current: null,
            // Written per bundle, not once at the end: a run of several hours that is
            // interrupted must still leave behind what it learned. Same lesson as
            // the prune log.
            reportPath: path.join(this._dataDir, `library-sweep-${stamp}.jsonl`),
            stamp,
            recorderAvailable: readAccessLog(this._config()?.comfy_ui?.root_path || '').available,
            // The last published rows, read once. An `output:` input whose bundle
            // this run does not run at all (narrowed with `ids` / --only / --from)
            // is taken from here. A bundle that IS in this run but failed or was
            // skipped supplies nothing — its old row is not used (see _suiteOutput).
            prevRows: (this.lastReport()?.results) || [],
        };
        // Captured once, up front: a report is read later, often on another
        // machine, and "it failed" means nothing without knowing what it ran on.
        try {
            this._lock();
            this._run.machine = await this._machine();
            fs.writeFileSync(this._run.reportPath,
                JSON.stringify({
                    type: 'start', at: this._run.startedAt,
                    // `ids` as well as the count: a rescue of an interrupted run
                    // (publish_partial_sweep.cjs) can then tell a bundle this run planned
                    // but never reached from one it never meant to run.
                    bundles: this._run.ids.length, ids: this._run.ids, machine: this._run.machine,
                    suite: this._run.suite,
                }) + '\n');
        } catch (e) {
            this._run = null;
            this._letGo();
            return { ok: false, error: `the sweep could not start: ${e.message}` };
        }

        this._execute(wanted, cal).catch(e => {
            if (this._run) { this._run.state = 'failed'; this._run.error = e.message; }
        });
        return { ok: true, total: wanted.length, notInSuite };
    }

    /**
     * Forget every sweep result — in memory and on disk.
     *
     * ★ Wanted because a partial or RECOVERED report is worse than none: it reads
     * like a verdict on the library while covering half of it, and a recovered one
     * cannot show a failure at all (a bundle that failed wrote no runtime.json).
     * Clearing is the honest reset before a fresh run.
     *
     * It never touches the `bench_*` output files — those are evidence, and
     * ComfyUI's output folder is not ours to tidy.
     */
    clear() {
        if (this._busy()) {
            return { ok: false, error: this._run.state === 'stopping' ? this._busyReason() : 'a sweep is running — stop it first' };
        }
        let removed = 0;
        try {
            for (const name of fs.readdirSync(this._dataDir)) {
                if (!/^library-sweep-/.test(name)) continue;
                try { fs.unlinkSync(path.join(this._dataDir, name)); removed++; } catch { /* in use */ }
            }
        } catch { /* no data dir yet */ }
        this._run = null;
        this._cancelled = false;
        return { ok: true, removed };
    }

    /** A sweep is running, or stopping (its loop finishes the workflow it is on). */
    _busy() {
        return !!this._run && (this._run.state === 'running' || this._run.state === 'stopping');
    }

    _busyReason() {
        return this._run?.state === 'stopping'
            ? 'the last sweep is still finishing the workflow it was running — wait for it to stop'
            : 'a sweep is already running';
    }

    stop() {
        if (!this._run || this._run.state !== 'running') return { ok: false, error: 'nothing is running' };
        this._cancelled = true;
        this._run.state = 'stopping';
        return { ok: true, note: 'will stop after the workflow now running finishes' };
    }

    async _execute(entries, cal) {
        try { return await this._executeHeld(entries, cal, this._hold); }
        finally { this._letGo(); }
    }

    async _executeHeld(entries, cal, hold) {
        const root = this._config()?.comfy_ui?.root_path || '';
        for (const item of entries) {
            // { entry, run } from start(); a bare registry entry from an older caller
            const { entry, run } = item && item.entry ? item : { entry: item, run: null };
            if (this._cancelled) break;
            this._run.current = { id: run?.id || entry.id, name: entry.summary?.name || entry.id, startedAt: new Date().toISOString() };

            // The window this bundle's loads will fall inside. Attribution is by
            // time, not by a before/after name diff — see the note where the models
            // are collected.
            const startedMs = Date.now();

            // ★ Preserve a hand-measured runtime. PiD's progress bar counts tiles,
            // so its automatic split under-reports the warm time by 10 s — its
            // runtime.json says source:'manual' for that reason, and a sweep must
            // not quietly overwrite a figure someone measured by hand.
            // A suite run that changes a setting which drives the cost (a shorter
            // clip, a smaller size) asks for its runtime to be kept too: its
            // timing would describe a job nobody books by default.
            // ★ Read at the moment the run starts, not from the plan: a card's default
            // row earlier in the same run may have just calibrated it. And a kept run
            // on a card with NO calibration removes the one it wrote: on 2026-12-02 the
            // new Unlimited-SVG card's @photo variant (146 s) became its calibration,
            // because the plan's snapshot had no runtime to put back.
            // ★ Every graphics card's record: which one this run replaces is known only
            // after it, from the graphics card it says it ran on.
            let before = entry.runtimes || [];
            try {
                const live = typeof this.registry.get === 'function' ? this.registry.get(entry.id) : null;
                if (live && 'runtimes' in live) before = live.runtimes || [];
            } catch { /* the plan's copy */ }

            const rec = {
                id: run?.id || entry.id,
                ...(run?.variant ? { variantOf: entry.id, variant: run.variant } : {}),
                name: entry.summary?.name || entry.id,
                category: entry.summary?.category || null,
                experimental: !!entry.summary?.experimental,
                startedAt: this._run.current.startedAt,
                ok: false,
                error: null,
                outputs: [],
                flagged: [],
                observedModels: [],
            };

            // ★ A suite run's inputs are resolved NOW, from what this sweep has
            // already produced — which is why the suite's order matters. An input
            // that cannot be found skips the run and says why, rather than falling
            // back to a random asset and producing an example that pretends to
            // follow from a result it never saw.
            let calOpts = {};
            if (run) {
                const res = await this._resolveSuiteParams(entry, run);
                rec.suite = { name: this._run.suite?.name || null, stage: run.stage, note: run.note, inputs: res.inputs };
                if (res.missing.length) {
                    rec.error = `skipped — ${res.missing.join('; ')}`;
                    rec.skipped = true;
                    rec.finishedAt = new Date().toISOString();
                    rec.wallSec = 0;
                    this._run.results.push(rec);
                    this._run.current = null;
                    try { fs.appendFileSync(this._run.reportPath, JSON.stringify({ type: 'bundle', ...rec }) + '\n'); } catch { /* keep going */ }
                    console.log(`[Sweep] SKIP ${entry.id} — ${rec.error}`);
                    continue;
                }
                calOpts = {
                    reproducible: true,
                    params: res.params, mediaNotes: res.notes,
                    // ★ Where this sweep writes derived inputs. With --data-dir that is
                    // not server/data, and the calibrator refused every derived input
                    // there and fed the run a random asset instead.
                    inputRoots: [path.join(this._dataDir, 'suite-inputs'), this._config()?.assets?.dir].filter(Boolean),
                };
            }

            try {
                const runtime = await cal.calibrate(entry.id, hold ? { ...calOpts, reservation: hold } : calOpts);
                rec.ok = true;
                // ★ The ingredients, so a human can read what produced the result
                // rather than taking the measurement on trust.
                try {
                    const d = cal.lastRunDetails?.();
                    rec.ingredients = this._ingredients(entry, d);
                    rec.seedsRandomized = d?.seedsRandomized ?? null;
                } catch { /* the row is still useful without them */ }
                rec.warmSec = runtime?.estimatedDurationSec ?? null;
                rec.coldSec = runtime?.coldDurationSec ?? null;
                rec.modelLoadSec = runtime?.modelLoadSec ?? null;
                // This run's own peak: runtime.vramPeakGb is the highest the card ever had.
                rec.vramPeakGb = runtime?.vramLastPeakGb ?? runtime?.vramPeakGb ?? null;
                rec.steps = runtime?.steps ?? null;
                rec.gpu = runtime?.gpu ?? null;
                const own = recordFor(before, runtime?.gpu);
                const timed = !!own?.estimatedDurationSec;
                const byHand = timed ? own.source === 'manual' : before.some(r => r.source === 'manual');
                if (byHand || run?.keepRuntime) {
                    // With no record of this graphics card's there is none to put back. What
                    // the run needed still counts, when it is more than the card is known to
                    // need: it stays, without a time, in this graphics card's file.
                    const highest = Math.max(0, ...before.map(r => r.vramPeakGb || 0));
                    const base = own || { schemaVersion: 1, calibratedAt: runtime?.calibratedAt, gpu: runtime?.gpu, vramPeakGb: highest };
                    const kept = raiseVram(base, runtime);
                    if (own || (before.length && kept !== base)) this.registry.writeRuntime(entry.id, kept);
                    else this.registry.removeRuntime(entry.id, runtime?.gpu);
                    rec.runtimeKept = (timed
                        ? (byHand ? 'manual timings restored' : "the card's timings kept: this run is not its default job")
                        : byHand && !run?.keepRuntime
                            ? "the card is timed by hand on another graphics card, so this run's timing was not kept: press Calibrate on the card to measure it here"
                            : "the card had no calibration before this run on this graphics card, so this run's timing was not kept")
                        + (kept === base || !before.length ? '' : `; its graphics memory figure went up from ${base.vramPeakGb || 'nothing'} to ${kept.vramPeakGb} GB`);
                }
            } catch (e) {
                rec.error = e.missingInput ? `skipped — ${e.message}` : e.message;
                if (e.missingInput) rec.skipped = true;
                rec.traceback = e.traceback || null;
                rec.exceptionType = e.exceptionType || null;
                rec.failedNode = e.failedNode || null;
            }

            // ★ Ingredients for a FAILED run too. They used to be captured only in
            // the success branch, so the two bundles that failed on the first real
            // sweep carried no prompt, no params and no input paths — which is
            // backwards, because a failure is exactly when you need to know what was
            // fed in. The calibration service records them during
            // _buildCalibrationParams, which runs BEFORE the submit, so they exist
            // even when the run throws.
            if (!rec.ingredients) {
                try {
                    const d = cal.lastRunDetails?.();
                    if (d && d.workflowId === entry.id) rec.ingredients = this._ingredients(entry, d);
                } catch { /* the row is still useful without them */ }
            }

            // Outputs, found by the prefix the benchmark stamps on every save
            // node — no prompt id needed, and it reaches the subfolders that
            // audio and 3D saves use.
            try {
                rec.outputs = await this._describeOutputs(entry.id, startedMs);
                // ★ A workflow whose result is TEXT saves no file — the captioners
                // answer through a PreviewAny node — so the answer has to come from
                // ComfyUI's history or it is simply lost. Appended as an output of
                // kind 'text' so the card and the report show it like any other.
                const texts = await this._collectTextOutputs(entry.id, rec.outputs.length > 0, startedMs);
                if (texts.length) rec.outputs = rec.outputs.concat(texts);
                rec.flagged = rec.outputs
                    .filter(o => (o.flags || []).length || o.error)
                    .map(o => ({ file: o.file, flags: o.flags || [], error: o.error || null }));
            } catch (e) {
                rec.outputError = e.message;
            }

            // Which weights ComfyUI actually opened while this bundle ran.
            //
            // ★ By TIME WINDOW, not by diffing the log's name set. The log is
            // append-only and `byName` keeps each name's earliest sighting, so a set
            // difference reports only weights never loaded on this machine before —
            // which on a second sweep is almost nothing. The first re-run showed 0
            // models for a bundle the previous sweep credited with 5, which is how
            // this surfaced. A few seconds of slack each side covers the gap between
            // the run finishing and the log being flushed.
            try {
                invalidateAccessLog();
                rec.observedModels = namesOpenedBetween(root, startedMs - 2000, Date.now() + 2000);
                rec.recorderAvailable = readAccessLog(root).available;
            } catch { /* the sweep is still useful without it */ }

            // ★ The flags ComfyUI was ACTUALLY running with for this bundle, read
            // off its own argv, next to the flags the bundle says it cannot use.
            // This is the most valuable line in the whole report: a black output
            // from a bundle that declares `use_sage_attention` while sage is in
            // the argv has a known cause and is not a broken graph. Diagnosing
            // that by hand is what cost two silent failures already.
            try {
                const want = (entry.meta?.requirements?.disabledPerfFlags || []).slice();
                const sys = await this._systemInfo();
                const argv = sys?.argv || [];
                rec.perf = {
                    argv: argv.filter(a => a.startsWith('--')),
                    bundleDisables: want,
                    // a flag the bundle disowns that was nevertheless passed
                    // ★ flagsFromArgv returns an OBJECT ({use_sage_attention: bool,
                    // fp16_accumulation: bool}), not an array. `.includes` raised a
                    // TypeError, which abandoned the whole rec.perf assignment — and
                    // only for a bundle that DECLARES a flag, because filter never
                    // invokes its callback on an empty array. So the report's most
                    // useful diagnostic was absent for exactly the five bundles it
                    // exists for, and present for the other 56.
                    notMasked: want.filter(k => flagsFromArgv(argv)[k] === true),
                };
                if (rec.perf.notMasked.length) {
                    rec.cause = `ComfyUI was running with ${rec.perf.notMasked.join(', ')}, which this `
                        + `bundle declares it cannot use — any black or empty output here is that, not the graph.`;
                }
            } catch { /* the report is still useful without it */ }

            rec.finishedAt = new Date().toISOString();
            rec.wallSec = Math.round((Date.now() - startedMs) / 1000);
            this._run.results.push(rec);
            this._run.current = null;
            // The first bundle may be what started ComfyUI: before it there was none to describe.
            if (!this._run.machine?.comfyui) this._run.machine = await this._machine();
            try { fs.appendFileSync(this._run.reportPath, JSON.stringify({ type: 'bundle', ...rec }) + '\n'); } catch { /* keep going */ }
            console.log(LibrarySweep.logLine(rec));
        }

        this._run.state = this._cancelled ? 'stopped' : 'done';
        this._run.finishedAt = new Date().toISOString();
        const final = {
            type: 'summary',
            startedAt: this._run.startedAt,
            finishedAt: this._run.finishedAt,
            state: this._run.state,
            machine: this._run.machine,
            suite: this._run.suite || null,
            summary: this._summary(),
            results: this._run.results,
        };
        // The per-run .jsonl stays exactly this run; the published report is the
        // merge, so re-running one bundle corrects one line instead of erasing 60.
        const merged = this._merged();
        // ★ What was planned and never reached, by this run or by the ones before it.
        // Re-running one card after a stopped sweep published the whole as "done".
        const ran = new Set(merged.map(r => r.id));
        const unreached = [...new Set([...(this.lastReport()?.unreached || []), ...this._run.ids])].filter(id => !ran.has(id));
        const state = this._run.state === 'done' && unreached.length ? 'stopped' : this._run.state;
        const published = merged === this._run.results ? { ...final, state, unreached } : {
            ...final,
            state,
            unreached,
            summary: LibrarySweep.summarize(merged, this._run.recorderAvailable),
            results: merged,
            mergedFrom: this._run.ids.length,
        };
        try {
            fs.appendFileSync(this._run.reportPath, JSON.stringify(final) + '\n');
            fs.writeFileSync(path.join(this._dataDir, 'library-sweep-latest.json'), JSON.stringify(published, null, 1));
        } catch (e) { console.warn(`[Sweep] could not write the report: ${e.message}`); }
        const s = final.summary;
        console.log(`[Sweep] ${this._run.state}: ${s.succeeded}/${s.ran} ran clean, ${s.failed} failed, `
            + `${s.withFlaggedOutput} with suspect output, ${s.distinctModelsOpened} distinct model file(s) opened`);
    }

    /**
     * What a run was actually fed, as a human would want to read it.
     *
     * ★ The EFFECTIVE value, not the submitted one. Calibration sends only the
     * media it staged and a fresh seed; every other parameter keeps whatever
     * literal sits in the api.json — so the prompt that really ran is almost never
     * in paramValues, and a list built from paramValues alone would omit the single
     * most useful ingredient. Each row therefore says where its value came from.
     */
    _ingredients(entry, details) {
        const sent = details?.paramValues || {};
        const media = details?.media || {};
        const graph = entry.apiWorkflow || {};
        const out = [];
        for (const p of (entry.effective?.exposedParameters || [])) {
            const isMedia = ['image', 'video', 'audio', 'mask', 'model3d'].includes(p.type);
            // ★ A `camera` param is ONE control over several node fields, so the
            //   literal on its primary field is a fragment of the answer — the
            //   azimuth without the height or the framing. Recording that would
            //   make an example recall a placement nobody chose. The whole
            //   position is what was sent, or the meta's own default.
            const literal = p.type === 'camera'
                ? p.default
                : graph[p.nodeId]?.inputs?.[p.field];
            const wasSent = Object.prototype.hasOwnProperty.call(sent, p.key);
            const fromSuite = (details?.suiteKeys || []).includes(p.key);
            // ★ Calibration gives an exposed seed a fresh value unless the suite chose
            //   one (benchmarkService._buildCalibrationParams): say which, or the
            //   example names the suite as the source of a number it never chose.
            const isSeed = isSeedParam(p) && !fromSuite;
            const row = {
                key: p.key,
                label: p.label || p.key,
                type: p.type,
                node: `${p.nodeId}.${p.field}`,
                from: wasSent && isSeed ? 'calibration' : fromSuite ? 'the test suite' : wasSent ? 'calibration' : 'the graph default',
                value: wasSent ? sent[p.key] : literal,
            };
            if (isMedia && media[p.key]) {
                row.sourcePath = media[p.key].source;      // the real file on disk
                row.staged = media[p.key].staged;          // the copy ComfyUI read
                row.from = media[p.key].how;
            } else if (isMedia && !wasSent) {
                row.from = 'left empty';
                row.value = null;
            }
            // ★ The whole value: an example is replayed from these rows ("Use these
            //   settings"), and a prompt cut at 2000 characters made a different
            //   picture. Seeding filled the cut from the graph literal, which is the
            //   card's DEFAULT prompt, not the one the suite ran (2026-11-09: three
            //   of four long prompts would have been seeded wrong). The cap only
            //   guards against a pathological value; a prompt is far below it.
            if (typeof row.value === 'string' && row.value.length > MAX_RECORDED_CHARS) {
                row.truncated = row.value.length;
                row.value = row.value.slice(0, MAX_RECORDED_CHARS);
            }
            out.push(row);
        }
        return out;
    }

    /**
     * A suite run's parameters, with every media reference turned into a file.
     *
     * Returns { params, notes, inputs, missing }: `params` is what calibrate()
     * lays over warmupParams (media as `file:<path>`, or null), `notes`
     * says where each media input came from, `inputs` is what the report records,
     * and `missing` lists every input that could not be found — any entry there
     * skips the run.
     */
    async _resolveSuiteParams(entry, run) {
        const exposed = new Map((entry.effective?.exposedParameters || []).map(p => [p.key, p]));
        const params = {}, notes = {}, inputs = {}, missing = [];
        for (const [key, spec] of Object.entries(run.params || {})) {
            const p = exposed.get(key);
            if (!p) { missing.push(`the suite sets "${key}", which this workflow does not have`); continue; }
            const media = MEDIA_TYPES.includes(p.type) ? parseMediaSpec(spec) : null;
            if (!media) { params[key] = spec; continue; }
            if (media.empty) { params[key] = null; inputs[key] = { empty: true }; continue; }
            // ★ A named asset is checked here like every other source. It used to go
            // through unchecked, and when the file was missing the calibrator fed the
            // run whatever file of that type the assets folder held — while the row
            // still named the one asked for, so its example was captioned for a
            // picture it never saw. Passed on as the file that was found.
            if (media.asset) {
                const name = media.asset.slice('asset:'.length);
                const file = this._assetFile(media.asset);
                if (!file) { missing.push(`"${key}" names the asset ${name}, which is not in the assets folder (${this._config()?.assets?.dir || 'none is set'})`); continue; }
                params[key] = `file:${file}`;
                inputs[key] = { asset: name };
                continue;
            }

            const kind = media.kind || kindForParam(p.type);
            let src = null, from = null;
            for (const id of media.from) {
                src = id.startsWith('asset:') ? this._assetFile(id) : this._suiteOutput(id, kind, media.pick);
                if (src) { from = id; break; }
            }
            if (!src && media.fallback) {
                const name = media.fallback.replace(/^asset:/, '');
                const file = this._assetFile(media.fallback);
                if (!file) {
                    missing.push(`"${key}" needs a ${kind} from ${media.from.join(' or ')}, and there is none — nor is its fallback asset ${name} in the assets folder (${this._config()?.assets?.dir || 'none is set'})`);
                    continue;
                }
                params[key] = `file:${file}`;
                inputs[key] = { asset: name, fallbackFor: media.from };
                notes[key] = `fallback asset — no ${kind} output from ${media.from.join(' or ')}`;
                continue;
            }
            if (!src) {
                missing.push(`"${key}" needs a ${kind} from ${media.from.join(' or ')}, and there is none`);
                continue;
            }
            let file = src;
            if (media.derive.length) {
                try {
                    // By run, not by card: a card's variant wrote its input over the card's own.
                    file = await this._derive(src, media.derive, `${String(run.id || entry.id).replace('@', '--')}__${key}`);
                } catch (e) {
                    missing.push(`"${key}": could not derive it from ${from}'s output — ${e.message}`);
                    continue;
                }
            }
            params[key] = `file:${file}`;
            const ops = media.derive.map(o => o.op).join(' + ');
            notes[key] = `${from.startsWith('asset:') ? `the asset ${from.slice(6)}` : `output of ${from}`}${ops ? ` (${ops})` : ''}`;
            // `pick` only when it is not the first file: exampleRules.sameMedia reads
            // a missing one as 0, so rows written before it was recorded still match.
            inputs[key] = { from, source: src, path: file, ...(media.pick ? { pick: media.pick } : {}), ...(ops ? { derive: media.derive } : {}) };
        }
        return { params, notes, inputs, missing };
    }

    /**
     * The `pick`-th output of `kind` that `workflowId` produced — this sweep's
     * row first, else the last published report's. Kind is ComfyQ's own
     * classification, with an unambiguous mesh format preferred over a .ply.
     */
    _suiteOutput(workflowId, kind, pick = 0) {
        // ★ This run's row decides whenever there is one. The last report only
        // stands in for a bundle this run never ran (an --only run). An upstream
        // that FAILED or was skipped here used to be quietly replaced by its picture
        // from the previous report — often an older version of the suite — so the
        // run it feeds followed from a result this run never made.
        const cur = (this._run?.results || []).find(r => r.id === workflowId);
        const row = cur ? (cur.ok ? cur : null)
            : (this._run?.prevRows || []).find(r => r.id === workflowId && r.ok);
        if (!row) return null;
        const files = (row.outputs || []).filter(o => o.path && o.file
            && classify(o.file).kind === kind && fs.existsSync(o.path));
        // A .ply counts as a mesh, but TripoSplat writes a SPLAT .ply beside its
        // .glb — so a mesh input takes the unambiguous formats first.
        if (kind === 'model3d') files.sort((a, b) => (/\.ply$/i.test(a.file) ? 1 : 0) - (/\.ply$/i.test(b.file) ? 1 : 0));
        return files[pick]?.path || null;
    }

    /** A file in the assets folder (sub-folders allowed, escapes refused), or null. */
    _assetFile(spec) {
        return assetFile(this._config()?.assets?.dir, spec);
    }

    /** Make an input from an output or an asset (a frame, a crop, a hole, a damaged copy, a trimmed clip). */
    _derive(src, ops, name) {
        const dir = path.join(this._dataDir, 'suite-inputs', this._run?.stamp || 'adhoc');
        fs.mkdirSync(dir, { recursive: true });
        const dest = path.join(dir, `${name}.${derivedExt(ops)}`);
        return deriveInput({ python: this._python(), src, ops, dest, assetsDir: this._config()?.assets?.dir || null });
    }

    /**
     * Text the run produced, read from ComfyUI's history.
     *
     * ★ A `description` workflow's whole result is a caption — it comes back through
     * a PreviewAny node as a `text` array in the prompt's outputs and touches the
     * filesystem not at all. Without this the sweep recorded those bundles as having
     * produced nothing, and the owner could not read the answer they exist to give.
     *
     * Takes the most recent history entry, which is the run that just finished:
     * calibration is serialized, so nothing else can have queued in between.
     *
     * ⚠ "The most recent entry" is only this bundle's run if a run actually reached
     * ComfyUI. A bundle that fails before queueing leaves the PREVIOUS bundle's entry
     * newest, which would attribute its caption to the wrong row — so the caller
     * passes the prompt stamp and the entry must carry it.
     *
     * @param {string} [workflowId]  whose run this must be
     * @param {boolean} [haveFiles]  whether the run already produced output files
     * @param {number} [startedMs]   when this bundle's run began; an entry older than
     *   that is somebody else's, which is the only guard that works for a workflow
     *   carrying no stamp
     */
    async _collectTextOutputs(workflowId, haveFiles, startedMs) {
        const cfg = this._config() || {};
        const host = cfg.comfy_ui?.api_host || '127.0.0.1';
        const port = cfg.comfy_ui?.api_port || 8188;
        let hist;
        try {
            const r = await fetch(`http://${host}:${port}/api/history?max_items=1`, { signal: AbortSignal.timeout(8000) });
            if (!r.ok) return [];
            hist = await r.json();
        } catch { return []; }
        const entry = Object.values(hist || {})[0];
        // Whose run is this entry? The stamp rides on a save node's filename_prefix, so
        // when there IS one the prompt proves ownership. ★ Anchored on the digit that
        // follows the id, like the output matcher: without it,
        // `bench_image_edit_bernini_r_image_editing_` matches the `…_with_reference` run
        // too, which is the collision that already mis-credited a picture.
        //
        // ★★ But a stamp is only present if the graph SAVES something, and the workflows
        // this function exists for do not: a `description` bundle answers through a
        // PreviewAny and writes no file, so its prompt carries no filename_prefix at all.
        // Demanding a stamp therefore threw away the caption of every captioner — the one
        // case the feature serves — and the sweep that caught it reported "0 outputs, ok"
        // because the no-output detector exempts that category. So the rule is: reject an
        // entry that carries SOMEBODY ELSE'S stamp, and accept one that carries none.
        if (workflowId) {
            // GREEDY, and the timestamp must be a real one (Date.now() is 13 digits).
            // A lazy match would stop at the first digit run inside the id itself —
            // `bench_video_ltx2_5_i2v_1791…` would read as the stamp `bench_video_ltx2_5`
            // and then fail to match its own bundle.
            // ★ Only where a stamp is WRITTEN — a save node's filename_prefix. A test
            // suite feeds one bundle's result to the next, so an INPUT filename now
            // carries the upstream bundle's stamp too (`…__bench_image_ideogram4_t2i_
            // 1793…png`), and searching the whole prompt read the captioner's own
            // entry as somebody else's and threw its caption away — found by the
            // first suite run, which recorded both Gemma captioners as NO OUTPUT.
            const prefixes = Object.values((Array.isArray(entry?.prompt) ? entry.prompt[2] : null) || {})
                .map(n => n?.inputs?.filename_prefix).filter(v => typeof v === 'string');
            const stamps = prefixes.join(' ').match(/bench_[A-Za-z0-9_]+_\d{10,}/g) || [];
            const esc = workflowId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const mine = new RegExp(`^bench_${esc}_\\d`);
            if (stamps.length && !stamps.some(s => mine.test(s))) return [];
        }
        // ★★ And a SECOND guard, because "carries no stamp" is not the same as "is mine":
        // any stampless entry would otherwise be accepted, including the previous
        // bundle's. That is not hypothetical — the two Gemma captioners are both
        // stampless and run back to back, so if the second failed before queueing it
        // would inherit the first one's caption. ComfyUI stamps each entry with an
        // `execution_start` timestamp, so an entry older than this run cannot be ours.
        // (A test reaching a live ComfyUI is how this was found: the stub was missing and
        // the real history walked in.)
        if (startedMs) {
            const start = (entry?.status?.messages || [])
                .find(m => Array.isArray(m) && m[0] === 'execution_start')?.[1]?.timestamp;
            if (typeof start === 'number' && start < startedMs - 2000) return [];
        }
        const nodes = entry?.outputs || {};
        const out = [];
        const seen = new Set();
        for (const [nodeId, o] of Object.entries(nodes)) {
            for (const key of ['text', 'string']) {
                for (const v of (Array.isArray(o?.[key]) ? o[key] : [])) {
                    const s = typeof v === 'string' ? v : (v == null ? '' : String(v));
                    const t = s.trim();
                    // A media filename also lands in some nodes' ui payloads; a caption
                    // is never one, and a duplicate is never worth showing twice.
                    if (!t || seen.has(t) || /\.(png|jpe?g|webp|mp4|webm|flac|mp3|wav|glb|ply|spz)$/i.test(t)) continue;
                    seen.add(t);
                    // ★ The same rule the student-facing collector now applies, and for
                    // the same reason: beside a real file, a whitespace-free string is a
                    // node's plumbing (a combo's line index, a tensor shape, a sample
                    // count), not the bundle's answer. Kept regardless when text is all
                    // the run produced — then it IS the answer, however short. Tagged
                    // rather than silently dropped, because seven bundles emitting one
                    // is a finding, not noise.
                    const prose = /\s/.test(t);
                    out.push({
                        kind: 'text', file: `node ${nodeId}`, text: t, chars: t.length, flags: [],
                        ...(haveFiles && !prose ? { stray: true } : {}),
                    });
                }
            }
        }
        return out;
    }

    /** Output files this run produced, with a content check on each. */
    async _describeOutputs(workflowId, sinceMs) {
        const cfg = this._config() || {};
        const outDir = cfg.comfy_ui?.output_dir
            || (cfg.comfy_ui?.root_path ? path.join(cfg.comfy_ui.root_path, 'output') : null);
        if (!outDir || !fs.existsSync(outDir)) return [];
        // ★ Anchored on the timestamp that follows the id, not on the bare prefix.
        // Several bundle ids are prefixes of others — `image_edit_bernini_r_image_editing`
        // against `…_with_reference`, `video_ltx2_5_i2v` against `…_i2v_something` —
        // so a startsWith match credited one bundle with another's output. Caught in
        // the first real sweep's files: the plain editing bundle was shown holding
        // the reference bundle's picture.
        const stamped = new RegExp(`^bench_${workflowId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_\\d+`);
        const found = [];
        const walk = (dir, depth) => {
            if (depth > 2) return;
            let items = [];
            try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const it of items) {
                const p = path.join(dir, it.name);
                if (it.isDirectory()) { walk(p, depth + 1); continue; }
                if (!stamped.test(it.name)) continue;
                let st;
                try { st = fs.statSync(p); } catch { continue; }
                // mtime guard, so a previous sweep's files are not credited to this one
                if (st.mtimeMs + 2000 < sinceMs) continue;
                found.push(p);
            }
        };
        walk(outDir, 0);
        if (!found.length) return [];
        const stats = await this._runStats(found);
        const byPath = new Map(stats.map(s => [s.path, s]));
        return found.map(p => {
            // Not measured (no Python, a time-out) is not the same as measured and good.
            const s = byPath.get(p) || { flags: ['unmeasured'] };
            return {
                ...s,
                // `file` is output-root-relative, which is exactly what ComfyQ's own
                // /images route serves — so the card can show the actual picture.
                // `path` is the absolute location, because the owner asked to be able
                // to go and open it on disk.
                file: path.relative(outDir, p).split(path.sep).join('/'),
                path: p,
            };
        });
    }

    /**
     * ComfyUI's own account of itself: version, torch, the GPU, and the argv it
     * was started with. Recorded so a report read a week later on another machine
     * still says what produced it.
     */
    /** Everything a reader needs to know what produced this report. */
    async _machine() {
        const cfg = this._config() || {};
        const sys = await this._systemInfo();
        let commit = null, branch = null;
        try {
            const gitDir = path.resolve(__dirname, '..', '..', '.git');
            const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
            const m = head.match(/^ref:\s*(.+)$/);
            if (m) {
                branch = m[1].replace('refs/heads/', '');
                commit = fs.readFileSync(path.join(gitDir, m[1]), 'utf8').trim().slice(0, 7);
            } else commit = head.slice(0, 7);
        } catch { /* not a checkout, or a packed ref — the rest still stands */ }
        return {
            at: new Date().toISOString(),
            host: os.hostname(),
            instance: cfg.instance?.nameCustom || cfg.instance?.name || null,
            gpu: sys?.gpu || cfg.instance?.gpu || null,
            vramTotalGb: sys?.vramTotalGb || cfg.instance?.vramGb || null,
            comfyui: sys?.comfyui || null,
            pytorch: sys?.pytorch || null,
            python: sys?.python || null,
            argv: (sys?.argv || []).filter(a => a.startsWith('--')),
            comfyRoot: cfg.comfy_ui?.root_path || null,
            assetsDir: cfg.assets?.dir || null,
            scanDirs: cfg.maintenance?.workflowScanDirs || [],
            comfyqCommit: commit,
            comfyqBranch: branch,
        };
    }

    async _systemInfo() {
        const cfg = this._config() || {};
        const host = cfg.comfy_ui?.api_host || '127.0.0.1';
        const port = cfg.comfy_ui?.api_port || 8188;
        try {
            const r = await fetch(`http://${host}:${port}/api/system_stats`, { signal: AbortSignal.timeout(8000) });
            if (!r.ok) return null;
            const j = await r.json();
            const dev = (j.devices || []).find(d => d?.type === 'cuda') || j.devices?.[0] || {};
            return {
                comfyui: j.system?.comfyui_version || null,
                python: (j.system?.python_version || '').split(' ')[0] || null,
                pytorch: j.system?.pytorch_version || null,
                argv: j.system?.argv || [],
                gpu: dev.name ? String(dev.name).replace(/^cuda:\d+\s+/i, '').trim() : null,
                vramTotalGb: dev.vram_total ? +(dev.vram_total / 1024 ** 3).toFixed(2) : null,
            };
        } catch { return null; }
    }

    _python() {
        return comfyPython(this._config() || {});
    }

    /** Pixel/frame stats through ComfyUI's own python (PIL, numpy, cv2, av). */
    _runStats(files) {
        return new Promise((resolve) => {
            const py = this._python();
            if (!py || !fs.existsSync(STATS_SCRIPT)) return resolve([]);
            // The same runpy bootstrap the maintenance runner needs: python_embeded
            // has a ._pth, which pins sys.path and ignores PYTHONPATH, so a script
            // cannot import a sibling without this.
            const boot = "import runpy, sys, os; p = sys.argv[1]; "
                + "sys.path.insert(0, os.path.dirname(os.path.abspath(p))); "
                + "sys.argv = sys.argv[1:]; runpy.run_path(p, run_name='__main__')";
            let out = '', done = false;
            const child = spawn(py, ['-c', boot, STATS_SCRIPT], {
                env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
                windowsHide: true,
            });
            const finish = (v) => { if (!done) { done = true; resolve(v); } };
            const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish([]); }, STATS_TIMEOUT_MS);
            child.stdout.on('data', d => { out += d.toString('utf8'); });
            child.stderr.on('data', d => console.warn(`[Sweep/stats] ${d.toString('utf8').trim().slice(0, 200)}`));
            child.on('error', () => { clearTimeout(timer); finish([]); });
            child.on('close', () => {
                clearTimeout(timer);
                try { finish(JSON.parse(out)); } catch { finish([]); }
            });
            try { child.stdin.write(JSON.stringify(files)); child.stdin.end(); } catch { /* closed */ }
        });
    }
}

module.exports = { LibrarySweep, DATA_DIR, LOCK_FILE };
