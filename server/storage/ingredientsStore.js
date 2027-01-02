const fs = require('fs');
const path = require('path');
const { isSeedParam } = require('../benchmark/benchmarkService');
const { splitMaskFile } = require('../media/maskPng');

// Durable per-job "ingredients" store.
//
// When a job completes we copy its imported media + a settings.json snapshot
// here, so the exact inputs + parameters (including the seed) can be downloaded
// and re-used later — even after the machine switches to a DIFFERENT workflow
// (the in-app "Use these settings" recall can't do that, because the booking
// form's parameter_map has changed and the keys no longer line up).
//
// This lives OUTSIDE the ComfyUI input dir, so the input sweep
// (InputUploader.sweepStale: `input/comfyq__*` after 30 min, `input/comfyq_chain__*`
// after 24 h) never deletes it. Deleting the job removes it (jobCleanup). It is keyed by job id: <root>/comfyq_ingredients/<jobId>/{settings.json,
// README.txt, media/*}.

function baseDir(comfyConfig) {
    return path.resolve(comfyConfig.root_path, 'comfyq_ingredients');
}
function jobDir(comfyConfig, jobId) {
    return path.join(baseDir(comfyConfig), jobId);
}
function inputDir(comfyConfig) {
    return path.resolve(comfyConfig.root_path, 'input');
}

// The server's seed rule (benchmarkService.isSeedParam), key only: a job record
// carries keys, not fields. `seed` is the last word, then only node-id numbers
// (`seed_7`, `ksampler_seed_3`). The old "ends in seed" test missed those, so
// the settings.json seed block came out empty on almost every bundle.
function isSeedKey(key) {
    return isSeedParam({ key });
}

function sanitizeName(name) {
    return String(name || 'file')
        .replace(/[/\\]/g, '_')
        .replace(/[^a-zA-Z0-9._ -]/g, '_')
        .slice(0, 120) || 'file';
}

// Recover the original upload name from a stored input filename:
//   comfyq_session__<ts>_<rand>__<orig>   (the /upload route — the normal path)
//   comfyq__<jobId8>__<orig>              (the per-run / bench copy)
function originalFromUpload(v) {
    const s = String(v || '');
    let m = s.match(/^comfyq_session__\d+_\d+__(.+)$/);
    if (m) return m[1];
    m = s.match(/^comfyq__[^_]+__(.+)$/);
    if (m) return m[1];
    const p = s.split('__');
    return p[p.length - 1];
}

// The imported media a job references. PRIMARY source is paramValues — the
// /upload route stores each media param as a `comfyq_*` filename in
// ComfyUI/input, and `job.inputFiles` is empty in the normal v2 flow — with any
// inputFiles (bench / future remote workers) merged in. De-duplicated by stored
// filename; pure (no disk access).
function mediaRefs(job) {
    const out = [], seen = new Set();
    const add = (param, filename, original) => {
        if (!filename || seen.has(filename)) return;
        seen.add(filename);
        out.push({ param, filename, original: original || originalFromUpload(filename) });
    };
    for (const [k, v] of Object.entries((job && job.paramValues) || {})) {
        if (typeof v === 'string' && v.startsWith('comfyq_')) add(k, v, null);
    }
    for (const f of (job && job.inputFiles) || []) {
        if (f && f.comfyFilename) add(f.paramKey, f.comfyFilename, f.originalName);
    }
    return out;
}

// Split a job's imported media into the files still in ComfyUI's input folder
// (each with the name it gets under media/: its original upload name,
// de-duplicated) and the ones that are gone. Shared by persist() and the live
// zip, so the two can never name a file differently.
//
// ★ A stored name must be a plain file name. It comes from the job's parameter
// values, which a client sends, so `comfyq_/../../config.json` would otherwise
// reach outside the input folder — and the live zip serves what this returns.
function collectMedia(comfyConfig, job) {
    const inDir = inputDir(comfyConfig);
    const used = new Set();
    const present = [], missing = [];
    for (const s of mediaRefs(job)) {
        const plain = path.basename(s.filename) === s.filename && !/[/\\]/.test(s.filename);
        const src = path.join(inDir, s.filename);
        if (!plain || !fs.existsSync(src) || !fs.statSync(src).isFile()) {
            missing.push({ param: s.param, original: s.original || s.filename });
            continue;
        }
        const base = sanitizeName(s.original || s.filename);
        let name = base, n = 1;
        while (used.has(name.toLowerCase())) {
            const ext = path.extname(base);
            name = `${path.basename(base, ext)}_${n++}${ext}`;
        }
        used.add(name.toLowerCase());
        present.push({ param: s.param, src, file: name, original: s.original || null });
    }
    return { present, missing };
}

// A painted mask is one file for ComfyUI; here it is also kept as what it is made
// of, the picture and the mask, so either can be used again on its own. Only for a
// `mask` param, read from the card, and pure apart from reading the file.
// → [{ param, file, role, data }]
function maskParts(job, registry, present) {
    let params = [];
    try { params = registry?.get(job.workflowId)?.effective?.exposedParameters || []; } catch { /* no longer in the library */ }
    const isMask = new Set(params.filter(p => p.type === 'mask').map(p => p.key));
    const out = [];
    for (const m of present) {
        if (!isMask.has(m.param)) continue;
        let parts = null;
        try { parts = splitMaskFile(fs.readFileSync(m.src)); } catch { /* unreadable: the file itself is still there */ }
        if (!parts) continue;
        const stem = path.basename(m.file, path.extname(m.file));
        out.push({ param: m.param, file: `${stem}.picture.png`, role: 'picture', data: parts.picture });
        out.push({ param: m.param, file: `${stem}.mask.png`, role: 'mask', data: parts.mask });
    }
    return out;
}

// The booking form filled in, for a person: each field by the name it has there, top
// to bottom (settings.json has the keys, which no form shows). `present`: collectMedia's.
// A card that is no longer in the library has no names: [].
function formLines(job, registry, present) {
    let params = [];
    try { params = registry?.get(job.workflowId)?.effective?.exposedParameters || []; } catch { /* no longer in the library */ }
    const values = job.paramValues || {};
    const file = new Map((present || []).map(m => [path.basename(m.src), m.file]));
    const said = (p, v) => {
        if (v === '' || v === null || v === undefined) return '(left empty)';
        if (typeof v === 'boolean') return v ? 'on' : 'off';
        if (typeof v === 'object') return JSON.stringify(v);
        if (file.has(v)) return `media/${file.get(v)}`;
        if (String(v).startsWith('comfyq_')) return `${originalFromUpload(v)} (not included, see below)`;
        const at = (p.options || []).findIndex(o => String(o) === String(v));
        return String((at >= 0 && (p.optionLabels || [])[at]) || v);
    };
    return params.filter(p => p.key in values).sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
        .map(p => `  ${p.label || p.key}: ${said(p, values[p.key]).replace(/\r?\n/g, '\n    ')}`);
}

// The zip's README: the form filled in, then exactly the imported files that could not be
// included — a job with no imported media, or with all of it still on disk, names none.
function readmeFor(job, registry, present, missing) {
    const lines = formLines(job, registry, present);
    let card = null;
    try { card = registry?.get(job.workflowId)?.summary; } catch { /* no longer in the library */ }
    const title = card && card.title && card.title !== card.name ? `${card.title} (${card.name})` : (card && card.name) || job.workflowId;
    const form = !lines.length ? '' : [`The card: ${title}`, 'What to put in its form, from top to bottom (leave a field that is not named here as it is):', '', ...lines, ''].join('\n');
    const readme = form ? `${README}\n${form}` : README;
    if (!missing || !missing.length) return readme;
    return readme + [
        ...(form ? [''] : []),
        'Not included — these imported files are no longer on this machine',
        '(ComfyUI\'s input folder was cleaned since the job ran):',
        ...missing.map(m => `  - ${m.param}: ${m.original}`),
        ''
    ].join('\n');
}

// Build the machine-readable settings snapshot for a job. `mediaIndex` (when
// given) lists the files actually included under media/; otherwise it's derived
// from the job record.
function buildSettings(job, registry, mediaIndex) {
    let summary = null;
    try { summary = registry && registry.get(job.workflowId) && registry.get(job.workflowId).summary; }
    catch { /* workflow no longer in the library */ }

    const params = job.paramValues || {};
    const seed = {};
    for (const [k, v] of Object.entries(params)) if (isSeedKey(k)) seed[k] = v;

    return {
        comfyq_ingredients: 1,
        exported_at: new Date().toISOString(),
        job: { id: job.id, user: job.userId, created_at: job.createdAt, finished_at: job.finishedAt },
        workflow: {
            id: job.workflowId,
            version: job.workflowVersion || null,
            name: (summary && summary.name) || null,
            category: (summary && summary.category) || null
        },
        // A showcase example (seeded from the library sweep) carries its caption:
        // what the result demonstrates, which is the reason to download it.
        ...(job.createdBy === 'library-sweep' && job.batchLabel ? { shows: job.batchLabel } : {}),
        prompt: job.prompt || '',
        seed,
        parameters: params,
        imported_media: mediaIndex || mediaRefs(job).map(s => ({ param: s.param, file: s.original }))
    };
}

const README = [
    'ComfyQ — job ingredients',
    '',
    'Everything used to (re)create one generation:',
    '  settings.json   workflow id + all parameters (incl. the seed) + prompt',
    '  media/          the input files that were imported for this job',
    '                  (a painted mask is one file for ComfyUI, and also comes as',
    '                  <name>.picture.png and <name>.mask.png, white = repainted)',
    '',
    'To make it again: open the same card in ComfyQ, upload the files from media/ and',
    'copy the values. The same seed on the same kind of graphics card usually gives the',
    'same result, or one very close to it.',
    ''
].join('\n');

// Snapshot a finished job's imported media + settings into the durable store.
// Best-effort: never throws (a failure here must not fail the job).
function persist({ comfyConfig, job, registry }) {
    if (!job) return null;
    const dir = jobDir(comfyConfig, job.id);
    const mediaDir = path.join(dir, 'media');
    try {
        fs.mkdirSync(mediaDir, { recursive: true });
        const mediaIndex = [];
        const { present, missing } = collectMedia(comfyConfig, job);   // already removed → missing
        for (const m of present) {
            fs.copyFileSync(m.src, path.join(mediaDir, m.file));
            mediaIndex.push({ param: m.param, file: m.file, original: m.original });
        }
        for (const p of maskParts(job, registry, present)) {
            fs.writeFileSync(path.join(mediaDir, p.file), p.data);
            mediaIndex.push({ param: p.param, file: p.file, role: p.role });
        }
        if (!mediaIndex.length) { try { fs.rmdirSync(mediaDir); } catch { /* not empty / ignore */ } }
        fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(buildSettings(job, registry, mediaIndex), null, 2));
        fs.writeFileSync(path.join(dir, 'README.txt'), readmeFor(job, registry, present, missing));
        return dir;
    } catch (e) {
        console.warn(`[Ingredients] persist failed for ${String(job.id).slice(0, 8)}: ${e.message}`);
        return null;
    }
}

module.exports = { baseDir, jobDir, buildSettings, persist, mediaRefs, collectMedia, maskParts, readmeFor };
