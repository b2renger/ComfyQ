// What is running on this machine that a restart of ComfyQ would cut in half, or
// that is changing the ComfyUI install under everything else.
//
// A sweep, an update, a repair script and a node pack install all live inside this
// server process. "Activate & serve" restarts it, and until 2026-12-30 only the
// sweep was asked first: a ComfyUI update cut there can leave the install on an
// untagged commit, local edits stashed, with a class served on it. The same list
// answers the other question, whether one of them may start while another runs.
//
// The emergency stop does not ask: it must always work.

const SWEEP_RUNNING_MESSAGE = 'A library sweep is running — stop it from the sweep card (Maintenance) '
    + 'and wait for it to finish the bundle it is on.';

const CHECKS = {
    sweep: (rt) => ['running', 'stopping'].includes(rt.sweep?.status?.()?.state) && SWEEP_RUNNING_MESSAGE,
    suite: (rt) => rt.sweep?.elsewhere?.()
        && 'A library sweep is running from a terminal on this machine (run-suite.cjs). Wait for it, or stop it there (Ctrl-C).',
    gauge: (rt) => {
        const id = rt.comfyBackend?.gauging?.();
        return id && `${id} is being calibrated. Wait for it to finish.`;
    },
    updater: (rt) => {
        const label = rt.updater?.inFlight?.();
        return label && `${label} is being updated (Maintenance). Wait for it to finish, or stop it there first.`;
    },
    // Only the tasks that write into the install: rebuilding the model audit
    // changes nothing a job uses, and is run again if it is cut.
    scripts: (rt) => {
        const run = rt.scripts?.status?.();
        return run?.status === 'running' && run.mutating
            && `"${run.label}" is running (Maintenance). Wait for it to finish, or stop it there first.`;
    },
    training: (rt) => rt.training?.busyNow?.(),
    packs: (rt) => {
        const job = (rt.packs?.list?.() || []).find(j => j.status === 'cloning' || j.status === 'pip');
        return job && `The node pack ${job.folder} is being installed (Manage ComfyUI). Wait for it to finish.`;
    },
};

/**
 * @param {object} runtime
 * @param {string} [except]  the one that asks: it checks itself, in its own words
 * @returns {string|null}    what is in the way, as a sentence, or null
 */
function maintenanceBlocker(runtime, except = null) {
    for (const [key, check] of Object.entries(CHECKS)) {
        if (key === except) continue;
        let why = null;
        try { why = check(runtime || {}); } catch { /* that service is not there */ }
        if (why) return why;
    }
    return null;
}

/**
 * Before ComfyQ restarts itself. A training run lives in its own ComfyUI and is picked
 * up again afterwards; a picture of the Training tab and a model download are cut.
 */
function restartBlocker(runtime) {
    const why = maintenanceBlocker(runtime, 'training');
    if (why) return why;
    const task = runtime?.training?.task;
    if (task) return `The Training tab is busy (${task.label}). Wait for it, or stop it there.`;
    const dl = (runtime?.downloader?.list?.() || []).find(j => ['queued', 'downloading'].includes(j.status));
    return dl ? `${dl.name} is being downloaded (Maintenance, Model downloads). Wait for it, or stop it there: what has arrived is kept.` : null;
}

module.exports = { maintenanceBlocker, restartBlocker, SWEEP_RUNNING_MESSAGE };
