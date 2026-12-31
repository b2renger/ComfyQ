// Booking a job: the one function every door goes through.
//
// The student page books over its socket (realtimeBus `book_job`) and the MCP
// server books for Open WebUI (server/mcp). Both call bookJob(), so a rule added
// here holds for both, and the two cannot drift. (Moved out of the socket
// handler on 2026-12-22, word for word; its messages are what a student sees.)
'use strict';

const path = require('path');
const { checkLongPages } = require('../routes/uploads');

// The library's showcase jobs belong to the user "examples" (seeded by
// tools/maintenance/seed_examples.cjs). A job's owner is just the name a
// student types, and an owner may delete or cancel their jobs without the
// admin password — deleting also removes the sweep result files the examples
// point to. So nobody may take that name: acting on an example always goes
// through the admin password. (The client refuses it too, as a courtesy.)
// "storyboard" for the same reason: a batch's shots belong to it, and a student
// who took the name could cancel them.
const RESERVED_USER_IDS = new Set(['examples', 'storyboard']);
const isReservedUserId = (name) => RESERVED_USER_IDS.has(String(name ?? '').trim().toLowerCase());
const RESERVED_NAME_MESSAGE = '“examples” and “storyboard” are reserved for ComfyQ’s own jobs — please choose another name.';

// How long a card's job is expected to take, in ms.
const lengthOfCard = (registry) => (id) => {
    const e = registry.get(id);
    return (e?.summary?.estimatedDurationSec || e?.meta?.estimatedDurationSec || 60) * 1000;
};

// deps: { registry, queue, lanes, configManager } (lanes may be null).
// request: { userId, workflowId, prompt, params, scheduledTime, createdBy, id }
// (`id`: only the MCP server's, for a booking another machine forwarded).
// Returns the inserted job; throws an Error whose message is for the person.
const MAX_AHEAD_MS = 24 * 60 * 60 * 1000;

// ★ A batch runs alone (owner, 2026-12-23): while one has work to do, no booking
// is taken (student page, MCP), and Discovery and the MCP machine list hide the
// machine (statusSnapshot's batchRunning). The student page shows this text.
const BATCH_MESSAGE = 'This machine is running a batch of jobs for the teacher: bookings reopen when it ends.';
const bookingsClosedReason = (queue) => (queue?.hasOpenBatch?.() ? BATCH_MESSAGE : null);

function bookJob(deps, request) {
    const { registry, queue, lanes, configManager } = deps;
    const { scheduledTime, prompt, params = {}, workflowId, createdBy, id } = request || {};
    const userId = request?.userId || 'anon';
    if (isReservedUserId(userId)) throw new Error(RESERVED_NAME_MESSAGE);
    // Mid-switch no lane is there to take a booking, and the check
    // below sees an empty list and would let anything through.
    if (lanes?.switching) throw new Error('Switching models, try again in a moment.');
    const closed = bookingsClosedReason(queue);
    if (closed) throw new Error(closed);
    const cfg = configManager.load().config;
    const wfId = workflowId || cfg.workflows.activeWorkflowId;
    if (!wfId) throw new Error('No active workflow configured');
    const entry = registry.get(wfId);
    if (!entry || entry.unavailable) throw new Error(`Workflow unavailable: ${entry?.reason || wfId}`);
    // Each lane's executor only claims its own workflow's jobs,
    // so booking one nobody serves would leave the job waiting
    // for ever. Refuse it while the student can still see why.
    const served = lanes?.servedWorkflowIds?.() || [];
    if (served.length && !served.includes(wfId)) {
        throw new Error(`“${entry.summary?.name || wfId}” is not being served on this machine right now.`);
    }

    const lengthOf = lengthOfCard(registry);
    const duration = lengthOf(wfId);
    // No slot picked (or a stale/past time) → run ASAP: drop the
    // job into the earliest free slot after whatever's pending,
    // instead of rejecting it on a collision. An explicit future
    // slot still gets the normal collision guard. Both are scoped
    // to this workflow's lane: another lane's jobs run beside it.
    // ★ A time is a number, at most a day ahead (the form offers times of the day).
    // "x" was stored as text: the job never came due, and every batch queued
    // after it failed to insert (review of 2026-12-23).
    if (scheduledTime != null && scheduledTime !== '' && !Number.isFinite(scheduledTime)) {
        throw new Error('That time could not be read: pick it again, or book as soon as possible.');
    }
    if (Number.isFinite(scheduledTime) && scheduledTime > Date.now() + MAX_AHEAD_MS) {
        throw new Error('A booking can be at most 24 hours ahead.');
    }
    const line = lanes?.queueOf?.(wfId) || wfId;      // the cards that wait with this one
    let scheduledAt = scheduledTime;
    if (!scheduledAt || scheduledAt < Date.now()) {
        scheduledAt = queue.nextFreeSlot(Date.now(), duration, line, lengthOf);
    } else {
        const collisions = queue.findCollisions(scheduledAt, duration, null, line, lengthOf);
        if (collisions.length > 0) throw new Error('Time slot collision detected');
    }

    // Stitch prompt into paramValues so the worker materializer
    // doesn't have to special-case it. If a parameter exists
    // with type 'textarea' and the workflow's first prompt
    // node, set its value; otherwise put 'prompt' in params.
    const paramValues = { ...params };
    if (prompt && !paramValues.prompt) paramValues.prompt = prompt;
    // Map paramValues['prompt'] to the first textarea-type
    // exposed parameter if no key matches a textarea param.
    const textParam = entry.effective.exposedParameters
        .find(p => p.type === 'textarea' && (p.field === 'text' || p.field.includes('prompt')));
    if (prompt && textParam && paramValues[textParam.key] == null) {
        paramValues[textParam.key] = prompt;
    }
    if (cfg.comfy_ui?.root_path) checkLongPages(entry.effective.exposedParameters, paramValues, path.resolve(cfg.comfy_ui.root_path, 'input'));

    return queue.insert({
        userId,
        workflowId: wfId,
        workflowVersion: entry.meta.version,
        scheduledAt,
        prompt: prompt || '',
        paramValues,
        createdBy,
        id,
    });
}

module.exports = { bookJob, lengthOfCard, isReservedUserId, RESERVED_NAME_MESSAGE, bookingsClosedReason, BATCH_MESSAGE };
