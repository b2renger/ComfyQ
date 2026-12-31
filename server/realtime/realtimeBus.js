const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const { Server } = require('socket.io');
const sm = require('../queue/jobStateMachine');
const { isAuthorizedForJob, isAccessLocked, verifyAccessToken } = require('../auth/authGate');
const { allowSocketRequest } = require('../auth/sameOrigin');
const { removeJobArtifacts } = require('../storage/jobCleanup');
const ingredientsStore = require('../storage/ingredientsStore');
const { buildParameterMap } = require('../workflows/parameterMap');

const HEARTBEAT_MS = 5000;

// Who may book under which name, and the booking itself, live in
// queue/booking.js: the MCP server books through the same function.
const { bookJob, lengthOfCard, isReservedUserId, RESERVED_NAME_MESSAGE, bookingsClosedReason } = require('../queue/booking');
// Progress arrives once per sampler step — or per tile / frame on some nodes —
// and every tick used to push the whole job list to every client. Changes are
// now merged into at most one broadcast per interval.
const BROADCAST_MIN_INTERVAL_MS = 250;
// Jobs carried in a full snapshot: the most recent ones.
const BROADCAST_JOB_LIMIT = 500;
// A progress tick changes ONE job, but the snapshot holding it grows with the
// day's history (a few hundred KB after a workshop) and lands every ~250 ms on
// every open tab — which is what made several tabs lag and the fleet feel slow.
// So a change is normally sent as a patch (`state_patch`) carrying only the
// jobs that differ. A full `state_update` is still sent on connect, on request,
// when most of the list changed, and every FULL_RESYNC_MS as a self-heal.
const FULL_RESYNC_MS = 60000;
// Past this many changed jobs the patch stops being a saving; send the snapshot.
const PATCH_MAX_JOBS = 60;

// RealtimeBus — broadcasts state to clients and translates socket events into
// queue / executor actions. Wire format kept compatible with the v1 client:
//
// emit('state_update', {
//   system_status: 'starting' | 'idle' | 'busy' | 'down' | 'ready',
//   benchmark_ms,                              // active workflow's estimatedDurationSec * 1000
//   connected_users: [{ socketId, userId }],
//   jobs: [{ id, user_id, status, phase, time_slot, started_at, finished_at,
//            prompt, params, result_filename, outputs,
//            progress: { value, max } | null,
//            current_node, workflow_id, error_reason }],
//   workflow: { parameter_map },               // for active workflow
//   workflow_info: { id, name, description, category, promptGuides,
//                    samplesPerSec, estimatedDurationSec },  // for ETA + ProgressViz
//   seq                                        // sequence of this send
// })
//
// and the incremental form, which is what a running job actually produces:
//
// emit('state_patch', {
//   seq,                                       // must be the previous seq + 1
//   jobs: [ ...only the jobs that changed ],   // absent when none did
//   removed_jobs: [ ...ids no longer sent ],   // absent when none went
//   ...any changed top-level field (system_status, connected_users, workflow, …)
// })
//
// Inbound events:
//   register_user(name)          a reserved name is refused: register_refused({ reason, message })
//   request_state()              resend the full snapshot to this socket
//   book_job({ scheduledTime, prompt, params, user_id, workflow_id?, admin_password? })
//   delete_job(jobId)            with optional admin_password
//   reorder_job({ jobId, newTimeSlot, admin_password? }, ack?)  ack({ ok, error? })
//   cancel_job(jobId)            with optional admin_password
// Wrong admin passwords from one computer (see _authorizeJob).
const PW_LIMIT = 5;
const PW_WINDOW_MS = 60_000;
const PW_BLOCK_MS = 60_000;

// Who may act on someone else's job (delete, cancel, move): the admin
// password, checked by isAuthorizedForJob. ★ bcrypt costs about 40 ms on the
// event loop, and any student could send guesses without limit, freezing the
// server (review of 2026-12-23). Now: a password this connection proved right
// is not checked again; after 5 wrong ones in a minute from one computer,
// guesses from it are refused for a minute without a check.
function authorizeJob(bus, socket, job, providedPassword) {
    if (!bus._pwFailures) bus._pwFailures = new Map();
    const me = bus.connectedUsers.get(socket.id);
    if (job.userId === me?.userId || !providedPassword) {
        return isAuthorizedForJob({ socketUserId: me?.userId, providedPassword, job, configManager: bus.configManager });
    }
    const now = Date.now();
    const ip = socket.handshake?.address || socket.id;
    const f = bus._pwFailures.get(ip);
    if (f && f.until > now) {
        return { allowed: false, reason: `Too many wrong admin passwords from this computer: try again in ${Math.ceil((f.until - now) / 1000)} s.` };
    }
    const hash = bus.configManager.load().config.auth?.adminPasswordHash || '';
    const proof = hash ? crypto.createHash('sha256').update(`${hash}\0${providedPassword}`).digest('hex') : null;
    if (proof && socket.data?.adminProof === proof) return { allowed: true, asAdmin: true };
    const auth = isAuthorizedForJob({ socketUserId: me?.userId, providedPassword, job, configManager: bus.configManager });
    if (auth.allowed && auth.asAdmin) {
        if (socket.data) socket.data.adminProof = proof;
        bus._pwFailures.delete(ip);
    } else if (auth.reason === 'wrong admin password') {
        const rec = f && now - f.first < PW_WINDOW_MS ? f : { n: 0, first: now, until: 0 };
        rec.n++;
        if (rec.n >= PW_LIMIT) rec.until = now + PW_BLOCK_MS;
        bus._pwFailures.set(ip, rec);
    }
    return auth;
}


class RealtimeBus {
    constructor({ httpServer, queue, executor, registry, configManager, worker, lanes = null, comfyConfig, activity }) {
        this.queue = queue;
        this.executor = executor;
        this.registry = registry;
        this.configManager = configManager;
        this._pwFailures = new Map();   // computer → wrong admin passwords (see _authorizeJob)
        this.worker = worker;
        // Every workflow this machine is serving right now. `workflow` and
        // `workflow_info` below stay pointed at the first lane, so a client
        // that knows nothing about lanes keeps working unchanged.
        this.lanes = lanes;
        this.comfyConfig = comfyConfig;
        // Shared activity tracker (see server/index.js) — bumped on real user
        // interactions so the fleet monitor's "last activity" reflects bookings /
        // running jobs, not just HTTP traffic.
        this.activity = activity || { lastTs: Date.now(), clients: new Map() };
        this.connectedUsers = new Map();
        this._broadcastTimer = null;
        this._lastBroadcastAt = 0;
        // What everyone has already been sent, so a broadcast can carry just the
        // difference (and send nothing at all when there is none).
        this._sentJobs = new Map();   // job id -> its serialized wire form
        this._sentHead = {};          // top-level field -> its serialized value
        this._seq = 0;                // bumped per send; clients detect a gap
        this._lastFullAt = 0;

        // No `cors`: the pages reach the socket through Vite's proxy, on their own
        // origin. A handshake from another site is refused (auth/sameOrigin.js).
        this.io = new Server(httpServer, { allowRequest: allowSocketRequest });
        this._wireAccessGate();
        this._wireEvents();

        // Broadcast on queue / worker change. A queue change (job booked,
        // progressing, finishing) counts as server activity.
        queue.onChange(() => { this._bumpActivity(); this.broadcast(); });
        worker.on('status', () => this.broadcast());
        executor.onChange(() => this.broadcast());
        setInterval(() => this.broadcast(), HEARTBEAT_MS);
    }

    _bumpActivity() { if (this.activity) this.activity.lastTs = Date.now(); }

    // Access gate — when the admin has set a student access password, a socket
    // must present the token issued by POST /access/login (client stores it and
    // replays it in the handshake). An open machine accepts everyone, exactly
    // as before. Rejected handshakes get a recognisable message so the client
    // can drop its stale token and re-prompt instead of retrying forever.
    _wireAccessGate() {
        this.io.use((socket, next) => {
            if (!isAccessLocked(this.configManager)) return next();
            const token = socket.handshake?.auth?.accessToken
                || socket.handshake?.query?.access_token
                || '';
            if (!verifyAccessToken(token, this.configManager)) {
                const err = new Error('access password required');
                err.data = { accessRequired: true };
                return next(err);
            }
            socket.data.accessToken = token;   // re-checked if the password changes
            next();
        });
    }

    // Re-verify every live socket against the CURRENT access password and kick
    // the ones that no longer pass. Called after the admin sets or changes the
    // password so locking a machine takes effect immediately.
    enforceAccess() {
        if (!isAccessLocked(this.configManager)) return 0;
        let dropped = 0;
        for (const socket of this.io.sockets.sockets.values()) {
            if (verifyAccessToken(socket.data?.accessToken, this.configManager)) continue;
            socket.emit('access_revoked', { message: 'This machine now requires an access password.' });
            socket.disconnect(true);
            dropped++;
        }
        if (dropped) console.log(`[Bus] access password changed — disconnected ${dropped} socket(s)`);
        return dropped;
    }

    _wireEvents() {
        this.io.on('connection', (socket) => {
            const guestId = `Guest-${socket.id.substring(0, 4)}`;
            this.connectedUsers.set(socket.id, { socketId: socket.id, userId: guestId });
            this._bumpActivity();
            // The newcomer gets the full state right away; everyone else only
            // needs the new user count, which the merged broadcast carries.
            try { this._emitFull(socket); }
            catch (e) { console.error('[RealtimeBus] initial state err:', e); }
            this.broadcast();

            // A client that sees a gap in the patch sequence (only possible
            // across a reconnect) asks for the whole state rather than showing a
            // list with holes in it.
            // Throttled: building the snapshot costs a query over the whole
            // history, and a client only ever needs one per gap.
            let lastResync = 0;
            socket.on('request_state', () => {
                if (Date.now() - lastResync < 2000) return;
                lastResync = Date.now();
                try { this._emitFull(socket); }
                catch (e) { console.error('[RealtimeBus] resync err:', e); }
            });

            socket.on('register_user', (name) => {
                if (!name) return;
                if (isReservedUserId(name)) {
                    // `message` is what SocketContext shows; `reason` for any other reader.
                    socket.emit('register_refused', { reason: RESERVED_NAME_MESSAGE, message: RESERVED_NAME_MESSAGE });
                    return;
                }
                const u = this.connectedUsers.get(socket.id);
                if (u) { u.userId = String(name); this.connectedUsers.set(socket.id, u); }
                this.broadcast();
            });

            socket.on('book_job', (payload, ack) => {
                try {
                    const { scheduledTime, prompt, params = {}, user_id, workflow_id } = payload || {};
                    const me = this.connectedUsers.get(socket.id);
                    const job = bookJob(this, {
                        userId: user_id || me?.userId || 'anon',
                        workflowId: workflow_id, prompt, params, scheduledTime,
                        createdBy: socket.id,
                    });
                    if (typeof ack === 'function') ack({ ok: true, jobId: job.id });
                } catch (e) {
                    // A client that asked for an ack shows the refusal in its
                    // booking form; the error event is for older clients.
                    if (typeof ack === 'function') ack({ ok: false, error: e.message });
                    else socket.emit('error', { message: e.message });
                }
            });

            socket.on('delete_job', (payload) => {
                try {
                    const jobId = typeof payload === 'string' ? payload : payload?.jobId;
                    const adminPassword = typeof payload === 'object' ? payload?.admin_password : null;
                    const job = this.queue.get(jobId);
                    if (!job) return;
                    const auth = authorizeJob(this, socket, job, adminPassword);
                    if (!auth.allowed) return socket.emit('error', { message: auth.reason });
                    // Refuse to delete a finished job whose output another
                    // queued job is still waiting to consume — that is a
                    // storyboard's frame, and removing it would collapse the
                    // rest of the batch.
                    const needed = this.queue.neededBy(jobId);
                    if (needed.length > 0) {
                        return socket.emit('error', {
                            message: `${needed.length} queued job(s) still need this result as their input. ` +
                                'Cancel those first, or remove the whole batch.'
                        });
                    }
                    if (sm.isInFlight(job.status)) {
                        // Cut it first: stop it, wait until ComfyUI lets go of
                        // its prompt, and delete what it wrote too (cutJob).
                        Promise.resolve(this._executorFor(job).cutJob(jobId)).then(({ outputs = [] } = {}) => {
                            this._deleteOutputFiles({ ...job, outputs: [...(job.outputs || []), ...outputs] });
                            this.queue.delete(jobId);
                        }).catch((e) => socket.emit('error', { message: e.message }));
                        return;
                    }
                    if (job.status === sm.STATES.SCHEDULED) this.queue.transitionStatus(jobId, sm.STATES.CANCELLED);
                    this._deleteOutputFiles(job);
                    this.queue.delete(jobId);
                } catch (e) {
                    socket.emit('error', { message: e.message });
                }
            });

            socket.on('cancel_job', (payload) => {
                try {
                    const jobId = typeof payload === 'string' ? payload : payload?.jobId;
                    const adminPassword = typeof payload === 'object' ? payload?.admin_password : null;
                    const job = this.queue.get(jobId);
                    if (!job) return;
                    const auth = authorizeJob(this, socket, job, adminPassword);
                    if (!auth.allowed) return socket.emit('error', { message: auth.reason });
                    Promise.resolve(this._executorFor(job).cancelJob(jobId)).then((done) => {
                        // A job that finished meanwhile needs nothing. One still
                        // marked running that no executor is running was either
                        // left behind, or is on a lane that is closing right now
                        // (the lane leaves the map before its abort finishes, and
                        // that abort fails the job a moment later). Say so,
                        // rather than let the button do nothing — and only what
                        // is true in both cases: stale jobs are failed by the
                        // student-mode boot, not by a restart into admin mode.
                        const now = this.queue.get(jobId);
                        if (!done && now && sm.isInFlight(now.status)) {
                            socket.emit('error', {
                                message: 'This job could not be stopped from here: no lane on this machine is running it. ' +
                                    'If it does not stop on its own in a moment, it will be marked failed the next time this machine starts serving.'
                            });
                        }
                    }).catch((e) => socket.emit('error', { message: e.message }));
                } catch (e) {
                    socket.emit('error', { message: e.message });
                }
            });

            // A client that passes an ack learns the answer either way, so it
            // can put a refused move back where it was; the refusal then comes
            // in the ack only, as for book_job. Without an ack, the 'error'
            // event carries it, as before.
            socket.on('reorder_job', (payload, ack) => {
                const refuse = (message) => {
                    if (typeof ack === 'function') ack({ ok: false, error: message });
                    else socket.emit('error', { message });
                };
                try {
                    const { jobId, newTimeSlot, admin_password } = payload || {};
                    const job = this.queue.get(jobId);
                    if (!job) return refuse('This job no longer exists.');
                    const auth = authorizeJob(this, socket, job, admin_password);
                    if (!auth.allowed) return refuse(auth.reason);
                    // Same rule as booking. A slot in the past is free (only
                    // unfinished jobs count as collisions) and comes due at
                    // once, so the moved job would run next — ahead of every
                    // earlier booking on its lane. And a value that is not a
                    // time would be stored as text and never come due at all.
                    if (!Number.isFinite(newTimeSlot) || newTimeSlot < Date.now()) {
                        return refuse('Pick a time in the future.');
                    }
                    const lengthOf = lengthOfCard(this.registry);
                    const collisions = this.queue.findCollisions(newTimeSlot, lengthOf(job.workflowId), jobId, this.lanes?.queueOf?.(job.workflowId) || job.workflowId, lengthOf);
                    if (collisions.length > 0) return refuse('Time slot collision');
                    this.queue.reorder(jobId, newTimeSlot);
                    if (typeof ack === 'function') ack({ ok: true });
                } catch (e) {
                    refuse(e.message);
                }
            });

            socket.on('disconnect', () => {
                this.connectedUsers.delete(socket.id);
                this.broadcast();
            });
        });
    }

    // Everything a deleted job left on disk: its outputs, its ingredients snapshot
    // (copies of the student's uploads) and its chained input frames. Best effort.
    // ★ It used to remove the outputs only, so the snapshot of a deleted job's
    // uploads stayed on disk for ever (review of 2026-12-23).
    _deleteOutputFiles(job) {
        try { removeJobArtifacts({ job, comfyConfig: this.comfyConfig }); }
        catch (e) { console.warn(`[RealtimeBus] Could not clean up job ${String(job?.id).slice(0, 8)}:`, e.message); }
    }

    // ★ The executor that RUNS a job is its lane's, not the main lane's. Cancel
    // used to go to the main lane's executor whatever the job, so cancelling a
    // job running on a second lane only worked while it was still waiting —
    // once it was generating, the main executor did not know it and the second
    // lane's ComfyUI carried on to the end.
    _executorFor(job) {
        return this.lanes?.get?.(job?.workflowId)?.executor || this.executor;
    }

    _toWireJob(job) {
        const progress = (job.progress?.stepsDone != null && job.progress?.stepsTotal != null)
            ? { value: job.progress.stepsDone, max: job.progress.stepsTotal }
            : null;
        // Thumbnail filename for grid/sidebar cards. Prefer a film, an image, then a
        // GLB mesh (renders in the inline ModelViewer), then anything. The GLB
        // preference is extension-based (not kind === 'model3d') so a splat
        // `.ply` never becomes the thumbnail — the client has no inline .ply/.spz
        // renderer; splats are viewed in the lightbox gallery only.
        // A film comes before a picture saved beside it (its first frame), except on
        // a 3D result, where the picture is the preview.
        const has3d = job.outputs?.some(o => o.kind === 'model3d' || o.kind === 'splat');
        const film = !has3d && job.outputs?.find(o => o.kind === 'video' && o.type !== 'temp');
        const firstImage = job.outputs?.find(o => o.kind === 'image');
        const firstGlb = job.outputs?.find(o => /\.(glb|gltf)$/i.test(o.filename || ''));
        // Several sounds (a song split into its parts): the first by name, "1-vocals".
        // ComfyUI's own order of outputs changes when it restarts.
        const firstSound = (job.outputs || []).filter(o => o.kind === 'audio' && o.type !== 'temp' && o.filename)
            .sort((a, b) => a.filename.localeCompare(b.filename, 'en', { numeric: true }))[0];
        const firstAny = job.outputs?.[0];
        const resultFilename = (film || firstImage || firstGlb || (firstAny?.kind === 'audio' && firstSound) || firstAny)?.filename || null;
        return {
            id: job.id,
            user_id: job.userId,
            status: sm.toWireStatus(job.status),
            phase: job.status,
            time_slot: job.scheduledAt,
            // Actual run timing: started_at = executor pickup (uploading-inputs),
            // finished_at = terminal state. The client shows finished−started as
            // the real generation time on every job card, for any workflow type.
            started_at: job.startedAt,
            finished_at: job.finishedAt,
            prompt: job.prompt,
            params: job.paramValues,
            input_files: ingredientsStore.mediaRefs(job).map(m => ({ param: m.param, name: m.original })),
            result_filename: resultFilename,
            outputs: job.outputs || [],
            progress,
            current_node: job.currentNode,
            batch_id: job.batchId,
            batch_label: job.batchLabel,
            workflow_id: job.workflowId,
            error_reason: job.errorReason,
            // An example made for a field of study (the speciality suites,
            // tools/test-suite/speciality-*.suite.csv), seeded beside the card's
            // showcase with created_by "speciality:<key>". Null for the showcase
            // and for every booked job.
            speciality: job.userId === 'examples' && /^speciality:/.test(job.createdBy || '')
                ? job.createdBy.slice('speciality:'.length) : null
        };
    }

    // Ask for a state_update. Calls in a burst (a status transition, then the
    // executor's notify, then a progress tick) collapse into one send, spaced
    // at least BROADCAST_MIN_INTERVAL_MS apart.
    broadcast() {
        if (this._broadcastTimer) return;
        const wait = Math.max(0, this._lastBroadcastAt + BROADCAST_MIN_INTERVAL_MS - Date.now());
        this._broadcastTimer = setTimeout(() => {
            this._broadcastTimer = null;
            this._lastBroadcastAt = Date.now();
            this._emitState();
        }, wait);
    }

    // Send what changed since the last broadcast — nothing at all when the state
    // is identical (so the 5 s heartbeat costs an idle client nothing), a patch
    // when a few jobs moved (the progress-tick case), a full snapshot when most
    // of the list changed or the periodic resync is due.
    _emitState() {
        try {
            const state = this._buildState();
            const { jobs, ...head } = state;
            const jobsJson = new Map();
            for (const j of jobs) jobsJson.set(j.id, JSON.stringify(j));

            // Per-field, so a student connecting doesn't re-send the whole
            // parameter_map to every tab along with the new user count.
            const headJson = {};
            const changedHead = {};
            for (const [k, v] of Object.entries(head)) {
                headJson[k] = JSON.stringify(v);
                if (headJson[k] !== this._sentHead[k]) changedHead[k] = v;
            }
            const changed = jobs.filter(j => jobsJson.get(j.id) !== this._sentJobs.get(j.id));
            const removed = [];
            for (const id of this._sentJobs.keys()) if (!jobsJson.has(id)) removed.push(id);
            const headKeys = Object.keys(changedHead);
            if (!headKeys.length && !changed.length && !removed.length) return;

            this._sentHead = headJson;
            this._sentJobs = jobsJson;
            this._seq++;

            if (changed.length > PATCH_MAX_JOBS || Date.now() - this._lastFullAt > FULL_RESYNC_MS) {
                this._emitFull(this.io, state);
                return;
            }
            const patch = { seq: this._seq, ...changedHead };
            if (changed.length) patch.jobs = changed;
            if (removed.length) patch.removed_jobs = removed;
            this.io.emit('state_patch', patch);
        } catch (e) {
            console.error('[RealtimeBus] broadcast err:', e);
        }
    }

    // A full snapshot, stamped with the current sequence so the receiver knows
    // which patch comes next. `target` is io (everyone) or one socket.
    _emitFull(target, state = null) {
        const full = state || this._buildState();
        if (target === this.io) this._lastFullAt = Date.now();
        target.emit('state_update', { ...full, seq: this._seq });
    }

    _buildState() {
        const cfg = this.configManager.load().config;
        const activeId = cfg.workflows.activeWorkflowId;
        const entry = activeId ? this.registry.get(activeId) : null;
        const parameter_map = entry && !entry.unavailable
            ? this._buildParameterMap(entry.effective.exposedParameters, cfg.comfy_ui?.root_path)
            : {};
        const workflow_info = entry && !entry.unavailable ? {
            id: entry.id,
            name: entry.summary.name,
            title: entry.summary.title,
            summary: entry.summary.summary,
            description: entry.summary.description,
            category: entry.summary.category,
            promptGuides: entry.summary.promptGuides || [],
            guidePreview: !!entry.meta?.guidePreview,
            textDraft: entry.meta?.textDraft ? { fillParam: entry.meta.textDraft.fillParam, label: entry.meta.textDraft.label } : null,
            samplesPerSec: entry.summary.samplesPerSec,
            estimatedDurationSec: entry.summary.estimatedDurationSec
        } : { id: null, name: 'No workflow configured', description: '', category: 'other', promptGuides: [], samplesPerSec: null, estimatedDurationSec: null };
        const benchmarkMs = entry && !entry.unavailable
            ? (entry.summary.estimatedDurationSec * 1000) : 60000;
        const workerStatus = this.worker.getStatus();
        const systemStatus = workerStatus.state === 'idle' || workerStatus.state === 'busy' ? 'ready' : workerStatus.state;
        // The library's examples (user "examples": the showcase, one per card,
        // seeded from the test suite, plus the speciality examples beside it,
        // fewer than a few hundred in all) always travel, however many jobs a class has booked since:
        // the cards' "See an example" and the All jobs → examples filter read
        // them from here, and they are few (one per workflow).
        const recent = this.queue.listRecent(BROADCAST_JOB_LIMIT);
        const have = new Set(recent.map(j => j.id));
        // A high limit: the list is oldest first, so a limit drops the NEWEST examples.
        const examples = this.queue.list({ userId: 'examples', limit: 5000 }).filter(j => !have.has(j.id));
        const jobs = [...examples, ...recent].map(j => this._toWireJob(j));
        // One entry per workflow the machine is serving in parallel. Each
        // carries everything a booking form needs, so a student can choose
        // which model to book without the machine switching over.
        const lanes = (this.lanes?.list() || []).map(l => {
            const entry = this.registry.get(l.workflowId);
            const usable = entry && !entry.unavailable;
            return {
                workflow_id: l.workflowId,
                name: l.name,
                port: l.port,
                primary: l.primary,
                state: l.state,
                busy: l.busy,
                vram_gb: l.vramGb,
                title: usable ? entry.summary.title : l.name,
                summary: usable ? entry.summary.summary : '',
                description: usable ? entry.summary.description : '',
                category: usable ? entry.summary.category : 'other',
                promptGuides: usable ? (entry.summary.promptGuides || []) : [],
                guide_preview: usable ? !!entry.meta?.guidePreview : false,
                text_draft: usable && entry.meta?.textDraft ? { fillParam: entry.meta.textDraft.fillParam, label: entry.meta.textDraft.label } : null,
                estimatedDurationSec: usable ? entry.summary.estimatedDurationSec : null,
                samplesPerSec: usable ? entry.summary.samplesPerSec : null,
                parameter_map: usable
                    ? this._buildParameterMap(entry.effective.exposedParameters, cfg.comfy_ui?.root_path)
                    : {},
            };
        });
        // Which machine this is, for the scheduling page's header and the
        // browser tab: a class often has several rigs open side by side.
        const machine = {
            name: cfg.instance?.name || os.hostname(),
            hostname: cfg.instance?.hostname || os.hostname(),
            gpu: cfg.instance?.gpu || '',
        };
        return {
            system_status: systemStatus,
            benchmark_ms: benchmarkMs,
            machine,
            connected_users: Array.from(this.connectedUsers.values()),
            // Page behaviour an admin sets for every tab (Manage server).
            settings: { parkIdleTabs: cfg.server?.park_idle_tabs === true },
            // Why bookings are closed right now (a batch runs), or null: the
            // page says so and greys out "Schedule a job" (booking.js refuses).
            bookings_closed: bookingsClosedReason(this.queue),
            jobs,
            workflow: { parameter_map },
            workflow_info,
            lanes
        };
    }

    // The same map the MCP server describes a card with: workflows/parameterMap.js.
    _buildParameterMap(exposed, comfyRoot) {
        return buildParameterMap(exposed, comfyRoot);
    }
}

module.exports = { RealtimeBus, isReservedUserId };
