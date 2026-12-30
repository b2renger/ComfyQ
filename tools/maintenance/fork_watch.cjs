#!/usr/bin/env node
/**
 * fork_watch — is each fork (or fix pack) ComfyQ keeps for portability still needed?
 *
 *   node tools/maintenance/fork_watch.cjs [--no-fetch]
 *
 * Reads tools/maintenance/fork-watch.json (human version: docs/forks.md). For every change a
 * pack carries, it searches for the signals that an official, portable way now exists:
 *   - where "comfy":          ComfyUI's INSTALLED release (HEAD) and ComfyUI master (origin/master);
 *   - where "upstream":       the upstream pack's default branch (contents);
 *   - where "upstream-files": the upstream pack's file list.
 * A signal is a pattern that appears (or, with expect "absent", disappears). It also lists the
 * upstream commits our fork has not merged.
 *
 * Reads only, apart from `git fetch` (ComfyUI's origin master and tags, each pack's upstream);
 * --no-fetch searches what is already fetched. Run every night by docs/nightly-update.md step 1.
 *
 * ★ A search that cannot run must not look like a search that found nothing: ComfyUI is first
 * searched for a control class every release has, and each upstream for a control of its own.
 * A failed control, fetch or search makes the result UNKNOWN.
 *
 * Exit: 0 nothing new · 2 a signal fired (something to test, see docs/forks.md) · 1 some check
 * could not run (results incomplete; also when a signal fired). Usage errors exit 64.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const KNOWN = ['--no-fetch'];

function parseArgs(argv) {
    const bad = argv.filter(a => !KNOWN.includes(a));
    if (bad.length) return { error: `unknown argument(s): ${bad.join(' ')}` };
    return { fetch: !argv.includes('--no-fetch') };
}

// → true (matched), false (searched, no match), null (could not search: bad ref, git error,
// or a path that is not there any more: git finds nothing in it and calls that a clean search).
function gitGrep(dir, ref, pattern, paths) {
    const r = spawnSync('git', ['-C', dir, 'grep', '-q', '-I', '-P', '-e', pattern, ref, '--', ...(paths || [])],
        { encoding: 'utf8', timeout: 60000 });
    if (r.status === 0) return true;
    if (r.status !== 1 || String(r.stderr || '').trim()) return null;
    const there = (p) => spawnSync('git', ['-C', dir, 'cat-file', '-e', `${ref}:${p.replace(/\/$/, '')}`], { timeout: 60000 }).status === 0;
    return (paths || []).filter(p => !/[*?[]|^:/.test(p)).every(there) ? false : null;      // a glob names no one file
}

function gitFiles(dir, ref, pattern) {
    const r = spawnSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', ref], { encoding: 'utf8', timeout: 60000, maxBuffer: 64 << 20 });
    if (r.status !== 0) return null;
    const rx = new RegExp(pattern, 'm');
    return r.stdout.split(/\r?\n/).some(f => f && rx.test(f));
}

function git(dir, args, timeout = 180000) {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout });
    return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || r.error || '').trim() };
}

// By the address in the watch list, not by a remote called "upstream": a pack cloned by
// the admin panel has only its origin, and the watch then answered UNKNOWN for ever.
function fetchUpstream(dir, pack) {
    const branch = pack.upstreamRef.split('/').slice(1).join('/');
    return git(dir, ['fetch', '-q', '--no-tags', pack.upstream, `+refs/heads/${branch}:refs/remotes/${pack.upstreamRef}`]);
}

// What one signal means, from where its pattern was found. `found` maps a place to true/false/null.
// expect "present" (default): finding it is the signal. expect "absent": losing it is.
function evaluate(signal, found) {
    const places = Object.keys(found);
    if (places.some(p => found[p] === null)) return { state: 'unknown', where: places.filter(p => found[p] === null) };
    const hit = (p) => (signal.expect === 'absent' ? found[p] === false : found[p] === true);
    if (signal.where === 'comfy') {
        if (hit('release')) return { state: 'signal', where: ['release'] };
        if (hit('master')) return { state: 'coming', where: ['master'] };
        return { state: 'quiet', where: [] };
    }
    return hit('upstream') ? { state: 'signal', where: ['upstream'] } : { state: 'quiet', where: [] };
}

function exitCode(results) {
    const unknown = results.some(r => r.state === 'unknown');
    const signal = results.some(r => r.state === 'signal' || r.state === 'coming');
    return unknown ? 1 : signal ? 2 : 0;
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.error) {
        console.error(`${args.error}\nUsage: node tools/maintenance/fork_watch.cjs [--no-fetch]`);
        process.exit(64);
    }
    const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'config.json'), 'utf8'));
    const COMFY = cfg.comfy_ui.root_path;
    const watch = JSON.parse(fs.readFileSync(path.join(__dirname, 'fork-watch.json'), 'utf8'));
    const results = [];
    const say = (s) => console.log(s);

    // ComfyUI: the installed release and master.
    if (args.fetch) {
        const f = git(COMFY, ['fetch', '-q', '--tags', 'origin', 'master']);
        if (!f.ok) say(`UNKNOWN  ComfyUI: fetch failed (${f.err.split('\n')[0]}); searching what was fetched before`), results.push({ state: 'unknown' });
    }
    const tag = git(COMFY, ['describe', '--tags', 'HEAD']).out || 'HEAD';
    const ahead = git(COMFY, ['rev-list', '--count', 'HEAD..origin/master']).out;
    say(`ComfyUI  installed ${tag}; master ${ahead || '?'} commits ahead`);
    const ctl = watch.comfyControl;
    const ctlOk = [gitGrep(COMFY, 'HEAD', ctl.pattern, ctl.paths), gitGrep(COMFY, 'origin/master', ctl.pattern, ctl.paths)];
    if (ctlOk.some(v => v !== true)) {
        say(`UNKNOWN  ComfyUI: the control pattern was not found (${ctl.pattern}); the search is broken, so no ComfyUI signal can be trusted`);
        results.push({ state: 'unknown' });
    }
    const comfyUsable = ctlOk.every(v => v === true);

    for (const pack of watch.packs) {
        const dir = path.join(COMFY, pack.dir);
        say(`\n== ${pack.name} (${pack.kind}, pinned ${pack.pinned}) ${pack.fork}`);
        if (!fs.existsSync(dir)) { say(`UNKNOWN  not installed at ${pack.dir}`); results.push({ state: 'unknown' }); continue; }
        const head = git(dir, ['rev-parse', '--short', 'HEAD']).out;
        if (head && pack.pinned && !head.startsWith(pack.pinned) && !pack.pinned.startsWith(head)) say(`NOTE     installed at ${head}, the watch list pins ${pack.pinned}`);

        let upstreamUsable = false;
        if (pack.upstream) {
            if (args.fetch) {
                const f = fetchUpstream(dir, pack);
                if (!f.ok) say(`UNKNOWN  upstream fetch failed (${f.err.split('\n')[0]})`), results.push({ state: 'unknown' });
            }
            const c = pack.upstreamControl;
            upstreamUsable = gitGrep(dir, pack.upstreamRef, c.pattern, c.paths) === true;
            if (!upstreamUsable) { say(`UNKNOWN  upstream control not found at ${pack.upstreamRef} (${c.pattern}): upstream searches skipped`); results.push({ state: 'unknown' }); }
            const fresh = git(dir, ['log', '--oneline', '--no-decorate', `HEAD..${pack.upstreamRef}`]);
            if (fresh.ok && fresh.out) say(`NOTE     upstream commits not merged into our fork:\n${fresh.out.split('\n').map(l => '           ' + l).join('\n')}`);
        }

        for (const change of pack.changes) {
            for (const s of change.signals) {
                let found;
                if (s.where === 'comfy') {
                    if (!comfyUsable) found = { release: null, master: null };
                    else found = { release: gitGrep(COMFY, 'HEAD', s.pattern, s.paths), master: gitGrep(COMFY, 'origin/master', s.pattern, s.paths) };
                } else if (!upstreamUsable) {
                    found = { upstream: null };
                } else if (s.where === 'upstream-files') {
                    found = { upstream: gitFiles(dir, pack.upstreamRef, s.pattern) };
                } else {
                    found = { upstream: gitGrep(dir, pack.upstreamRef, s.pattern, s.paths) };
                }
                const v = evaluate(s, found);
                results.push(v);
                const label = { signal: 'SIGNAL  ', coming: 'COMING  ', quiet: 'quiet   ', unknown: 'UNKNOWN ' }[v.state];
                const at = v.state === 'signal' ? (s.where === 'comfy' ? ` in ${tag}` : ` upstream`) : v.state === 'coming' ? ' on ComfyUI master, not in a release yet' : '';
                say(` ${label}${s.means}${at}${v.state === 'unknown' ? ` (could not search ${v.where.join(', ')})` : ''}`);
                if (v.state === 'signal' || v.state === 'coming') say(`           for: ${change.what}`);
            }
        }
    }
    const code = exitCode(results);
    say(`\n${code === 0 ? 'Every fork is still needed: no official way yet.' : code === 2 ? 'A signal fired: test the official way (docs/forks.md says how), switch once it is in a stable release and works.' : 'Some checks could not run: the result is incomplete.'}`);
    process.exit(code);
}

if (require.main === module) main();
module.exports = { parseArgs, evaluate, exitCode, gitGrep, gitFiles, fetchUpstream };
