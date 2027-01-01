const axios = require('axios');
const { LocalComfyUIWorker } = require('../workers/localComfyUIWorker');
const { killProcessOnPort } = require('../workers/comfyProcess');
const { BenchmarkService } = require('./benchmarkService');
const { ensureInstalled: ensureOpenerInstalled } = require('../comfyui/openerExtension');
const { effectiveComfyConfig, runningPerfFlags, blockingFlags, PERF_FLAG_LABELS } = require('../workers/perfFlags');
const { reserveVramGb, cardGb, gaugeReserveGb } = require('../workers/launchSettings');

// After this much idle time, release the calibration ComfyUI's VRAM (but keep
// the process up so a follow-up calibrate — or a switch to student mode, which
// attaches to the running ComfyUI — is fast).
const IDLE_FREE_MS = 10 * 60 * 1000;

// AdminCalibrator — makes "Calibrate" work from the admin panel, where there is
// normally no ComfyUI worker running.
//
// Admin mode boots only a thin HTTP server (no worker/queue/executor), so the
// /workflows calibrate route historically got a stub that just said "calibrate
// from student mode". This class is dropped in as that route's benchmarkService
// instead: on the first calibrate it lazily spawns (or attaches to) ComfyUI via
// the same LocalComfyUIWorker the executor uses, then reuses that worker for
// subsequent calibrations. The spawned ComfyUI is intentionally left running on
// shutdown — exactly like student mode — so activating a workflow afterwards
// attaches instantly instead of paying another cold boot.
class AdminCalibrator {
    constructor({ configManager, registry, onMilestone }) {
        // Read ComfyUI / queue / assets config FRESH from the configManager on
        // every use (see the getters below) rather than snapshotting it at
        // construction. Admin mode builds this once at boot; without fresh reads,
        // a path the admin edits + saves in the Settings panel afterwards would be
        // ignored and the boot-time (often default/hardcoded) path used instead.
        this.configManager = configManager;
        this.registry = registry;
        this.onMilestone = onMilestone || (() => {});
        this.worker = null;
        this.bench = null;
        this._starting = null;
        this._idleTimer = null;
        // Backend-launch state: whether the current worker attached to an
        // external ComfyUI we don't own, and whether it was spawned bound to the
        // network (0.0.0.0) for the "Launch ComfyUI backend" admin button.
        this._external = false;
        this._workerNetwork = false;
        // Signature (root|python|port) of the config the live worker was spawned
        // with, so a later path change triggers a restart instead of silently
        // reusing the process started with the old path.
        this._spawnSig = null;
        // Perf-flag half of that signature, kept apart so a ComfyUI spawned
        // WITHOUT a flag for one workflow's sake (`disabledPerfFlags`) isn't
        // bounced again by a generic launch / "Open in ComfyUI".
        this._spawnFlagSig = null;
        this._spawnMasked = false;
        // The graphics card's memory, once a ComfyUI has said it: above 32 GB the gauge
        // holds ComfyUI to a 5090's room (launchSettings, GAUGE_ROOM_GB). And whether the
        // one running now keeps another reserve than the settings, which is that hold.
        this._cardGb = null;
        this._spawnHeld = false;
        // Whether the currently-running ComfyUI is one we spawned with the ComfyQ
        // opener extension installed (so its "Open in ComfyUI" auto-open works).
        // False for an attached external instance or before we've spawned.
        this._openerLoaded = false;
        // The workflow a calibration is running for, claimed before anything is
        // awaited — see calibrate() and _refuseRestartUnderRun().
        this._calibrating = null;
        // Held by a library sweep for its whole run — see reserve().
        this._reservation = null;
    }

    // Always reflect the latest saved config (config.json is the source of truth).
    get _cfg() { return this.configManager.load().config; }
    get comfyConfig() { return this._cfg.comfy_ui; }
    get queueConfig() { return this._cfg.queue; }
    get assetsDir() { return this._cfg.assets?.dir || ''; }

    _pathSig(cfg) {
        return `${cfg.root_path || ''}|${cfg.python_executable || ''}|${cfg.api_port || ''}`;
    }

    _flagSig(cfg) {
        return `sage=${!!cfg.use_sage_attention}|fp16acc=${!!cfg.fp16_accumulation}|reserve=${reserveVramGb(cfg) || 0}`;
    }

    _comfySig(cfg) {
        return `${this._pathSig(cfg)}|${this._flagSig(cfg)}`;
    }

    /**
     * Refuse to stop ComfyUI while a calibration is using it.
     *
     * ★ A restart under a running calibration kills it, and the library sweep then
     * records a bundle that is fine as FAILED ("comfyui-process-exited") — in the
     * very report that decides whether a drive is worth imaging. A gauge click on
     * another card during a sweep did exactly that whenever the two workflows want
     * different perf flags. The calibration that holds the claim may restart for
     * its own flags (`workflowId` is the one it claimed).
     */
    _refuseRestartUnderRun(why, workflowId = null) {
        const busy = this.worker?.getStatus?.().state === 'busy';
        const other = !!this._calibrating && this._calibrating !== workflowId;
        if (!busy && !other) return;
        const what = this._calibrating ? `a calibration of ${this._calibrating}` : 'a calibration';
        throw new Error(`ComfyUI is running ${what} (the library sweep?) — ${why} would stop it. `
            + 'Wait for it to finish, or stop the sweep first.');
    }

    // `workflowId` (calibration): run ComfyUI with exactly the perf flags that
    // workflow will be served with — its `disabledPerfFlags` forced off, so the
    // gauge neither saves black images nor times a different configuration.
    async _ensureWorker({ network = false, workflowId = null } = {}) {
        const base = this.comfyConfig; // fresh read for this call
        const entry = workflowId ? this.registry.get(workflowId) : null;
        let cfg = entry && !entry.unavailable ? effectiveComfyConfig(base, entry.meta) : base;
        const hold = workflowId ? gaugeReserveGb(this._cardGb) : null;
        if (hold) cfg = { ...cfg, reserve_vram: true, reserve_vram_gb: hold };
        if (this.worker && this.worker.getStatus().state === 'down') {
            // ★ Its ComfyUI exited (a crash mid-run: this worker does not respawn on
            // its own). Shut it down before replacing it: overwriting it left its
            // WebSocket client reconnecting to the port for ever, one more for every
            // crash in an admin session. Stopping a process that already exited is
            // a no-op.
            await this._stopWorker();
        }
        if (this.worker && this.worker.getStatus().state !== 'down') {
            // Already up. Restart a ComfyUI we own when (a) the caller now needs a
            // network-bound backend but the running instance is loopback, (b) the
            // saved ComfyUI paths changed since we spawned it, or (c) its perf
            // flags differ from what's wanted — always for a calibration, but for
            // a generic launch only if the spawn wasn't masked for a workflow.
            // An externally-attached instance is left alone, EXCEPT when a
            // calibration needs a flag off that it was started with.
            const needRebind = network && !this._workerNetwork && !this._external;
            const pathsChanged = !this._external && this._spawnSig && this._spawnSig !== this._pathSig(cfg);
            // …and after a gauge that held ComfyUI on a large card, a launch for anything
            // else gives it the whole card back, unless a measurement still needs it.
            const giveBack = this._spawnHeld && !this._calibrating && !this._reservation;
            const flagsChanged = !this._external && this._spawnFlagSig && this._spawnFlagSig !== this._flagSig(cfg)
                && (!!workflowId || !this._spawnMasked || giveBack);
            if (flagsChanged && !needRebind && !pathsChanged && !!hold !== this._spawnHeld && await this._comfyHasJobs()) {
                if (!workflowId) return;            // the next launch gives it back
                throw new Error('ComfyUI is working on a job started from its own page, and measuring on this graphics card needs it restarted: '
                    + 'wait for that job, or cancel it there, and press the gauge again.');
            }
            const blockers = (this._external && workflowId) ? blockingFlags(cfg, await runningPerfFlags(this.worker.rest)) : [];
            if (needRebind || pathsChanged || flagsChanged) {
                const why = pathsChanged ? 'ComfyUI paths changed'
                    : flagsChanged ? `ComfyUI performance flags differ (${this._flagSig(cfg)})`
                    : 'rebinding ComfyUI to the network';
                this._refuseRestartUnderRun(`restarting it (${why})`, workflowId);
                console.log(`[AdminCalibrator] ${why} — restarting it…`);
                network = network || this._workerNetwork;
                await this._stopWorker();
                // stop() returns once the kill is issued; wait so the spawn below
                // doesn't find the dying instance still answering and attach to it.
                await this._waitForPortFree(base.api_port);
            } else if (blockers.length > 0) {
                this._refuseRestartUnderRun('replacing the external ComfyUI', workflowId);
                console.log(`[AdminCalibrator] the external ComfyUI runs with ${blockers.map(k => PERF_FLAG_LABELS[k]).join(' + ')}, which "${workflowId}" can't use — replacing it…`);
                network = network || !!base.lan_access;
                await this._replaceExternal();
            } else {
                return;
            }
        }
        if (!cfg.root_path || !cfg.python_executable) {
            throw new Error('Configure the ComfyUI paths (root + Python) in Settings first.');
        }
        // Coalesce concurrent first-start requests onto one boot.
        if (!this._starting) {
            this._starting = (async () => {
                // Force --listen 0.0.0.0 for a network backend, without persisting
                // lan_access — this launch is an explicit, one-off opt-in.
                const comfyConfig = network ? { ...cfg, lan_access: true } : cfg;
                // Ensure the ComfyQ opener extension is present before we boot, so
                // any ComfyUI we spawn can auto-open a workflow from the admin
                // panel. Best-effort — a failure here must not block the launch.
                try { ensureOpenerInstalled(cfg.root_path); } catch (e) { console.warn(`[AdminCalibrator] opener install skipped: ${e.message}`); }
                console.log(`[AdminCalibrator] starting ComfyUI${network ? ' (network-bound)' : ''} at ${cfg.root_path} (a cold boot can take 30–90s)…`);
                const worker = this._makeWorker({ comfyConfig, queueConfig: this.queueConfig, onMilestone: this.onMilestone });
                const res = await worker.start();
                this.worker = worker;
                this._external = !!res?.external;
                this._found = !!(res?.external || res?.adopted);     // already running, not started here
                this._workerNetwork = network && !this._external;
                this._spawnSig = this._pathSig(cfg);
                this._spawnFlagSig = this._flagSig(cfg);
                this._spawnMasked = cfg !== base;
                this._spawnHeld = !!hold;
                if (res?.adopted) {
                    // A ComfyUI a previous ComfyQ started (see comfyLauncher): it
                    // is ours again, but it runs with the flags and the bind it
                    // was STARTED with, not today's settings — describe it by
                    // those, so a later launch or calibration restarts it only
                    // when it really differs.
                    const flags = worker.process.adoptedFlags || {};
                    this._spawnFlagSig = this._flagSig(flags);
                    this._spawnMasked = this._spawnFlagSig !== this._flagSig(base);
                    this._spawnHeld = reserveVramGb(flags) !== reserveVramGb(base);
                    try {
                        const argv = ((await worker.rest.ping())?.system?.argv || []).map(String);
                        const i = argv.indexOf('--listen');
                        this._workerNetwork = i > -1 && argv[i + 1] === '0.0.0.0';
                    } catch { /* keep the guess */ }
                    console.log('[AdminCalibrator] reusing the ComfyUI started before ComfyQ restarted');
                }
                // We spawned it with the opener installed (an attached external
                // instance we don't own may not have it).
                this._openerLoaded = !this._external;
                this.bench = new BenchmarkService({
                    worker, registry: this.registry,
                    comfyConfig: cfg, assetsDir: this.assetsDir
                });
                console.log('[AdminCalibrator] ComfyUI ready');
            })();
        }
        try { await this._starting; } finally { this._starting = null; }
        // We may have just ATTACHED to a ComfyUI started elsewhere (e.g. by the
        // previous student session) that runs a flag this calibration can't use.
        if (this._external && workflowId) {
            const blockers = blockingFlags(cfg, await runningPerfFlags(this.worker.rest));
            if (blockers.length > 0) {
                console.log(`[AdminCalibrator] the external ComfyUI runs with ${blockers.map(k => PERF_FLAG_LABELS[k]).join(' + ')}, which "${workflowId}" can't use — replacing it…`);
                await this._replaceExternal();
                return this._ensureWorker({ network: network || !!base.lan_access, workflowId });
            }
        }
    }

    /** Whether ComfyUI has a prompt running or waiting. Asked outside a calibration, so not ours. */
    async _comfyHasJobs() {
        try {
            const q = await this.worker.rest.getQueue();
            return (q?.queue_running?.length || 0) + (q?.queue_pending?.length || 0) > 0;
        } catch { return false; }
    }

    // A method so the tests can replace it: the real one starts a ComfyUI.
    _makeWorker(opts) { return new LocalComfyUIWorker(opts); }

    // Stop talking to an external ComfyUI and kill whatever listens on the port,
    // then wait for it to free so the next spawn doesn't re-attach to the dying
    // instance. Callers relaunch with _ensureWorker.
    async _replaceExternal() {
        const port = this.comfyConfig.api_port;
        await this._stopWorker();
        const { killed } = await killProcessOnPort(port);
        console.log(`[AdminCalibrator] killed PID(s) on ${port}: ${killed.join(', ') || 'none found'}`);
        await this._waitForPortFree(port);
    }

    // Tears down the worker: close our WS and kill the ComfyUI we spawned (a
    // no-op for an externally-attached instance).
    async _stopWorker() {
        const w = this.worker;
        this.worker = null;
        this.bench = null;
        this._external = false;
        this._workerNetwork = false;
        this._spawnSig = null;
        this._spawnFlagSig = null;
        this._spawnMasked = false;
        this._spawnHeld = false;
        this._openerLoaded = false;
        if (w) {
            // Its run ends here. For a ComfyUI we did not start nothing else says so (no
            // process to see exit), and the calibration waited out its two hours.
            if (w.currentJobId) w.emit('failed', { jobId: w.currentJobId, errorReason: 'comfyui-process-exited', errorPhase: 'executing' });
            try { await w.shutdown(); } catch { /* WS close */ }
            try { await w.process?.stop(); } catch { /* kill spawned ComfyUI */ }
        }
    }

    // Ensure a network-bound ComfyUI is up AND running the ComfyQ opener
    // extension, so the admin's "Open in ComfyUI" can auto-open a workflow.
    // Launches if down (our spawns install + load the opener); if a ComfyUI we
    // own is already running without it (predates this feature), restarts once to
    // load it. An external ComfyUI can't be restarted → openerLoaded stays false
    // and the caller falls back to the Workflows-sidebar handoff.
    /**
     * Ask ComfyUI whether the opener extension is actually loaded.
     *
     * ★ Ownership was used as a proxy for this, and it is a bad one: whenever
     * ComfyQ restarts (any edit under server/ under nodemon), the ComfyUI it had
     * started carries on running and is from then on "external" — so the opener
     * it loaded was assumed absent, and "Open in ComfyUI" quietly fell back to
     * opening plain ComfyUI on whatever was last on the canvas. ComfyUI lists its
     * loaded web extensions at /extensions; that is the answer.
     */
    async _openerReported() {
        try {
            const c = this.comfyConfig;
            const host = (!c.api_host || c.api_host === '0.0.0.0') ? '127.0.0.1' : c.api_host;
            const r = await fetch(`http://${host}:${c.api_port || 8188}/api/extensions`, { signal: AbortSignal.timeout(5000) });
            if (!r.ok) return null;
            const list = await r.json();
            return Array.isArray(list) && list.some(x => /\/comfyq_opener\//.test(String(x)));
        } catch { return null; }
    }

    async ensureOpenerLoaded() {
        await this._ensureWorker({ network: true });
        const reported = await this._openerReported();
        if (reported === true) {
            this._openerLoaded = true;
            return { ...this.comfyStatus(), openerLoaded: true };
        }
        if (!this._openerLoaded && !this._external) {
            this._refuseRestartUnderRun('restarting it to load the ComfyQ opener extension');
            console.log('[AdminCalibrator] restarting ComfyUI to load the ComfyQ opener extension…');
            try { ensureOpenerInstalled(this.comfyConfig.root_path); } catch (e) { console.warn(`[AdminCalibrator] opener install skipped: ${e.message}`); }
            await this._stopWorker();
            await this._ensureWorker({ network: true });
        }
        const after = await this._openerReported();
        return { ...this.comfyStatus(), openerLoaded: after === null ? (this._openerLoaded && !this._external) : after };
    }

    /** The workflow the gauge is measuring now, or null (a sweep says so itself). */
    gauging() { return this._reservation ? null : this._calibrating; }

    /** What the last calibration was actually fed — prompts, params, asset paths. */
    lastRunDetails() { return this.bench?.lastRun || null; }

    /**
     * Hold the calibrator for a run of several calibrations (the library sweep).
     * Only calls that pass the returned object as `opts.reservation` get through
     * until it is released.
     * @param {string} by  who holds it, as a person should read it
     */
    reserve(by) {
        if (this._reservation) throw new Error(`${this._reservation.by} is already using the calibrator`);
        if (this._calibrating) throw new Error(`${this._calibrating} is being calibrated: start ${by} when it is done`);
        const r = { by, release: () => { if (this._reservation === r) this._reservation = null; } };
        this._reservation = r;
        return r;
    }

    /** @param {object} [opts]  passed through: a test suite's params and input notes */
    async calibrate(workflowId, opts = {}) {
        // ★ Claimed before the first await, because _ensureWorker may restart
        // ComfyUI for this workflow's perf flags — and a second calibration that
        // got that far would kill the first one's run. BenchmarkService has its
        // own claim, but it is reached only after the restart.
        if (this._calibrating) {
            throw new Error(`Another calibration is running (${this._calibrating}) — wait for it to finish`);
        }
        // A library sweep holds the calibrator from its first bundle to its last:
        // between two bundles nothing is running, so a gauge click there used to be
        // accepted, and the sweep's next bundle was then refused and recorded as
        // FAILED.
        if (this._reservation && opts.reservation !== this._reservation) {
            throw new Error(`${this._reservation.by} is running — calibrate after it finishes, or stop it first`);
        }
        this._calibrating = workflowId;
        try {
            // Twice: only a ComfyUI that is up says how big the card is, and one that was
            // starting for something else, or was left by the ComfyQ before, has no hold yet.
            // The second call does nothing when nothing differs.
            for (let i = 0; i < 2; i++) {
                this._cardGb ??= cardGb(await this.worker?.rest?.ping().catch(() => null));
                await this._ensureWorker({ workflowId });
            }
            this.bench.assetsDir = this.assetsDir;      // Settings may have changed it since ComfyUI started
            this._clearIdle();
            try {
                return await this.bench.calibrate(workflowId, opts);
            } finally {
                this._scheduleIdleFree();
            }
        } finally {
            this._calibrating = null;
        }
    }

    // --- "Launch ComfyUI as a network backend" (admin panel button) ---
    // Spawns (or reuses) ComfyUI bound to 0.0.0.0 so its native UI is reachable
    // on the LAN — the same single instance the calibrator uses, so a later
    // calibrate/activate attaches to it instead of cold-booting again.
    async launchBackend() {
        await this._ensureWorker({ network: true });
        return this.comfyStatus();
    }

    // Kills the ComfyUI we spawned. Leaves an externally-attached one alone.
    async stopBackend() {
        if (this._external) {
            return { ...this.comfyStatus(), stopped: false, note: 'attached to an external ComfyUI — left running' };
        }
        await this._stopWorker();
        return { ...this.comfyStatus(), stopped: true };
    }

    // Restarts ComfyUI: stop it, then relaunch reading the config FRESH — so an
    // edited ComfyUI path or a flipped "Expose ComfyUI to the LAN" toggle takes
    // effect. The network binding follows the saved `lan_access` (the toggle is
    // the source of truth), so a restart applies exactly what's configured.
    //
    // If ComfyUI is **external** (started outside ComfyQ, so we hold no process
    // handle), we "take over": force-kill whatever is listening on the port,
    // wait for it to free, then spawn our own — leaving ComfyQ managing it
    // afterward (so Restart / Stop / opener all work). This is an explicit,
    // admin-initiated action (the UI confirms it) — not something we ever do on
    // our own.
    async restartBackend(again = false) {
        const network = !!this.comfyConfig.lan_access;
        if (this._external) {
            const port = this.comfyConfig.api_port;
            console.log(`[AdminCalibrator] taking over external ComfyUI on port ${port} (force-kill + relaunch)…`);
            await this._stopWorker(); // close our WS to the external instance
            try {
                const { killed } = await killProcessOnPort(port);
                console.log(`[AdminCalibrator] killed PID(s) on ${port}: ${killed.join(', ') || 'none found'}`);
            } catch (e) {
                throw new Error(`Couldn't stop the external ComfyUI on port ${port}: ${e.message}`);
            }
            // Wait until nothing answers on the port, else the spawn below would
            // re-detect the dying instance as "external" and just attach again.
            await this._waitForPortFree(port);
            await this._ensureWorker({ network });
            return { ...this.comfyStatus(), restarted: true, tookOver: true };
        }
        await this._stopWorker();
        await this._ensureWorker({ network });
        // ★ We held none (ComfyQ itself restarted, or another ComfyQ process started this
        // one): nothing was stopped above, and the start took over the ComfyUI already
        // running. It is ours now, so once more. Before 2026-12-31 the panel said
        // "restarted" over the same process.
        if (this._found && !again) return this.restartBackend(true);
        return { ...this.comfyStatus(), restarted: !this._found };
    }

    // Poll until nothing answers on the ComfyUI port (so a follow-up spawn sees a
    // free port and starts fresh instead of re-attaching). Best-effort — returns
    // after the timeout regardless.
    async _waitForPortFree(port, timeoutMs = 20000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            try {
                await axios.get(`http://127.0.0.1:${port}/api/system_stats`, { timeout: 1000 });
                await new Promise(r => setTimeout(r, 500)); // still up → keep waiting
            } catch {
                return true; // no response → port is free
            }
        }
        return false;
    }

    comfyStatus() {
        const st = this.worker?.getStatus?.();
        const running = !!st && st.state !== 'down';
        return {
            running,
            external: this._external,
            networkBound: running ? this._workerNetwork : false,
            wsConnected: st?.wsConnected || false,
            port: this.comfyConfig.api_port
        };
    }

    _clearIdle() {
        if (this._idleTimer) { clearTimeout(this._idleTimer); this._idleTimer = null; }
    }

    _scheduleIdleFree() {
        this._clearIdle();
        this._idleTimer = setTimeout(() => {
            console.log('[AdminCalibrator] idle — releasing ComfyUI VRAM (process stays up)');
            this.worker?.rest?.free({ unloadModels: true, freeMemory: true }).catch(() => {});
        }, IDLE_FREE_MS);
        // Don't keep the event loop alive just for this timer.
        this._idleTimer.unref?.();
    }

    // Closes our WS connection; leaves the ComfyUI process running so a
    // subsequent student-mode boot attaches to it. Called on SIGINT.
    async shutdown() {
        this._clearIdle();
        if (this.worker) {
            try { await this.worker.shutdown(); } catch { /* ignore */ }
        }
    }
}

module.exports = { AdminCalibrator };
