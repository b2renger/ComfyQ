// Pick the prompt to show on a job card / lightbox / sidebar row.
//
// Older jobs (LTX i2v, anything where the workflow's prompt input wasn't
// literally named `prompt`) were stored with an empty top-level
// `job.prompt`. The actual user-typed text still lives under whatever key
// the workflow exposed — `positive_prompt`, `text`, etc. This helper
// mines `job.params` for that value so existing records display
// correctly without a database backfill.
//
// New jobs get the right `job.prompt` from the start
// (see pickHeadlinePrompt in BookingDialog.jsx), so this is primarily a
// compatibility shim for history.

export function getDisplayPrompt(job) {
    if (!job) return '';
    if (typeof job.prompt === 'string' && job.prompt.trim()) return job.prompt;
    const params = job.params || job.paramValues || {};

    // Prefer positive over generic prompt; skip anything negative.
    const candidates = Object.entries(params)
        .filter(([k, v]) => typeof v === 'string' && v.trim() && /prompt|^text$/i.test(k) && !/negative|neg/i.test(k))
        .sort(([a], [b]) => {
            const score = (k) => (/positive/i.test(k) ? 0 : /prompt/i.test(k) ? 1 : 2);
            return score(a) - score(b);
        });
    return candidates[0]?.[1] || '';
}

// Pull the inline text result from a text-output job (image captioning /
// LLM describe). Returns the string, or null when the job produced no text
// output. Keys off the `text` kind the server collector assigns to
// PreviewAny-style outputs.
export function getJobText(job) {
    const t = (job?.outputs || []).find(o => o && o.kind === 'text' && typeof o.text === 'string' && o.text.trim());
    return t ? t.text : null;
}

// Derive a human label from a ComfyUI output filename's prefix, dropping the
// trailing `_00001_` counter + extension and a leading "ComfyUI[-_]". Returns
// '' when nothing meaningful remains (generic "ComfyUI_00001_.png"), so the
// gallery only labels views when the workflow named them. A job's files start
// with the job's own name ("ana_20261230_224500_0a1b2c3d"), which says nothing
// here; the workflow's name for each comes after a "~" (localComfyUIWorker.js,
// _materializeWorkflow).
export const deriveViewLabel = (filename) => {
    if (!filename) return '';
    const base = filename.split('/').pop();
    const m = base.match(/^(.+?)_\d+_?\.\w+$/);
    let p = (m ? m[1] : base.replace(/\.\w+$/, ''));
    p = p.includes('~') ? p.slice(p.lastIndexOf('~') + 1) : p.replace(/^.*_\d{8}_\d{6}_[0-9a-f]{8}$/, '');
    p = p.replace(/^ComfyUI[-_]?/i, '').replace(/[-_]+/g, ' ').trim();
    return p;
};

// The sounds a job made, each with its label, in the order of their names. A card
// with several (a song split into its voice, drums, bass…) numbers its files
// "1-vocals", "2-drums": ComfyUI's own order of outputs changes when it restarts.
export function getSounds(job) {
    return (job?.outputs || [])
        .filter(o => o && o.kind === 'audio' && o.type !== 'temp' && o.filename)
        .sort((a, b) => a.filename.localeCompare(b.filename, 'en', { numeric: true }))
        .map(o => ({ filename: o.filename, label: deriveViewLabel(o.filename).replace(/^\d+ /, '') }));
}

const MODEL3D_RX = /\.(glb|gltf)$/i;

// Pick the file the user actually wants to download for a job. For 2D/video
// workflows that's just `result_filename`. For 3D workflows the headline
// artifact is the GLB, not the preview-PNG that the grid uses as its
// thumbnail. Prefer persistent outputs over ComfyUI temp/ files (Preview3D
// nodes write to temp and may be cleaned up).
export function getPrimaryDownloadFilename(job) {
    if (!job) return null;
    const outputs = job.outputs || [];
    const model3ds = outputs.filter(o => MODEL3D_RX.test(o.filename || ''));
    if (model3ds.length > 0) {
        const persistent = model3ds.find(o => o.type !== 'temp');
        return (persistent || model3ds[0]).filename;
    }
    return job.result_filename || null;
}

// Actual wall-clock generation time (ms) for a finished job: from pickup
// (`started_at`, set when the executor begins uploading inputs) to the terminal
// state (`finished_at`). Workflow-agnostic — covers image/video/audio/3D the
// same way. Returns null when the job isn't finished or the timestamps are
// missing (records that pre-date these wire fields).
export function getGenerationMs(job) {
    if (!job) return null;
    const s = job.started_at;
    const f = job.finished_at;
    if (typeof s === 'number' && typeof f === 'number' && f >= s) return f - s;
    return null;
}

// Human-friendly duration: "<1s", "45s", "1m 23s", "2m".
export function formatDuration(ms) {
    if (ms == null || ms < 0) return '';
    const totalSec = Math.round(ms / 1000);
    if (totalSec < 1) return '<1s';
    if (totalSec < 60) return `${totalSec}s`;
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s ? `${m}m ${s}s` : `${m}m`;
}

// The line a student reads under a failed job. ComfyUI's own errors arrive
// already rewritten where ComfyQ knows the case (errorMessages.humanizeFailure),
// but the reasons ComfyQ writes itself are bare codes; spell those out. Anything
// else is shown as it came.
const FAILURE_TEXT = {
    'server-restart': 'ComfyQ restarted while this job was running — book it again.',
    'comfyui-process-exited': 'The image engine (ComfyUI) stopped during this job — book it again.',
    'emergency-stop': 'An admin stopped all running jobs.',
    'workflow-unavailable': 'This workflow is no longer available on this machine.',
    'workflow-not-served': 'Cancelled: this workflow stopped being served on this machine before the job could start.',
    'cancelled': 'Cancelled.',
    'interrupted': 'Stopped in ComfyUI itself (its own page or another program) — book it again.',
    'prompt-lost': 'ComfyUI no longer had this job (its queue was cleared, or it restarted) — book it again.',
    'comfyui-unreachable': 'The image engine (ComfyUI) stopped answering during this job — book it again.',
    'dependency-failed': 'Not run: a job whose result it needed failed or was removed.',
    'execution_error': 'ComfyUI reported an error without details — book it again, and tell an admin if it happens again.',
};
export function failureText(reason) {
    if (reason == null) return '';
    const key = String(reason).trim();
    return FAILURE_TEXT[key] || String(reason);
}

// What the cross of a job does, and the question asked first. A running job is
// stopped, a waiting one leaves the queue, a finished one is deleted with its
// files: each is said for what it is, wherever the cross is.
export function jobAction(job, isMine) {
    const base = { jobId: job.id, userId: job.user_id, isMine };
    if (job.status === 'processing') return {
        ...base, kind: 'cancel', title: 'Cancel running job?',
        message: isMine
            ? 'This will interrupt ComfyUI for your job. The job will be marked as cancelled.'
            : `Cancel ${job.user_id}'s running job? ComfyUI will be interrupted.`,
    };
    if (job.status === 'scheduled') return {
        ...base, kind: 'delete', title: 'Cancel scheduled job?',
        message: isMine
            ? 'Remove this scheduled job from the timeline?'
            : `Remove ${job.user_id}'s scheduled job from the timeline?`,
    };
    return {
        ...base, kind: 'delete', title: 'Delete this result?',
        message: isMine
            ? 'Delete this job record and its output file from disk? This cannot be undone.'
            : `Delete ${job.user_id}'s job record and output file from disk? This cannot be undone.`,
    };
}

// Badge colour for a job's wire status (scheduled / processing / completed /
// failed / cancelled). A failed job must not share the scheduled colour, or a
// student reads it as still waiting. Use it wherever a job's status is drawn as
// a badge, so every view agrees.
export function statusBadgeVariant(status) {
    if (status === 'completed') return 'success';
    if (status === 'processing') return 'warning';
    if (status === 'failed') return 'danger';
    if (status === 'cancelled') return 'default';
    return 'primary';
}
