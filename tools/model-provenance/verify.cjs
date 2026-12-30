#!/usr/bin/env node
// HEAD-check every requirements.models[].url / .source in the library.
//
// Worth doing rather than trusting the harvest: the links come from notes
// written when a template was published, and a repo can be renamed, a file
// re-pathed, or a model gated after the fact. A committed link that 404s is
// worse than no link, because the download button it feeds looks usable.
//
// Classification matters as much as the check:
//   ok      2xx/3xx -- the file is there
//   gated   HuggingFace refuses and says "GatedRepo": the REPO exists, and an
//                      accepted licence plus a token are needed. ★ It does NOT
//                      prove this particular path is right: every path inside a
//                      gated repo gets the same answer, so a wrong filename there
//                      looks identical to a correct one. Never demoted, but never
//                      taken as confirmation either.
//   norepo  401 without that word -- HuggingFace has no such repo, or it is
//                      private: renamed or removed. Listed, never dropped by
//                      --fix: find where it went.
//   missing 404     -- wrong. With --fix, a url is dropped (its source is kept)
//                      and a bad source is dropped and reported loudly.
//   error   network/timeout -- concludes nothing, so nothing is changed.
//
// Usage: node verify.cjs [--fix] [--only <substring>]
// Exit code: 0 no dead link (or --fix dropped them), 1 a link is missing or its repo is
// gone, 2 nothing could be checked (no network) or an unknown argument.
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { refusal } = require('./hfRefusal.cjs');

const WF = path.resolve(__dirname, '..', '..', 'workflows');
let args;
try {
    args = parseArgs({ options: { fix: { type: 'boolean' }, only: { type: 'string' } } }).values;
    if (args.only === '') throw new Error('--only needs some text to look for in the links');
} catch (e) {
    console.error(`${e.message}\nusage: node verify.cjs [--fix] [--only <substring>]`);
    process.exit(2);
}
const FIX = !!args.fix;
const ONLY = args.only || null;
const CONCURRENCY = 8;
const TIMEOUT_MS = 20000;
// HuggingFace starts answering 429 well before a full run (~180 HEADs) is done.
const RETRY_WAIT_MS = 30000;

const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// url -> [{ bundle, file, field }]
const uses = new Map();
const metas = [];
for (const id of fs.readdirSync(WF)) {
    const dir = path.join(WF, id);
    if (id.startsWith('_') || !fs.statSync(dir).isDirectory()) continue;
    const mp = path.join(dir, `${id}.meta.json`);
    const meta = read(mp);
    if (!meta) continue;
    metas.push({ id, mp, meta });
    for (const m of (meta.requirements?.models || [])) {
        for (const field of ['url', 'source']) {
            const u = m[field];
            if (!u) continue;
            if (ONLY && !u.includes(ONLY)) continue;
            if (!uses.has(u)) uses.set(u, []);
            uses.get(u).push({ bundle: id, file: m.file, field });
        }
    }
}

const targets = [...uses.keys()];
console.log(`${targets.length} distinct links across ${metas.length} bundles — checking…\n`);

async function check(url) {
    try {
        // HEAD is enough and downloads nothing; HuggingFace answers /resolve
        // with a redirect to its CDN, which fetch follows.
        const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
        const size = res.headers.get('content-length');
        if (res.status === 401 || res.status === 403) return { kind: refusal(url, res) || 'error', status: res.status };
        if (res.status === 404) return { kind: 'missing', status: 404 };
        if (res.status === 429) return { kind: 'limited', status: 429 };
        if (res.ok) return { kind: 'ok', status: res.status, gb: size ? +(size / 1024 ** 3).toFixed(2) : null };
        return { kind: 'error', status: res.status };
    } catch (e) {
        return { kind: 'error', status: e.name === 'TimeoutError' ? 'timeout' : (e.message || '').slice(0, 60) };
    }
}

async function sweep(urls, results) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, urls.length) }, async () => {
        while (i < urls.length) {
            const url = urls[i++];
            results.set(url, await check(url));
        }
    }));
}

(async () => {
    const results = new Map();
    await sweep(targets, results);

    // ★ Checking the whole library is ~180 requests, which HuggingFace
    // rate-limits partway through. A 429 concludes nothing, so back off once
    // and ask again rather than reporting a healthy link as broken.
    const limited = [...results].filter(([, r]) => r.kind === 'limited').map(([u]) => u);
    if (limited.length) {
        console.log(`rate-limited on ${limited.length} link(s) — backing off ${RETRY_WAIT_MS / 1000}s and retrying those…\n`);
        await new Promise(r => setTimeout(r, RETRY_WAIT_MS));
        await sweep(limited, results);
    }

    const by = { ok: [], gated: [], norepo: [], missing: [], limited: [], error: [] };
    for (const [url, r] of results) by[r.kind].push([url, r]);

    console.log(`ok        ${by.ok.length}`);
    console.log(`gated     ${by.gated.length}   (gated repo: needs a licence + token; the path is NOT confirmed)`);
    console.log(`norepo    ${by.norepo.length}   (HuggingFace has no such repo, or it is private: find where it went)`);
    console.log(`missing   ${by.missing.length}`);
    console.log(`limited   ${by.limited.length}   (429 even after a retry — re-run later)`);
    console.log(`error     ${by.error.length}   (inconclusive, nothing changed)`);

    for (const label of ['gated', 'norepo', 'missing', 'limited', 'error']) {
        if (!by[label].length) continue;
        console.log(`\n${label.toUpperCase()}:`);
        for (const [url, r] of by[label]) {
            const u = uses.get(url);
            console.log(`   [${r.status}] ${url}`);
            console.log(`        used by ${u.length} entr${u.length > 1 ? 'ies' : 'y'}, e.g. ${u[0].bundle} / ${u[0].file} (${u[0].field})`);
        }
    }

    if (targets.length && by.error.length + by.limited.length === targets.length) {
        console.error('\nNo link could be checked: is this machine on the network?');
        process.exit(2);
    }
    if (!FIX) {
        const bad = by.missing.length;
        console.log(`\n${bad ? `pass --fix to drop the ${bad} dead link(s)` : 'nothing for --fix to drop'} — read-only run`);
        process.exit(bad || by.norepo.length ? 1 : 0);
    }

    let dropped = 0, files = 0;
    const deadSet = new Set(by.missing.map(([u]) => u));
    for (const { mp, meta } of metas) {
        let touched = false;
        for (const m of (meta.requirements?.models || [])) {
            for (const field of ['url', 'source']) {
                if (m[field] && deadSet.has(m[field])) {
                    delete m[field];
                    dropped++;
                    touched = true;
                }
            }
        }
        if (touched) { files++; fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n'); }
    }
    // ★ Remember them, or the next harvest re-adds each one from the very note
    // that was wrong in the first place — the two tools would fight for ever.
    if (deadSet.size) {
        const dp = path.join(__dirname, 'dead-links.json');
        const prev = (read(dp) || {}).dead || [];
        const merged = [...new Set([...prev, ...deadSet])].sort();
        fs.writeFileSync(dp, JSON.stringify({
            _README: 'Links proved dead (404) by verify.cjs. harvest.cjs will not re-add these, however they appear in a workflow note. Delete an entry to let it be tried again.',
            dead: merged,
        }, null, 2) + '\n');
        console.log(`recorded ${deadSet.size} dead link(s) in dead-links.json (${merged.length} total)`);
    }
    console.log(`\ndropped ${dropped} dead link(s) from ${files} meta file(s)`);
    process.exit(by.norepo.length ? 1 : 0);
})();
