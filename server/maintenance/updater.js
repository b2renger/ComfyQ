const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { endTree, whenEnded } = require('./childTree');
const { listInstalledPacks, readRequirements, invalidateNodePacks } = require('../workflows/nodePacks');

// Update ComfyUI, and update one node pack at a time, from the admin panel.
//
// ★★ The reason this is a feature and not a console habit. On 2026-10-08 the
// owner ran the portable's own stable updater, it did exactly what it is
// supposed to do, and the rig stayed on v0.39.1 — because v0.39.1 IS the newest
// release and master had merely moved on untagged. Nothing said so, so a day's
// work was planned on the belief that ComfyUI and the packs had moved and that
// a known failure would therefore be fixed. **So the headline here is not the
// button. It is that this reports the version before and after, and says
// plainly when nothing moved.** An updater that reports "Done" after changing
// nothing is worse than no updater.
//
// ★ ComfyUI is updated through the portable's OWN `update/update.py --stable`
// rather than a git sequence of ours. It is the vendor's script, already on
// disk, and it does three things we would otherwise have to get right by hand:
// it stashes local changes, it makes a `backup_branch_<date>`, and it can
// replace itself. Reimplementing that is inventing risk on a drive cloned to
// several rigs.
//
// ⚠ A node pack is pulled `--ff-only`, and never while its tree is dirty. Both
// matter on this fleet rather than in principle:
// `custom_nodes/ComfyUI-QwenImage21-FunControlNet` is a working copy the owner
// develops in place, so a pull that merged or discarded would eat their own
// work. A dirty tree is the normal state of a working copy, not a fault — so it
// is reported as a reason this pack is not offered, not as an error.
//
// ⚠ pip is a separate, explicitly acknowledged step in both halves. The
// portable's `current_requirements.txt` asks for bare `torch`, `torchvision`,
// `numpy` and `transformers`, and this install is deliberately held at
// torch 2.8.0+cu128 because the Pixal3D and TRELLIS2 packs need it. Running
// that list unasked is how the pin dies — and one python_embeded is shared by
// every lane and every rig imaged from this drive.
//
// ⚠ Nothing here restarts ComfyUI. An update is not live until it does, and a
// restart is the operator's call because the machine may be mid-class.

const GIT_TIMEOUT_MS = 3 * 60 * 1000;
// In server/data while an update runs (see _readNote).
const NOTE_NAME = '.update-in-flight.json';
// What ComfyQ is waiting for from ComfyUI (see comfyWaiting).
const WAITING_FILE = path.resolve(__dirname, '..', '..', 'tools', 'maintenance', 'comfyui-waiting.json');
const UPDATE_TIMEOUT_MS = 15 * 60 * 1000;
const PIP_TIMEOUT_MS = 30 * 60 * 1000;
// The comfy-kitchen fixes (see tools/maintenance/fix_comfy_kitchen.py), re-applied at
// the end of every update that can reinstall kitchen.
const KITCHEN_FIX = path.resolve(__dirname, '..', '..', 'tools', 'maintenance', 'fix_comfy_kitchen.py');
const KITCHEN_FIX_TIMEOUT_MS = 2 * 60 * 1000;
const kitchenNote = (run) => (run.kitchenFixes === 'failed'
    ? ' ⚠ The comfy-kitchen fixes could NOT be re-applied (read the output below): until they are,'
        + ' the Qwen 3.5 prompt improvers and RelayVSR on square videos fail. Maintenance → Re-apply the'
        + ' comfy-kitchen fixes says why.'
    : '');

// ★ git refuses to read a repository another Windows user owns ("detected
// dubious ownership") — the normal state of a drive cloned onto a new machine.
// Every read then fails, and without this the pack showed no commit and, after
// a check, "could not reach its remote": a false reason with no way forward.
const SAFE_DIRECTORY_FIX = 'git refuses this folder: run git config --global --add safe.directory "*" '
    + 'once on this machine';
function isOwnershipRefusal(stderr) {
    return /dubious ownership/i.test(String(stderr || ''));
}

/** `v0.39.1` -> a sortable number, ordered the way the vendor's updater orders it. */
function tagRank(tag) {
    const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(String(tag || '').trim());
    if (!m) return null;
    return (+m[1]) * 1e10 + (+m[2]) * 1e5 + (+m[3]);
}

/** The newest `vX.Y.Z` in a list, ignoring anything that is not one. */
function newestTag(tags) {
    let best = null;
    for (const t of tags || []) {
        const r = tagRank(t);
        if (r != null && (!best || r > best.rank)) best = { tag: t, rank: r };
    }
    return best ? best.tag : null;
}

/**
 * The sentence a finished ComfyUI update should print.
 *
 * Pulled out of the run so it can be tested without a git repo: this wording IS
 * the feature (see the header), so it is pinned by a test rather than trusted.
 */
function comfyVerdict({ before, after, moved, restart = false }) {
    if (moved) {
        return {
            moved,
            text: `Updated ${before} → ${after}. ComfyUI must be restarted before it runs the new code.`,
        };
    }
    return {
        moved,
        text: `Nothing moved — still ${after}, which is already the newest tagged release. `
            + 'The updater ran correctly; there was simply no newer release to take. Development '
            + 'continues past it, but an untagged commit is not a release. '
            + (restart ? 'A comfy-kitchen fix was written again: ComfyUI must be restarted before it runs it.' : 'Nothing needs restarting.'),
    };
}

/** "0.43.2 (a1b2c3d)": the version alone cannot show a move onto untagged master. */
function where(s) {
    if (!s) return 'unknown';
    if (s.head && s.label && s.label !== s.head) return `${s.label} (${s.head})`;
    return s.label || s.head || 'unknown';
}

/**
 * The sentence a STOPPED ComfyUI update should print.
 *
 * ★ A stop is not "nothing happened". update.py stashes local edits, checks out
 * master and pulls BEFORE it checks out the newest tag, so a stop in between
 * can leave the install on an untagged master commit. Without this the run read
 * as just "cancelled", with no restart warning, wherever HEAD had got to.
 */
function comfyStoppedVerdict({ before, after, moved }) {
    if (moved) {
        return `Stopped part-way: ComfyUI is now at ${where(after)} (was ${where(before)}), which may be `
            + 'an untagged commit rather than a release. Read the output below before running anything — '
            + 'the updater may already have stashed local edits. ComfyUI must be restarted before it runs '
            + 'this code; running Update ComfyUI again should finish the move to the newest release.';
    }
    return `Stopped before anything moved — ComfyUI is still at ${where(after)}. The updater may already `
        + 'have stashed local edits; read the output below.';
}

class Updater {
    /**
     * @param {object} opts
     * @param {() => object} opts.config  read fresh, so an edited path is honoured
     * @param {() => string} [opts.mode]  'admin' | 'student'
     * @param {() => string|null} [opts.blocker]  what else a restart would cut, or changes the install (busy.js)
     * @param {string} [opts.dataDir]  where the note of an update in flight is kept
     */
    constructor({ config, mode = () => 'admin', waitingFile = WAITING_FILE, blocker = () => null, dataDir = null }) {
        this._config = config;
        this._mode = mode;
        this._blocker = blocker;
        this._noteFile = dataDir ? path.join(dataDir, NOTE_NAME) : null;
        this._waitingFile = waitingFile;
        this._run = null;       // the one update in flight, or the last finished
        this._child = null;
        this._scan = null;      // the last "what has updates?" sweep
        this._claim = null;     // a pack being fetched just before its update begins
        this._quiet = null;     // the child of a fetch that is not a run
        this._localCache = null;
        this._comfyFrom = null; // where an update of ComfyUI that did not finish had begun
        this._readNote();
    }

    // ★ An update lives in this process and is cut with it: a restart, a crash, the
    // window closed. The install can then stand on an untagged commit with local
    // edits stashed, and nothing said so at the next start. So a note is on disk for
    // as long as one runs; a note still there at boot IS the interruption, and is
    // shown as the last run until it is dismissed or an update finishes.
    _readNote() {
        let note = null;
        try { note = JSON.parse(fs.readFileSync(this._noteFile, 'utf8')); } catch { return; }
        if (!note?.label) return;
        const was = note.before?.label || note.before?.head;
        if (note.key === 'comfyui') this._comfyFrom = note.before || null;
        this._begin(note.key, note.label, null, { startedAt: note.startedAt, before: note.before || null, status: 'failed' });
        this._run.error = `ComfyQ stopped while ${note.label} was being updated (started ${note.startedAt}`
            + `${was ? `, from ${was}` : ''}), so the update may be half done and local edits may be stashed. `
            + 'Run the same update again before serving: it carries on from where the install stands.';
    }

    _dropNote() {
        if (this._noteFile) { try { fs.unlinkSync(this._noteFile); } catch { /* none */ } }
    }

    _writeNote(run) {
        if (!this._noteFile) return;
        try {
            fs.mkdirSync(path.dirname(this._noteFile), { recursive: true });
            fs.writeFileSync(this._noteFile, JSON.stringify({ key: run.key, label: run.label, startedAt: run.startedAt, before: run.before }));
        } catch (e) { console.warn(`[Updater] could not note the update in flight: ${e.message}`); }
    }

    /** What is being updated right now, or null (busy.js asks before a restart). */
    inFlight() {
        if (this._run?.status === 'running') return this._run.label;
        return this._claim;
    }

    _now() { return Date.now(); }

    _root() { return (this._config() || {}).comfy_ui?.root_path || ''; }
    _updateDir() {
        const r = this._root();
        return r ? path.resolve(r, '..', 'update') : null;
    }
    _customNodes() {
        const r = this._root();
        return r ? path.join(r, 'custom_nodes') : null;
    }
    _python() {
        const cfg = this._config() || {};
        const root = this._root();
        const exe = cfg.comfy_ui?.python_executable || '';
        const cands = [];
        if (exe) cands.push(path.isAbsolute(exe) ? exe : path.resolve(root || '.', exe));
        if (root) cands.push(path.resolve(root, '..', 'python_embeded', 'python.exe'));
        return cands.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
    }

    status() { return this._run ? { ...this._run, output: this._run.output.slice(-200) } : null; }

    scan() { return this._scan ? { ...this._scan } : null; }

    /**
     * Reach every remote and say what has an update waiting.
     *
     * ★ A background sweep the caller polls, not an awaited request. One fetch
     * per git pack is twenty network round trips on this rig, and a request
     * that sits open for two minutes reads as a hung panel.
     *
     * ⚠ Never automatic. A fetch needs the internet, and these rigs are
     * routinely on a managed LAN or none at all -- so "no updates" must never
     * be something the panel concluded on its own from a failed fetch.
     */
    checkAll() {
        if (this._scan && this._scan.status === 'running') {
            return { ok: false, error: 'a check is already running' };
        }
        this._scan = {
            status: 'running', startedAt: new Date().toISOString(),
            comfy: null, packs: [], done: 0, total: 0, unreachable: 0, refused: 0,
        };
        const scan = this._scan;
        (async () => {
            scan.comfy = await this.checkComfy();
            const cn = this._customNodes();
            const all = cn && fs.existsSync(cn) ? listInstalledPacks(this._root()) : [];
            const git = all.filter(p => p.isGit);
            scan.total = git.length;

            // Four at a time: enough to be quick on a LAN, few enough that a
            // rig behind a slow link is not hammering twenty sockets.
            const queue = [...git];
            const worker = async () => {
                for (;;) {
                    const p = queue.shift();
                    if (!p) return;
                    const one = await this.packStates({ fetch: true, only: p.name });
                    const row = one.ok ? one.packs[0] : null;
                    if (row) {
                        scan.packs.push(row);
                        // A folder git refuses was never fetched: that is not an
                        // unreachable remote, and saying so sends people to the network.
                        if (row.gitRefused) scan.refused++;
                        else if (row.fetched === false) scan.unreachable++;
                    }
                    scan.done++;
                }
            };
            await Promise.all([worker(), worker(), worker(), worker()]);
            // The copies, so the UI can say why they are not offered.
            for (const p of all.filter(p => !p.isGit)) {
                scan.packs.push({
                    name: p.name, isGit: false, remote: null,
                    hasRequirements: p.hasRequirements, disabled: p.disabled,
                    head: null, subject: null, date: null, branch: null,
                    dirty: [], untracked: 0, behind: null, incoming: [], fetched: false,
                    blocked: 'not a git clone — ComfyUI-Manager unpacked it as a copy, so there is '
                        + 'no remote to pull from. Re-installing it by URL is what makes it updatable.',
                });
            }
            scan.packs.sort((a, b) => {
                // Anything with an update first; that is what the screen is for.
                const av = (a.behind || 0) > 0 ? 0 : (a.isGit ? 1 : 2);
                const bv = (b.behind || 0) > 0 ? 0 : (b.isGit ? 1 : 2);
                return av - bv || a.name.localeCompare(b.name);
            });
            scan.status = 'done';
            scan.finishedAt = new Date().toISOString();
            scan.withUpdates = scan.packs.filter(p => (p.behind || 0) > 0).length;
        })().catch(e => { scan.status = 'failed'; scan.error = e.message; });
        return { ok: true };
    }

    // ---------------------------------------------------------------- ComfyUI

    /**
     * Where this install stands. No network and no writes, so it is safe to
     * call on every page load.
     */
    comfyState() {
        const root = this._root();
        const out = {
            root, present: false, version: null, head: null, describe: null, branch: null,
            isGit: false, updaterPresent: false,
            newestLocalTag: null, onNewestLocalTag: null, aheadOfNewestTag: false,
            dirty: [], untracked: 0,
        };
        if (!root || !fs.existsSync(root)) return out;
        out.present = true;
        const upd = this._updateDir();
        out.updaterPresent = !!upd && fs.existsSync(path.join(upd, 'update.py'));

        // The authoritative version is the one ComfyUI reports about itself;
        // `git describe` can disagree while a head is detached mid-update.
        try {
            const txt = fs.readFileSync(path.join(root, 'comfyui_version.py'), 'utf8');
            const m = /__version__\s*=\s*["']([^"']+)["']/.exec(txt);
            if (m) out.version = m[1];
        } catch { /* git below may still answer */ }

        out.isGit = fs.existsSync(path.join(root, '.git'));
        if (!out.isGit) return out;
        out.head = this._gitSync(root, ['rev-parse', '--short', 'HEAD']);
        if (out.head == null && this._gitRefusedDir === root) {
            out.gitRefused = SAFE_DIRECTORY_FIX;
            return out;
        }
        out.describe = this._gitSync(root, ['describe', '--tags', '--always']);
        out.branch = this._gitSync(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
        const tags = (this._gitSync(root, ['tag', '--list', 'v*']) || '').split(/\r?\n/).filter(Boolean);
        out.newestLocalTag = newestTag(tags);
        if (out.newestLocalTag) {
            const tagSha = this._gitSync(root, ['rev-list', '-n', '1', out.newestLocalTag]);
            const headSha = this._gitSync(root, ['rev-parse', 'HEAD']);
            out.onNewestLocalTag = !!tagSha && !!headSha && tagSha === headSha;
            // ★ "Not on the newest tag" has two opposite meanings. Behind it, the
            // stable updater moves forward. AHEAD of it — on master past the
            // release, which update_comfyui.bat (the non-stable one, in the same
            // folder) leaves you on — the stable updater checks the tag out,
            // i.e. it moves BACK. Commits in the tag that HEAD lacks: 0 means
            // the tag is already behind HEAD.
            // ⚠ Read from the LOCAL tags, with no fetch. update.py fetches
            // before it picks the tag, so "moves back" holds only if no newer
            // release was published since the last fetch; checkComfy fetches
            // first and is the one place this can be stated as fact.
            if (out.onNewestLocalTag === false) {
                const missing = this._gitSync(root, ['rev-list', '--count', `HEAD..${out.newestLocalTag}`]);
                out.aheadOfNewestTag = missing === '0';
            }
        }
        // ★ Tracked modifications are reported because the vendor updater
        // STASHES them onto a backup branch. That is recoverable, but it is not
        // what someone who hand-patched ComfyUI expects — and this install has
        // been hand-patched before (the ID-V2V four-file patch).
        const w = this._worktree(root);
        out.dirty = w.dirty;
        out.untracked = w.untracked;
        return out;
    }

    /**
     * Fetch, then say whether a newer RELEASE exists.
     *
     * ★ Deliberately separate from updating: "is there anything to get?" is the
     * question that was unanswerable this morning, and it costs one fetch and
     * changes nothing.
     */
    async checkComfy({ fetch: doFetch = true } = {}) {
        const st = this.comfyState();
        if (!st.present) return { ok: false, error: 'no ComfyUI install is configured' };
        if (!st.isGit) {
            return {
                ok: true, ...st, fetched: false, updateAvailable: false,
                verdict: 'This install is not a git checkout, so there is no release to compare it '
                    + 'against — it was unpacked from an archive. Update it the way it was installed.',
            };
        }
        if (st.gitRefused) {
            return {
                ok: true, ...st, fetched: false, updateAvailable: false,
                verdict: `Whether a newer release exists is unknown: ${st.gitRefused}. `
                    + `What is installed is ${st.version || 'unclear'}.`,
            };
        }
        const log = [];
        // --force: a release tag moved upstream makes a plain fetch fail, which read as "no network".
        const code = doFetch ? await this._spawnQuiet('git', ['-C', st.root, 'fetch', '--tags', '--force', 'origin'],
            { cwd: st.root, timeout: GIT_TIMEOUT_MS, log }) : 0;
        const after = this.comfyState();
        const fetched = code === 0;
        const available = fetched && !!after.newestLocalTag && after.onNewestLocalTag === false
            && !after.aheadOfNewestTag;
        let verdict;
        if (!fetched) {
            verdict = 'Could not reach the remote, so whether a newer release exists is unknown. '
                + `What is installed is ${after.version || after.describe || 'unclear'}.`;
        } else if (!after.newestLocalTag) {
            verdict = 'The remote has no version tags to compare against.';
        } else if (after.aheadOfNewestTag) {
            verdict = `Installed is an untagged commit (${after.describe || after.head}) AHEAD of the `
                + `newest release, ${after.newestLocalTag}. There is no newer release to take. `
                + `Update ComfyUI runs the stable updater, which would move it BACK to ${after.newestLocalTag}.`;
        } else if (available) {
            verdict = `A newer release is available: ${after.newestLocalTag} `
                + `(installed: ${after.version || after.describe}).`;
        } else {
            verdict = `Already on the newest release, ${after.newestLocalTag}. `
                + 'Development has moved on past it, but an untagged commit is not a release, so '
                + 'updating now would land on this same version.';
        }
        // What we are waiting for from ComfyUI, and whether a release holds it yet.
        const waiting = fetched ? this.comfyWaiting(after.root) : [];
        for (const w of waiting) {
            verdict += w.release
                ? ` ★ ${w.what} is in ${w.release}. ${w.then}`
                : w.known ? ` Still waiting (since ${w.since}): ${w.what}, which no release holds yet.`
                    : ` Whether ${w.what} has been released is unknown: its commit is not in this checkout.`;
        }
        return { ok: true, ...after, fetched, updateAvailable: available, verdict, waiting, output: log.slice(-60) };
    }

    /** The last check, after an update: it went on offering what had just been installed. */
    async _refreshScan(run) {
        const scan = this._scan;
        if (scan?.status !== 'done') return;
        try {
            if (run.key === 'comfyui') { scan.comfy = await this.checkComfy({ fetch: false }); return; }
            const row = (await this.packStates({ only: run.label })).packs?.[0];
            const i = scan.packs.findIndex(p => p.name === run.label);
            if (row && i > -1) scan.packs[i] = { ...row, fetched: true };
            scan.withUpdates = scan.packs.filter(p => (p.behind || 0) > 0).length;
        } catch { /* the check can be run again */ }
    }

    /**
     * The ComfyUI changes listed in tools/maintenance/comfyui-waiting.json, each
     * with the oldest RELEASE tag that holds its commit (git tag --contains), or
     * none yet. An entry was a note in a doc until 2026-11-09; a note nobody
     * re-reads does not say when the wait is over, so the check that fetches the
     * releases says it.
     *   → [{ what, since, then, commit, known, release }]
     */
    comfyWaiting(root) {
        let list = [];
        try { list = JSON.parse(fs.readFileSync(this._waitingFile, 'utf8')).waiting || []; } catch { return []; }
        return list.filter(w => w && w.commit && w.what).map(w => {
            // rev-parse prints the id when the commit is here (_gitSync reads empty
            // output and a failure alike as null, so cat-file -e would never say yes).
            const known = !!this._gitSync(root, ['rev-parse', '--verify', '--quiet', `${w.commit}^{commit}`]);
            const tags = known ? (this._gitSync(root, ['tag', '--list', 'v*', '--contains', w.commit]) || '').split(/\r?\n/).filter(Boolean) : [];
            let oldest = null;
            for (const t of tags) {
                const r = tagRank(t);
                if (r != null && (!oldest || r < oldest.rank)) oldest = { tag: t, rank: r };
            }
            return { what: w.what, since: w.since || null, then: w.then || '', commit: w.commit, known, release: oldest ? oldest.tag : null };
        });
    }

    /**
     * Run the portable's own stable updater, and report before -> after.
     *
     * @param {object} [opts]
     * @param {boolean} [opts.acceptStash]  tracked edits were shown and accepted
     */
    async updateComfy(opts = {}) {
        const busy = this._busy();
        if (busy) return busy;
        const st = this.comfyState();
        if (!st.present) return { ok: false, error: 'no ComfyUI install is configured' };
        if (!st.updaterPresent) {
            return {
                ok: false,
                error: 'this install has no update/update.py beside it, so it is not the portable layout '
                    + 'this can drive. Update it the way it was installed.',
            };
        }
        // ★ The vendor updater turns git's ownership check off for itself
        // (pygit2 GIT_OPT_SET_OWNER_VALIDATION 0), so it WOULD stash, pull and
        // check out here. But with git refusing us, neither the stash warning
        // below (no tracked edits can be read) nor the before/after commit can
        // be evaluated — and a real update then reported "Nothing moved".
        if (st.gitRefused) {
            return {
                ok: false,
                error: `whether ComfyUI's own files are modified, and where it stands, cannot be read: ${st.gitRefused}`,
            };
        }
        if (st.dirty.length && !opts.acceptStash) {
            return {
                ok: false,
                error: `ComfyUI's own files have been modified here (${st.dirty.slice(0, 6).join(', ')}`
                    + `${st.dirty.length > 6 ? `, +${st.dirty.length - 6} more` : ''}). The updater stashes `
                    + 'those onto a backup branch before it pulls. Say so explicitly to go ahead.',
                dirty: st.dirty,
            };
        }
        const py = this._python();
        if (!py) {
            return { ok: false, error: "ComfyUI's python could not be found — check the paths under Manage ComfyUI" };
        }

        const was = st.version || st.describe || st.head || 'unknown';
        // ★ The retry of an update that was cut or failed half way counts from where THAT one
        // began. It found the commit in place and said "Nothing needs restarting", with a
        // ComfyUI still running the old code.
        const run = this._begin('comfyui', 'ComfyUI', `updating from ${was}`,
            { before: this._comfyFrom || { version: st.version, describe: st.describe, head: st.head, label: was } });
        this._comfyFrom = run.before;

        (async () => {
            const dir = this._updateDir();
            const target = this._root() + path.sep;
            // ★ Mirrors update_comfyui_stable.bat, including its self-update
            // dance: update.py can ship a replacement for itself, and skipping
            // that is how an updater quietly stops being able to update.
            let code = await this._spawn(py, ['-s', './update.py', target, '--stable'],
                { cwd: dir, timeout: UPDATE_TIMEOUT_MS, run });
            const fresh = path.join(dir, 'update_new.py');
            if (code === 0 && !run.stopping && fs.existsSync(fresh)) {
                run.step = 'the updater replaced itself — running it again';
                try {
                    fs.renameSync(fresh, path.join(dir, 'update.py'));
                    code = await this._spawn(py,
                        ['-s', './update.py', target, '--skip_self_update', '--stable'],
                        { cwd: dir, timeout: UPDATE_TIMEOUT_MS, run });
                } catch (e) {
                    run.output.push(`could not replace update.py: ${e.message}`);
                }
            }
            // Whatever became of it: the updater runs pip itself, and pip replaces comfy-kitchen.
            await this._reapplyKitchenFixes(py, run);
            const now = this.comfyState();
            const is = now.version || now.describe || now.head || 'unknown';
            run.after = { version: now.version, describe: now.describe, head: now.head, label: is };
            run.moved = run.before.head !== run.after.head;
            run.needsRestart = run.moved || !!run.kitchenApplied;
            run.requirements = this.comfyRequirements();
            if (run.moved) invalidateNodePacks();
            else this._comfyFrom = null;
            await this._refreshScan(run);
            run.step = null;
            // Stopped by the admin: the killed updater exits non-zero, and that
            // is a cancel, not a failure with a cause to report — but it may
            // already have moved the install, so say where it landed.
            if (run.stopping) {
                run.status = 'cancelled';
                run.verdict = comfyStoppedVerdict({ before: run.before, after: run.after, moved: run.moved }) + kitchenNote(run);
                return;
            }
            if (code !== 0) {
                // It may have failed after it moved the install (it checks out master
                // first): the same question as a stop, and the same answer.
                run.status = 'failed';
                run.error = `the updater exited with code ${code} — read its output below before retrying. `
                    + (run.moved ? `It had already moved ComfyUI from ${where(run.before)} to ${where(run.after)}, which may be `
                        + 'an untagged commit rather than a release.' : `ComfyUI is still at ${where(run.after)}.`) + kitchenNote(run);
                return;
            }
            this._comfyFrom = null;
            run.status = 'done';
            // ★ Decided on the COMMIT, not the version string. master can move
            // without the version changing, and a release can be re-tagged —
            // the sha is what actually decides what runs.
            run.verdict = comfyVerdict({ before: run.before.label || was, after: is, moved: run.moved, restart: run.needsRestart }).text
                + (run.requirements.pending ? ' ⚠ Its Python packages could not all be installed: the updater runs pip itself and '
                    + 'does not say when that fails (read the output below). Press Run pip before serving.' : '')
                + kitchenNote(run);
            invalidateNodePacks();
        })().catch(e => { run.status = 'failed'; run.error = e.message; }).finally(() => this._dropNote());

        return { ok: true };
    }

    /**
     * ComfyUI's own dependency list, with the lines that would hurt named.
     *
     * ★ update.py runs `pip install -r` on it by itself whenever it differs from
     * `current_requirements.txt`, the copy it keeps of the last list it installed, and
     * swallows a failure (exit 0). So the two being different IS that failure, and the list
     * to install is ComfyUI's, not the copy: that one is the old list.
     */
    comfyRequirements() {
        const dir = this._updateDir();
        const own = this._root() && path.join(this._root(), 'requirements.txt');
        const read = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
        const list = dir && fs.existsSync(dir) && own ? read(own) : null;
        if (!list) return { exists: false, lines: [], risky: [], pending: false };
        const last = read(path.join(dir, 'current_requirements.txt'));
        return { ...readRequirements(this._root()), pending: !last || !last.equals(list) };
    }

    /**
     * pip against ComfyUI's own list, for when the updater's pip failed. Explicit, acknowledged.
     *
     * ⚠ This is the step that can take the whole rig out: on this install that
     * list asks for bare torch, which is pinned to 2.8.0+cu128 for Pixal3D and
     * TRELLIS2. Hence its own gate, naming the packages by name.
     */
    async updateComfyDeps({ acceptRisky = false } = {}) {
        const busy = this._busy();
        if (busy) return busy;
        const reqs = this.comfyRequirements();
        if (!reqs.exists) return { ok: false, error: 'this ComfyUI has no requirements.txt, or no update folder beside it' };
        if (reqs.risky.length && !acceptRisky) {
            return {
                ok: false,
                error: 'this list replaces packages the whole install shares: ' + reqs.risky.join(', ')
                    + '. torch here is deliberately held at 2.8.0+cu128 for some 3D cards and node packs '
                    + '(BLIP-3D, H3 Splat, Pixal3D, TRELLIS2). Say so explicitly to go ahead.',
                risky: reqs.risky,
            };
        }
        const py = this._python();
        if (!py) return { ok: false, error: "ComfyUI's python could not be found" };
        const run = this._begin('comfyui-deps', "ComfyUI's dependencies",
            'pip install -r requirements.txt');
        run.requirements = reqs;
        const list = path.join(this._root(), 'requirements.txt');
        (async () => {
            const code = await this._spawn(py,
                ['-s', '-m', 'pip', 'install', '-r', list],
                { cwd: this._updateDir(), timeout: PIP_TIMEOUT_MS, run });
            // What the vendor's updater does after its own pip: the next one then knows.
            if (code === 0) fs.copyFileSync(list, path.join(this._updateDir(), 'current_requirements.txt'));
            await this._reapplyKitchenFixes(py, run);
            run.needsRestart = true;
            if (run.stopping) {
                run.status = 'cancelled';
                run.verdict = `Stopped part-way: some packages may be installed and others not. Press Run pip again before serving.${kitchenNote(run)}`;
                return;
            }
            run.status = code === 0 ? 'done' : 'failed';
            if (code !== 0) run.error = `pip exited with code ${code}.${kitchenNote(run)}`;
            else {
                run.verdict = 'Dependencies installed. Restart ComfyUI, then render one heavy bundle '
                    + 'before trusting the rig — this step can move torch, and the failure that causes '
                    + 'is silent.' + kitchenNote(run);
            }
        })().catch(e => { run.status = 'failed'; run.error = e.message; }).finally(() => this._dropNote());
        return { ok: true };
    }

    // --------------------------------------------------------------- the packs

    /**
     * Every installed pack, and what updating it would mean.
     *
     * @param {object} [opts]
     * @param {boolean} [opts.fetch]  reach the remotes to learn what is behind
     * @param {string}  [opts.only]   just this folder
     */
    async packStates({ fetch: doFetch = false, only = null } = {}) {
        const cn = this._customNodes();
        if (!cn || !fs.existsSync(cn)) return { ok: false, error: 'no ComfyUI install is configured' };
        const packs = listInstalledPacks(this._root()).filter(p => !only || p.name === only);
        const out = [];
        for (const p of packs) {
            const dir = path.join(cn, p.name);
            const row = {
                name: p.name, isGit: p.isGit, remote: p.remote,
                hasRequirements: p.hasRequirements, disabled: p.disabled,
                head: null, subject: null, date: null, branch: null,
                dirty: [], untracked: 0,
                behind: null, incoming: [], fetched: false, gitRefused: false,
                // Why this pack cannot be updated from here, in words.
                blocked: null,
            };
            if (!p.isGit) {
                // ★ 24 of this rig's 45 packs arrived through ComfyUI-Manager,
                // which unpacks a copy rather than cloning. Offering them an
                // Update button would be offering something that cannot work.
                row.blocked = 'not a git clone — ComfyUI-Manager unpacked it as a copy, so there is no '
                    + 'remote to pull from. Re-installing it by URL is what makes it updatable.';
                out.push(row);
                continue;
            }
            row.head = this._gitSync(dir, ['rev-parse', '--short', 'HEAD']);
            if (row.head == null && this._gitRefusedDir === dir) {
                // Nothing else git says about this folder can be read, and a
                // fetch would fail the same way and read as an unreachable remote.
                // Flagged so a check counts it as refused, not unreachable.
                row.blocked = SAFE_DIRECTORY_FIX;
                row.gitRefused = true;
                out.push(row);
                continue;
            }
            row.subject = this._gitSync(dir, ['log', '-1', '--format=%s']);
            row.date = this._gitSync(dir, ['log', '-1', '--format=%ad', '--date=short']);
            row.branch = this._gitSync(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
            const w = this._worktree(dir);
            row.dirty = w.dirty;
            row.untracked = w.untracked;

            if (doFetch) {
                const log = [];
                const code = await this._spawnQuiet('git', ['-C', dir, 'fetch', 'origin'],
                    { cwd: dir, timeout: GIT_TIMEOUT_MS, log });
                row.fetched = code === 0;
                if (!row.fetched) {
                    row.blocked = 'could not reach its remote, so what is available is unknown';
                }
            }
            const upstream = this._upstream(dir);
            if (upstream) {
                const n = this._gitSync(dir, ['rev-list', '--count', `HEAD..${upstream}`]);
                row.behind = n == null ? null : Number(n);
                if (row.behind > 0) {
                    row.incoming = (this._gitSync(dir, ['log', '--format=%h %s', `HEAD..${upstream}`]) || '')
                        .split(/\r?\n/).filter(Boolean).slice(0, 12);
                }
            } else if (!row.blocked) {
                row.blocked = 'no upstream branch is tracked, so there is nothing to compare against';
            }
            // ★ Refused up front, and worded as a state rather than a fault:
            // this is the pack the owner develops in place, and uncommitted work
            // is what a working copy looks like.
            if (!row.blocked && row.dirty.length) {
                row.blocked = `it has uncommitted changes (${row.dirty.slice(0, 4).join(', ')}`
                    + `${row.dirty.length > 4 ? `, +${row.dirty.length - 4} more` : ''}) — commit or stash `
                    + 'them first. This is a working copy, and a pull must not decide that for you.';
            }
            // `git pull` has no branch to follow there, and always failed.
            if (!row.blocked && row.branch === 'HEAD') {
                row.blocked = 'it stands on one commit rather than on a branch, so there is nothing to pull onto. '
                    + 'Check its branch out by hand first, if it was not left there on purpose.';
            }
            out.push(row);
        }
        return { ok: true, packs: out };
    }

    /**
     * What is installed, from the filesystem alone — no git, no network.
     *
     * ★ This is what the page load gets. `packStates({fetch:false})` looked
     * cheap because it makes no network call, but it is ~6 git subprocesses per
     * pack and there are 44 here: measured at **3.1 s per request**, during
     * which the card rendered as nothing at all. So the route answers instantly
     * with what is installed and which of it is a real clone, and the per-pack
     * commit, dirty state and behind-count arrive with the check that was going
     * to touch the network anyway.
     */
    installedPacks() {
        const cn = this._customNodes();
        if (!cn || !fs.existsSync(cn)) return [];
        return listInstalledPacks(this._root()).map(p => ({
            name: p.name, isGit: p.isGit, remote: p.remote,
            hasRequirements: p.hasRequirements, disabled: p.disabled,
            head: null, subject: null, date: null, branch: null,
            dirty: [], untracked: 0, behind: null, incoming: [], fetched: false,
            blocked: p.isGit ? null
                : 'not a git clone — ComfyUI-Manager unpacked it as a copy, so there is no '
                  + 'remote to pull from. Re-installing it by URL is what makes it updatable.',
        }));
    }

    /**
     * The packs as they stand locally — no network, briefly cached.
     *
     * ★ Called on every page load, so the card can show WHAT IS INSTALLED and
     * which of it is updatable before anyone presses Check. The first cut
     * returned nothing here and the pack list only appeared after a check, which
     * made the whole feature invisible by default — reported by the owner as
     * "I don't see the feature to update node packs". Being unable to say
     * whether a pack is BEHIND without the network is not a reason to hide the
     * pack.
     *
     * Cached because it is ~6 git reads per pack and there are 44 of them here.
     */
    async localPackStates() {
        const now = this._now();
        if (this._localCache && (now - this._localCache.at) < 10000) return this._localCache.value;
        const out = await this.packStates({ fetch: false });
        this._localCache = { at: now, value: out };
        return out;
    }

    /** Fast-forward one pack. Never a merge, never over local work. */
    async updatePack(folder) {
        const busy = this._busy();
        if (busy) return busy;
        const cn = this._customNodes();
        if (!cn) return { ok: false, error: 'no ComfyUI install is configured' };
        // ★ The folder is matched against what is actually on disk rather than
        // path-joined from the request: this string would otherwise reach git as
        // a directory argument, straight from a browser.
        const known = listInstalledPacks(this._root()).find(p => p.name === folder);
        if (!known) return { ok: false, error: 'no such node pack' };
        if (!known.isGit) {
            return { ok: false, error: `custom_nodes/${folder} is not a git clone — there is nothing to pull from` };
        }
        const dir = path.join(cn, folder);
        // ★ Claim the slot BEFORE the fetch below. It takes seconds, and the
        // run slot is only taken by _begin after it — so a second Update (this
        // pack, another pack, or ComfyUI itself) used to pass _busy() inside
        // that window, and the two runs overwrote each other's status and
        // Stop could only reach the last child.
        this._claim = folder;
        this._claimStopped = false;
        let before;
        try {
            before = await this.packStates({ fetch: true, only: folder });
        } finally {
            this._claim = null;
        }
        if (this._claimStopped) return { ok: false, error: `Stopped before ${folder} was updated: nothing moved.` };
        const row = before.ok ? before.packs[0] : null;
        if (row?.blocked) return { ok: false, error: row.blocked };
        if (row && row.behind === 0) {
            return { ok: true, upToDate: true, verdict: `${folder} is already up to date, at ${row.head}.` };
        }

        const run = this._begin(`pack:${folder}`, folder, 'git pull --ff-only',
            { before: { head: row?.head, subject: row?.subject } });
        run.incoming = row?.incoming || [];
        const reqBefore = readRequirements(dir);

        (async () => {
            // --ff-only: a pack whose history has diverged is reported, never
            // merged. Nothing is resolved on someone else's behalf here.
            const code = await this._spawn('git', ['-C', dir, 'pull', '--ff-only'],
                { cwd: dir, timeout: GIT_TIMEOUT_MS, run });
            run.after = {
                head: this._gitSync(dir, ['rev-parse', '--short', 'HEAD']),
                subject: this._gitSync(dir, ['log', '-1', '--format=%s']),
            };
            await this._refreshScan(run);
            run.step = null;
            // A killed pull may still have moved HEAD: say where it is now, and
            // drop the cached list either way.
            if (run.stopping) {
                run.status = 'cancelled';
                run.moved = run.before.head !== run.after.head;
                run.needsRestart = run.moved;
                if (!run.after.head) {
                    // Unknown is not "did not move" — and restarting is the safe side.
                    run.verdict = `Stopped part-way, and where ${folder} now stands could not be read. `
                        + 'Read the output below and check the folder before restarting ComfyUI.';
                    invalidateNodePacks();
                    this._localCache = null;
                    return;
                }
                if (run.moved) {
                    const reqAfter = readRequirements(dir);
                    run.requirements = reqAfter;
                    run.requirementsChanged = reqBefore.lines.join('\n') !== reqAfter.lines.join('\n');
                    invalidateNodePacks();
                }
                run.verdict = run.moved
                    ? `Stopped part-way: ${folder} is now at ${run.after.head} (was ${run.before.head}). `
                        + 'Read the output below. ComfyUI must be restarted before it loads the new code.'
                        + (run.requirementsChanged
                            ? ' Its requirements.txt changed — read it before running pip.'
                            : '')
                    : `Stopped before anything moved — ${folder} is still at ${run.after.head}.`;
                this._localCache = null;
                return;
            }
            if (code !== 0) {
                // ★ Not "its history has diverged": that is one cause among
                // several (the remote unreachable, an untracked file in the way,
                // a timeout), and asserting it sent people looking for the
                // wrong thing. Say what is known.
                run.status = 'failed';
                run.error = `git pull --ff-only failed (exit ${code}) — read its output below. `
                    + (run.before.head && run.before.head === run.after.head
                        ? `The pack is still at ${run.after.head}. ` : '')
                    + 'A diverged history is never merged here; that one is for a person to resolve.';
                return;
            }
            const reqAfter = readRequirements(dir);
            run.status = 'done';
            run.moved = run.before.head !== run.after.head;
            run.needsRestart = run.moved;
            run.requirements = reqAfter;
            run.requirementsChanged = reqBefore.lines.join('\n') !== reqAfter.lines.join('\n');
            run.verdict = run.moved
                ? `${folder} updated ${run.before.head} → ${run.after.head}. ComfyUI must be `
                    + 'restarted before it loads the new code.'
                    + (run.requirementsChanged
                        ? ' Its requirements.txt changed — read it before running pip.'
                        : '')
                : `${folder} did not move; it was already at ${run.after.head}.`;
            invalidateNodePacks();
            this._localCache = null;
        })().catch(e => { run.status = 'failed'; run.error = e.message; }).finally(() => this._dropNote());

        return { ok: true };
    }

    // ---------------------------------------------------------------- plumbing

    _busy() {
        if (this._run && this._run.status === 'running') {
            return { ok: false, error: `${this._run.label} is already being updated` };
        }
        if (this._claim) {
            return { ok: false, error: `${this._claim} is being checked against its remote before it updates` };
        }
        // ⚠ An update changes what the next prompt runs and is not live until
        // ComfyUI restarts. Neither belongs in the middle of a class.
        if (this._mode() !== 'admin') {
            return {
                ok: false,
                error: 'This machine is serving students. An update changes what the next job runs and '
                    + 'needs a ComfyUI restart to take effect, so run it from admin mode — Stop serving '
                    + 'first.',
            };
        }
        const held = this._blocker();
        return held ? { ok: false, error: held } : null;
    }

    _begin(key, label, step, over = {}) {
        this._run = {
            key, label, step, status: 'running', stopping: false,
            startedAt: new Date().toISOString(),
            output: [], error: null, verdict: null,
            before: null, after: null, incoming: [], moved: false,
            needsRestart: false, requirements: null, requirementsChanged: false,
            ...over,
        };
        if (this._run.status === 'running') this._writeNote(this._run);
        return this._run;
    }

    stop() {
        const run = this._run;
        // The fetch before a pack's update is not a run yet, but Update answers
        // "being checked against its remote" meanwhile, so Stop must reach it.
        if (this._claim) { this._claimStopped = true; endTree(this._quiet); return { ok: true }; }
        if (!run || run.status !== 'running') return { ok: false, error: 'nothing is running' };
        endTree(this._child);
        // ★ The status stays 'running' until the child has really exited: the
        // run's own block then reads where the install landed and sets
        // 'cancelled' together with that. Flipping it here made the panel stop
        // polling before the after-state existed, so a stop that had already
        // moved HEAD read as just "cancelled", with no restart warning.
        run.stopping = true;
        run.step = 'stopping — waiting for it to exit';
        return { ok: true };
    }

    forget() {
        if (this._run && this._run.status === 'running') return { ok: false, error: 'it is still running' };
        this._run = null;
        this._dropNote();
        return { ok: true };
    }

    /**
     * A short git read. Returns trimmed stdout, or null when git says no.
     * `_gitRefusedDir` is set to `cwd` when this read was refused over folder
     * ownership, and cleared by any other outcome, so the caller can tell that
     * case from an ordinary null on the very next line.
     */
    _gitSync(cwd, args) {
        this._gitRefusedDir = null;
        try {
            return execFileSync('git', ['-C', cwd, ...args], {
                encoding: 'utf8', timeout: 20000, windowsHide: true,
                // GIT_OPTIONAL_LOCKS=0 so a read never takes a lock in a repo
                // ComfyUI-Manager might be touching at the same moment.
                env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
            }).trim() || null;
        } catch (e) {
            if (isOwnershipRefusal(e && e.stderr)) this._gitRefusedDir = cwd;
            return null;
        }
    }

    /**
     * Tracked edits (by name) and the number of untracked files.
     *
     * ★ NOT parsed from `git status --porcelain`. Its first two columns are
     * the status code and the common case has a LEADING SPACE (" M nodes.py"),
     * so trimming the output — which every other read here wants — silently
     * shifts the filename and " M seed.txt" comes back as "eed.txt". These two
     * commands emit bare paths, so there is no column to lose. Found by the
     * test, not by reading it.
     */
    _worktree(dir) {
        const changed = this._gitSync(dir, ['diff', '--name-only', 'HEAD']);
        const others = this._gitSync(dir, ['ls-files', '--others', '--exclude-standard']);
        const clean = (t) => (t || '').split('\n').map(l => l.trim()).filter(Boolean);
        return { dirty: clean(changed), untracked: clean(others).length };
    }

    /** A spawn whose output goes to a throwaway array rather than the run log. */
    /**
     * pip reinstalls comfy-kitchen whenever ComfyUI's pin moves, and that drops
     * the local fixes (Qwen 3.5 prompt improvers, RelayVSR on square videos). The
     * Maintenance button exists, but a button nobody remembers after an update is
     * not a guard: this runs the same script at the moment of the update. It is
     * idempotent and refuses loudly when kitchen changed; a failure is written
     * into the run (run.kitchenFixes, the verdict), never a failed update.
     */
    async _reapplyKitchenFixes(py, run) {
        run.step = 're-applying the comfy-kitchen fixes';
        run.output.push('--- re-applying the comfy-kitchen fixes (tools/maintenance/fix_comfy_kitchen.py)');
        const code = await this._spawn(py, ['-s', KITCHEN_FIX],
            { cwd: path.dirname(KITCHEN_FIX), timeout: KITCHEN_FIX_TIMEOUT_MS, run });
        run.kitchenFixes = code === 0 ? 'ok' : 'failed';
        // The script's tally line, e.g. '2 applied, 0 already in place, ...': a fix
        // written now needs a ComfyUI restart even when the update itself moved nothing.
        // Read from the tail: run.output is capped and trimmed from the front, so an
        // index taken before the spawn can point past the script's own lines.
        const tally = run.output.slice(-40).filter(l => /^\d+ applied, \d+ already in place/.test(l)).pop() || '';
        run.kitchenApplied = /^[1-9]\d* applied,/.test(tally);
        run.step = null;
        return code;
    }

    _spawnQuiet(cmd, args, { cwd, timeout, log }) {
        return this._spawn(cmd, args, { cwd, timeout, run: { output: log }, keepChild: false });
    }

    _spawn(cmd, args, { cwd, timeout, run, keepChild = true }) {
        return new Promise((resolve) => {
            let child;
            try {
                child = spawn(cmd, args, {
                    cwd,
                    // utf-8 for the reason the maintenance runner needs it too:
                    // Windows drops to cp1252 the moment stdout is a pipe, and
                    // both git and these scripts print characters it cannot
                    // encode — so a captured run dies where the same command
                    // works by hand.
                    env: {
                        ...process.env,
                        PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1',
                        GIT_TERMINAL_PROMPT: '0',
                    },
                    windowsHide: true,
                });
            } catch (e) {
                run.output.push(`could not start ${cmd}: ${e.message}`);
                return resolve(1);
            }
            if (keepChild) this._child = child; else this._quiet = child;
            const timer = setTimeout(() => {
                run.output.push(`timed out after ${Math.round(timeout / 60000)} min`);
                endTree(child);
            }, timeout);
            const feed = (buf) => {
                for (const line of buf.toString('utf8').split(/\r?\n/)) {
                    if (line.trim()) {
                        run.output.push(line);
                        if (run.output.length > 400) run.output.splice(0, run.output.length - 400);
                    }
                }
            };
            child.stdout.on('data', feed);
            child.stderr.on('data', feed);
            // Only clear the handle if it is still ours: a stopped child that
            // closes late must not orphan the next run's child from Stop.
            const release = () => { if (keepChild && this._child === child) this._child = null; };
            child.on('error', (e) => {
                clearTimeout(timer);
                run.output.push(`${cmd} failed to start: ${e.message}`);
                release();
                resolve(1);
            });
            whenEnded(child, (code) => {
                clearTimeout(timer);
                release();
                resolve(code);
            });
        });
    }

    _upstream(dir) {
        const u = this._gitSync(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
        if (u) return u;
        // A `--depth 1` clone whose default branch was never checked out by name
        // still has origin/HEAD to compare against.
        return this._gitSync(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    }
}

module.exports = { Updater, tagRank, newestTag, comfyVerdict, comfyStoppedVerdict };
