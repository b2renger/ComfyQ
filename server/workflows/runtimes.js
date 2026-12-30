// What a card measured, on each graphics card it was measured on.
//
// One file per graphics card, `<id>.<gpu>.runtime.json`: two kinds of machine never
// write the same tracked file, so neither overwrites the other's figures and a
// `git pull` has nothing to refuse. Everything that lists a bundle's files goes by the
// `.runtime.json` ending (modelUsage.js, prune-models.ps1, the README's git checkout).
// A plain `<id>.runtime.json`, from before 2026-12-31, still counts: its `gpu` says
// which graphics card it is for.

const fs = require('fs');
const path = require('path');

// "NVIDIA GeForce RTX 5090 : cudaMallocAsync" (ComfyUI) and "NVIDIA GeForce RTX 5090"
// (the machine's own detection) are one graphics card, "RTX 5090".
const gpuLabel = (name) => String(name || '').split(' : ')[0]
    .replace(/^Unknown GPU$/i, '')
    .replace(/\b(NVIDIA|GeForce|Blackwell|Workstation Edition)\b/gi, '')
    .replace(/\s+/g, ' ').trim();
const gpuKey = (name) => gpuLabel(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const runtimeName = (id, gpu) => [id, gpuKey(gpu), 'runtime.json'].filter(Boolean).join('.');

/** The bundle's runtime files, as paths. */
function runtimeFiles(folder, id) {
    try {
        return fs.readdirSync(folder).filter(f => f.startsWith(`${id}.`) && f.endsWith('.runtime.json')).sort().map(f => path.join(folder, f));
    } catch { return []; }
}

/** Every record of a bundle, the newest first, one for each graphics card. */
function readRuntimes(folder, id) {
    const byGpu = new Map();
    for (const file of runtimeFiles(folder, id)) {
        let rt;
        try { rt = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
        if (!rt || typeof rt !== 'object') continue;
        const key = gpuKey(rt.gpu), other = byGpu.get(key);
        // `<id>.<gpu>.` sorts before the plain `<id>.runtime.json` or after it: the newer
        // record wins, and the named file when they are the same age.
        const named = path.basename(file) === runtimeName(id, rt.gpu) && key !== '';
        if (!other || at(rt) > at(other) || (at(rt) === at(other) && named)) byGpu.set(key, rt);
    }
    return [...byGpu.values()].sort((a, b) => at(b) - at(a) || gpuKey(a.gpu).localeCompare(gpuKey(b.gpu)));
}
const at = (rt) => Date.parse(rt.calibratedAt) || 0;

/** The record made on `gpu`, or null. */
const recordFor = (records, gpu) => (records || []).find(r => gpuKey(r.gpu) === gpuKey(gpu)) || null;

/**
 * Which figures this machine goes by.
 *
 * The TIME is this graphics card's own, or the newest one there is. The MEMORY is the
 * highest of every machine's, on today's graph: a peak depends on the input and on what
 * was on the card, and lane admission must not take a lucky low one. One card read
 * 22.6 GB on a 5090 and 27.1 on the PRO 6000 held to a 5090's room.
 *
 * A record with no time holds only that: what a run at other settings needed, on a
 * graphics card the card itself was never timed on (LibrarySweep).
 */
function resolveRuntimes(records, gpu, graph) {
    const timed = records.filter(r => r.estimatedDurationSec);
    const own = gpuKey(gpu) ? recordFor(timed, gpu) : null;
    const changed = (r) => !!r.vramGraph && r.vramGraph !== graph;
    const measured = records.filter(r => r.vramPeakGb);
    const current = measured.filter(r => !changed(r));
    const peakOf = current.length ? current : measured;
    const runtime = own || timed[0] || null;
    return {
        runtime,
        here: !!own,
        vramPeakGb: peakOf.length ? Math.max(...peakOf.map(r => r.vramPeakGb)) : null,
        graphChanged: peakOf.length ? !current.length : !!runtime && changed(runtime),
        // What a page lists: one row for each graphics card, this machine's first.
        rows: records.map(r => ({
            gpu: gpuLabel(r.gpu) || null,
            here: !!gpuKey(gpu) && gpuKey(r.gpu) === gpuKey(gpu),
            durationSec: r.estimatedDurationSec || null,
            coldDurationSec: r.coldDurationSec || null,
            vramPeakGb: r.vramPeakGb || null,
            calibratedAt: r.calibratedAt || null,
            graphChanged: changed(r),
            otherInputs: r.otherInputs === true,
        })).sort((a, b) => b.here - a.here),
    };
}

module.exports = { gpuLabel, gpuKey, runtimeName, runtimeFiles, readRuntimes, recordFor, resolveRuntimes };
