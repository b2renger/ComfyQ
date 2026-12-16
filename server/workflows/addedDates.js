// When each workflow bundle was added, for the admin library's "Newest first" /
// "Oldest first" sort (owner, 2026-12-16).
//
// ★ The date comes from git: the commit that first added `<id>/<id>.meta.json`.
// It is the same on every clone and every machine. A folder's own dates are not:
// copying the portable drive or cloning the repo gives every bundle the day of the
// copy. A bundle git does not know yet (new, not committed) falls back to its
// meta file's creation time, and says so (`from: 'file'`), so a guess is never
// shown as a fact. ★ `--no-renames`: with rename detection, git reported 19
// bundles as RENAMES of older, similar meta files (a card copied from another)
// and never as added, so they fell back to file dates. Without it, a bundle
// counts from the day it got its current id, whatever git thinks it resembles.
//
// git refuses a repository whose folder belongs to another Windows user ("dubious
// ownership"), which is every rig but the one that set up the drive. Only the
// command line or the global config can lift that, never the repo itself, so this
// read-only call passes `-c safe.directory=*`. If git is missing or fails anyway,
// every bundle falls back to its file date: the sort still works, less exactly.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// `git log --diff-filter=A --format=%x00%at --name-only` → Map<id, unix seconds>,
// keeping the OLDEST add of each id (a bundle deleted and re-added keeps its first).
function parseGitLog(text, relDir) {
    const prefix = relDir ? relDir.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : '';
    const out = new Map();
    let ts = null;
    for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('\0')) { ts = Number(line.slice(1)); continue; }
        if (!Number.isFinite(ts) || !line.startsWith(prefix)) continue;
        const m = /^([^/]+)\/\1\.meta\.json$/.exec(line.slice(prefix.length));
        if (!m) continue;
        const prev = out.get(m[1]);
        if (prev == null || ts < prev) out.set(m[1], ts);
    }
    return out;
}

function gitRoot(dir, run) {
    return run(['rev-parse', '--show-toplevel'], dir).trim();
}

function defaultRun(args, cwd) {
    return execFileSync('git', ['-c', 'safe.directory=*', ...args], {
        cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: 30000,
    });
}

class AddedDates {
    // run(args, cwd) -> stdout: injectable so tests never call git.
    constructor(workflowsDir, { run = defaultRun, now = Date.now, recheckMs = 15000 } = {}) {
        this.dir = workflowsDir;
        this.run = run;
        this.now = now;
        this.recheckMs = recheckMs;
        this.checkedAt = 0;
        this.cache = null;      // { head, dates: Map }
        this.error = null;
    }

    _head() {
        try { return this.run(['rev-parse', 'HEAD'], this.dir).trim(); } catch { return null; }
    }

    // Map<id, unix seconds> from git, recomputed only when HEAD moves. HEAD itself
    // is asked at most every recheckMs: a listing reads every card's date.
    _gitDates() {
        if (this.cache && this.now() - this.checkedAt < this.recheckMs) return this.cache.dates;
        this.checkedAt = this.now();
        const head = this._head();
        if (head && this.cache?.head === head) return this.cache.dates;
        try {
            const root = gitRoot(this.dir, this.run);
            const rel = path.relative(root, this.dir).replace(/\\/g, '/');
            const text = this.run(['log', '--no-renames', '--diff-filter=A', '--format=%x00%at', '--name-only', '--',
                `${rel ? rel + '/' : ''}*/*.meta.json`], root);
            const dates = parseGitLog(text, rel);
            this.cache = { head, dates };
            this.error = null;
            return dates;
        } catch (e) {
            if (!this.error) console.warn(`[AddedDates] git unavailable, using file dates: ${String(e.message).split('\n')[0]}`);
            this.error = e.message;
            this.cache = { head, dates: new Map() };
            return this.cache.dates;
        }
    }

    // { at: ISO string, from: 'git' | 'file' } or null.
    get(id) {
        const ts = this._gitDates().get(id);
        if (ts != null) return { at: new Date(ts * 1000).toISOString(), from: 'git' };
        try {
            const st = fs.statSync(path.join(this.dir, id, `${id}.meta.json`));
            const ms = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs;
            return { at: new Date(ms).toISOString(), from: 'file' };
        } catch {
            return null;
        }
    }
}

module.exports = { AddedDates, parseGitLog };
