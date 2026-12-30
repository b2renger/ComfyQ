// WorkflowRegistry — discovers folder-bundled workflows under <workflowsDir>/<id>/
// Each bundle has:
//   <id>.api.json              ComfyUI API-format workflow (REQUIRED, validated)
//   <id>.meta.json             WorkflowMeta (REQUIRED for v2)
//   <id>.config.meta.json      Per-deployment overrides (OPTIONAL; read if present.
//                              Nothing writes one any more: the admin UI writes
//                              <id>.meta.json directly)
//   <id>.<gpu>.runtime.json    BenchmarkService output, one for each graphics card it was
//                              measured on (OPTIONAL, written at calibration; runtimes.js)
//   <id>_template.json         Editable ComfyUI UI graph (never parsed here; the
//                              registry only degrades "Open in ComfyUI" without it,
//                              but bundleCompleteness.test.js REQUIRES it)
//
// The registry caches results in-memory but invalidates a bundle when any of
// its files' mtimes change. No Litegraph auto-conversion: invalid format is
// surfaced as `unavailable: true` with a human-readable reason.

const fs = require('fs');
const path = require('path');
const { WorkflowMeta, WorkflowConfigMeta } = require('../config/schemas');
const { validateApiWorkflow } = require('./workflowValidator');
const { AddedDates } = require('./addedDates');
const { graphHash } = require('./vramEstimate');
const { runtimeName, runtimeFiles, readRuntimes, recordFor, resolveRuntimes } = require('./runtimes');
const { writeAtomic } = require('../config/configManager');

class WorkflowRegistry {
    /** @param {object} [o]  `gpu`: this machine's graphics card, whose own figures come first */
    constructor(workflowsDir, { gpu = '' } = {}) {
        this.dir = workflowsDir;
        this.gpu = gpu || '';
        this.cache = new Map();   // id → entry
        this.mtimes = new Map();  // id → Map<file, mtimeMs>
        // When each bundle was added (git, else its file date): the admin
        // library's newest / oldest sort. Not kept in the cached entry: a commit
        // changes it without touching any bundle file.
        this.added = new AddedDates(workflowsDir);
    }

    _bundlePaths(id) {
        const folder = path.join(this.dir, id);
        return {
            folder,
            apiPath: path.join(folder, `${id}.api.json`),
            metaPath: path.join(folder, `${id}.meta.json`),
            configMetaPath: path.join(folder, `${id}.config.meta.json`),
            // Original ComfyUI UI/litegraph export (subgraphs, groups, notes,
            // layout). Optional to the registry (without it "Open in ComfyUI"
            // falls back to download-and-drag), required of every bundle by
            // bundleCompleteness.test.js. Lets the admin "Open in ComfyUI" load
            // the real editable workflow instead of the flat API graph.
            templatePath: path.join(folder, `${id}_template.json`)
        };
    }

    _readMtimes(paths) {
        const result = new Map();
        for (const p of Object.values(paths)) {
            if (typeof p !== 'string') continue;
            try {
                const st = fs.statSync(p);
                result.set(p, st.mtimeMs);
            } catch (e) {
                result.set(p, 0);
            }
        }
        return result;
    }

    _mtimesEqual(a, b) {
        if (!a || !b || a.size !== b.size) return false;
        for (const [k, v] of a) if (b.get(k) !== v) return false;
        return true;
    }

    _loadOne(id) {
        const paths = this._bundlePaths(id);
        const currentMtimes = this._readMtimes({ ...paths, ...runtimeFiles(paths.folder, id) });

        const cached = this.cache.get(id);
        if (cached && this._mtimesEqual(currentMtimes, this.mtimes.get(id))) {
            return cached;
        }

        const entry = { id, paths, unavailable: false, reason: null, summary: null };

        // meta.json
        if (!fs.existsSync(paths.metaPath)) {
            entry.unavailable = true;
            entry.reason = `Missing ${path.basename(paths.metaPath)}`;
            this.cache.set(id, entry);
            this.mtimes.set(id, currentMtimes);
            return entry;
        }
        let metaRaw;
        try { metaRaw = JSON.parse(fs.readFileSync(paths.metaPath, 'utf8')); }
        catch (e) {
            entry.unavailable = true;
            entry.reason = `Invalid JSON in ${path.basename(paths.metaPath)}: ${e.message}`;
            this.cache.set(id, entry); this.mtimes.set(id, currentMtimes);
            return entry;
        }
        const metaParse = WorkflowMeta.safeParse(metaRaw);
        if (!metaParse.success) {
            entry.unavailable = true;
            entry.reason = `Invalid meta.json: ${metaParse.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`;
            this.cache.set(id, entry); this.mtimes.set(id, currentMtimes);
            return entry;
        }
        const meta = metaParse.data;
        if (meta.id !== id) {
            entry.unavailable = true;
            entry.reason = `meta.json id "${meta.id}" does not match folder "${id}"`;
            this.cache.set(id, entry); this.mtimes.set(id, currentMtimes);
            return entry;
        }

        // api.json
        const apiPath = path.join(paths.folder, meta.workflowFile);
        if (!fs.existsSync(apiPath)) {
            entry.unavailable = true;
            entry.reason = `Missing workflow file: ${meta.workflowFile}`;
            this.cache.set(id, entry); this.mtimes.set(id, currentMtimes);
            return entry;
        }
        let apiJson;
        try { apiJson = JSON.parse(fs.readFileSync(apiPath, 'utf8')); }
        catch (e) {
            entry.unavailable = true;
            entry.reason = `Invalid JSON in ${meta.workflowFile}: ${e.message}`;
            this.cache.set(id, entry); this.mtimes.set(id, currentMtimes);
            return entry;
        }
        const validation = validateApiWorkflow(apiJson);
        if (!validation.valid) {
            entry.unavailable = true;
            entry.reason = validation.error;
            this.cache.set(id, entry); this.mtimes.set(id, currentMtimes);
            return entry;
        }

        // config.meta.json (optional)
        let configMeta = null;
        if (fs.existsSync(paths.configMetaPath)) {
            try {
                const raw = JSON.parse(fs.readFileSync(paths.configMetaPath, 'utf8'));
                const parsed = WorkflowConfigMeta.safeParse(raw);
                if (parsed.success && parsed.data.id === id) configMeta = parsed.data;
                else console.warn(`[Registry] ${id}: ignoring invalid config.meta.json`);
            } catch (e) {
                console.warn(`[Registry] ${id}: failed to read config.meta.json: ${e.message}`);
            }
        }

        // What it measured, on each graphics card (optional)
        const runtimes = readRuntimes(paths.folder, id);
        const { runtime, here, vramPeakGb, graphChanged, rows } = resolveRuntimes(runtimes, this.gpu, graphHash(apiJson));

        // Merge meta + configMeta into effective parameters
        const merged = this._mergeMeta(meta, configMeta);

        // Present only when the folder carries the original UI-format export.
        // Canonical name is `<id>_template.json`; tolerate naming variance
        // (`.template.json`, a stray prefix, a shortened name) by falling back to
        // any `*template.json` in the folder — a bundle has at most one.
        let templatePath = paths.templatePath;
        let hasTemplate = fs.existsSync(templatePath);
        if (!hasTemplate) {
            try {
                const alt = fs.readdirSync(paths.folder).find(f => /template\.json$/i.test(f));
                if (alt) { templatePath = path.join(paths.folder, alt); hasTemplate = true; }
            } catch { /* folder unreadable — leave hasTemplate false */ }
        }

        const populated = {
            ...entry,
            unavailable: false,
            reason: null,
            meta,
            configMeta,
            // The figures this machine goes by, and every graphics card's.
            runtime,
            runtimes,
            apiWorkflow: apiJson,
            apiPath,
            hasTemplate,
            templatePath,
            // summary used by /admin/workflows list view
            summary: {
                id: meta.id,
                // Whether "Open in ComfyUI" can hand over the full editable graph.
                hasTemplate,
                name: merged.name,
                title: merged.title || merged.name,
                summary: merged.summary || '',
                description: merged.description,
                category: merged.category,
                tags: merged.tags,
                promptGuides: merged.promptGuides || [],
                // 'layers' -> the result viewer offers "Arrange layers" (meta.resultViewer)
                resultViewer: meta.resultViewer || null,
                thumbnail: merged.thumbnail,
                estimatedDurationSec: runtime?.estimatedDurationSec ?? merged.estimatedDurationSec,
                samplesPerSec: runtime?.samplesPerSec ?? null,
                hasCalibration: !!runtime,
                calibration: runtime ? {
                    durationSec: runtime.estimatedDurationSec,
                    coldDurationSec: runtime.coldDurationSec,
                    modelLoadSec: runtime.modelLoadSec,
                    gpu: runtime.gpu || null,
                    // False when this machine's graphics card has no time of its own.
                    here,
                    calibratedAt: runtime.calibratedAt || null,
                    // Measured on the card during the calibration run. Beats the
                    // static estimate, and is the ONLY figure for a pipeline
                    // whose models aren't named as files in the graph. The highest
                    // of every machine's (resolveRuntimes).
                    vramPeakGb,
                    // The card's graph was changed after that: the figure may be too low.
                    graphChanged,
                    vramResidentGb: runtime.vramResidentGb || null,
                    // Inputs the card names no file for: which one the gauge took.
                    pickedInputs: runtime.pickedInputs || []
                } : null,
                // One row for each graphics card it was measured on.
                calibrations: rows,
                parameterCount: merged.exposedParameters.filter(p => p.enabled !== false).length,
                hidden: merged.hidden === true,
                experimental: meta.experimental === true,
                // ComfyUI speed-up flags this workflow is served without.
                disabledPerfFlags: meta.requirements?.disabledPerfFlags || [],
                // Where each weight comes from, so a card can link to it — and
                // above all so a MISSING model can say where to get it. Filled
                // by tools/model-provenance from the workflows own notes.
                models: merged.requirements?.models || []
            },
            effective: merged
        };
        this.cache.set(id, populated);
        this.mtimes.set(id, currentMtimes);
        return populated;
    }

    _mergeMeta(meta, configMeta) {
        const overrides = configMeta?.parameterOverrides || {};
        const exposedParameters = meta.exposedParameters.map(p => {
            const o = overrides[p.key];
            if (!o) return { ...p, enabled: true };
            return {
                ...p,
                label: o.label ?? p.label,
                default: o.default !== undefined ? o.default : p.default,
                order: o.order ?? p.order,
                enabled: o.enabled !== undefined ? o.enabled : true
            };
        }).sort((a, b) => (a.order || 0) - (b.order || 0));
        return {
            ...meta,
            exposedParameters,
            warmupPrompt: configMeta?.warmupPromptOverride,
            hidden: configMeta?.hidden === true
        };
    }

    discover() {
        if (!fs.existsSync(this.dir)) {
            fs.mkdirSync(this.dir, { recursive: true });
            return [];
        }
        const entries = fs.readdirSync(this.dir, { withFileTypes: true })
            .filter(e => e.isDirectory())
            // Skip helper folders that aren't workflow bundles (leading-underscore
            // convention, e.g. `_candidate_workflows` — a staging area for
            // not-yet-registered exports). Real bundle ids never start with `_`.
            .filter(e => !e.name.startsWith('_'));
        const seen = new Set();
        const results = [];
        for (const e of entries) {
            const entry = this._loadOne(e.name);
            seen.add(e.name);
            results.push(entry);
        }
        // Drop cache entries for folders that no longer exist
        for (const id of this.cache.keys()) if (!seen.has(id)) {
            this.cache.delete(id);
            this.mtimes.delete(id);
        }
        return results;
    }

    list({ includeUnavailable = true, includeHidden = false } = {}) {
        return this.discover().filter(e => {
            if (e.unavailable && !includeUnavailable) return false;
            if (e.summary?.hidden && !includeHidden) return false;
            return true;
        });
    }

    get(id) {
        if (!this.cache.has(id)) this._loadOne(id);
        return this._loadOne(id);
    }

    summaries(opts) {
        return this.list(opts).map(e => e.unavailable
            ? { id: e.id, unavailable: true, reason: e.reason }
            : { ...e.summary, added: this.added.get(e.id) });
    }

    // Into the file of the graphics card the figures were made on: `runtime.gpu`,
    // never this machine's setting, so putting a record back cannot move it.
    writeRuntime(id, runtime) {
        const { folder } = this._bundlePaths(id);
        if (!fs.existsSync(folder)) throw new Error(`Workflow folder missing: ${id}`);
        writeAtomic(path.join(folder, runtimeName(id, runtime.gpu)), JSON.stringify(runtime, null, 2));
        this.cache.delete(id);
        this.mtimes.delete(id);
    }

    // A card back to "not calibrated" on one graphics card, the others' figures left
    // alone: what a kept suite run leaves where there was none before it (LibrarySweep).
    removeRuntime(id, gpu) {
        for (const file of runtimeFiles(this._bundlePaths(id).folder, id)) {
            let made = null;
            try { made = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
            if (recordFor([made], gpu)) fs.unlinkSync(file);
        }
        this.cache.delete(id);
        this.mtimes.delete(id);
    }

}

module.exports = { WorkflowRegistry };
