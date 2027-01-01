// Federation (Phase F) — the single source of truth for the LAN status payload.
//
// buildSnapshot() is called by BOTH the UDP beacon (server/federation/beacon.js)
// and GET /federation/self (server/routes/federation.js) so the two can never
// drift. It reads only already-computed state — no new probing of ComfyUI:
//   - mode               ← config.mode
//   - comfy liveness     ← runtime.comfyBackend.comfyStatus() (admin) / runtime.worker.getStatus() (student)
//   - active workflow    ← config.workflows.activeWorkflowId + registry summary
//   - planned/running    ← runtime.queue.list() (student only; admin has no live queue)

const sm = require('../queue/jobStateMachine');
const { lanAddresses } = require('./systemInfo');

const SNAPSHOT_VERSION = 1;
// Waiting jobs listed per served model, and in all. A monitor shows one card
// per model, so the list is filled a model at a time, round-robin: filled in
// queue order, one lane's backlog (or three lanes' backlogs against the total)
// pushed every other lane's waiting jobs out of the snapshot, and those cards
// read "Nothing queued". The total keeps the datagram well under the 64 KB a
// UDP packet can carry.
const MAX_SCHEDULED = 25;
const MAX_SCHEDULED_TOTAL = 60;
const PROMPT_MAX = 160;            // trim prompts for the wire

function trimPrompt(p) {
    const s = String(p || '').replace(/\s+/g, ' ').trim();
    return s.length > PROMPT_MAX ? s.slice(0, PROMPT_MAX - 1) + '…' : s;
}

function comfyState({ runtime, configManager }) {
    // Admin mode: the AdminCalibrator owns ComfyUI.
    if (runtime?.comfyBackend?.comfyStatus) {
        try {
            const s = runtime.comfyBackend.comfyStatus();
            return { running: !!s.running, external: !!s.external, wsConnected: !!s.wsConnected, port: s.port };
        } catch { /* fall through */ }
    }
    // Student mode: ComfyUI runs as part of the active worker.
    if (runtime?.worker?.getStatus) {
        try {
            const st = runtime.worker.getStatus();
            const port = configManager.load().config.comfy_ui.api_port;
            return { running: st.state !== 'down', external: false, wsConnected: !!st.wsConnected, port };
        } catch { /* fall through */ }
    }
    return { running: false, external: false, wsConnected: false, port: null };
}

function activeWorkflow({ config, registry }) {
    const id = config.workflows?.activeWorkflowId;
    if (!id) return null;
    try {
        const entry = registry.get(id);
        if (entry && !entry.unavailable) {
            // description comes straight from the workflow bundle's meta.json
            // (read by the registry) — referenced, not copied, so dropping a new
            // workflow into workflows/ surfaces its blurb automatically.
            const description = entry.summary?.description || entry.meta?.description || '';
            return {
                id,
                name: entry.summary?.name || id,
                // Plain-language name and summary (meta `title` / `summary`); an
                // older Discovery app ignores them and keeps showing `name`.
                title: entry.summary?.title || entry.summary?.name || id,
                summary: entry.summary?.summary || '',
                description,
                category: entry.summary?.category || entry.meta?.category || null,
                estimatedDurationSec: entry.summary?.estimatedDurationSec || null
            };
        }
        return { id, name: id, description: '', estimatedDurationSec: null, unavailable: true };
    } catch {
        return { id, name: id, description: '', estimatedDurationSec: null };
    }
}

// Every workflow this machine is serving right now, one per lane. A machine
// can run several models in parallel, and the fleet monitor shows a card per
// model — so this must list them all, not just the configured active one.
// Falls back to the single active workflow on a machine with no lanes (admin
// mode, or an older build).
function servedWorkflows({ config, registry, runtime }) {
    const lanes = runtime?.lanes?.list?.() || [];
    if (!lanes.length) {
        const one = activeWorkflow({ config, registry });
        return one ? [{ ...one, primary: true, busy: false, port: config.comfy_ui?.api_port || null }] : [];
    }
    return lanes.map(l => {
        const entry = registry.get(l.workflowId);
        const usable = entry && !entry.unavailable;
        return {
            id: l.workflowId,
            name: l.name,
            title: usable ? (entry.summary?.title || l.name) : l.name,
            summary: usable ? (entry.summary?.summary || '') : '',
            description: usable ? (entry.summary?.description || entry.meta?.description || '') : '',
            category: usable ? (entry.summary?.category || null) : null,
            estimatedDurationSec: usable ? (entry.summary?.estimatedDurationSec || null) : null,
            primary: !!l.primary,
            busy: !!l.busy,
            vramGb: l.vramGb || null,
            port: l.port,
        };
    });
}

// People currently using this server + how long since the last activity.
function usage({ runtime }) {
    const now = Date.now();
    const act = runtime?.activity;
    let usersConnected = 0;
    // Student mode: live socket clients are the accurate count. Admin mode (no
    // realtime bus): fall back to distinct recent HTTP clients (admin panel etc.).
    if (runtime?.bus?.connectedUsers) {
        usersConnected = runtime.bus.connectedUsers.size;
    } else if (act?.clients) {
        for (const [ip, ts] of act.clients) {
            if (now - ts < 90_000) usersConnected++;
            else act.clients.delete(ip);
        }
    }
    const idleSec = act?.lastTs ? Math.max(0, Math.round((now - act.lastTs) / 1000)) : null;
    return { usersConnected, idleSec };
}

function jobsState({ runtime, registry }) {
    const queue = runtime?.queue;
    if (!queue?.list) return { running: null, runningAll: [], scheduled: [] };

    const estFor = (workflowId) => {
        try { return registry.get(workflowId)?.summary?.estimatedDurationSec || null; }
        catch { return null; }
    };
    // `workflowId` lets a monitor that shows one card per served model put each
    // job on its own model's card.
    const compact = (j) => ({
        id: j.id,
        user: j.userId,
        workflowId: j.workflowId || null,
        prompt: trimPrompt(j.prompt),
        status: j.status,
        scheduledAt: j.scheduledAt,
        startedAt: j.startedAt || null,
        estDurationSec: estFor(j.workflowId)
    });

    let running = null;
    // Every job in flight: with several lanes, several run at once. `running`
    // (the first of them) stays for older Discovery builds.
    const runningAll = [];
    const scheduled = [];
    try {
        // Unfinished jobs, scheduled_at ASC; partition them into "running now"
        // (in-flight) vs "planned". Asking the queue for only the unfinished
        // ones matters: list({limit}) keeps the OLDEST rows, so past 500 jobs
        // the fleet monitor reported an idle machine while it was working.
        const waiting = new Map();     // workflowId -> its first MAX_SCHEDULED waiting jobs, in queue order
        let order = 0;
        for (const j of queue.listActive()) {
            if (sm.isTerminal(j.status)) continue;
            if (j.status === sm.STATES.SCHEDULED) {
                const wf = j.workflowId || '';
                if (!waiting.has(wf)) waiting.set(wf, []);
                const list = waiting.get(wf);
                if (list.length < MAX_SCHEDULED) list.push({ j, order: order++ });
            } else {
                runningAll.push(compact(j));
                if (!running) running = runningAll[0];   // first in-flight job, as before
            }
        }
        // One from each model in turn, until the total is reached, so every
        // busy lane has something on its card.
        const groups = [...waiting.values()];
        const picked = [];
        for (let round = 0; round < MAX_SCHEDULED && picked.length < MAX_SCHEDULED_TOTAL; round++) {
            for (const g of groups) {
                if (picked.length >= MAX_SCHEDULED_TOTAL) break;
                if (round < g.length) picked.push(g[round]);
            }
        }
        // Back in time order: an older Discovery build shows the list
        // machine-wide, as it comes.
        picked.sort((a, b) => (a.j.scheduledAt - b.j.scheduledAt) || (a.order - b.order));
        for (const p of picked) scheduled.push(compact(p.j));
    } catch { /* queue read failed — report empty */ }

    return { running, runningAll, scheduled };
}

function batchRunning({ runtime }) {
    try { return !!runtime?.queue?.hasOpenBatch?.(); } catch { return false; }
}

function buildSnapshot({ configManager, registry, runtime, sysInfo }) {
    const config = configManager.load().config;
    const fed = config.federation || {};
    // Identity comes from config.instance FIRST (sysInfo is only the boot-time
    // snapshot of it), so renaming this machine from the admin panel shows up on
    // the very next beacon tick instead of after a restart.
    const inst = config.instance || {};
    return {
        v: SNAPSHOT_VERSION,
        id: inst.id || sysInfo?.id || '',
        name: inst.name || sysInfo?.name || '',
        // The real OS hostname, always — lets a fleet monitor show the machine's
        // true identity next to a custom label, and tell two machines apart if
        // they ever broadcast the same id (cloned config).
        hostname: inst.hostname || sysInfo?.hostname || '',
        ips: lanAddresses(),
        apiPort: config.server?.port || 3000,
        uiPort: 5173,                       // the Vite URL students open
        mode: config.mode,
        gpu: sysInfo?.gpu || '',
        vramGb: sysInfo?.vramGb || 0,
        ramGb: sysInfo?.ramGb || 0,
        comfy: comfyState({ runtime, configManager }),
        activeWorkflow: activeWorkflow({ config, registry }),
        // All of them, for a monitor that shows one card per served model.
        // `activeWorkflow` above stays for older Discovery builds.
        servedWorkflows: servedWorkflows({ config, registry, runtime }),
        usage: usage({ runtime }),
        // True when this machine is reserved behind a student access password
        // — a fleet monitor can show a lock instead of an open "Schedule a job".
        accessLocked: !!config.auth?.accessPasswordHash,
        jobs: jobsState({ runtime, registry }),
        // A batch has work to do: bookings are closed and Discovery hides the
        // machine (owner, 2026-12-23). Older Discovery builds ignore it.
        batchRunning: batchRunning({ runtime }),
        federation: { enabled: fed.enabled !== false, intervalSec: fed.intervalSec || 5 },
        // This machine answers MCP at /mcp (server/mcp): another ComfyQ forwards
        // a booking to it only when this is true. An older build never says it.
        mcp: true,
        // ...and gives a forwarded booking the id the other machine chose for it
        // (x-comfyq-job-id), so a booking whose answer was lost can be found.
        mcpBookingId: true,
        ts: Date.now()
    };
}

module.exports = { buildSnapshot, servedWorkflows, SNAPSHOT_VERSION };
