const express = require('express');
const fs = require('fs');
const path = require('path');
const { classify, KIND_BY_EXT } = require('./mediaTypes');

// Where extra lanes keep their own ComfyUI folders — the same path as
// laneManager's LANES_DIR (COMFYQ_LANES_DIR moves both), kept here rather than
// requiring the lane manager.
const LANES_DIR = process.env.COMFYQ_LANES_DIR
    ? path.resolve(process.env.COMFYQ_LANES_DIR)
    : path.join(__dirname, '..', '..', '.comfyq-lanes');

// Serves media files from ComfyUI's output_dir and temp/ directory.
// Routes:
//   GET /media/:kind/:filename(*)    — kind = image|video|audio|model3d|json|binary,
//                                      or _any; the kind is not checked (a strict
//                                      404 would break URLs after a format change)
// Path traversal: reject any filename containing '..', and anything that does
// not resolve INSIDE one of the roots (see _resolveSafe).
//
// Backward-compat aliases:
//   GET /images/:filename(*)
//   GET /download/:filename(*)

// A finished result never changes: ComfyQ namespaces every output filename with
// the user, the date and the job id, so a URL always points at the same bytes.
// Express' sendFile defaults to `max-age=0`, which makes the browser revalidate
// EVERY tile on every render — one round trip per result per tab, which is what
// made a grid of generations slow to appear and several open tabs crawl. A year
// of immutable caching means a result is fetched once per browser and then read
// from disk on every other tab, scroll and reload.
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
// ComfyUI's temp/ dir is not namespaced by us, so a name there could be reused
// by a later preview. Cache it briefly instead of for a year.
const TEMP_CACHE = 'public, max-age=60';

// The file a request names, or null when it is not strictly inside rootDir.
//
// ★ Compared with a separator after the root. path.resolve also accepts an
// absolute filename, and a bare startsWith let `<root>_old\x` through -- a
// sibling folder whose name begins with the output or temp folder's. Folded to
// lower case on Windows, where J:\X and j:\x are the same folder.
//
// `fileRel` is already decoded: Express decodes route parameters. A second
// decode threw on a name holding "%" (a 500) and served `a%41b.png` as aAb.png.
function _resolveSafe(rootDir, fileRel) {
    const decoded = String(fileRel);
    if (decoded.includes('..')) return null;
    const root = path.resolve(rootDir);
    const abs = path.resolve(root, decoded);
    const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    const r = fold(root.endsWith(path.sep) ? root : root + path.sep);
    if (!fold(abs).startsWith(r)) return null;
    return abs;
}

// Returns { abs, immutable } — `immutable` only for the durable output dir.
function _findInRoots(roots, fileRel) {
    for (const r of roots) {
        const abs = _resolveSafe(r.dir, fileRel);
        if (abs && fs.existsSync(abs)) return { abs, immutable: r.immutable };
    }
    return null;
}

// Styles and embedded pictures only: no script, no fetch, no frame, no form.
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox";

// ★ What a browser would open as a document and run (review of 2026-12-24): an
// HTML file a student uploaded, or one written into ComfyUI's output (ComfyUI's
// own /upload/image accepts type=output), ran its script on ComfyQ's origin
// when its link was opened. Served sandboxed: it shows, it does not run.
const DOCUMENT_MIME = /^(text\/html|application\/xhtml\+xml|text\/xml|application\/xml|application\/[a-z0-9.+-]*\+xml|text\/xsl)\b/i;

// Headers for any file this server sends: never sniffed into another type; an
// SVG drawn but never scripted; an HTML or XML page inert.
function safeFileHeaders(res, { mime, kind }) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (kind === 'svg') res.setHeader('Content-Security-Policy', SVG_CSP);
    else if (DOCUMENT_MIME.test(String(mime || ''))) res.setHeader('Content-Security-Policy', 'sandbox');
}

function makeRouter(comfyConfig) {
    const router = express.Router();
    const outputDir = comfyConfig.output_dir;
    const tempDir = path.resolve(comfyConfig.root_path, 'temp');
    const roots = [{ dir: outputDir, immutable: true }, { dir: tempDir, immutable: false }];

    // An extra lane's ComfyUI writes its temp files under its own folder in
    // .comfyq-lanes/<id>/temp, not the install's temp. Listed per request: lanes
    // open and close while the server runs, and the listing is one readdir.
    function laneTempRoots() {
        try {
            return fs.readdirSync(LANES_DIR, { withFileTypes: true })
                .filter(d => d.isDirectory())
                .map(d => ({ dir: path.join(LANES_DIR, d.name, 'temp'), immutable: false }));
        } catch { return []; }
    }

    function serve(req, res) {
        const filename = req.params.filename;
        if (!filename) return res.status(400).send('Missing filename');
        const found = _findInRoots(roots, filename) || _findInRoots(laneTempRoots(), filename);
        if (!found) return res.status(404).send('Not found');
        const { abs, immutable } = found;
        const { mime, kind } = classify(abs);
        res.type(mime);
        // ★ An SVG is a document: one a model wrote can carry a <script>, which runs on
        // ComfyQ's origin when the file is opened in its own tab. Inside an <img> scripts
        // never run; this policy covers the direct open and the download preview. HTML
        // and XML the same way (safeFileHeaders).
        safeFileHeaders(res, { mime, kind });
        res.setHeader('Cache-Control', immutable ? IMMUTABLE_CACHE : TEMP_CACHE);
        const wantDownload = req.query.download === '1' || req.path.startsWith('/download');
        if (wantDownload) {
            // cacheControl:false — sendFile would otherwise overwrite the header
            // set above with its own `max-age=0`.
            res.download(abs, path.basename(abs), { cacheControl: false });
        } else {
            res.sendFile(abs, { cacheControl: false });
        }
    }

    router.get('/media/:kind/:filename(*)', serve);

    // Backward-compat aliases for v1 client paths.
    router.get('/images/:filename(*)', serve);
    router.get('/download/:filename(*)', (req, res) => {
        req.query.download = '1';
        serve(req, res);
    });

    return router;
}

module.exports = { makeRouter, KIND_BY_EXT, _resolveSafe, LANES_DIR, SVG_CSP, safeFileHeaders };
