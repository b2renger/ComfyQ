const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { resolveDestination } = require('./modelDestination');

// Fetch a model onto THIS machine.
//
// ★ Server-side, not browser-side, and that is not a preference. The admin
// panel is routinely opened from another computer — there is a "Copy admin
// link" button for exactly that — so a browser download lands on whoever's
// laptop is open, not on the rig that needs the weights. And the only web API
// that could choose a folder, showDirectoryPicker(), needs a secure context,
// which plain HTTP on the LAN is not (a standing constraint: HTTPS was tried
// and reverted because self-signed certs cannot be trusted across BYOD
// devices).
//
// What makes this worth having rather than a link:
//   - it resumes, because these are 1–40 GB files on a workshop LAN
//   - it checks free space first, because filling the drive that holds the
//     queue database is a worse outcome than a failed download
//   - it writes to <name>.part and renames only on success, so an interrupted
//     download can never be mistaken for an installed model — which matters
//     doubly here, since a half-file would read as INSTALLED to the prune tool
//   - it carries a HuggingFace token, because 8 of this library's links are
//     gated (FLUX.2, LTX-2.5) and answer 401 without one

const PART_SUFFIX = '.part';
// Beside the .part: what it is the beginning of ({ url, etag, total }). It was known by its
// destination only, so a wrong link cancelled half way and then the right one under the same
// name gave one file made of both, of the right size, installed as a model.
const NOTE_SUFFIX = '.part.json';
const HEADROOM_BYTES = 2 * 1024 ** 3;   // never fill the disk to the last byte

/**
 * Is this URL really HuggingFace?
 *
 * ★ Parsed, never grepped. The access token is a credential for someone's HF
 * account, and a substring test on the whole URL would hand it to any host whose
 * path happened to contain "huggingface.co" — a mirror, a caching proxy, or a
 * link an admin pasted from a third party.
 */
function isHuggingFace(url) {
    let h;
    try { h = new URL(String(url)).hostname.toLowerCase(); } catch { return false; }
    return h === 'huggingface.co' || h.endsWith('.huggingface.co');
}

class ModelDownloader {
    /**
     * @param {object} opts
     * @param {() => object} opts.config     reads config fresh, like AdminCalibrator
     * @param {(jobs:Array) => void} [opts.onChange]  called whenever state moves
     */
    constructor({ config, onChange } = {}) {
        this._config = config;
        this._onChange = onChange || (() => {});
        this._jobs = new Map();      // key -> job
        this._running = null;        // key of the one in flight
        this._aborts = new Map();    // key -> AbortController
    }

    list() {
        return [...this._jobs.values()].map(j => ({ ...j, abs: undefined, dest: j.dest }));
    }

    _emit() {
        try { this._onChange(this.list()); } catch { /* a listener must not break a download */ }
    }

    _set(key, patch) {
        const prev = this._jobs.get(key) || {};
        this._jobs.set(key, { ...prev, ...patch });
        this._emit();
    }

    /**
     * Queue a download. Returns { ok, key } or { ok:false, error }.
     * `dir` is optional and only needed when the link and the declared type
     * together cannot say where the file belongs.
     */
    enqueue({ name, url, type, dir, note }) {
        const cfg = this._config() || {};
        const comfyRoot = cfg.comfy_ui?.root_path || '';
        if (!comfyRoot) return { ok: false, error: 'ComfyUI root path is not configured' };
        if (!/^https:\/\//i.test(String(url || ''))) {
            return { ok: false, error: 'only https downloads are accepted' };
        }
        // The address of the file's PAGE, which is what one copies from the browser's bar.
        if (isHuggingFace(url)) url = String(url).replace('/blob/', '/resolve/');

        const target = resolveDestination({ comfyRoot, url, type, file: name, dir, note });
        if (!target.abs) {
            return { ok: false, error: `cannot place this file: ${target.why}`, needsDir: !target.dir };
        }

        const key = target.abs.toLowerCase();
        const existing = this._jobs.get(key);
        if (existing && ['queued', 'downloading'].includes(existing.status)) {
            return { ok: false, error: 'that download is already in progress' };
        }
        // ★ Never overwrite a model that is already there. A download is a
        // repair for something missing; silently replacing a working file is
        // how a rig ends up with weights nobody chose.
        if (fs.existsSync(target.abs)) {
            return { ok: false, error: `${path.basename(target.abs)} is already installed at models/${target.dir}` };
        }

        this._set(key, {
            key,
            name: target.name,
            url,
            dir: target.dir,
            dest: `models/${target.dir}/${target.name}`,
            abs: target.abs,
            placedBy: target.from,
            placedWhy: target.why,
            status: 'queued',
            received: 0,
            total: null,
            error: null,
        });
        this._pump();
        return { ok: true, key, dest: `models/${target.dir}/${target.name}` };
    }

    cancel(key) {
        const k = String(key || '').toLowerCase();
        const job = this._jobs.get(k);
        if (!job) return { ok: false, error: 'no such download' };
        const ctl = this._aborts.get(k);
        if (ctl) ctl.abort();
        if (job.status === 'queued') this._set(k, { status: 'cancelled' });
        return { ok: true };
    }

    /**
     * Forget a finished row, so the list does not grow for ever. A cancelled or
     * failed download also loses its .part: the row is the only thing that knew
     * about it, so left behind it is many GB nobody will find. The panel asks first.
     */
    forget(key) {
        const k = String(key || '').toLowerCase();
        const job = this._jobs.get(k);
        if (job && ['queued', 'downloading'].includes(job.status)) {
            return { ok: false, error: 'that download is still running' };
        }
        if (job?.abs) {
            for (const suffix of [PART_SUFFIX, NOTE_SUFFIX]) {
                try { fs.unlinkSync(job.abs + suffix); }
                catch (e) { if (e.code !== 'ENOENT') return { ok: false, error: `could not delete the partial file: ${e.message}` }; }
            }
        }
        this._jobs.delete(k);
        this._emit();
        return { ok: true };
    }

    _pump() {
        if (this._running) return;
        const next = [...this._jobs.values()].find(j => j.status === 'queued');
        if (!next) return;
        this._running = next.key;
        this._run(next.key)
            .catch(e => this._set(next.key, { status: 'failed', error: e.message }))
            .finally(() => { this._running = null; this._pump(); });
    }

    /** The .part becomes the model. Never over a file that appeared there meanwhile. */
    _install(key, job, size) {
        if (fs.existsSync(job.abs)) {
            this._set(key, { status: 'failed', received: size, error: `${job.name} appeared in models/${job.dir} meanwhile: it was left alone, and so was this copy` });
            return;
        }
        fs.renameSync(job.abs + PART_SUFFIX, job.abs);
        try { fs.unlinkSync(job.abs + NOTE_SUFFIX); } catch { /* none */ }
        this._set(key, { status: 'done', received: size, total: size });
    }

    async _run(key) {
        const job = this._jobs.get(key);
        if (!job || job.status === 'cancelled') return;
        const part = job.abs + PART_SUFFIX;
        fs.mkdirSync(path.dirname(job.abs), { recursive: true });

        // Resume whatever a previous attempt managed.
        let from = 0;
        let note = {};
        try {
            note = JSON.parse(fs.readFileSync(job.abs + NOTE_SUFFIX, 'utf8'));
            if (note.url === job.url) from = fs.statSync(part).size;
        } catch { /* nothing yet, or nobody knows of what */ }

        const headers = {};
        const token = this._config()?.comfy_ui?.hf_token;
        // ★ Match the HOST, not the URL string. A substring test sent the token to
        // anything whose URL merely contained "huggingface.co" — a mirror or a
        // caching proxy at hf-cache.example.net/huggingface.co/… would have been
        // handed someone's HF credential. Parsed, so only huggingface.co and its
        // subdomains get it.
        if (token && isHuggingFace(job.url)) headers.Authorization = `Bearer ${token}`;

        const ctl = new AbortController();
        this._aborts.set(key, ctl);
        this._set(key, { status: 'downloading', received: from, error: null });

        let res;
        try {
            const get = (at) => fetch(job.url, { headers: at > 0 ? { ...headers, Range: `bytes=${at}-` } : headers, redirect: 'follow', signal: ctl.signal });
            res = await get(from);
            // The same link can hold another file than it did: then from the start.
            if (from > 0 && !continues(res, from, note)) {
                await res.body?.cancel();
                from = 0;
                res = await get(0);
            }
        } catch (e) {
            this._aborts.delete(key);
            if (ctl.signal.aborted) { this._set(key, { status: 'cancelled' }); return; }
            throw new Error(`could not reach the server: ${e.message}`);
        }

        if (res.status === 401 || res.status === 403) {
            this._aborts.delete(key);
            // HuggingFace says GatedRepo when a licence is what is missing. It answers a
            // repository that does not exist with a bare 401 (seen 2026-12-30).
            if (res.status === 401 && res.headers.get('x-error-code') !== 'GatedRepo') {
                this._set(key, {
                    status: 'failed',
                    error: 'the server refused this link and does not say that it is gated: the repository was renamed, removed or made private'
                        + (headers.Authorization ? ', or the access token under Manage ComfyUI is no longer valid' : ''),
                });
                return;
            }
            this._set(key, {
                status: 'failed',
                error: 'this repository is gated — accept its licence on HuggingFace and set an access token'
                    + ' under Manage ComfyUI, then try again',
            });
            return;
        }
        if (res.status === 416) {
            // The range is past the end: the .part is already the whole file (continues()).
            this._aborts.delete(key);
            this._install(key, job, from);
            return;
        }
        if (!res.ok) {
            this._aborts.delete(key);
            this._set(key, { status: 'failed', error: `the server answered ${res.status}` });
            return;
        }
        // A page, not a file: a login, an error with a 200, or the link of the file's page.
        if (/^text\/html/i.test(res.headers.get('content-type') || '')) {
            this._aborts.delete(key);
            await res.body?.cancel();
            this._set(key, { status: 'failed', error: 'this link answers with a web page, not with a file: copy the link of the file itself' });
            return;
        }
        // A server that ignores Range restarts the file; do not append to it.
        const resuming = from > 0 && res.status === 206;
        if (from > 0 && !resuming) from = 0;

        const len = Number(res.headers.get('content-length') || 0);
        const total = len ? len + from : null;
        this._set(key, { total, received: from });

        // ★ Check the space BEFORE writing. Filling this volume takes out the
        // sqlite queue and the serving ComfyUI with it.
        if (total) {
            const free = freeBytes(path.dirname(job.abs));
            if (free != null && total - from + HEADROOM_BYTES > free) {
                this._aborts.delete(key);
                this._set(key, {
                    status: 'failed',
                    error: `not enough room: needs ${gb(total - from)} GB, ${gb(free)} GB free`
                        + ` (keeping ${gb(HEADROOM_BYTES)} GB spare)`,
                });
                return;
            }
        }

        fs.writeFileSync(job.abs + NOTE_SUFFIX, JSON.stringify({ url: job.url, etag: res.headers.get('etag'), total }));
        const out = fs.createWriteStream(part, { flags: resuming ? 'a' : 'w' });
        let received = from, lastEmit = 0;
        const body = Readable.fromWeb(res.body);
        body.on('data', (chunk) => {
            received += chunk.length;
            // Four updates a second at most: the realtime bus coalesces, but
            // there is no sense generating work for it.
            const now = Date.now();
            if (now - lastEmit > 250) { lastEmit = now; this._set(key, { received }); }
        });

        try {
            await pipeline(body, out);
        } catch (e) {
            this._aborts.delete(key);
            if (ctl.signal.aborted) {
                // The .part stays, so cancelling and resuming later is free.
                this._set(key, { status: 'cancelled', received });
                return;
            }
            throw new Error(`the transfer broke after ${gb(received)} GB: ${e.message}`);
        }
        this._aborts.delete(key);

        // ★ Only now does it become a model. A .part renamed too early would
        // read as an installed file to everything else, including the prune
        // tool, which would then call it unused and offer to delete it.
        const onDisk = fs.statSync(part).size;
        if (total && onDisk !== total) {
            this._set(key, {
                status: 'failed', received: onDisk,
                error: `incomplete: got ${gb(onDisk)} GB of ${gb(total)} GB. Press Resume to fetch the rest`,
            });
            return;
        }
        this._install(key, job, onDisk);
    }
}

/** Does this answer carry on the file whose first `from` bytes are here? */
function continues(res, from, note) {
    const total = Number((res.headers.get('content-range') || '').split('/')[1]) || null;
    if (res.status === 416) return total === from;                 // nothing left to send
    if (res.status !== 206) return true;                           // the whole file, or a refusal
    const etag = res.headers.get('etag');
    return etag && note.etag ? etag === note.etag : !!total && total === note.total;
}

const gb = (b) => (Number(b || 0) / 1024 ** 3).toFixed(2);

function freeBytes(dir) {
    try { return fs.statfsSync(dir).bavail * fs.statfsSync(dir).bsize; }
    catch { return null; }
}

module.exports = {
    isHuggingFace, ModelDownloader, freeBytes };
