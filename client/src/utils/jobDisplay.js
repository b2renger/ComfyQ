import { fileName, isAudio, isImage, isModel3d, isSplat, isSvg, isVideo } from './fileKinds.js';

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

/**
 * A prompt as somebody would say it, for a tile or a line of a list: the marks a model wants
 * for its pictures ("<image2>", "<ref_image_1>", which counts from 0) as their place, and of
 * a caption written in JSON its first sentence. The result window has it as it was typed.
 */
export function inWords(prompt) {
    let said = String(prompt || '');
    const told = /^\s*\{/.test(said) && /"high_level_description"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(said);
    try { if (told) said = JSON.parse(told[1]); } catch { /* as typed */ }
    return said.replace(/<ref_image_(\d+)>/g, (_, n) => `picture ${+n + 1}`).replace(/<(?:image|picture) ?(\d+)>/gi, 'picture $1').replace(/<video ?(\d+)>/gi, 'film $1')
        .replace(/<\/?([a-z]+)([ _]\d+)?>/gi, (_, word, n) => (n ? `${word}${n.replace('_', ' ')}` : ''));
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
// _materializeWorkflow). An example's start with "bench_<card>_<time>" (the test suite).
export const deriveViewLabel = (filename) => {
    if (!filename) return '';
    const base = fileName(filename);
    const m = base.match(/^(.+?)_\d+_?\.\w+$/);
    let p = (m ? m[1] : base.replace(/\.\w+$/, ''));
    p = p.includes('~') ? p.slice(p.lastIndexOf('~') + 1) : p.replace(/^.*_\d{8}_\d{6}_[0-9a-f]{8}$|^bench_.*_\d{13}$/, '');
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
        .map(o => ({ filename: o.filename, label: o.label || deriveViewLabel(o.filename).replace(/^\d+ /, '') }));
}

/** An output's kind: the server's word when it has one, else what its name says. */
export function kindOf(o) {
    if (o?.kind && !['binary', 'file'].includes(o.kind)) return o.kind;
    const f = o?.filename;
    return isSvg(f) ? 'svg' : isVideo(f) ? 'video' : isImage(f) ? 'image' : isAudio(f) ? 'audio' : isModel3d(f) ? 'model3d' : isSplat(f) ? 'splat' : 'file';
}

const isPicture = (o) => ['image', 'svg'].includes(kindOf(o));
// A picture made on the way to another one: shown beside it, never in its place.
const SIDE = /\b(mask|matte|boxes|alpha|first frame)\b/i;
// The face of a material among its maps: they come in the order of the alphabet, and
// "ao" is almost white.
const FACE = /\b(texture image|base ?colou?r|albedo|cut ?out|finished)\b/i;

/**
 * What a job gave, and which of it is the result. The kind decides first, whatever the
 * order ComfyUI saved them in: a 3D model before its maps, a film before the picture it
 * starts from, a picture before the JSON it was made from. Among pictures, their names.
 * One reading for the result window, the tiles and Discovery.
 *
 * -> { type, file, splat, mesh, film, pictures, main, sounds, text, others }
 *    type: 'model3d' | 'film' | 'layers' | 'pictures' | 'picture' | 'sounds' | 'sound' | 'text' | 'file' | null
 *    file: the output that stands for the job, when it is one file
 *    pictures: every picture kept, in the order of the job; main: those that are the
 *    result, the one that says most first
 *    others: files the viewer does not show, to be saved on their own
 */
export function readResult(job, resultViewer = null) {
    const outputs = (job?.outputs || []).filter(o => o && o.filename);
    const kept = outputs.filter(o => o.type !== 'temp');
    // A kept file before a preview, which ComfyUI may already have thrown away.
    const pick = (test) => kept.find(test) || outputs.find(test) || null;
    // By the name: a `.ply` is of the kind model3d, and no viewer here opens it.
    const splat = pick(o => isSplat(o.filename)), mesh = pick(o => isModel3d(o.filename));
    const film = kept.find(o => kindOf(o) === 'video') || null;
    const pictures = kept.filter(isPicture), picture = pictures[0] || pick(isPicture);
    const sounds = getSounds(job), text = getJobText(job);
    const type = splat || mesh ? 'model3d'
        : film ? 'film'
        : pictures.length > 1 ? (resultViewer === 'layers' ? 'layers' : 'pictures')
        : picture ? 'picture'
        : sounds.length > 1 ? 'sounds'
        : sounds.length ? 'sound'
        : text ? 'text'
        : outputs.length ? 'file' : null;
    const file = { model3d: mesh || splat, film, picture, file: outputs[0], sound: sounds[0] }[type] || null;
    const label = (o) => o.label || deriveViewLabel(o.filename);
    const rank = (o) => (FACE.test(label(o)) ? 0 : 1);
    const main = pictures.filter(o => !SIDE.test(label(o))).sort((a, b) => rank(a) - rank(b));
    const exported = (o) => type === 'model3d' && /\.(spz|ply|glb|gltf)$/i.test(fileName(o.filename));
    return {
        type, file, splat, mesh, film, pictures, main: main.length ? main : pictures, sounds, text,
        others: kept.filter(o => !exported(o) && (kindOf(o) === 'file' || /\.ply$/i.test(fileName(o.filename)) || (type === 'film' && o !== film && (isPicture(o) || kindOf(o) === 'video')))),
    };
}

/** The title an example's caption carries: what comes before its first ":" or ". ". */
export const firstClause = (caption) => String(caption || '').trim().split(/:\s|\.\s|\.$/)[0].trim();

/**
 * What went into an example, as things a tile can draw: the files its maker staged, named
 * comfyq_session__<job>_<n>__<file>, then its words. For the examples alone.
 */
export function exampleInputs(job, urlOf) {
    const files = Object.values(job?.params || {}).filter(v => typeof v === 'string' && /^comfyq_[^/\\]+$/.test(v))
        .map(v => ({ kind: kindOf({ filename: v }), filename: urlOf(v), name: v }));
    const words = getDisplayPrompt(job);
    return words ? [...files, { kind: 'text', text: words }] : files;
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
