const fs = require('fs');
const path = require('path');
const { classify } = require('../media/mediaTypes');
const { LANES_DIR } = require('../media/mediaStore');

// Windows paths compare without case: J:\X and j:\x are the same file.
const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));

// Generic output classifier. Walks history[promptId].outputs, finds every
// array of {filename, subfolder, type} entries (image/video/audio/3d/json),
// and returns a flat list with kind + MIME. NO class_type assumptions.

function _walk(value, nodeId, results) {
    if (!value) return;
    if (Array.isArray(value)) {
        for (const item of value) _walk(item, nodeId, results);
        return;
    }
    if (typeof value !== 'object') return;
    if (typeof value.filename === 'string') {
        // A record pointing into ComfyUI's INPUT folder is a preview of what was
        // uploaded, never a result: since ComfyUI 0.35 core LoadVideo reports its
        // source clip this way, which put a broken extra tile in every
        // video-input job's gallery (the file isn't under the output dir).
        if (value.type === 'input') return;
        const { kind, mime } = classify(value.filename);
        results.push({
            kind, mime,
            filename: value.filename,
            subfolder: value.subfolder || '',
            type: value.type || 'output',  // ComfyUI: 'output' or 'temp'
            nodeId
        });
        return;
    }
    // Some custom nodes nest media payloads further; recurse one level.
    for (const v of Object.values(value)) _walk(v, nodeId, results);
}

// Some nodes don't report a {filename, subfolder, type} media record at all —
// they surface the SAVED FILE as a plain absolute-PATH string somewhere in their
// UI output. Two real cases from the 3D packs:
//   • Pixal3D's `Pixal3DExportGLB` → {"ui": {"text": ["<abs>/pixal3d_….glb"]}}
//   • TRELLIS2's `Preview3D` (fed a path string) → {"result": ["<abs>/….glb", …]}
// If a string is a single-line ABSOLUTE path to an EXISTING media file living
// under the output (or temp) dir, we serve it as that media. Generic +
// extension-based (via classify) — no class_type coupling — and gated on the
// string being a real on-disk media file inside a served root, so genuine
// captions / non-media strings are never mistaken for outputs.
//
// ★ Only a file written DURING this run (`since`: when the job started). Any text a
// model writes reaches these keys too (a captioner echoing the request), so a
// student could have a run "produce" another job's picture by its path, and
// deleting their job then deleted it (review of 2026-12-23). Pixal3D and TRELLIS2
// write their file during the run.
function _mediaRecordFromPath(str, comfyConfig, nodeId, since = null) {
    if (typeof str !== 'string' || !comfyConfig || !comfyConfig.output_dir) return null;
    const p = str.trim();
    if (!p || /[\r\n]/.test(p) || !path.isAbsolute(p)) return null;
    const { kind, mime } = classify(p);
    if (kind === 'text') return null;                 // not a known media extension
    let abs;
    try {
        const st = fs.statSync(p);
        if (!st.isFile()) return null;
        if (Number.isFinite(since) && st.mtimeMs < since) return null;   // older than this run
        abs = path.resolve(p);
    } catch { return null; }
    const roots = [{ dir: comfyConfig.output_dir, type: 'output' }];
    const temp = tempDirOf(comfyConfig);
    if (temp) roots.push({ dir: temp, type: 'temp' });
    for (const { dir, type } of roots) {
        const rel = path.relative(path.resolve(dir), abs);
        // (path.relative ignores case on Windows, so the containment holds there too)
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;  // outside this root
        const relPosix = rel.split(path.sep).join('/');
        const slash = relPosix.lastIndexOf('/');
        return {
            kind, mime,
            filename: slash >= 0 ? relPosix.slice(slash + 1) : relPosix,
            subfolder: slash >= 0 ? relPosix.slice(0, slash) : '',
            type, nodeId, _abs: abs
        };
    }
    return null;   // path exists but outside served roots → not servable, ignore
}

function _collectMediaPaths(value, nodeId, comfyConfig, results, seenAbs, mediaStrings, since) {
    if (value == null) return;
    if (Array.isArray(value)) {
        for (const v of value) _collectMediaPaths(v, nodeId, comfyConfig, results, seenAbs, mediaStrings, since);
        return;
    }
    if (typeof value === 'object') {
        for (const v of Object.values(value)) _collectMediaPaths(v, nodeId, comfyConfig, results, seenAbs, mediaStrings, since);
        return;
    }
    const rec = _mediaRecordFromPath(value, comfyConfig, nodeId, since);
    if (!rec) return;
    if (seenAbs.has(fold(rec._abs))) return;          // same file surfaced by two nodes/keys
    seenAbs.add(fold(rec._abs));
    mediaStrings.add(String(value).trim());           // so _collectText won't re-emit it as text
    delete rec._abs;
    results.push(rec);
}

// Text/preview nodes (PreviewAny "Preview as Text", ShowText, …) report their
// result as a `text` / `string` array of strings under the node's output —
// there is no file. We surface these as a `text` kind with the string inline so
// image-description / LLM workflows aren't collected as zero-output.
const TEXT_UI_KEYS = ['text', 'string'];

function _collectText(nodeId, nodeOutputs, results, seen, skip) {
    if (!nodeOutputs || typeof nodeOutputs !== 'object') return;
    for (const key of TEXT_UI_KEYS) {
        const v = nodeOutputs[key];
        if (!Array.isArray(v)) continue;
        const text = v.filter(s => typeof s === 'string').join('\n').trim();
        if (!text || seen.has(text)) continue;        // dedupe identical previews
        if (skip && skip.has(text)) continue;          // already served as a media-file path
        seen.add(text);
        results.push({ kind: 'text', mime: 'text/plain', text, filename: null, subfolder: '', type: 'text', nodeId });
    }
}

// `hiddenNodes`: ids from a card's `hiddenOutputNodes` (meta). Everything those
// nodes report is a preview, not a result, and is skipped before any pass, so
// it also never counts as "a file beside this text" in _keepResultText.
// `since`: when the job started (ms); a path string names a result only if its
// file was written after it (see _mediaRecordFromPath).
function collectFromHistory(historyEntry, comfyConfig, { hiddenNodes = [], since = null } = {}) {
    if (!historyEntry || !historyEntry.outputs) return [];
    const out = [];
    const seenText = new Set();
    const seenAbs = new Set();
    const mediaStrings = new Set();
    const hidden = new Set(hiddenNodes.map(String));
    const nodes = Object.entries(historyEntry.outputs).filter(([nodeId]) => !hidden.has(String(nodeId)));
    // Pass 1 — proper {filename, subfolder, type} media records.
    for (const [nodeId, nodeOutputs] of nodes) _walk(nodeOutputs, nodeId, out);
    // A record can ALSO carry its absolute path (VHS_VideoCombine adds `fullpath`),
    // which pass 2 would otherwise collect a second time — two identical tiles.
    if (comfyConfig && comfyConfig.output_dir) {
        for (const o of out) {
            try { const p = resolveOutputPath(o, comfyConfig); if (p) seenAbs.add(fold(path.resolve(p))); } catch { /* unresolvable — skip */ }
        }
    }
    // Pass 2 — string values that are on-disk media PATHS (Pixal3D text / TRELLIS2 Preview3D result).
    for (const [nodeId, nodeOutputs] of nodes) _collectMediaPaths(nodeOutputs, nodeId, comfyConfig, out, seenAbs, mediaStrings, since);
    // Pass 3 — genuine text (captions), skipping any string already taken as a media path.
    const beforeText = out.length;
    for (const [nodeId, nodeOutputs] of nodes) _collectText(nodeId, nodeOutputs, out, seenText, mediaStrings);
    return _keepResultText(out, beforeText);
}

/**
 * Drop a text output that is a node's internal plumbing rather than the answer.
 *
 * ★ Found by running the whole library: SEVEN production bundles were emitting a
 * plumbing string beside their real result — `"3"`, `"8"`, `"11"`, `"150"`,
 * `"1x512x512"` or `"128x1024x1024"`. The Bernini editors tap a combo's line index through a
 * `PreviewAny` to coerce it to a string (an IN-PATH node — its value is consumed by
 * the graph, so it cannot simply be deleted), LivePortrait previews two tensor
 * shapes, Stable Audio a sample count. All reach `outputs` as a `text` array and
 * were collected beside the real picture (the client never drew text next to a
 * file, since ImageLightbox only treats a job with no result_filename as a text
 * job; the strings rode on the wire and in sweep rows). A June rig-watch note had
 * suspected the Bernini one; the sweep proved it, on seven bundles.
 *
 * The rule needs no knowledge of the workflow, which is why it is safe:
 *   - text that reads as prose (it contains whitespace) is an answer — keep it;
 *   - text that is the ONLY thing the run produced is the answer whatever it looks
 *     like, so a captioner replying `"yes"` is never swallowed.
 * Everything else is plumbing beside a real file.
 */
function _keepResultText(out, mediaCount) {
    if (mediaCount === 0) return out;            // text is all there is — it IS the result
    return out.filter(o => o.kind !== 'text' || /\s/.test(String(o.text || '').trim()));
}

// The temp dir THIS ComfyUI writes to. An extra lane runs with its own
// --temp-directory (comfy_ui.temp_dir, to which ComfyUI appends "temp"), so its
// temp files are not under the install's — resolving them there reads nothing.
function tempDirOf(comfyConfig) {
    if (comfyConfig.temp_dir) return path.resolve(comfyConfig.temp_dir, 'temp');
    return comfyConfig.root_path ? path.resolve(comfyConfig.root_path, 'temp') : null;
}

// Is `abs` strictly inside `dir`?
function _inside(dir, abs) {
    if (!dir || !abs) return false;
    const rel = path.relative(path.resolve(dir), path.resolve(abs));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Resolve a {type, subfolder, filename} record to an absolute path on disk.
// ComfyUI emits 'output' (config.comfy_ui.output_dir) or 'temp' (see tempDirOf).
// ★ Null for a record that would resolve OUTSIDE its folder (a `..` subfolder, an
// absolute filename): every clean-up unlinks what this returns.
function resolveOutputPath({ type, subfolder, filename }, comfyConfig) {
    if (!filename || !comfyConfig) return null;   // inline outputs (kind 'text') have no file on disk
    const baseDir = type === 'temp'
        ? tempDirOf(comfyConfig)
        : comfyConfig.output_dir;
    if (!baseDir) return null;
    const abs = path.resolve(baseDir, subfolder || '', filename);
    return _inside(baseDir, abs) ? abs : null;
}

// A finished job's file as it is on disk now, looked up where /images finds it
// (server/media/mediaStore.js): its own folder first, then the output folder, the
// install's temp and every extra lane's temp (an extra lane writes its temp files
// under .comfyq-lanes/<id>/temp). Never outside those folders. Null when gone.
// Used by everything that reads or deletes a job's files after the run.
function findOutputFile(o, comfyConfig) {
    if (!o?.filename || !comfyConfig) return null;
    const own = resolveOutputPath(o, comfyConfig);
    if (own && fs.existsSync(own)) return own;
    const roots = [comfyConfig.output_dir, tempDirOf(comfyConfig)];
    try {
        for (const d of fs.readdirSync(LANES_DIR, { withFileTypes: true })) if (d.isDirectory()) roots.push(path.join(LANES_DIR, d.name, 'temp'));
    } catch { /* no lanes folder */ }
    for (const r of roots) {
        if (!r) continue;
        const abs = path.resolve(r, o.subfolder || '', o.filename);
        if (_inside(r, abs) && fs.existsSync(abs)) return abs;
    }
    return null;
}

// Enrich each output with sizeBytes (best-effort).
function enrich(outputs, comfyConfig) {
    return outputs.map(o => {
        if (!o.filename) {
            // Inline text output — no file on disk; size is its byte length.
            const sizeBytes = typeof o.text === 'string' ? Buffer.byteLength(o.text, 'utf8') : null;
            return { ...o, sizeBytes, absPath: null };
        }
        const abs = resolveOutputPath(o, comfyConfig);
        let sizeBytes = null;
        try { sizeBytes = fs.statSync(abs).size; } catch { /* file may not be flushed yet */ }
        return { ...o, sizeBytes, absPath: abs };
    });
}

module.exports = { collectFromHistory, resolveOutputPath, findOutputFile, enrich, tempDirOf };
